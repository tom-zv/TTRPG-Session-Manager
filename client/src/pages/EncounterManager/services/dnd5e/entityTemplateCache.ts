import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { DnD5eEntityDetails, DnD5eEntityState, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { isFeaturedNpc, type EntitySettings } from "shared/domain/encounters/dnd5e/settings.js";
import { MY_CHARACTER_KEYS } from "src/pages/Compendium/api/query/myCharacterKeys.js";
import { invalidatePcSheetsForEntity } from "src/pages/Compendium/api/query/usePcSheet.js";
import { isCampaignPartyKey } from "src/api/query/keys.js";
import { ENTITY_KEYS } from "../../api/dnd5e/entities/query/keys.js";
import type { ItemViewer } from "src/pages/Compendium/api/query/itemKeys.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { loadEntityTemplates } from "./entityTemplateLoader.js";

type TemplateMap = Record<number, DnD5eEntityDetails>;
const templateQueries = [...ENCOUNTER_KEYS.all, "entityTemplates"];

export const entityToSummary = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: entity.templateId, name: entity.name, role: entity.role,
  hp: entity.hp, cr: entity.cr, creatureType: entity.creatureType, size: entity.size,
  featuredNpc: isFeaturedNpc(entity),
  source: entity.source, page: entity.page, imported: entity.imported, locallyEdited: entity.locallyEdited,
});

const byName = (a: DnD5eEntitySummary, b: DnD5eEntitySummary) => a.name.localeCompare(b.name);

/**
 * Patches the entries these templates already have in the GM's summary lists, keeping each entry's
 * campaign state. A template never enters a list this way: each list holds only what its campaign
 * has, and the live board loads templates the Compendium may not list (see entityScopeModel on the server).
 */
function updateSummaries(queryClient: QueryClient, templates: DnD5eEntityDetails[]): void {
  const summaries = new Map(templates.map(template => [template.templateId, entityToSummary(template)]));
  void queryClient.cancelQueries({ queryKey: ENTITY_KEYS.summaryLists() });
  queryClient.setQueriesData<DnD5eEntitySummary[]>({ queryKey: ENTITY_KEYS.summaryLists() }, current => {
    if (!current?.some(item => summaries.has(item.templateId))) return current;
    return current.map(item => {
      const next = summaries.get(item.templateId);
      return next ? { ...next, ...(item.gm ? { gm: item.gm } : {}) } : item;
    }).sort(byName);
  });
  // Restart lists whose read the cancel interrupted.
  void queryClient.invalidateQueries({ queryKey: ENTITY_KEYS.summaryLists(), predicate: query => query.state.data === undefined });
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

export function updateEntitySettingsCache(queryClient: QueryClient, templateId: number, settings: EntitySettings): void {
  const existing = cachedTemplate(queryClient, templateId);
  if (existing) updateTemplateCache(queryClient, { ...existing, settings });
  else {
    void queryClient.invalidateQueries({ queryKey: ENTITY_KEYS.summaryLists() });
    invalidateAssignedPcs(queryClient);
  }
}

export function updateEntityControllersCache(queryClient: QueryClient, templateId: number, controllerUserIds: number[]): void {
  const existing = cachedTemplate(queryClient, templateId);
  if (existing) updateTemplateCache(queryClient, { ...existing, controllerUserIds });
  else {
    invalidatePcSheetsForEntity(queryClient, templateId);
    invalidateAssignedPcs(queryClient);
  }
}

export function updateTemplateCache(queryClient: QueryClient, template: DnD5eEntityDetails): void {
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
  const templates = await loadEntityTemplates(queryClient, ids);
  updateSummaries(queryClient, Object.values(templates));
  // The join publishes its state only after this completes. Do not patch/cancel maps here.
  await queryClient.invalidateQueries({ queryKey: templateQueries });
}

export function refreshDnD5eEncounterTemplates(
  queryClient: QueryClient,
  encounterState: DnD5eEncounterState,
  templateId?: number
): Promise<void> {
  return queueRefresh(queryClient, () => refreshTemplateIds(queryClient, templateId !== undefined ? [templateId]
    : [...new Set(encounterState.entityStates.map(entity => entity.templateId))]));
}

/**
 * Every cached template, summary list and encounter map reads again, in that order, for a write
 * whose templates are unknown here: one that released another board's PCs. Older reads in flight
 * are canceled, so none of them can land after the write and count as current.
 */
export function refreshAllEntityTemplates(queryClient: QueryClient): Promise<void> {
  return queueRefresh(queryClient, async () => {
    for (const queryKey of [[...ENTITY_KEYS.all, "template"], ENTITY_KEYS.summaryLists(), templateQueries]) {
      await queryClient.cancelQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey });
    }
  });
}

/** Unless its cached template says otherwise, a removed copy may be a PC's. */
const mayBePc = (queryClient: QueryClient, entity: DnD5eEntityState) =>
  entity.pcCarryRevision !== undefined || (cachedTemplate(queryClient, entity.templateId)?.role ?? "pc") === "pc";

/**
 * Releasing a PC from a board writes the HP it carried to the character, and no template signal
 * follows (see "Entities, party and carried HP" in the live-sync note). An accepted operation
 * releases on End (every PC on the board), on removal of a running PC copy (which the new state no
 * longer holds) and on Start, which replaces the campaign's selected board, whose PCs are unknown
 * here. Those templates read again. Other operations, damage included, release nothing.
 */
export function refreshReleasedPcTemplates(
  queryClient: QueryClient,
  before: DnD5eEncounterState,
  after: DnD5eEncounterState,
  events: readonly DnD5eEncounterEvent[]
): Promise<void> | undefined {
  if (before.phase === "setup" && after.phase === "running") return refreshAllEntityTemplates(queryClient);
  if (before.phase !== "running") return undefined;
  const released = after.phase === "ended"
    ? before.entityStates
    : events.flatMap(event => event.type === "removeEntity"
      ? before.entityStates.filter(entity => entity.instanceId === event.values.instanceId)
      : []);
  const ids = [...new Set(released.filter(entity => mayBePc(queryClient, entity)).map(entity => entity.templateId))];
  return ids.length ? queueRefresh(queryClient, () => refreshTemplateIds(queryClient, ids)) : undefined;
}
