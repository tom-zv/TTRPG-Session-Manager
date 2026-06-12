import { useContext } from "react";
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { CompendiumCampaigns, CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { Spell, SpellCasterScope, SpellInput, SpellVisibilityInput } from "shared/domain/dnd5e/spell.js";
import { ReferenceVisit, type ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { SpellApi } from "../spellApi.js";
import { reachesOtherCampaigns } from "./itemCache.js";
import { canReadItems, type ItemViewer } from "./itemKeys.js";
import { SPELL_KEYS } from "./keys.js";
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

export function useSpellCasters(id: number | null, options: { enabled?: boolean; scope?: SpellCasterScope } = {}) {
  const viewer = useItemViewer();
  const scope = options.scope ?? "campaign";
  return useQuery({
    queryKey: viewer ? SPELL_KEYS.casters(viewer, id ?? 0, scope) : SPELL_KEYS.none(),
    queryFn: ({ signal }) => SpellApi.getCasters(id ?? 0, viewer?.campaignId ?? null, scope, signal),
    staleTime: SPELL_STALE_TIME,
    enabled: id !== null && viewer?.isGm === true && (options.enabled ?? true),
  });
}

// The submission owns its request scope: a mounted observer can receive new options while a write
// is pending, after a campaign switch.

export function useCreateSpell() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ input, placement, scope }: { input: SpellInput; placement: CompendiumPlacement; scope: SpellMutationScope }) =>
      SpellApi.createSpell(input, placement, scope.viewer.campaignId),
    onSuccess: (spell, { placement, scope }) => reconcileSpellWrite(queryClient, scope, {
      id: spell.id, spell, shared: reachesOtherCampaigns(placement.campaignIds),
    }),
  });
}

type SpellWrite = { id: number; scope: SpellMutationScope };
type PendingWrites = { count: number; overlapped: boolean };
const pendingSpellWrites = new WeakMap<QueryClient, Map<number, PendingWrites>>();

/** A write to a stored spell. Overlapping writes to one spell stay marked until all settle (see reconcileSpellWrite). */
function useExistingSpellWrite<Variables extends SpellWrite, Answer extends Spell | null | void>(
  mutationFn: (variables: Variables) => Promise<Answer>,
  affectsOtherCampaigns: (answer: Answer, variables: Variables) => boolean,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onMutate: ({ id }) => {
      const writes = pendingSpellWrites.get(queryClient) ?? new Map<number, PendingWrites>();
      pendingSpellWrites.set(queryClient, writes);
      const pending = writes.get(id) ?? { count: 0, overlapped: false };
      pending.count += 1;
      if (pending.count > 1) pending.overlapped = true;
      writes.set(id, pending);
      return {
        hasOverlap: () => pending.overlapped,
        finish: () => {
          pending.count -= 1;
          if (pending.count === 0) writes.delete(id);
        },
      };
    },
    onSuccess: (answer, variables, write) => reconcileSpellWrite(queryClient, variables.scope, {
      id: variables.id, spell: answer ?? null, shared: affectsOtherCampaigns(answer, variables),
    }, write.hasOverlap),
    onSettled: (_answer, _error, _variables, write) => write?.finish(),
  });
}

export function useUpdateSpell() {
  return useExistingSpellWrite(
    ({ id, input, scope }: SpellWrite & { input: SpellInput }) => SpellApi.updateSpell(id, input, scope.viewer.campaignId),
    spell => reachesOtherCampaigns(spell.gm?.campaignIds),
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
  );
}
