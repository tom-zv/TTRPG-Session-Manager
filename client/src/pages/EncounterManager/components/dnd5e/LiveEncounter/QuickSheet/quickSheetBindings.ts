import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { PcSheet, PcSheetCommand, PcSheetCommandKind } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcCommandOutcome, PcSheetAdapter } from "src/pages/Compendium/components/pcSheet/adapter.js";
import type { PcQuickVitals } from "src/pages/Compendium/components/pcSheet/PcSheetFrame.js";
import { refreshMyCharacters, refreshPcSheet, usePcSheet } from "src/pages/Compendium/api/query/usePcSheet.js";
import { PC_SHEET_KEYS } from "src/pages/Compendium/api/query/pcSheetKeys.js";
import type { ItemViewer } from "src/pages/Compendium/api/query/itemKeys.js";
import { subscribePcSheetUpdates, type PcSheetRefreshReason } from "src/services/SocketService/pcSheetUpdates.js";

/**
 * The sheet commands the quick panel offers: limited uses, item charges, spell slots and casting,
 * recovery offers and Heroic Inspiration. HP, temporary HP, conditions, exhaustion, death saves and rests stay with
 * the board while it holds live authority (storage S4); preparation, gear and XP stay in the full sheet.
 */
const QUICK_SHEET_COMMANDS: readonly PcSheetCommandKind[] = [
  "spendPool", "restorePool", "cast", "spendCharge", "setCharges", "setInspiration", "answerRecovery",
];

type QuickSheetStatus = "loading" | "ready" | "unavailable" | "error";

/** The quick header's vitals, always from the board's encounter snapshot (design §5.4). */
export function boardQuickVitals(entity: DnD5eEntity): PcQuickVitals {
  return {
    currentHp: entity.currentHp,
    maxHp: entity.maxHp,
    tempHp: entity.tempHp,
    ac: entity.ac,
    conditions: (entity.conditions ?? []).map(condition => condition.carry ? condition.name + " · lasting" : condition.name),
    exhaustion: entity.exhaustion ?? 0,
    concentrating: entity.isConcentrating,
    reactionUsed: entity.reactionUsed,
    deathSaves: { successes: entity.deathSaveSuccesses, failures: entity.deathSaveFailures },
  };
}

type QueryKey = readonly unknown[];

/** Resolves on the query's next successful read, rejects on its next failed one. */
function nextRead(client: QueryClient, key: QueryKey): Promise<void> {
  const start = client.getQueryState(key);
  const reads = start?.dataUpdateCount ?? 0;
  const failures = start?.errorUpdateCount ?? 0;
  return new Promise((resolve, reject) => {
    const check = () => {
      const state = client.getQueryState(key);
      if (!state) return;
      if (state.dataUpdateCount > reads) {
        unsubscribe();
        resolve();
      } else if (state.errorUpdateCount > failures) {
        unsubscribe();
        reject(state.error ?? new Error("Failed to load the character sheet."));
      }
    };
    const unsubscribe = client.getQueryCache().subscribe(check);
  });
}

/** Resolves once the query has a mounted reader (so a refresh refetches it), or when `stop` turns true. */
function observed(client: QueryClient, key: QueryKey, stop: () => boolean): Promise<void> {
  const ready = () => stop() || (client.getQueryCache().find({ queryKey: key, exact: true })?.getObserversCount() ?? 0) > 0;
  if (ready()) return Promise.resolve();
  return new Promise(resolve => {
    const unsubscribe = client.getQueryCache().subscribe(() => {
      if (!ready()) return;
      unsubscribe();
      resolve();
    });
  });
}

/** Waits for a read in flight to settle, so a command is not refused by a refresh it overlapped. */
function idle(client: QueryClient, key: QueryKey): Promise<void> {
  if (client.getQueryState(key)?.fetchStatus !== "fetching") return Promise.resolve();
  return new Promise(resolve => {
    const unsubscribe = client.getQueryCache().subscribe(() => {
      if (client.getQueryState(key)?.fetchStatus === "fetching") return;
      unsubscribe();
      resolve();
    });
  });
}

/** What a command gets when the watch is not ready: the same pause the panel shows, never retried. */
const PAUSED: PcCommandOutcome = { kind: "failed", message: "Reconnecting… changes are paused.", retryable: false };

type WatchState = { scope: string; admitted: boolean; ready: boolean; unavailable: boolean; error?: string };

export type QuickSheetBinding = {
  status: QuickSheetStatus;
  /** Present once the sheet has loaded; controls are gated until the watch is ready. */
  adapter?: PcSheetAdapter;
  /** False while the watch (re)connects or after a failed refresh: every write is disabled. */
  ready: boolean;
  error?: string;
  /** Subscribes and reads again after a failure. Never re-sends a command. */
  retry: () => void;
};

/**
 * Binds the open quick panel to step 08's private sheet read and step 07's change watch (surfaces
 * U7, storage S4). Mounted only while the panel is open, so a closed panel neither reads the private
 * sheet nor watches it.
 *
 * The read waits for the watch's acknowledgement, so no change can fall between the read and the
 * watch; a sheet another reader already cached is reread once the panel's reader is mounted. `sheet` and reconnect signals reread the sheet (and a player's My Characters list);
 * `live-vitals` is skipped while the sheet's live authority is this board, whose own stream already
 * drives the quick header.
 */
