import { useContext } from "react";
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { CompendiumCampaigns, CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type {
  Spell, SpellUsageScope, SpellDuplicateInput, SpellSummary, SpellWriteResult, SpellInput, SpellVisibilityInput,
} from "shared/domain/dnd5e/spell.js";
import { ReferenceVisit, type ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { SpellApi } from "../spellApi.js";
import { reachesOtherCampaigns } from "./itemCache.js";
import { canReadItems, type ItemViewer } from "./itemKeys.js";
import { SPELL_KEYS } from "./keys.js";
import { PC_CATALOG_KEYS, PC_SHEET_KEYS } from "./pcSheetKeys.js";
import { overlappingWrites } from "src/api/query/overlappingWrites.js";
import { refreshAfterRename, refreshUsage } from "./referenceRefresh.js";
import { refreshSources } from "./useLibrary.js";
import { reconcileSpellWrite, type SpellMutationScope } from "./spellCache.js";

// Like the rest of the Compendium, spell reads never refresh on a timer or on focus; mutations
// update the cache from the server's answers (see spellCache.ts). Every read is in the signed-in
// viewer's selected campaign (useItemViewer). Compendium visits give players a fresh index and
// details. Without a campaign, players' spell mentions stay plain text.

const SPELL_STALE_TIME = Infinity;

const readable = (viewer: ItemViewer | null): viewer is ItemViewer => viewer !== null && canReadItems(viewer);

/** One spell's page; null data: the spell is not available to this viewer in the campaign. */
const spellDetailQuery = (viewer: ItemViewer, id: number, visit: ReferenceVisitKey) => queryOptions({
  queryKey: SPELL_KEYS.detail(viewer, id, visit),
  queryFn: ({ signal }) => SpellApi.getSpell(id, viewer.campaignId, signal),
  staleTime: SPELL_STALE_TIME,
});

/** The index for the viewer's campaign. Without a readable viewer the read is disabled. */
export function useSpellIndex(options: { enabled?: boolean } = {}) {
  const viewer = useItemViewer();
  const visit = useContext(ReferenceVisit);
  return useQuery({
    queryKey: readable(viewer) ? SPELL_KEYS.index(viewer, visit) : SPELL_KEYS.none(),
    queryFn: ({ signal }) => SpellApi.getIndex(viewer?.campaignId ?? null, signal),
    staleTime: SPELL_STALE_TIME,
    enabled: readable(viewer) && (options.enabled ?? true),
  });
}

/** null data: the spell is not available to this viewer. */
export function useSpell(id: number | null) {
  const viewer = useItemViewer();
  const visit = useContext(ReferenceVisit);
  return useQuery({
    queryKey: readable(viewer) ? SPELL_KEYS.detail(viewer, id ?? 0, visit) : SPELL_KEYS.none(),
    queryFn: ({ signal }) => SpellApi.getSpell(id ?? 0, viewer?.campaignId ?? null, signal),
    staleTime: SPELL_STALE_TIME,
    enabled: id !== null && readable(viewer),
  });
}

/** Prefetches a spell's page for the current viewer, as a preview's hover does. */
export function usePrefetchSpell() {
  const viewer = useItemViewer();
  const visit = useContext(ReferenceVisit);
  const queryClient = useQueryClient();
  return (id: number) => {
    if (readable(viewer)) void queryClient.prefetchQuery(spellDetailQuery(viewer, id, visit));
  };
}

/** GM only: the records that use the spell. Read again each time its page opens, since writes elsewhere change it. */
export function useSpellUsage(id: number | null, options: { enabled?: boolean; scope?: SpellUsageScope } = {}) {
  const viewer = useItemViewer();
  const scope = options.scope ?? "campaign";
  return useQuery({
    queryKey: viewer ? SPELL_KEYS.usage(viewer, id ?? 0, scope) : SPELL_KEYS.none(),
    queryFn: ({ signal }) => SpellApi.getUsage(id ?? 0, viewer?.campaignId ?? null, scope, signal),
    staleTime: 0,
    enabled: id !== null && viewer?.isGm === true && (options.enabled ?? true),
  });
}

// The submission owns its request scope: a mounted observer can receive new options while a write
// is pending, after a campaign switch.

export function useCreateSpell() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ input, placement, scope, derivedFromId }: {
      input: SpellInput; placement: CompendiumPlacement; scope: SpellMutationScope;
      /** The spell a "Duplicate as homebrew" draft was copied from; see SpellApi.createSpell. */
      derivedFromId?: number;
    }) => SpellApi.createSpell(input, placement, scope.viewer.campaignId, derivedFromId),
    onSuccess: (spell, { placement, scope }) => {
      void refreshSources(queryClient);
      refreshUsage(queryClient);
      return reconcileSpellWrite(queryClient, scope, {
        id: spell.id, spell, shared: reachesOtherCampaigns(placement.campaignIds),
      });
    },
  });
}

