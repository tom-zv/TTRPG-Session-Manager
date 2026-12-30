import { useEffect, useLayoutEffect, useRef } from "react";
import { CancelledError, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { PcBuildSave, PcInventoryRow, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { DnD5eInventory, DnD5eInventoryEntry } from "shared/domain/encounters/dnd5e/inventory.js";
import { calculatePcSheetPreview } from "shared/domain/encounters/dnd5e/pcResources.js";
import { privatePaladinHp } from "shared/domain/encounters/dnd5e/pcPaladin/vampiric.js";
import { isCampaignPartyKey } from "src/api/query/keys.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import type { PcCommandOutcome } from "../../components/pcSheet/adapter.js";
import { PcSheetApi, PcSheetUnavailableError } from "../pcSheetApi.js";
import { INVENTORY_KEYS } from "./inventoryKeys.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";
import { MY_CHARACTER_KEYS } from "./myCharacterKeys.js";
import { refreshUsage } from "./referenceRefresh.js";
import { PC_SHEET_KEYS } from "./pcSheetKeys.js";

type SheetViewer = ItemViewer & { campaignId: number };
type SheetScope = { viewer: SheetViewer; entityId: number };
const readable = (viewer: ItemViewer | null, entityId: number | null): viewer is SheetViewer =>
  viewer !== null && viewer.campaignId !== null && entityId !== null;

const generations = new WeakMap<QueryClient, Map<string, number>>();
type RefreshBarrier = { count: number; failed: boolean; waiting: (() => void)[] };
const refreshing = new WeakMap<QueryClient, Map<string, RefreshBarrier>>();
/** How long a stored write whose host closed waits for another host's read of the sheet. */
const STORED_REFRESH_WAIT_MS = 2000;
const scopeId = ({ viewer, entityId }: SheetScope) => `${ITEM_KEYS.scopeSegment(viewer)}:${entityId}`;
function advance(client: QueryClient, scope: SheetScope): number {
  const map = generations.get(client) ?? new Map<string, number>();
  generations.set(client, map);
  const id = scopeId(scope);
  const next = (map.get(id) ?? 0) + 1;
  map.set(id, next);
  return next;
}
const current = (client: QueryClient, scope: SheetScope, version: number) =>
  generations.get(client)?.get(scopeId(scope)) === version;

/** Reconcile durable sections independently. Context comes from the later scoped request. */
function reconcile(cached: PcSheet | null | undefined, incoming: PcSheet): PcSheet {
  if (!cached) return incoming;
  const buildSource = cached.revisions.build > incoming.revisions.build ? cached : incoming;
  const playSource = cached.revisions.play > incoming.revisions.play ? cached : incoming;
  const inventorySource = cached.revisions.inventory > incoming.revisions.inventory ? cached : incoming;
  let context = incoming.context;
  if (cached.context.authority.kind === "live" && context.authority.kind === "live"
    && cached.context.authority.encounterId === context.authority.encounterId
    && cached.context.authority.instanceId === context.authority.instanceId
    && cached.context.authority.operationVersion > context.authority.operationVersion) {
    context = { ...context, authority: cached.context.authority };
  }
  const { entity, build, legacyFeatures, lineageFeatureId, featureCatalog, catalogStates, leftOutClassFeatures, turnedDownLines } = buildSource;
  const { play } = playSource;
  const { inventory } = inventorySource;
  const vitalsSource = playSource.context.authority.kind === "persistent" && context.authority.kind === "persistent"
    ? playSource.vitals : incoming.vitals;
  // The winning Play reply already includes any HP above the permanent
  // maximum. Recheck its ceiling against Build without adding them twice.
  const { maxHp } = privatePaladinHp(build, play, entity.hp);
  const vitals = context.authority.kind === "live" ? context.authority.vitals : {
    ...vitalsSource, maxHp,
    currentHp: Math.min(maxHp, vitalsSource.currentHp),
  };
  const sheet: PcSheet = {
    ...incoming, entity, build, play, inventory, context, vitals, legacyFeatures, lineageFeatureId, featureCatalog, catalogStates, leftOutClassFeatures, turnedDownLines,
    revisions: {
      build: buildSource.revisions.build,
      play: playSource.revisions.play,
      inventory: inventorySource.revisions.inventory,
    },
    hasStoredBuild: buildSource.hasStoredBuild,
    druidBeasts: buildSource.druidBeasts,
    companionBeasts: buildSource.companionBeasts,
    wizardBeasts: buildSource.wizardBeasts,
    calculated: calculatePcSheetPreview({ ...buildSource, context, vitals, play, inventory }),
  };
  // Only the answer to `refreshOrigin` carries what it dropped; the cached sheet never does.
  delete sheet.refreshIssues;
  return sheet;
}

/** The answer's `refreshIssues` beside the reconciled sheet, for the control that sent the refresh. */
const withRefreshIssues = (sheet: PcSheet, answer: PcSheet): PcSheet =>
  answer.refreshIssues?.length ? { ...sheet, refreshIssues: answer.refreshIssues } : sheet;

function storeInventory(client: QueryClient, scope: SheetScope, sheet: PcSheet) {
  client.setQueryData<DnD5eInventory | null>(INVENTORY_KEYS.projection(scope.viewer, scope.entityId), old =>
    old && old.revision > sheet.inventory.revision ? old : sheet.inventory);
}

function reconcileInventory(client: QueryClient, scope: SheetScope, sheet: PcSheet): PcSheet {
  const cached = client.getQueryData<DnD5eInventory | null>(INVENTORY_KEYS.projection(scope.viewer, scope.entityId));
  const identified = (row: DnD5eInventoryEntry): row is PcInventoryRow => typeof row.rowId === "string";
  if (!cached || cached.revision <= sheet.revisions.inventory || !cached.items.every(identified)) return sheet;
  // Gear replies have no spell projections. Retain only pages still carried in the same visible, attuned copy.
  const books = new Map(sheet.inventory.items.filter(row => row.wizardPages).map(row => [row.rowId, row]));
  const items = cached.items.map(row => {
    const book = books.get(row.rowId);
    return !row.wizardPages && row.quantity > 0 && row.itemId && row.copy?.attuned && row.rules?.wizardBook
      && book?.itemId === row.itemId && book.rules?.wizardBook === row.rules.wizardBook
      ? { ...row, wizardPages: book.wizardPages } : row;
  });
  const inventory = { items, revision: cached.revision };
  return {
    ...sheet,
    inventory,
    revisions: { ...sheet.revisions, inventory: cached.revision },
    calculated: calculatePcSheetPreview({ ...sheet, inventory }),
  };
}

function unavailable(client: QueryClient, scope: SheetScope) {
  client.removeQueries({ queryKey: INVENTORY_KEYS.projection(scope.viewer, scope.entityId), exact: true });
  client.removeQueries({
    queryKey: MY_CHARACTER_KEYS.detail(scope.viewer.userId, scope.viewer.campaignId, scope.entityId), exact: true,
  });
  void client.invalidateQueries({ queryKey: MY_CHARACTER_KEYS.list(scope.viewer.userId, scope.viewer.campaignId) });
}

/**
 * Refetch until a read started by this call, or one that replaced it, has landed. A write's own answer
 * usually races the change signal it caused: each cancels the other's read, and a cancelled read
 * puts the query back to its invalidated state. Only a sheet with no mounted reader is inactive.
 */
async function rereadSheet(client: QueryClient, key: ReturnType<typeof PC_SHEET_KEYS.detail>, superseded: () => boolean) {
  const filter = { queryKey: key, exact: true };
  let read = () => client.invalidateQueries(filter, { throwOnError: true });
  for (;;) {
    try {
      await read();
    } catch (error) {
      if (!(error instanceof CancelledError)) throw error;
    }
    if (superseded()) return;
    const query = client.getQueryCache().find(filter);
    // A cancelled first read has no data yet, and may not be marked invalidated.
    if (query && query.state.data !== undefined && !query.state.isInvalidated) return;
    if (!query?.isActive()) throw new Error("The character sheet is not active.");
    // A paused read resolves at once, so looping on it would never yield.
    if (query.state.fetchStatus === "paused") throw new Error("The character sheet cannot refresh while offline.");
    // Join the read that replaced this one; start one only if nothing did.
    read = () => client.refetchQueries({ ...filter, type: "active" }, { throwOnError: true, cancelRefetch: false });
  }
}

/** Refresh after a sheet signal or reconnect. Cancellation precedes the authorized read. */
export async function refreshPcSheet(client: QueryClient, viewer: SheetViewer, entityId: number): Promise<void> {
  const key = PC_SHEET_KEYS.detail(viewer, entityId);
  if (!client.getQueryState(key)) return;

  const scope = { viewer, entityId };
  const pending = refreshing.get(client) ?? new Map<string, RefreshBarrier>();
  refreshing.set(client, pending);
  const id = scopeId(scope);
  const barrier = pending.get(id) ?? { count: 0, failed: false, waiting: [] };
  barrier.count += 1;
  pending.set(id, barrier);
  advance(client, scope);
  try {
    await client.cancelQueries({ queryKey: key, exact: true });
    if (pending.get(id) !== barrier) return;
    await rereadSheet(client, key, () => pending.get(id) !== barrier);
    if (pending.get(id) !== barrier) return;
    if (barrier.count === 1) barrier.failed = false;
  } catch (error) {
    barrier.failed = true;
    throw error;
  } finally {
    barrier.count -= 1;
    if (barrier.count === 0) {
      if (!barrier.failed && pending.get(id) === barrier) pending.delete(id);
      barrier.waiting.splice(0).forEach(resume => resume());
    }
  }
}

/**
 * Waits out every refresh that could supersede a write about to be sent: a change signal's, usually
 * caused by the viewer's own previous write, or the reread after an inventory or editor save. A
 * refresh that fails leaves its barrier or the invalidated mark behind, which still refuses the write.
 */
async function settleRefreshes(client: QueryClient, scope: SheetScope): Promise<void> {
  const filter = { queryKey: PC_SHEET_KEYS.detail(scope.viewer, scope.entityId), exact: true };
  for (;;) {
    const barrier = refreshing.get(client)?.get(scopeId(scope));
    const state = client.getQueryState(filter.queryKey);
    if (barrier && barrier.count > 0) {
      await new Promise<void>(resume => { barrier.waiting.push(resume); });
    } else if (state?.isInvalidated && state.fetchStatus === "fetching") {
      await client.refetchQueries({ ...filter, type: "active" }, { cancelRefetch: false });
    } else return;
  }
}

/** Eligible character lists can refresh independently while no private sheet is mounted. */
export async function refreshMyCharacters(client: QueryClient, userId: number, campaignId: number): Promise<void> {
  const key = MY_CHARACTER_KEYS.list(userId, campaignId);
  await client.cancelQueries({ queryKey: key, exact: true });
  await client.invalidateQueries({ queryKey: key, exact: true }, { throwOnError: true });
}

/** Invalidate every scoped copy of a template after a legacy or inventory write. */
export function invalidatePcSheetsForEntity(client: QueryClient, entityId: number): void {
  const filter = { queryKey: PC_SHEET_KEYS.all, predicate: (query: { queryKey: readonly unknown[] }) =>
    query.queryKey.at(-1) === entityId };
  void client.cancelQueries(filter);
  void client.invalidateQueries(filter);
}

function invalidateRelated(client: QueryClient, scope: SheetScope) {
  void client.invalidateQueries({ queryKey: MY_CHARACTER_KEYS.campaign(scope.viewer.userId, scope.viewer.campaignId) });
  void client.invalidateQueries({ predicate: query => isCampaignPartyKey(query.queryKey) });
  void client.invalidateQueries({ queryKey: ENTITY_KEYS.template(scope.entityId) });
  void client.invalidateQueries({ queryKey: ENTITY_KEYS.summaryLists() });
  void client.invalidateQueries({ queryKey: ENCOUNTER_KEYS.reactions() });
  void client.invalidateQueries({
    queryKey: [...ENCOUNTER_KEYS.all, "entityTemplates"],
    predicate: query => Array.isArray(query.queryKey[4]) && query.queryKey[4].includes(scope.entityId),
  });
  const origin = ITEM_KEYS.scopeSegment(scope.viewer);
  const otherSheets = {
    queryKey: PC_SHEET_KEYS.all,
    predicate: (query: { queryKey: readonly unknown[] }) => query.queryKey.at(-1) === scope.entityId
      && query.queryKey[PC_SHEET_KEYS.all.length] !== origin,
  };
  void client.cancelQueries(otherSheets);
  void client.invalidateQueries(otherSheets);
  const inventoryKey = INVENTORY_KEYS.projection(scope.viewer, scope.entityId);
  const otherInventories = {
    queryKey: INVENTORY_KEYS.all,
    predicate: (query: { queryKey: readonly unknown[] }) =>
      query.queryKey[INVENTORY_KEYS.all.length + 1] === scope.entityId
      && (query.queryKey.length !== inventoryKey.length
        || query.queryKey.some((part, index) => part !== inventoryKey[index])),
  };
  void client.cancelQueries(otherInventories);
  void client.invalidateQueries(otherInventories);
}

/**
 * Host-owned eligibility determines `enabled`. Disabled readers never request a private sheet.
 * The returned write functions already implement the U6 outcome contract and never retry writes.
 */
export function usePcSheet(viewer: ItemViewer | null, entityId: number | null, options: { enabled?: boolean } = {}) {
  const client = useQueryClient();
  const enabled = readable(viewer, entityId) && (options.enabled ?? true);
  const scope = enabled && readable(viewer, entityId) && entityId !== null ? { viewer: { ...viewer }, entityId } : null;
  const scopeKey = scope ? scopeId(scope) : null;
  const active = useRef<string | null>(scopeKey);
  useLayoutEffect(() => {
    active.current = scopeKey;
  }, [scopeKey]);

  useEffect(() => {
    if (!scope) return;
    active.current = scopeKey;
    return () => {
      if (active.current === scopeKey) active.current = null;
      const key = PC_SHEET_KEYS.detail(scope.viewer, scope.entityId);
      queueMicrotask(() => {
        const observers = client.getQueryCache().find({ queryKey: key, exact: true })?.getObserversCount() ?? 0;
        if (observers !== 0) return;
        advance(client, scope);
        refreshing.get(client)?.delete(scopeId(scope));
        void client.cancelQueries({ queryKey: key, exact: true });
        client.removeQueries({ queryKey: key, exact: true });
        const inventoryKey = INVENTORY_KEYS.projection(scope.viewer, scope.entityId);
        const inventoryObservers = client.getQueryCache().find({ queryKey: inventoryKey, exact: true })?.getObserversCount() ?? 0;
        if (inventoryObservers === 0) client.removeQueries({ queryKey: inventoryKey, exact: true });
      });
    };
    // The string identifies the complete viewer/entity scope, not the viewer object's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, scopeKey]);

  const query = useQuery({
    queryKey: scope ? PC_SHEET_KEYS.detail(scope.viewer, scope.entityId) : PC_SHEET_KEYS.none(),
    queryFn: async ({ signal, client }): Promise<PcSheet | null> => {
      if (!scope) throw new Error("No character sheet scope.");
      const version = advance(client, scope);
      const token = localStorage.getItem("sessionToken");
      try {
        const answer = await PcSheetApi.read(scope.viewer.campaignId, scope.entityId, signal);
        signal.throwIfAborted();
        if (localStorage.getItem("sessionToken") !== token) throw new Error("The session changed while loading the character sheet.");
        const key = PC_SHEET_KEYS.detail(scope.viewer, scope.entityId);
        if (!current(client, scope, version)) return client.getQueryData<PcSheet | null>(key) ?? null;
        const merged = reconcileInventory(client, scope, reconcile(client.getQueryData<PcSheet | null>(key), answer));
        storeInventory(client, scope, merged);
        return merged;
      } catch (error) {
        if (!(error instanceof PcSheetUnavailableError)) throw error;
        signal.throwIfAborted();
        if (localStorage.getItem("sessionToken") !== token) throw new Error("The session changed while loading the character sheet.");
        if (!current(client, scope, version)) {
          return client.getQueryData<PcSheet | null>(PC_SHEET_KEYS.detail(scope.viewer, scope.entityId)) ?? null;
        }
        unavailable(client, scope);
        return null;
      }
    },
    enabled,
    staleTime: Infinity,
    retry: false,
  });

  const submit = async (
    send: (scope: SheetScope) => Promise<PcCommandOutcome>,
    affectsUsage: boolean,
    permit?: () => PcCommandOutcome | undefined,
  ): Promise<PcCommandOutcome> => {
    if (!scope) return { kind: "unavailable" };
    const key = PC_SHEET_KEYS.detail(scope.viewer, scope.entityId);
    const token = localStorage.getItem("sessionToken");
    const stillCurrent = () => active.current === scopeKey && localStorage.getItem("sessionToken") === token;
    await settleRefreshes(client, scope);
    if (!stillCurrent()) return { kind: "unavailable" };
    if (refreshing.get(client)?.has(scopeId(scope))) {
      return { kind: "failed", message: "Refresh the character sheet before making changes.", retryable: true };
    }
    if (!client.getQueryData<PcSheet | null>(key)) return { kind: "unavailable" };
    if (client.getQueryState(key)?.isInvalidated) {
      return { kind: "failed", message: "Refresh the character sheet before making changes.", retryable: true };
    }
    const version = advance(client, scope);
    await client.cancelQueries({ queryKey: key, exact: true });
    if (!stillCurrent()) return { kind: "unavailable" };
    // The host's last word, read after every wait and right before the request leaves.
    const refusal = permit?.();
    if (refusal) return refusal;
    const result = await send(scope);
    // The answer is not this host's to show any more. That the write was stored stays true for the session that sent it.
    const departed = async (): Promise<PcCommandOutcome> => {
      const stored = () => result.kind === "ok" && localStorage.getItem("sessionToken") === token;
      if (!stored()) return { kind: "unavailable" };
      // The lists and other readers that show this character are stale all the same.
      invalidateRelated(client, scope);
      // A host that opened meanwhile reads the sheet again first, so a draft dropped for this does not uncover the
      // old value. A read that stalls does not hold back what is already known.
      if (client.getQueryCache().find({ queryKey: key, exact: true })?.isActive()) {
        await Promise.race([
          refreshPcSheet(client, scope.viewer, scope.entityId).catch(() => undefined),
          new Promise<void>(resolve => { setTimeout(resolve, STORED_REFRESH_WAIT_MS); }),
        ]);
      }
      return stored() ? { kind: "unavailable", stored: true } : { kind: "unavailable" };
    };
    // A sheet refresh or closing this host can supersede the answer, but the commit still changed usage.
    if (result.kind === "ok" && affectsUsage) refreshUsage(client);
    if (!stillCurrent()) return departed();
    if (result.kind === "ok" || result.kind === "conflict" || result.kind === "unavailable") {
      await client.cancelQueries({ queryKey: key, exact: true });
      if (!stillCurrent()) return departed();
    }
    if (!current(client, scope, version)) {
      try {
        await refreshPcSheet(client, scope.viewer, scope.entityId);
      } catch (error) {
        // Closing the host drops the sheet under its own refresh, which then fails.
        if (!stillCurrent()) return departed();
        return { kind: "failed", message: error instanceof Error ? error.message : "The refresh failed.", retryable: true };
      }
      if (!stillCurrent()) return departed();
      const latest = client.getQueryData<PcSheet | null>(key);
      if (!latest) return departed();
      return result.kind === "conflict" ? { ...result, sheet: latest } : result.kind === "ok"
        ? { kind: "ok", sheet: withRefreshIssues(latest, result.sheet) } : result;
    }
    if (result.kind === "unavailable") {
      client.setQueryData(key, null);
      unavailable(client, scope);
    } else if (result.kind === "ok" || result.kind === "conflict") {
      const merged = reconcileInventory(client, scope, reconcile(client.getQueryData<PcSheet | null>(key), result.sheet));
      client.setQueryData(key, merged);
      storeInventory(client, scope, merged);
      invalidateRelated(client, scope);
      return { ...result, sheet: withRefreshIssues(merged, result.sheet) };
    }
    return result;
  };

  return {
    ...query,
    /** The cached sheet, which can be ahead of the rendered `data` right after a write. */
    latest: () => scope ? client.getQueryData<PcSheet | null>(PC_SHEET_KEYS.detail(scope.viewer, scope.entityId)) ?? undefined : undefined,
    run: (command: PcSheetCommand, permit?: () => PcCommandOutcome | undefined) => {
      const submitted = structuredClone(command);
      return submit(
        ({ viewer, entityId }) => PcSheetApi.command(viewer.campaignId, entityId, submitted),
        submitted.kind === "refreshOrigin" || submitted.kind === "consumeItem" || submitted.kind === "startingGear" || submitted.kind === "artificer"
          || submitted.kind === "cauldron" || (submitted.kind === "cast" && submitted.potionId !== undefined),
        permit,
      );
    },
    saveBuild: (build: PcBuildSave) => {
      const submitted = structuredClone(build);
      return submit(({ viewer, entityId }) => PcSheetApi.saveBuild(viewer.campaignId, entityId, submitted), true);
    },
    refresh: async () => {
      if (!scope) throw new PcSheetUnavailableError();
      await refreshPcSheet(client, scope.viewer, scope.entityId);
      if (!client.getQueryData<PcSheet | null>(PC_SHEET_KEYS.detail(scope.viewer, scope.entityId))) {
        throw new PcSheetUnavailableError();
      }
    },
  };
}
