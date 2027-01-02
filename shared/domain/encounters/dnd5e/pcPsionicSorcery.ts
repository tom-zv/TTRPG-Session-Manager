import { PC_EFFECT_MARK, type PcBuild, type PcPoolId, type PcSpell, type PcSpellView } from "shared/DTO/pcSheets/types.js";
import { PC_SPELL_MARK, pcSpellKey, pcSpellMarks, pcSpellResourcePool } from "./pcSpellGrants.js";

export const PSIONIC_SORCERY_MARK = PC_EFFECT_MARK + "psionicSorcery=1";

/**
 * Resolves the Sorcery Points pool on each active levelled spell granted by the subclass of a level 6+ Sorcerer
 * (or borrowing Evoker) holding Psionic Sorcery (via its effect mark, or a pre-Update TCE catalog Psionic Sorcery
 * feature). Runs on the saved build on server reads as well so hidden class/subclass links still pay with points.
 */
export function psionicSpellOwners(build: PcBuild, spells: PcSpellView[]): void {
  const psionic = new Map<string, PcPoolId>();
  for (const entry of build.classes) {
    if (entry.level < 6 || !entry.subclass) continue;
    const holds = build.features.some(feature => feature.classId === entry.id
      && (feature.source.applied?.includes(PSIONIC_SORCERY_MARK)
        || (feature.source.catalogId !== undefined && feature.source.name === "Psionic Sorcery" && feature.source.book === "TCE")));
    if (!holds) continue;
    const pool = pcSpellResourcePool(build, { kind: "resource", resourceKey: "sorcery-points", amount: 1, classId: entry.id });
    if (!pool) continue;
    const choices = entry.subclass.choices ?? [];
    const classSpells = new Map(build.spellSources.filter(source => source.classId === entry.id && !source.featureId)
      .flatMap(source => source.spells.map(spell => [spell.id, spell] as const)));
    for (const mark of pcSpellMarks(entry.subclass)) {
      if (!mark.mark.startsWith(PC_SPELL_MARK) || mark.line === "book" || mark.level > entry.level) continue;
      const held = classSpells.get(mark.id);
      if (!held || held.level < 1) continue;
      if (mark.choice && !choices.some(answer => pcSpellKey(answer.key) === mark.choice
        && answer.selections.some(pick => pick.spellId === held.spellId))) continue;
      psionic.set(mark.id, pool.id);
    }
  }
  if (psionic.size === 0) return;
  for (const spell of spells) {
    const poolId = psionic.get(spell.id);
    if (poolId && spell.level >= 1 && !spell.binding) spell.psionicPoolId = poolId;
  }
}

/** Whether `spell` is still held on `spells` and payable with Sorcery Points via Psionic Sorcery. */
export function pcPsionicKeptSpell(spells: readonly PcSpellView[], spell: Pick<PcSpell, "name" | "spellId">): boolean {
  const name = spell.name.trim().toLowerCase();
  return spells.some(entry => entry.psionicPoolId !== undefined
    && (spell.spellId !== undefined ? entry.spellId === spell.spellId : entry.name.trim().toLowerCase() === name));
}

/** Psionic Sorcery (TCE p. 66): cast any levelled Psionic Spells spell by spending Sorcery Points equal to its level. */
export function psionicSorceryCast(build: PcBuild, spell: PcSpellView): { poolId: PcPoolId; amount: number } | undefined {
  if (!spell.psionicPoolId || spell.level < 1 || spell.binding || !spell.eligible || !spell.prepared) return;
  if (!build.pools.some(pool => pool.id === spell.psionicPoolId)) return;
  return { poolId: spell.psionicPoolId, amount: spell.level };
}