type SpellWrite = { id: number; scope: SpellMutationScope };
const markSpellWrite = overlappingWrites();

const spellOf = (answer: Spell | SpellWriteResult | null | void): Spell | null =>
  answer && "spell" in answer ? answer.spell : answer ?? null;

/** A write to a stored spell. Overlapping writes to one spell stay marked until all settle (see reconcileSpellWrite). */
function useExistingSpellWrite<Variables extends SpellWrite, Answer extends Spell | SpellWriteResult | null | void>(
  mutationFn: (variables: Variables) => Promise<Answer>,
  affectsOtherCampaigns: (answer: Answer, variables: Variables) => boolean,
  afterWrite?: (answer: Answer, queryClient: QueryClient) => Promise<void> | void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onMutate: ({ id }) => markSpellWrite(queryClient, id),
    onSuccess: async (answer, variables, write) => {
      await reconcileSpellWrite(queryClient, variables.scope, {
        id: variables.id, spell: spellOf(answer), shared: affectsOtherCampaigns(answer, variables),
      }, write.hasOverlap);
      refreshUsage(queryClient);
      await afterWrite?.(answer, queryClient);
    },
    onSettled: (_answer, _error, _variables, write) => write?.finish(),
  });
}

export function useUpdateSpell() {
  return useExistingSpellWrite(
    ({ id, input, scope }: SpellWrite & { input: SpellInput }) => SpellApi.updateSpell(id, input, scope.viewer.campaignId),
    ({ spell }) => reachesOtherCampaigns(spell.gm?.campaignIds),
    // A rename or source change rewrote references in other records, and nothing refetches by itself.
    ({ renamed }, queryClient) => {
      void refreshSources(queryClient);
      return refreshAfterRename(queryClient, renamed);
    },
  );
}

export function useSetSpellVisibility() {
  return useExistingSpellWrite(
    ({ id, change, scope }: SpellWrite & { change: SpellVisibilityInput }) =>
      SpellApi.setVisibility(id, change, scope.viewer.campaignId),
    (_spell, { change }) => change.scope === "library",
  );
}

/**
 * Every campaign or only the listed ones. The answer is stored in the request's campaign, or the
 * spell is forgotten there when that campaign no longer has it; other campaigns read again.
 */
export function useSetSpellCampaigns() {
  return useExistingSpellWrite(
    ({ id, campaignIds, scope }: SpellWrite & { campaignIds: CompendiumCampaigns }) =>
      SpellApi.setCampaigns(id, campaignIds, scope.viewer.campaignId),
    () => true,
  );
}

export function useDeleteSpell() {
  return useExistingSpellWrite(
    ({ id, scope }: SpellWrite & { shared: boolean }) => SpellApi.deleteSpell(id, scope.viewer.campaignId),
    (_answer, { shared }) => shared,
    (_answer, queryClient) => refreshSources(queryClient),
  );
}

