import type { PcAbility, PcAcquireEntity, PcBuild, PcFieldIssue, PcPoolDefinition, PcRank, PcSkill, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcAcceptedTraits, pcHasDefense, pcTraitLabel } from "shared/domain/encounters/dnd5e/pcAcquire/traits.js";
import { PC_REPLACED_FIELD } from "shared/domain/encounters/dnd5e/pcAcquire/lineage.js";
import { pcSpellMarks } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { pcHeldIdentity, type PcTrainingList } from "shared/domain/encounters/dnd5e/pcTraining.js";

type State = { build: PcBuild; entity: PcAcquireEntity };

const ABILITY_NAMES: Record<PcAbility, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};
const skillName = (skill: string) => skill.replace(/\b(?!of\b)\w/g, letter => letter.toUpperCase());

/** The training a rank change took, by name: proficiency, or only the expertise. */
function lostRank(name: string, was: PcRank | undefined, now: PcRank | undefined): string[] {
  if (was === "expertise" && now !== "expertise") return [now === "proficient" ? `${name} expertise` : `${name} proficiency and expertise`];
  return was === "proficient" && now !== "proficient" && now !== "expertise" ? [`${name} proficiency`] : [];
}

/**
 * What a held lineage took from the species in an Update, for `refreshIssues`: the state before the replacement compared
 * with the one saved, so a value another owner or the player keeps is not named. `spellIds` are the species' copies that went.
 */
export function pcLineageLosses(before: State, after: State): { issues: PcFieldIssue[]; spellIds: Set<PcSpellId> } {
  const kept = new Set(after.build.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
  const marked = new Set(pcSpellMarks(before.build.species).map(mark => mark.id));
  const spells = before.build.spellSources.flatMap(source => source.spells).filter(spell => marked.has(spell.id) && !kept.has(spell.id));
  // The counter of a spell's free casts goes with the spell, which is named already.
  const casts = new Set(before.build.spellSources.flatMap(source => source.spells.flatMap(spell => spell.freeUsePoolId ?? [])));
  const pools = before.build.pools.filter(pool => !casts.has(pool.id) && !after.build.pools.some(entry => entry.id === pool.id));
  const named = [...spells.map(spell => spell.name), ...pools.map(pool => pool.label), ...pcLostTrainingAndTraits(before, after)];
  return { issues: named.map(message => ({ field: PC_REPLACED_FIELD, message })), spellIds: new Set(spells.map(spell => spell.id)) };
}

/** Only training, defenses and points that actually left the sheet. */
export function pcLostTrainingAndTraits(before: State, after: State): string[] {
  const skills = (Object.keys(before.build.skills) as PcSkill[]).flatMap(skill =>
    lostRank(skillName(skill), before.build.skills[skill]?.rank, after.build.skills[skill]?.rank));
  const abilities = Object.keys(ABILITY_NAMES) as PcAbility[];
  const saves = abilities.flatMap(ability =>
    lostRank(`${ABILITY_NAMES[ability]} save`, before.build.saves[ability]?.rank, after.build.saves[ability]?.rank));
  const training = (Object.keys(before.build.training) as PcTrainingList[]).flatMap(list => {
    const held = new Set(after.build.training[list].map(name => pcHeldIdentity(list, name)));
    return before.build.training[list].filter(name => !held.has(pcHeldIdentity(list, name)))
      .map(name => `${name} ${list === "languages" ? "language" : "proficiency"}`);
  });
  const defenses = pcAcceptedTraits(before.build).flatMap(trait =>
    trait.kind === "defense" && pcHasDefense(before.entity, trait) && !pcHasDefense(after.entity, trait) ? [pcTraitLabel(trait)] : []);
  const points = abilities.flatMap(ability => {
    const lost = before.entity.abilityScores[ability] - after.entity.abilityScores[ability];
    return lost > 0 ? [`${ABILITY_NAMES[ability]} −${lost}`] : [];
  });
  return [...skills, ...saves, ...training, ...new Set(defenses), ...points];
}

/** A counter by its label. A spell's free casts are labelled with the option that gives them, so the spell is named first. */
export function pcCounterName({ spellSources }: Pick<PcBuild, "spellSources">, { id, label }: Pick<PcPoolDefinition, "id" | "label">): string {
  const spells = spellSources.flatMap(source => source.spells.filter(spell => spell.freeUsePoolId === id).map(spell => spell.name));
  return spells.length === 1 && spells[0] !== label ? `${spells[0]} (${label})` : label;
}

/**
 * The counters of `before` that are gone in `after`, but not one that went with the spell it cast free, or came back as a
 * new counter of its label. `free`: it held free casts of a spell the character keeps.
 */
export function pcLostCounters(before: PcBuild, after: PcBuild): { name: string; free: boolean }[] {
  const kept = new Set(after.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
  const had = new Set(before.pools.map(pool => pool.id));
  const again = new Set(after.pools.filter(pool => !had.has(pool.id)).map(pool => pool.label));
  return before.pools.filter(pool => !again.has(pool.label) && !after.pools.some(entry => entry.id === pool.id)).flatMap(pool => {
    const cast = before.spellSources.flatMap(source => source.spells).filter(spell => spell.freeUsePoolId === pool.id);
    if (cast.length > 0 && !cast.some(spell => kept.has(spell.id))) return [];
    return [{ name: `${pcCounterName(before, pool)} counter`, free: cast.length > 0 }];
  });
}

/**
 * What went between two reads of a sheet, for an Update: the names of the features, spells and benefits the character no
 * longer has. Which of them a lineage took and which a dropped answer did only the reply says.
 */
export function pcLostBenefits(before: State, after: State): string[] {
  const { issues, spellIds } = pcLineageLosses(before, after);
  const kept = new Set(after.build.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
  const spells = before.build.spellSources.flatMap(source => source.spells).filter(spell => !kept.has(spell.id) && !spellIds.has(spell.id));
  const features = before.build.features.filter(feature => !after.build.features.some(entry => entry.id === feature.id));
  return [...new Set([...features.map(feature => feature.name), ...spells.map(spell => spell.name), ...issues.map(issue => issue.message),
    ...pcLostCounters(before.build, after.build).flatMap(({ name, free }) => free ? [name] : [])])];
}
