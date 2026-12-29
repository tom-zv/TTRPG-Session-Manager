import type { PcBuild, PcPlayState, PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";

// The beast casts its specialization's spell once per Long Rest of its Hunter (WoW 35). Build once asked for a
// specialization and granted a counter for its spell. Such a counter and the beast's use are one record, also while the
// character has no Primal Companion.

/** The question Build once asked. Its saved answer stays without an effect. */
export const OLD_SPECIALIZATION_CHOICE = "branch.pet-specialization";
export const mayHoldBeastSpellPool = (build: PcBuild) => build.pools.some(pool => pool.resourceKey?.startsWith("beast-"));

/** The counters Pet Specialization granted, by its link and the server's resource key. One made by hand has neither. */
export const linkedBeastPools = (build: PcBuild, petSpecialization: number | undefined): PcPoolId[] => petSpecialization === undefined ? []
  : build.pools.filter(pool => pool.source.catalogId === petSpecialization && pool.resourceKey?.startsWith("beast-")).map(pool => pool.id);

export const isBeastSpellPool = ({ ranger }: Pick<PcSheet, "ranger">, id: PcPoolId) => !!ranger?.beastSpellPools?.includes(id);

/** A use spent on either side is spent on both. */
export function withOneBeastSpell(play: PcPlayState, pools: readonly PcPoolId[] = []): PcPlayState {
  if (!pools.length || !(play.beastSpellSpent || pools.some(id => play.spent[id]))) return play;
  const open = pools.filter(id => !play.spent[id]);
  if (play.beastSpellSpent && !open.length) return play;
  return { ...play, beastSpellSpent: true, spent: { ...play.spent, ...Object.fromEntries(open.map(id => [id, 1])) } };
}

export function withBeastSpellReady(play: PcPlayState, pools: readonly PcPoolId[] = []): PcPlayState {
  const next = { ...play, spent: { ...play.spent } };
  delete next.beastSpellSpent;
  for (const id of pools) delete next.spent[id];
  return next;
}
