import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { Spell, SpellSummary } from "shared/domain/dnd5e/spell.js";
import { refreshRelatedReads, type ItemMutationScope } from "./itemCache.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";
import { SPELL_KEYS } from "./keys.js";

/** The submitting viewer and campaign, and whether they are still the ones shown; see ItemMutationScope. */
export type SpellMutationScope = ItemMutationScope;

const toSummary = (spell: Spell): SpellSummary => ({
  id: spell.id,
  name: spell.name,
  source: spell.source,
  origin: spell.origin,
  ...(spell.formerly ? { formerly: spell.formerly } : {}),
  level: spell.level,
  school: spell.school,
  ritual: spell.ritual,
  concentration: spell.concentration,
  castingTime: spell.castingTime,
  castingUnit: spell.castingUnit,
  components: spell.components,
  classes: spell.classes,
  damageTypes: spell.damageTypes,
  saves: spell.saves,
  aliases: spell.aliases,
  ...(spell.gm
    ? { gm: { hidden: spell.gm.hidden, ...(spell.gm.campaignIds !== undefined ? { campaignIds: spell.gm.campaignIds } : {}) } }
    : {}),
});

const bySpellOrder = (a: SpellSummary, b: SpellSummary) => a.level - b.level || a.name.localeCompare(b.name);

/**
 * Stores the server's answer in the originating campaign's index and detail, or forgets the spell
 * there when the answer is null (deleted, or that campaign no longer has it). Overlapping writes to
 * one spell re-read instead, since an older answer could restore a spell a later write removed.
 * Writes to a spell other campaigns have also refresh their reads.
 */
export async function reconcileSpellWrite(
  queryClient: QueryClient,
  scope: SpellMutationScope,
  result: { id: number; spell: Spell | null; shared: boolean },
  hasOverlap?: () => boolean,
): Promise<void> {
  const { viewer, isCurrent, isCampaignCurrent } = scope;
  const { id, spell, shared } = result;
  const detail = SPELL_KEYS.detail(viewer, id);
  const index = SPELL_KEYS.index(viewer);
  // The class editor reads summaries, while a sheet picker reads IDs. Each list needs its
  // own server answer, even for a copy (which can inherit membership) or an overlapping write.
  const lists = ["list", "pc-sheet-list"].map(kind => ({ queryKey: [...SPELL_KEYS.viewer(viewer), kind] }));
  const reads: QueryFilters[] = [{ queryKey: detail }, { queryKey: index }, ...lists];
  await Promise.all(reads.map(filter => queryClient.cancelQueries(filter)));
  if (!isCurrent() || isCampaignCurrent?.() === false) {
    for (const filter of reads) void queryClient.invalidateQueries(filter);
    return refreshRelatedReads(queryClient, viewer, shared, "spell");
  }
  for (const filter of lists) void queryClient.invalidateQueries(filter);
  if (hasOverlap?.()) {
    void queryClient.resetQueries({ queryKey: detail, exact: true });
    void queryClient.invalidateQueries({ queryKey: index, exact: true });
  } else {
    if (spell) queryClient.setQueryData<Spell | null>(detail, spell);
    else queryClient.removeQueries({ queryKey: detail, exact: true });
    queryClient.setQueryData<SpellSummary[]>(index, old => {
      if (!old) return undefined;
      const rest = old.filter(existing => existing.id !== id);
      return spell ? [...rest, toSummary(spell)].sort(bySpellOrder) : rest;
    });
    // An absent index stays absent rather than being seeded with one spell.
    if (!queryClient.getQueryData(index)) void queryClient.invalidateQueries({ queryKey: index, exact: true });
  }
  await refreshRelatedReads(queryClient, viewer, shared, "spell");
}

/**
 * Drops every other viewer's and every other campaign's spell entries, after an account, role or
 * campaign change: a return to a campaign reads its visibility again.
 */
export function forgetOtherSpellScopes(queryClient: QueryClient, viewer: ItemViewer): void {
  const segment = ITEM_KEYS.scopeSegment(viewer);
  queryClient.removeQueries({
    queryKey: SPELL_KEYS.all,
    predicate: ({ queryKey }) => {
      const at = queryKey[SPELL_KEYS.all.length];
      if (at === "casters") return queryKey[SPELL_KEYS.all.length + 1] !== segment;
      return at !== segment && at !== "none";
    },
  });
}
