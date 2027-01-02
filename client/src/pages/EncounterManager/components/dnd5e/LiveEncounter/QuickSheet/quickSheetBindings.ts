import { useSaveInventory } from "src/pages/Compendium/api/query/useInventoryQueries.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { calculatePcSheetPreview, previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { isWizard } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { useSpellResolver } from "src/pages/Compendium/hooks/useSpellResolver.js";
import { catalogSpellRef } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { requiresWizardBoard } from "shared/domain/encounters/dnd5e/pcWizard/live.js";
import type { PcSheet, PcSheetCommand, PcSheetCommandKind } from "shared/DTO/pcSheets/types.js";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { BoardReaction } from "../boardReaction.js";
import type { MarkMoveRequest } from "../../../../services/dnd5e/Actions/CombatActions.js";
import type { UseAnswer } from "../useNamedUses.js";
import type { PcCastRules } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { castTiming, endsConcentration } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { artificerReactionName } from "shared/domain/encounters/dnd5e/artificer/board.js";
import { planDruid } from "shared/domain/encounters/dnd5e/pcDruid/commands.js";
import { liveDruid } from "./druidSheet.js";
import { BEAST_ELSEWHERE } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { shapechangerNeedsBoard } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.js";
import type { PcCommandOutcome, PcReactionDesk, PcSheetAdapter } from "src/pages/Compendium/components/pcSheet/adapter.js";
import type { PcQuickVitals } from "src/pages/Compendium/components/pcSheet/PcSheetFrame.js";
import { refreshMyCharacters, refreshPcSheet, usePcSheet } from "src/pages/Compendium/api/query/usePcSheet.js";
import { PC_SHEET_KEYS } from "src/pages/Compendium/api/query/pcSheetKeys.js";
import type { ItemViewer } from "src/pages/Compendium/api/query/itemKeys.js";
import { MY_CHARACTER_KEYS } from "src/pages/Compendium/api/query/myCharacterKeys.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { ENTITY_KEYS } from "../../../../api/dnd5e/entities/query/keys.js";
import { subscribePcSheetUpdates, type PcSheetRefreshReason } from "src/services/SocketService/pcSheetUpdates.js";

/**
 * The quick panel offers limited uses, item charges, spell slots and casting,
 * recovery offers and Heroic Inspiration. HP, temporary HP, conditions, exhaustion, death saves and rests stay with
 * the board while it holds live authority (storage S4); preparation, gear and XP stay in the full sheet.
 */
const QUICK_SHEET_COMMANDS: readonly PcSheetCommandKind[] = [
  "paladin", "druid", "artificer", "wizard", "wizardVolume", "warcraft", "primalBeast",
  "spendPool", "restorePool", "cast", "castItem", "spendCharge", "setCharges", "setDamageType", "setInspiration", "answerRecovery", "convertSlot", "exchangePool",
];

/** Whether a cast takes its price and nothing else. One that also changes gear or HP is paid on the sheet, and its mark is made by hand. */
function paysAlone(sheet: PcSheet, command: PcSheetCommand, rules: PcCastRules) {
  const check = command.kind === "cast" && command.options ? { ...command, options: undefined } : command;
  const plan = previewPcSheetCommand(sheet, check, rules);
  return plan.ok && !plan.change.items && plan.change.currentHp === undefined;
}

/** A character in the Grave reads its sheet and corrects resources, but spends and casts nothing. */
const GRAVE_BLOCKED: readonly PcSheetCommandKind[] = ["paladin", "primalBeast", "druid", "artificer", "wizard", "wizardVolume", "warcraft", "spendPool", "cast", "castItem", "spendCharge", "answerRecovery", "convertSlot", "exchangePool"];

type QuickSheetStatus = "loading" | "ready" | "unavailable" | "error";