export function useQuickSheetBinding({ userId, isGm, campaignId, templateId, boardEncounterId, admitted }: {
  userId: number;
  isGm: boolean;
  campaignId: number;
  templateId: number;
  boardEncounterId: number;
  /**
   * The board's own join and eligibility are current. A watch that answered says nothing about the board, so
   * commands wait for both; reading the sheet that is already open does not.
   */
  admitted: boolean;
}): QuickSheetBinding {
  const client = useQueryClient();
  const viewer = useMemo<ItemViewer & { campaignId: number }>(() => ({ userId, isGm, campaignId }), [userId, isGm, campaignId]);
  const [attempt, setAttempt] = useState(0);
  const scope = `${userId}:${isGm ? "gm" : "player"}:${campaignId}:${templateId}:${attempt}`;
  const [watch, setWatch] = useState<WatchState>({ scope, admitted: false, ready: false, unavailable: false });
  const current: WatchState = watch.scope === scope ? watch : { scope, admitted: false, ready: false, unavailable: false };
  const boardRef = useRef(boardEncounterId);
  const admittedRef = useRef(admitted);
  useEffect(() => {
    boardRef.current = boardEncounterId;
    admittedRef.current = admitted;
  });
  // Refreshes this watch has started and not yet settled. 08 refuses a command while a refresh of the
  // scope runs, so a command waits for them rather than being refused (review 11-R2).
  const refreshes = useRef(new Set<Promise<void>>());
  // Whether this scope's watch is ready right now, for a command that waited (review 11-R4).
  const live = useRef(false);

  const sheet = usePcSheet(viewer, templateId, { enabled: current.admitted });
  const key = PC_SHEET_KEYS.detail(viewer, templateId);

  useEffect(() => {
    let disposed = false;
    const update = (patch: Partial<WatchState>) => {
      if (disposed) return;
      if (patch.ready !== undefined) live.current = patch.ready;
      setWatch(previous => ({ ...(previous.scope === scope ? previous : { scope, admitted: false, ready: false, unavailable: false }), ...patch }));
    };
    const sheetKey = PC_SHEET_KEYS.detail(viewer, templateId);
    const reread = async (reason: PcSheetRefreshReason) => {
      if (reason === "live-vitals") {
        const authority = client.getQueryData<PcSheet | null>(sheetKey)?.context.authority;
        if (authority?.kind === "live" && authority.encounterId === boardRef.current) return;
      }
      const eligibility = !isGm && reason !== "live-vitals"
        ? refreshMyCharacters(client, userId, campaignId).catch(() => undefined)
        : undefined;
      if (client.getQueryData(sheetKey) === undefined) {
        // The first authorized read: enabling the query (or retrying a failed first read) reads once.
        const read = nextRead(client, sheetKey);
        if (client.getQueryState(sheetKey)?.status === "error") void client.refetchQueries({ queryKey: sheetKey, exact: true });
        update({ admitted: true, error: undefined });
        await read;
      } else {
        // Already cached (another reader of this key, or an earlier read): that read may predate the
        // watch. Admit the panel's reader, then reread through a mounted reader (review 11-R1).
        update({ admitted: true });
        await observed(client, sheetKey, () => disposed);
        if (disposed) return;
        await refreshPcSheet(client, viewer, templateId);
      }
      await eligibility;
    };
    const dispose = subscribePcSheetUpdates({ campaignId, entityId: templateId }, {
      refresh: reason => {
        const pending = reread(reason);
        const settled = pending.catch(() => undefined);
        refreshes.current.add(settled);
        void settled.then(() => refreshes.current.delete(settled));
        return pending;
      },
      onReadyChange: ready => update(ready ? { ready, error: undefined } : { ready }),
      onUnavailable: () => {
        if (client.getQueryData(sheetKey) !== undefined) client.setQueryData(sheetKey, null);
        update({ unavailable: true, ready: false });
        if (!isGm) void refreshMyCharacters(client, userId, campaignId).catch(() => undefined);
      },
      onError: error => update({ error: error instanceof Error ? error.message : "The character sheet could not be refreshed." }),
    });
    return () => {
      disposed = true;
      live.current = false;
      dispose();
    };
  }, [client, viewer, userId, isGm, campaignId, templateId, scope]);

  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const data = sheet.data;
  const { run: runSheet, refresh, latest } = sheet;

  let adapter: PcSheetAdapter | undefined;
  if (data) {
    const commands = current.ready && admitted ? data.context.capabilities.commands.filter(kind => QUICK_SHEET_COMMANDS.includes(kind)) : [];
    adapter = {
      sheet: data,
      context: { ...data.context, capabilities: { editBuild: false, liveActions: false, commands } },
      role: isGm ? "gm" : "owner",
      run: async (command: PcSheetCommand): Promise<PcCommandOutcome> => {
        if (!QUICK_SHEET_COMMANDS.includes(command.kind)) {
          return { kind: "failed", message: "Use the full sheet for this change.", retryable: false };
        }
        // Sent once, after any refresh in flight (a refresh can start another one behind it).
        while (refreshes.current.size > 0) await Promise.all(refreshes.current);
        await idle(client, key);
        // The watch may have dropped or been lost while waiting: the panel is paused, so don't send.
        if (!live.current || !admittedRef.current) return PAUSED;
        return runSheet(command);
      },
      saveBuild: async () => ({ kind: "failed", message: "Edit the character in the full sheet.", retryable: false }),
      latest,
      refresh,
    };
  }

  const status: QuickSheetStatus = current.unavailable || data === null ? "unavailable"
    : data ? "ready"
      : current.error || sheet.isError ? "error"
        : "loading";
  return { status, adapter, ready: current.ready && admitted, error: current.error ?? (sheet.isError ? sheet.error.message : undefined), retry };
}
