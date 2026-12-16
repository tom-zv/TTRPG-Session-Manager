import type { PcCatalogChoice, PcCatalogOptionSummary, PcCatalogSpellFilter } from "shared/DTO/pcCatalog/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";

const lower = (value: string) => value.split("|")[0].trim().toLowerCase();

/**
 * Whether a visible spell fits a catalog spell choice, with the predicates step 05 applies on save
 * (levels, school, class list, source book, damage type, ritual, name; case-insensitive but the school, which is
 * canonical). `known` and `ownList` depend on the character, so the chooser applies them.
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
    && has([spell.name], filter.names);
}

export type FamilyChoice = Extract<PcCatalogChoice, { kind: "feat" | "optionalFeature" }>;

/**
 * Step 05's save predicate for a feat or optional-feature pick, with its exact string comparisons.
 * The search narrows by the same fields in SQL, whose collation may ignore case, so each returned
 * row is checked again: a row the save would refuse is never offered.
 */
export function fitsFamilyChoice(definition: FamilyChoice, row: Omit<PcCatalogOptionSummary, "id" | "name" | "origin">): boolean {
  const { families, sources } = definition.filter;
  return row.kind === definition.kind
    && (families.length === 0 || (row.families ?? []).some(family => families.includes(family)))
    && (!sources?.length || sources.includes(row.source));
}
