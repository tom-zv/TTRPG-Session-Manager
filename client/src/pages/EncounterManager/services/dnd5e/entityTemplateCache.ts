import type { EntityControllers } from "shared/domain/encounters/coreEntity.js";
import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { DnD5eEntityDetails, DnD5eEntityState, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { isFeaturedNpc, type EntitySettings } from "shared/domain/encounters/dnd5e/settings.js";
import { MY_CHARACTER_KEYS } from "src/pages/Compendium/api/query/myCharacterKeys.js";
import { invalidatePcSheetsForEntity } from "src/pages/Compendium/api/query/usePcSheet.js";
import { isCampaignPartyKey } from "src/api/query/keys.js";
import { PREP_KEYS } from "../../api/dnd5e/encounters/prepApi.js";
import { ENTITY_KEYS } from "../../api/dnd5e/entities/query/keys.js";
import type { ItemViewer } from "src/pages/Compendium/api/query/itemKeys.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { refreshEncounterNumbers } from "../../api/dnd5e/encounters/query/useEncounterNumbers.js";
import { loadEntityTemplates, TemplateLeftOutError } from "./entityTemplateLoader.js";

type TemplateMap = Record<number, DnD5eEntityDetails>;
const templateQueries = [...ENCOUNTER_KEYS.all, "entityTemplates"];

const entityToSummary = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: entity.templateId, name: entity.name, role: entity.role,
  hp: entity.hp, ...(entity.printedDetails?.hp ? { hpByRule: true } : {}), cr: entity.cr, creatureType: entity.creatureType, size: entity.size,
  featuredNpc: isFeaturedNpc(entity),
  source: entity.source, imported: entity.imported, locallyEdited: entity.locallyEdited,
});

const byName = (a: DnD5eEntitySummary, b: DnD5eEntitySummary) => a.name.localeCompare(b.name);

/**
 * Patches the entries these templates already have in the GM's summary lists, keeping each entry's
 * campaign state. A template never enters a list this way: each list holds only what its campaign
 * has, and the live board loads templates the Compendium may not list (see entityScopeModel on the server).
 * Without `summaries` (their read failed) those lists are only marked for reading again.
 *
 * Only lists that hold one of the templates, or are being read, are touched. A read in flight may
 * predate the write, so it is canceled and started again. A patch corrects these entries only, so a
 * list already marked stale stays stale: an inactive one reads when it is next shown.
 */
function reconcileSummaries(queryClient: QueryClient, ids: ReadonlySet<number>, summaries?: ReadonlyMap<number, DnD5eEntitySummary>): void {
  for (const query of queryClient.getQueryCache().findAll({ queryKey: ENTITY_KEYS.summaryLists() })) {
    const lists = (query.state.data as DnD5eEntitySummary[] | undefined)?.some(item => ids.has(item.templateId)) ?? false;
    const reading = query.state.fetchStatus !== "idle";
    if (!lists && !reading) continue;
    const stale = query.state.isInvalidated || !summaries;
    void queryClient.cancelQueries({ queryKey: query.queryKey, exact: true });
    if (lists && summaries) {
      queryClient.setQueryData<DnD5eEntitySummary[]>(query.queryKey, current => current?.map(item => {
        const next = summaries.get(item.templateId);
        return next ? { ...next, ...(item.gm ? { gm: item.gm } : {}) } : item;
      }).sort(byName));
    }
    if (reading || stale) void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
  }
}

function updateSummaries(queryClient: QueryClient, templates: DnD5eEntityDetails[]): void {
  const summaries = new Map(templates.map(template => [template.templateId, entityToSummary(template)]));
  reconcileSummaries(queryClient, new Set(summaries.keys()), summaries);
}

/**
 * A created entity: added to the list of the campaign it was created in; other lists read again,
 * since the entity may be in their campaigns too.
 */
export function addCreatedSummary(queryClient: QueryClient, viewer: ItemViewer, summary: DnD5eEntitySummary): void {
  const origin = ENTITY_KEYS.summaries(viewer);
  void queryClient.cancelQueries({ queryKey: origin, exact: true });
  queryClient.setQueryData<DnD5eEntitySummary[]>(origin, current => current &&
    [...current.filter(item => item.templateId !== summary.templateId), summary].sort(byName));
  void queryClient.invalidateQueries({
    queryKey: ENTITY_KEYS.summaryLists(),
    predicate: query => !sameKey(query.queryKey, origin) || query.state.data === undefined,
  });
}

/**
 * A visibility or campaign-list answer: the entity's entry in the list of the campaign the write was
 * made in (none once that campaign no longer has it). An overlapping write to the same entity reads
 * the list again instead, since an older answer could undo a later one. Other lists read again.
 */