/** Restores the official version; the answer replaces the spell in this campaign's cache. */
export function useResetSpell() {
  return useExistingSpellWrite(
    ({ id, scope }: SpellWrite) => SpellApi.resetSpell(id, scope.viewer.campaignId),
    ({ spell }) => reachesOtherCampaigns(spell.gm?.campaignIds),
    // The official name or source may differ from the edited one: references elsewhere were rewritten.
    ({ renamed }, queryClient) => {
      void refreshSources(queryClient);
      return refreshAfterRename(queryClient, renamed);
    },
  );
}

/** A homebrew copy: stored like a created spell, in the campaign it was made in. */
export function useDuplicateSpell() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input, scope }: { id: number; input: SpellDuplicateInput; scope: SpellMutationScope }) =>
      SpellApi.duplicateSpell(id, input, scope.viewer.campaignId),
    onSuccess: (spell, { scope }) => {
      void refreshSources(queryClient);
      refreshUsage(queryClient);
      return reconcileSpellWrite(queryClient, scope, {
        id: spell.id, spell, shared: reachesOtherCampaigns(spell.gm?.campaignIds),
      });
    },
  });
}

/** Puts the spell on one more class's list (see `SpellApi.changeLists`). */
export function useAddSpellToList() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, optionId, scope }: SpellWrite & { optionId: number }) => SpellApi.changeLists(id, { add: [optionId] }, scope.viewer.campaignId),
    onSettled: (_lists, error) => settleListChange(queryClient, error),
  });
}

/** A class's or subclass's spell list, read for the GM. */
const spellListKey = (viewer: ItemViewer, optionId: number) => [...SPELL_KEYS.viewer(viewer), "list", optionId] as const;

/**
 * Spell reads carry their class names, class reads their lists, sheets the classes' spells, and
 * "Used by" the lists a spell is on. A first read already under way is cancelled, since invalidating
 * alone would keep its answer from before the change.
 */
async function refreshListReads(queryClient: QueryClient): Promise<void> {
  refreshUsage(queryClient);
  const families = [SPELL_KEYS.all, PC_CATALOG_KEYS.all, PC_SHEET_KEYS.all];
  await Promise.all(families.map(queryKey => queryClient.cancelQueries({ queryKey })));
  await Promise.all(families.map(queryKey => queryClient.invalidateQueries({ queryKey })));
}

/** A refused change can mean the lists moved elsewhere, and a lost answer may have been saved. Its error does not wait for the reads. */
function settleListChange(queryClient: QueryClient, error: Error | null): Promise<unknown> | undefined {
  const refreshed = refreshListReads(queryClient);
  return error ? undefined : refreshed;
}

/** GM only: the spells on a class's or subclass's list. */
export function useSpellList(optionId: number | null) {
  const viewer = useItemViewer();
  return useQuery({
    queryKey: viewer && optionId !== null ? spellListKey(viewer, optionId) : SPELL_KEYS.none(),
    queryFn: ({ signal }) => SpellApi.getListSpells(optionId ?? 0, viewer?.campaignId ?? null, signal),
    staleTime: SPELL_STALE_TIME,
    enabled: optionId !== null && viewer?.isGm === true,
  });
}

/**
 * Adds a spell to a class's or subclass's list, or takes it off. The list shows the answer at once;
 * the reads that show lists are refreshed, also after a failure.
 */
export function useChangeSpellList() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ spell, optionId, change, scope }: { spell: SpellSummary; optionId: number; change: "add" | "remove"; scope: SpellMutationScope }) =>
      SpellApi.changeLists(spell.id, change === "add" ? { add: [optionId] } : { remove: [optionId] }, scope.viewer.campaignId),
    onSuccess: ({ optionIds }, { spell, optionId, scope }) => {
      const listed = optionIds.includes(optionId);
      queryClient.setQueryData<SpellSummary[]>(spellListKey(scope.viewer, optionId), spells => spells && (listed
        ? spells.some(entry => entry.id === spell.id) ? spells : [...spells, spell]
        : spells.filter(entry => entry.id !== spell.id)));
    },
    onSettled: (_lists, error) => settleListChange(queryClient, error),
  });
}