/** The quick header's vitals, always from the board's encounter snapshot (design §5.4). */
export function boardQuickVitals(entity: DnD5eEntity): PcQuickVitals {
  return {
    currentHp: entity.currentHp,
    fullHp: fullHpOf(entity),
    hpCard: entity.hpCard,
    tempHp: entity.tempHp,
    ac: entity.ac,
    armorCard: entity.armorCard,
    speeds: entity.liveSpeeds, speedCard: entity.speedCard,
    conditions: (entity.conditions ?? []).map(condition => condition.carry ? condition.name + " · lasting" : condition.name),
    exhaustion: entity.exhaustion ?? 0,
    concentrating: entity.isConcentrating,
    deathSaves: entity,
    inGrave: entity.inGrave || undefined,
    displayName: entity.displayName ?? undefined,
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

/** Why a player's press was not sent. Lost admission or a failed refresh retires it too, so no cause is named. */
const DROPPED = "This action was canceled before it was sent. Press again if you still want it.";

type WatchState = { scope: string; admitted: boolean; ready: boolean; unavailable: boolean; error?: string };

export type QuickSheetBinding = {
  status: QuickSheetStatus;
  /** Present once the sheet has loaded; controls are gated until the watch is ready. */
  adapter?: PcSheetAdapter;
  /** False while the watch (re)connects or after a failed refresh: every write is disabled. */
  ready: boolean;
  /** The sheet is what the server last said: its watch is up and no read is due, under way or failed. */
  fresh: boolean;
  error?: string;
  /** Puts the held Hunter's Mark on another creature. Present only on the copy this sheet is bound to. */
  markMove?: Omit<NonNullable<BoardReaction["markMove"]>, "send"> & {
    disabled: boolean;
    send: (request: Omit<MarkMoveRequest, "spends">) => Promise<PcCommandOutcome>;
  };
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
export function useQuickSheetBinding({ userId, isGm, campaignId, templateId, instanceId, boardEncounterId, admitted, paused = false, inGrave = false, owner, onRetired, reaction, entity, onUse }: {
  onUse?: PcSheetAdapter["useInEncounter"];
  entity?: DnD5eEntity;
  userId: number;
  /** The board copy this render opens: work started here is bound to it, never to the copy shown later. */
  instanceId: number;
  isGm: boolean;
  campaignId: number;
  templateId: number;
  boardEncounterId: number;
  /**
   * The board's own join and eligibility are current. A watch that answered says nothing about the board, so
   * commands wait for both; reading the sheet that is already open does not.
   */
  admitted: boolean;
  /**
   * A player's board is out of date: offer and send no command until it has been read again. Unlike `admitted`
   * this keeps the watch and the open sheet.
   */
  paused?: boolean;
  /** The open character is in the Grave: no Cast, Use or spend. */
  inGrave?: boolean;
  /** The public name a payment charges, given when the player controls several characters. */
  owner?: string;
  /** Where a canceled, unsent choice is explained. */
  onRetired?: (note: string) => void;
  /** The board's part of named reactions, of the copy that is open now. */
  reaction?: BoardReaction;
}): QuickSheetBinding {
  const client = useQueryClient();
  const viewer = useMemo<ItemViewer & { campaignId: number }>(() => ({ userId, isGm, campaignId }), [userId, isGm, campaignId]);
  const [attempt, setAttempt] = useState(0);
  const scope = `${userId}:${isGm ? "gm" : "player"}:${campaignId}:${templateId}:${attempt}`;
  const [watch, setWatch] = useState<WatchState>({ scope, admitted: false, ready: false, unavailable: false });
  const current: WatchState = watch.scope === scope ? watch : { scope, admitted: false, ready: false, unavailable: false };
  const boardRef = useRef(boardEncounterId);
  const admittedRef = useRef(admitted);
  // A press belongs to the board state it was made on. The generation is raised on every pause; an adapter keeps
  // the one it was built with, so a press that waited through a pause, even before `run`, is never sent.
  const [pause, setPause] = useState({ paused, generation: 0 });
  if (pause.paused !== paused) setPause({ paused, generation: pause.generation + Number(paused) });
  const { generation } = pause;
  const pauseRef = useRef(pause);
  // Current from the commit on: a queued continuation must not read the board before this.
  useLayoutEffect(() => {
    pauseRef.current = pause;
  }, [pause]);
  useEffect(() => {
    boardRef.current = boardEncounterId;
    if (admittedRef.current && !admitted) drop();
    admittedRef.current = admitted;
  });
  // Refreshes this watch has started and not yet settled. 08 refuses a command while a refresh of the
  // scope runs, so a command waits for them rather than being refused (review 11-R2).
  const refreshes = useRef(new Set<Promise<void>>());
  // Whether this scope's watch is ready right now, for a command that waited (review 11-R4).
  const live = useRef(false);
  // Raised on every drop of the watch or of the board. A spend carries the number it was pressed under and is
  // not sent once that is old, however quickly both rejoin (UX Q30: never replay a click).
  const drops = useRef(0);
  const [connection, setConnection] = useState(0);
  const drop = useCallback(() => {
    drops.current += 1;
    setConnection(drops.current);
  }, []);

  const sheet = usePcSheet(viewer, templateId, { enabled: current.admitted });
  const key = PC_SHEET_KEYS.detail(viewer, templateId);

  useEffect(() => {
    let disposed = false;
    const update = (patch: Partial<WatchState>) => {
      if (disposed) return;
      if (patch.ready !== undefined) {
        if (live.current && !patch.ready) drop();
        live.current = patch.ready;
      }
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
      if (live.current) drop();
      live.current = false;
      dispose();
    };
  }, [client, viewer, userId, isGm, campaignId, templateId, scope, drop]);

  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const data = sheet.data && liveDruid(sheet.data, boardEncounterId, entity);
  const { hunt, sendCast, sendTrade, trades } = reaction ?? {};
  const { resolve } = useSpellResolver({
    enabled: !!data && !!reaction && (data.calculated.spells.some(row => !row.details?.castingTime) || data.calculated.itemSpells.length > 0),
  });
  const { run: runSheet, refresh, latest } = sheet;
  const saveInventory = useSaveInventory(templateId);

  /**
   * Whether this request may leave now, read from the caches (not render state) so a burial or a revoked
   * grant that landed before React rendered still counts. Spends need the same copy alive, out of the Grave,
   * still controlled and still authorized; ordinary corrections (restore, set charges, inspiration) stay.
   * A player's press that is not sent is a conflict: the sheet needs no refresh before the next one. A spend
   * pressed before a drop also reports itself to the host.
   */
  const refuse = (forInstance: number, kind: PcSheetCommandKind, pressedOn: number, stale: () => boolean): PcCommandOutcome | undefined => {
    const spends = GRAVE_BLOCKED.includes(kind);
    const sheetNow = latest() ?? data;
    const dropped: PcCommandOutcome | undefined = sheetNow ? { kind: "conflict", sheet: sheetNow, reason: DROPPED, code: "eligibility" } : undefined;
    if (!isGm && spends && pressedOn !== drops.current && dropped) {
      onRetired?.(DROPPED);
      return dropped;
    }
    if (!live.current || !admittedRef.current || stale()) return !isGm && dropped ? dropped : PAUSED;
    const failed = (message: string): PcCommandOutcome => ({ kind: "failed", message, retryable: false });
    // The refresh this command waited for may have released the sheet or given it to another copy.
    if (kind === "primalBeast") {
      const authority = sheetNow?.context.authority;
      if (authority?.kind !== "live" || authority.encounterId !== boardRef.current || authority.instanceId !== forInstance) return failed(BEAST_ELSEWHERE);
    }
    if (isGm) return undefined;
    const list = client.getQueryData<readonly { templateId: number }[]>(MY_CHARACTER_KEYS.list(userId, campaignId));
    if (list && !list.some(summary => summary.templateId === templateId)) return failed("You no longer have access to this character.");
    if (!spends) return undefined;
    const board = client.getQueryData<{ encounterState: DnD5eEncounterState }>(ENCOUNTER_KEYS.state(boardRef.current))?.encounterState;
    const member = board?.entityStates.find(candidate => candidate.instanceId === forInstance);
    if (board && !member) return failed("This character is no longer in the encounter.");
    if (member?.inGrave) return failed("This character is in the Grave.");
    const template = client.getQueryData<DnD5eEntityDetails>(ENTITY_KEYS.template(templateId));
    if (template && !(template.controllerUserIds ?? []).includes(userId)) return failed("You no longer control this character.");
    return undefined;
  };

  let adapter: PcSheetAdapter | undefined;
  let markMove: QuickSheetBinding["markMove"];
  if (data) {
    const allowed = (kind: PcSheetCommandKind) => QUICK_SHEET_COMMANDS.includes(kind) && !(inGrave && GRAVE_BLOCKED.includes(kind))
      && (!(kind === "druid" || kind === "wizard" || kind === "wizardVolume" || kind === "warcraft" || kind === "primalBeast") || bound);
    // Fixed when this adapter was built, as the board version the user saw is.
    const pressedOn = connection;
    const stale = () => paused || pauseRef.current.paused || pauseRef.current.generation !== generation;
    /** Waits for the sheet's own refreshes, a refresh can start another one behind it. Answers why nothing may leave now. */
    const held = async (kind: PcSheetCommandKind) => {
      if (stale()) return refuse(instanceId, kind, pressedOn, stale) ?? PAUSED;
      while (refreshes.current.size > 0) await Promise.all(refreshes.current);
      await idle(client, key);
      // The watch may have dropped or been lost while waiting: the panel is paused, so don't send.
      return refuse(instanceId, kind, pressedOn, stale);
    };
    const { authority } = data.context;
    const bound = authority.kind === "live" && authority.encounterId === boardEncounterId && authority.instanceId === instanceId;
    let reactions: PcReactionDesk | undefined;
    if (reaction) {
      const { send, ...desk } = reaction;
      const use: PcReactionDesk["use"] = async (label, request) => {
        const refusal = await held("cast");
        if (refusal) return refusal;
        const answer = await send(label, request);
        // Applied or not, the sheet on screen may be an older one by now. A read that fails leaves it, and says so itself.
        const read = await refresh().then(() => true, () => false);
        const now = latest() ?? data;
        if (answer.kind === "refused") return { kind: "conflict", sheet: now, reason: answer.message, code: "eligibility" };
        if (answer.kind === "unanswered") return read ? { kind: "unanswered", sheet: now }
          : { kind: "failed", message: "No answer came, and the sheet could not be read again.", retryable: true };
        return { kind: "ok", sheet: now };
      };
      reactions = { ...desk, ...(bound && !reaction.barred && { use }) };
    }
    const board = !entity && bound && authority.kind === "live" && data.build.classes.some(isWizard) && reaction?.wizardVitals;
    const liveSheet = board && authority.kind === "live" ? {
      ...data, vitals: { ...data.vitals, tempHp: board.tempHp },
      context: { ...data.context, authority: { ...authority, combat: { ...authority.combat, isConcentrating: board.concentrating } } },
    } : data;
    if (liveSheet !== data) liveSheet.calculated = calculatePcSheetPreview(liveSheet);
    /** The sheet on screen may be an older one by now, so it is read again whatever the answer. */
    const settle = async (send: () => Promise<UseAnswer>): Promise<PcCommandOutcome> => {
      if (reaction?.locked || reaction?.barred) return PAUSED;
      const answer = await send();
      const read = await refresh().then(() => true, () => false);
      const sheet = latest() ?? data;
      if (answer.kind === "refused") return { kind: "conflict", sheet, reason: answer.message, code: "eligibility" };
      if (!read || answer.kind === "unanswered") return { kind: "failed", message: "Check Activity and the current sheet before trying again.", retryable: false };
      return { kind: "ok", sheet };
    };
    const move = bound && reaction?.markMove;
    if (move) markMove = { ...move, disabled: !current.ready || !admitted || paused || reaction.locked,
      send: async request => await held("cast") ?? settle(() => move.send(request)) };
    const rules: PcCastRules = { catalog: spell => resolve(catalogSpellRef(spell)) };
    const commands = current.ready && admitted && !paused ? data.context.capabilities.commands.filter(allowed) : [];
    adapter = {
      sheet: liveSheet,
      useInEncounter: bound && current.ready && admitted && !paused && !inGrave ? onUse : undefined,
      context: { ...liveSheet.context, capabilities: { editBuild: false, liveActions: false, commands } },
      role: isGm ? "gm" : "owner",
      inGrave: inGrave || undefined,
      owner,
      artificerBoard: bound && !!reaction?.sendArtificer && !reaction.barred && !reaction.locked,
      druidBoard: bound && !!reaction?.sendDruid,
      retired: onRetired,
      reactions,
      markBoard: bound ? { quarries: [], ...hunt, ...(sendCast && {
        cast: async (command, quarryId, replaces) =>
          await held("cast") ?? settle(() => sendCast({ command, quarryId, ...(replaces && { replaces }) }, castTiming(liveSheet, command, rules)?.spends)),
      }) } : undefined,
      trade: bound && sendTrade && trades ? { ...trades,
        send: async (command, takes) => await held(command.kind) ?? settle(() => sendTrade(command, takes)) } : undefined,
      wizardBoard: bound && !!reaction?.sendWizard && !reaction.barred,
      run: async (command: PcSheetCommand): Promise<PcCommandOutcome> => {
        if (!allowed(command.kind)) {
          return { kind: "failed", message: "Use the full sheet for this change.", retryable: false };
        }
        const refusal = await held(command.kind);
        if (refusal) return refusal;
        let send;
        const cast = bound && sendCast && (command.kind === "cast" || command.kind === "castItem") ? command : undefined;
        const takes = cast && castTiming(liveSheet, cast, rules)?.spends;
        // The temporary HP of a Winter Walker's cast is the board's to give.
        const rimed = cast?.kind === "cast" && cast.winter && cast.winter.tempHp?.choice !== "keep";
        if (requiresWizardBoard(liveSheet, command)) {
          const dispatch = reaction?.sendWizard;
          if (!bound || !dispatch) return PAUSED;
          send = () => dispatch(command);
        // The board holds the mark, so it ends there together with the payment.
        } else if (cast && sendCast && hunt?.marked && endsConcentration(liveSheet, cast, rules)) {
          send = () => sendCast({ command: cast, replaces: hunt.held }, takes);
        // A longer spell with a tick still needs one board Undo for its entire payment.
        } else if (cast && sendCast && (takes || cast.kind === "cast" && cast.options?.length)
          && (cast.kind === "castItem" || rimed || paysAlone(liveSheet, cast, rules))) {
          send = () => sendCast({ command: cast }, takes);
        }
        if (command.kind === "artificer" && authority.kind === "live" && artificerReactionName(command.action)) {
          const dispatch = reaction?.sendArtificer;
          if (!bound || !dispatch) return PAUSED;
          send = () => dispatch(command);
        }
        if (command.kind === "druid" && reaction?.sendDruid) {
          const plan = planDruid(data, command.action, { druidLive: true });
          const dispatch = reaction.sendDruid;
          if (shapechangerNeedsBoard(data, command.action) || ("change" in plan && plan.change.druidVitals)) send = () => dispatch(command);
        }
        if (send) return settle(send);
        // Read again after the sheet's own refreshes, right before the request leaves.
        return runSheet(command, () => refuse(instanceId, command.kind, pressedOn, stale));
      },
      inventoryEdit: current.ready && admitted && !paused ? {
        viewer,
        save: async replacement => {
          const refusal = await held("attune");
          if (refusal) throw new Error(refusal.kind === "failed" ? refusal.message : DROPPED);
          const saved = await saveInventory.mutateAsync({ replacement, scope: { viewer, isCurrent: () => live.current } });
          await refresh().catch(() => undefined);
          return saved;
        },
      } : undefined,
      saveBuild: async () => ({ kind: "failed", message: "Edit the character in the full sheet.", retryable: false }),
      latest,
      refresh,
    };
  }

  const status: QuickSheetStatus = current.unavailable || data === null ? "unavailable"
    : data ? "ready"
      : current.error || sheet.isError ? "error"
        : "loading";
  const ready = current.ready && admitted;
  const fresh = ready && !paused && !current.error && sheet.fetchStatus === "idle" && sheet.isSuccess && !sheet.isStale;
  return { status, adapter, markMove, ready, fresh, error: current.error ?? (sheet.isError ? sheet.error.message : undefined), retry };
}