export function reconcileScopeWrite(
  queryClient: QueryClient,
  viewer: ItemViewer,
  id: number,
  summary: DnD5eEntitySummary | null,
  overlapped: boolean
): void {
  // Visibility and campaigns decide who may read the entity's sheet.
  invalidatePcSheetsForEntity(queryClient, id);
  const origin = ENTITY_KEYS.summaries(viewer);
  void queryClient.cancelQueries({ queryKey: ENTITY_KEYS.summaryLists() });
  if (!overlapped) {
    queryClient.setQueryData<DnD5eEntitySummary[]>(origin, current => current &&
      (summary
        ? [...current.filter(item => item.templateId !== id), summary].sort(byName)
        : current.filter(item => item.templateId !== id)));
  }
  void queryClient.invalidateQueries({
    queryKey: ENTITY_KEYS.summaryLists(),
    predicate: query => overlapped || !sameKey(query.queryKey, origin) || query.state.data === undefined,
  });
}

const sameKey = (left: readonly unknown[], right: readonly unknown[]) =>
  left.length === right.length && left.every((part, index) => part === right[index]);

/**
 * A player's characters and the campaign parties are read through their own keys, so a change to a
 * template, its settings or its controllers refreshes them too (an assignment can add or remove a
 * character, and a rename or a role change alters a party).
 */
function invalidateAssignedPcs(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: MY_CHARACTER_KEYS.all });
  void queryClient.invalidateQueries({ predicate: query => isCampaignPartyKey(query.queryKey) });
}

function cachedTemplate(queryClient: QueryClient, id: number): DnD5eEntityDetails | undefined {
  return queryClient.getQueryData<DnD5eEntityDetails>(ENTITY_KEYS.template(id)) ??
    queryClient.getQueriesData<TemplateMap>({ queryKey: templateQueries })
      .map(([, templates]) => templates?.[id]).find(template => template !== undefined);
}

/**
 * These templates when all are cached and none was marked for reading again. A detail without a reader leaves the cache
 * after a while, so a board's map can be all that holds it. Maps off screen are gone (see useEncounterEntityTemplates).
 */
export function cachedEntityTemplates(queryClient: QueryClient, ids: readonly number[]): TemplateMap | undefined {
  if (!ids.length) return undefined;
  const maps = queryClient.getQueryCache().findAll({ queryKey: templateQueries })
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  const templates: TemplateMap = {};
  for (const id of ids) {
    const detail = queryClient.getQueryState<DnD5eEntityDetails>(ENTITY_KEYS.template(id));
    const state = detail?.data ? detail : maps.find(map => (map.state.data as TemplateMap | undefined)?.[id])?.state;
    if (!state || state.isInvalidated) return undefined;
    templates[id] = detail?.data ?? (state.data as TemplateMap)[id]!;
  }
  return templates;
}

export function updateEntitySettingsCache(queryClient: QueryClient, templateId: number, settings: EntitySettings): void {
  const existing = cachedTemplate(queryClient, templateId);
  if (existing) updateTemplateCache(queryClient, { ...existing, settings });
  else {
    void queryClient.invalidateQueries({ queryKey: ENTITY_KEYS.summaryLists() });
    invalidateAssignedPcs(queryClient);
  }
}

export function updateEntityControllersCache(queryClient: QueryClient, templateId: number, assignment: EntityControllers): void {
  const existing = cachedTemplate(queryClient, templateId);
  if (existing) updateTemplateCache(queryClient, { ...existing, ...assignment });
  else {
    invalidatePcSheetsForEntity(queryClient, templateId);
    invalidateAssignedPcs(queryClient);
  }
}

export function updateTemplateCache(queryClient: QueryClient, incoming: DnD5eEntityDetails): void {
  // A template edit or an earlier assignment may answer after a newer assignment.
  const cached = cachedTemplate(queryClient, incoming.templateId);
  const template = cached?.controllerRevision !== undefined && cached.controllerRevision > (incoming.controllerRevision ?? -1)
    ? { ...incoming, controllerUserIds: cached.controllerUserIds, controllerRevision: cached.controllerRevision }
    : incoming;
  invalidatePcSheetsForEntity(queryClient, template.templateId);
  // Cancellation takes effect synchronously, before any response can publish older data.
  void queryClient.cancelQueries({ queryKey: ENTITY_KEYS.template(template.templateId) });
  const maps: QueryFilters = {
    queryKey: templateQueries,
    predicate: query => Array.isArray(query.queryKey[4]) && query.queryKey[4].includes(template.templateId),
  };
  void queryClient.cancelQueries(maps);
  queryClient.setQueryData(ENTITY_KEYS.template(template.templateId), template);
  updateSummaries(queryClient, [template]);
  queryClient.setQueriesData<TemplateMap>(maps, current =>
    current?.[template.templateId] ? { ...current, [template.templateId]: template } : current);
  // Restart canceled maps too, including maps whose first load has not completed.
  void queryClient.invalidateQueries(maps);
  invalidateAssignedPcs(queryClient);
}

