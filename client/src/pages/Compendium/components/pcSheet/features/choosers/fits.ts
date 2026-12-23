import type { PcCatalogSpellFilter } from "shared/DTO/pcCatalog/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";

const lower = (value: string) => value.split("|")[0].trim().toLowerCase();

/**
 * Whether a visible spell fits a catalog spell choice, with the predicates step 05 applies on save
 * (levels, school, class list, source book, damage type, ritual, casting time, name; case-insensitive but the school, which is
 * canonical). `known`, `ownList` and `inSpellbook` depend on the character, so the chooser applies them.
 */
export function spellFitsFilter(filter: PcCatalogSpellFilter, spell: SpellSummary): boolean {
  const has = (values: string[], wanted: string[] | undefined) =>
    !wanted?.length || wanted.some(entry => values.some(value => lower(value) === lower(entry)));
  return (!filter.levels?.length || filter.levels.includes(spell.level))
    && (!filter.schools?.length || filter.schools.some(school => school === spell.school))
    && has(spell.classes, filter.classes)
    && has([spell.source], filter.sources)
    && has(spell.damageTypes, filter.damageTypes)
    && (!filter.ritual || spell.ritual)
    && (!filter.castingUnit || spell.castingUnit === filter.castingUnit)
    && has([spell.name], filter.names);
}

/**
 * The save's own predicate for a feat or optional-feature pick, with its exact string comparisons.
 * The search narrows by the same fields in SQL, whose collation may ignore case, so each returned
 * row is checked again: a row the save would refuse is never offered.
 */
export { pcFitsFamily as fitsFamilyChoice, type PcFamilyChoice as FamilyChoice } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";

/** A pick the character has from elsewhere: it is marked and can still be taken (D2). */
export const TAKEN_WORDS = "Already taken";
