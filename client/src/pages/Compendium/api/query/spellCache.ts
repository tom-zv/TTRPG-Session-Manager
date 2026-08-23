import type { QueryClient } from "@tanstack/react-query";
import type { Spell, SpellSummary } from "shared/domain/dnd5e/spell.js";
import { pcSheetsReachedBy, type ItemMutationScope } from "./itemCache.js";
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
 * Other campaigns' reads of this account that a write may change: every other scope when the spell
 * reaches other campaigns, and the originating scope when it is no longer selected. PC sheets link
 * their spell choices to catalog spells, so the sheets the spell reaches read again too.
 */
async function refreshOtherScopes(queryClient: QueryClient, scope: SpellMutationScope, shared: boolean) {
  const { viewer, isCurrent, isCampaignCurrent } = scope;
  const segmentIndex = SPELL_KEYS.all.length;
  const account = `${ITEM_KEYS.viewerSegment(viewer)}@`;
  const source = ITEM_KEYS.scopeSegment(viewer);
  const filter = {
    queryKey: SPELL_KEYS.all,
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      const segment = queryKey[segmentIndex];
      return segment === source ? isCampaignCurrent?.() === false
        : shared && typeof segment === "string" && segment.startsWith(account);
    },
  };
  const sheets = pcSheetsReachedBy(viewer, shared);
  await Promise.all([queryClient.cancelQueries(filter), queryClient.cancelQueries(sheets)]);
  if (!isCurrent()) return;
  void queryClient.invalidateQueries(filter);
  void queryClient.invalidateQueries(sheets);
}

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
  if (!isCurrent()) return;
  await queryClient.cancelQueries({ queryKey: SPELL_KEYS.viewer(viewer) });
  if (!isCurrent()) return;
  // Name, aliases and availability affect caster lists in other campaigns too.
  void queryClient.invalidateQueries({
    queryKey: SPELL_KEYS.casterLists(),
    predicate: query => query.queryKey.at(-2) === id,
  });
  if (isCampaignCurrent?.() === false) return refreshOtherScopes(queryClient, scope, shared);

  const detail = SPELL_KEYS.detail(viewer, id);
  const index = SPELL_KEYS.index(viewer);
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
  await refreshOtherScopes(queryClient, scope, shared);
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