export function removeTemplateCache(queryClient: QueryClient, id: number): void {
  invalidatePcSheetsForEntity(queryClient, id);
  void queryClient.cancelQueries({ queryKey: ENTITY_KEYS.summaryLists() });
  queryClient.removeQueries({ queryKey: ENTITY_KEYS.template(id) });
  queryClient.setQueriesData<DnD5eEntitySummary[]>({ queryKey: ENTITY_KEYS.summaryLists() }, current =>
    current?.some(item => item.templateId === id) ? current.filter(item => item.templateId !== id) : current);
  void queryClient.invalidateQueries({ queryKey: ENTITY_KEYS.summaryLists(), predicate: query => query.state.data === undefined });
  invalidateAssignedPcs(queryClient);
}

// Serialize explicit refreshes so a notification during a join refresh is never lost.
const refreshes = new WeakMap<QueryClient, Promise<void>>();
function queueRefresh(queryClient: QueryClient, work: () => Promise<void>): Promise<void> {
  const refresh = (refreshes.get(queryClient) ?? Promise.resolve()).catch(() => {}).then(work);
  refreshes.set(queryClient, refresh);
  return refresh;
}

/** Details first, then the summaries that already list them, then the maps composed from them. */
async function refreshTemplateIds(queryClient: QueryClient, ids: number[]): Promise<void> {
  if (!ids.length) return;
  for (const id of ids) {
    void queryClient.cancelQueries({ queryKey: ENTITY_KEYS.template(id) });
    void queryClient.invalidateQueries({ queryKey: ENTITY_KEYS.template(id), refetchType: "none" });
  }
  let templates: TemplateMap;
  try {
    templates = await loadEntityTemplates(queryClient, ids);
  } catch (error) {
    markForRecovery(queryClient, ids);
    // A player may not read a PC that has just left the board, and a copy can leave while a join reads it. A board
    // that still shows the template reads it itself, and says so when it cannot.
    if (error instanceof TemplateLeftOutError) return;
    throw error;
  }
  updateSummaries(queryClient, Object.values(templates));
  // A template edit or a PC level change moves the Builder's templates and the Budget's levels.
  void queryClient.invalidateQueries({ queryKey: PREP_KEYS.all });
  // The join publishes its state only after this completes. Do not patch/cancel maps here.
  // A map without data composes nothing yet, and may wait long for a newcomer. The next refresh must not wait with it.
  const loading = (query: { state: { data: unknown } }) => query.state.data === undefined;
  void queryClient.invalidateQueries({ queryKey: templateQueries, predicate: loading });
  await queryClient.invalidateQueries({ queryKey: templateQueries, predicate: query => !loading(query) });
}

/**
 * The templates changed but could not be read. Their details, the lists that hold them and the maps
 * composed from them are marked for reading again, in that order, so a map reads the new details.
 * Shown ones read now and recover once the server answers; hidden ones read when next shown. Reads
 * in flight may predate the change and are started again.
 */
function markForRecovery(queryClient: QueryClient, ids: number[]): void {
  for (const id of ids) {
    void queryClient.cancelQueries({ queryKey: ENTITY_KEYS.template(id) });
    void queryClient.invalidateQueries({ queryKey: ENTITY_KEYS.template(id) });
  }
  reconcileSummaries(queryClient, new Set(ids));
  const maps: QueryFilters = {
    queryKey: templateQueries,
    predicate: query => !Array.isArray(query.queryKey[4]) || query.queryKey[4].some(id => ids.includes(id as number)),
  };
  void queryClient.cancelQueries(maps);
  void queryClient.invalidateQueries(maps);
}

export function refreshDnD5eEncounterTemplates(
  queryClient: QueryClient,
  encounterState: DnD5eEncounterState,
  templateId?: number
): Promise<void> {
  // A join, a reread of the board or a new controller can each change which sheets this viewer reads.
  void queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.reactions() });
  void refreshEncounterNumbers(queryClient);
  // The same signals follow a level or an item that moved a sheet's HP.
  void queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.openingHp() });
  return queueRefresh(queryClient, () => refreshTemplateIds(queryClient, templateId !== undefined ? [templateId]
    : [...new Set(encounterState.entityStates.map(entity => entity.templateId))]));
}

/**
 * Every cached template, summary list and encounter map reads again, in that order, for a write
 * whose templates are unknown here: one that released another board's PCs. Older reads in flight
 * are canceled, so none of them can land after the write and count as current. The lists of a
 * campaign the write closed (`closedCampaignId`, an archive) are only marked stale: reading them
 * now would be refused, and an archived campaign's Compendium is not shown.
 */
export function refreshAllEntityTemplates(queryClient: QueryClient, closedCampaignId?: number): Promise<void> {
  const closedScope = `@${closedCampaignId}`;
  const isClosed = ({ queryKey }: { queryKey: readonly unknown[] }) => closedCampaignId !== undefined &&
    queryKey[2] === ENTITY_KEYS.summaryLists()[2] && String(queryKey[ENTITY_KEYS.summaryLists().length]).endsWith(closedScope);
  return queueRefresh(queryClient, async () => {
    for (const queryKey of [[...ENTITY_KEYS.all, "template"], ENTITY_KEYS.summaryLists(), templateQueries]) {
      await queryClient.cancelQueries({ queryKey });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey, predicate: query => !isClosed(query) }),
        queryClient.invalidateQueries({ queryKey, predicate: isClosed, refetchType: "none" }),
      ]);
    }
  });
}

/** Unless its cached template says otherwise, a released copy may be a PC's. */
const mayBePc = (queryClient: QueryClient, entity: DnD5eEntityState) =>
  entity.pcCarryRevision !== undefined || (cachedTemplate(queryClient, entity.templateId)?.role ?? "pc") === "pc";

/** The copies a change released, or "all" when it released PCs this client cannot name. */
type Released = "all" | readonly DnD5eEntityState[];

/**
 * Releasing a PC can save its carried HP. Only rooms still containing the changed template
 * receive a signal, so refresh locally even after the last copy leaves. Start replaces the
 * campaign's selected board, whose PCs are unknown here. A running board releases every PC on End
 * and each copy it loses (a removal; across a resync, also a removal followed by a reset). Damage,
 * reset and other changes release nothing.
 */
function releasedBetween(before: DnD5eEncounterState, after: DnD5eEncounterState): Released {
  if (before.phase === "setup") return after.phase === "setup" ? [] : "all";
  if (before.phase !== "running") return [];
  if (after.phase === "ended") return before.entityStates;
  const kept = new Set(after.entityStates.map(entity => entity.instanceId));
  return before.entityStates.filter(entity => !kept.has(entity.instanceId));
}

function refreshReleased(queryClient: QueryClient, released: Released): Promise<void> | undefined {
  if (released === "all") return refreshAllEntityTemplates(queryClient);
  const ids = [...new Set(released.filter(entity => mayBePc(queryClient, entity)).map(entity => entity.templateId))];
  return ids.length ? queueRefresh(queryClient, () => refreshTemplateIds(queryClient, ids)) : undefined;
}

/**
 * What one event released, judged from the last state this client knew before it: Start releases
 * the replaced board's PCs; on a running board End releases every copy and a removal its copy.
 */
function releasedByEvent(before: DnD5eEncounterState | undefined, event: DnD5eEncounterEvent): Released {
  if (event.type === "startCombat") return "all";
  if (before?.phase !== "running") return [];
  if (event.type === "endCombat") return before.entityStates;
  if (event.type === "removeEntity") return before.entityStates.filter(entity => entity.instanceId === event.values.instanceId);
  return [];
}

const together = (a: Released, b: Released): Released => (a === "all" || b === "all" ? "all" : [...a, ...b]);

/**
 * The cached state moved from `before` to `after`, through an operation or through a snapshot that
 * replaced it (a resync or a reconnect may skip operations): the PCs it released read again. A
 * snapshot also passes the events it overtook, since a later one can hide a release from the diff
 * (a Start then a reset leaves the board in setup, but the replaced board's PCs were released).
 */
export function refreshReleasedPcTemplates(
  queryClient: QueryClient,
  before: DnD5eEncounterState,
  after: DnD5eEncounterState,
  overtaken: readonly DnD5eEncounterEvent[] = []
): Promise<void> | undefined {
  const released = overtaken.reduce((sum, event) => together(sum, releasedByEvent(before, event)), releasedBetween(before, after));
  return refreshReleased(queryClient, released);
}

/**
 * A request the server accepted after its board was left, so its operation never reached this
 * client: the PCs it released, judged from the state it was sent against, read again.
 */
export function refreshPcsReleasedByRequest(
  queryClient: QueryClient,
  before: DnD5eEncounterState | undefined,
  event: DnD5eEncounterEvent
): Promise<void> | undefined {
  return refreshReleased(queryClient, releasedByEvent(before, event));
}
