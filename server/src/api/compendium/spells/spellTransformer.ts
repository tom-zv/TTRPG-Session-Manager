import { formerSpellName } from "src/imports/5etools/convert/spell-references.js";
import { validateSpellCast, type SpellCast } from "shared/domain/dnd5e/spellCast.js";
import { castTags } from "shared/domain/dnd5e/spellCastText.js";
import type { SpellDB, SpellScopeDB, SpellSummaryDB, SpellTagDB, SpellViewer, SpellWriteDB } from "./types.js";
import type { Spell, SpellAttackKind, SpellGmState, SpellInput, SpellSummary, SpellVisibility } from "shared/domain/dnd5e/spell.js";

const tagValues = (tags: SpellTagDB[], type: SpellTagDB["tag_type"]): string[] =>
  tags.filter(tag => tag.tag_type === type).map(tag => tag.tag);

const gmVisibility = (spell: SpellScopeDB): SpellVisibility => ({
  hidden: spell.is_hidden,
  ...(spell.campaign_ids !== null ? { campaignIds: spell.campaign_ids } : {}),
});

const gmState = (spell: SpellScopeDB): SpellGmState => ({
  ...gmVisibility(spell),
  ...(spell.campaign_ids === null ? { libraryHidden: spell.library_hidden } : {}),
  ...(spell.overridden ? { overridden: true as const } : {}),
});

export const spellOrigin = ({ import_key, locally_edited }: Pick<SpellSummaryDB, "import_key" | "locally_edited">) =>
  import_key === null ? "homebrew" : locally_edited ? "edited" : "imported";

// GM state only for a GM viewer; player answers never carry it.
export function spellDbToSummary(spell: SpellSummaryDB, tags: SpellTagDB[], viewer: SpellViewer): SpellSummary {
  return {
    ...baseSummary(spell, tags),
    ...(viewer.isGm ? { gm: gmVisibility(spell) } : {}),
  };
}

function baseSummary(spell: SpellSummaryDB, tags: SpellTagDB[]): Omit<SpellSummary, "gm"> {
  const formerly = formerSpellName(spell);
  return {
    id: spell.id,
    name: spell.name,
    source: spell.source,
    level: spell.level,
    school: spell.school,
    ritual: spell.ritual,
    concentration: spell.concentration,
    castingTime: spell.casting_time,
    castingUnit: spell.casting_unit,
    components: { v: spell.comp_v, s: spell.comp_s, m: spell.comp_m },
    classes: tagValues(tags, "class"),
    damageTypes: tagValues(tags, "damage"),
    saves: tagValues(tags, "save"),
    aliases: tagValues(tags, "alias"),
    origin: spellOrigin(spell),
    ...(formerly ? { formerly } : {}),
  };
}

/** Refuses a stored cast that the format no longer allows. A reset or an import replaces it. */
function storedCast({ id, name, cast_rules }: SpellDB): SpellCast {
  const cast = validateSpellCast(cast_rules);
  if (cast.ok) return cast.value;
  throw new Error(`Spell ${id} (${name}) has invalid cast rules: ${cast.issues.map(issue => `${issue.path} ${issue.message}`).join(" ")}`);
}

export function spellDbToDomain(spell: SpellDB, tags: SpellTagDB[], viewer: SpellViewer): Spell {
  const attacks = tagValues(tags, "attack");
  return {
    ...baseSummary(spell, tags),
    ...(spell.page !== null ? { page: spell.page } : {}),
    ...(spell.casting_trigger ? { castingTrigger: spell.casting_trigger } : {}),
    range: spell.range_text,
    ...(spell.range_feet !== null ? { rangeFeet: spell.range_feet } : {}),
    ...(spell.material ? { material: spell.material } : {}),
    ...(spell.material_cost_cp !== null ? { materialCostCp: spell.material_cost_cp } : {}),
    materialConsumed: spell.material_consumed,
    duration: spell.duration,
    description: spell.description,
    ...(spell.higher_levels ? { higherLevels: spell.higher_levels } : {}),
    conditions: tagValues(tags, "condition"),
    ...(attacks.length > 0 ? { attack: attacks[0] as SpellAttackKind } : {}),
    cast: storedCast(spell),
    revision: spell.revision,
    // The column is also set on spells made in the app, so an import never adopts them; only an
    // imported spell reads as edited.
    locallyEdited: spell.import_key !== null && spell.locally_edited,
    ...(viewer.isGm ? { gm: gmState(spell) } : {}),
    ...(viewer.isGm && spell.derived_from_id !== null ? { derivedFromId: spell.derived_from_id } : {}),
  };
}

/** The write shape of a stored or transformed spell; spellInputToDb turns it back. */
export function spellDbToInput(spell: SpellWriteDB, tags: SpellTagDB[]): SpellInput {
  const attack = tagValues(tags, "attack")[0] as SpellAttackKind | undefined;
  return {
    name: spell.name,
    source: spell.source,
    ...(spell.page !== null ? { page: spell.page } : {}),
    level: spell.level,
    school: spell.school,
    ritual: spell.ritual,
    concentration: spell.concentration,
    castingTime: spell.casting_time,
    castingUnit: spell.casting_unit,
    ...(spell.casting_trigger ? { castingTrigger: spell.casting_trigger } : {}),
    range: spell.range_text,
    ...(spell.range_feet !== null ? { rangeFeet: spell.range_feet } : {}),
    components: { v: spell.comp_v, s: spell.comp_s, m: spell.comp_m },
    ...(spell.material ? { material: spell.material } : {}),
    ...(spell.material_cost_cp !== null ? { materialCostCp: spell.material_cost_cp } : {}),
    materialConsumed: spell.material_consumed,
    duration: spell.duration,
    description: spell.description,
    ...(spell.higher_levels ? { higherLevels: spell.higher_levels } : {}),
    classes: tagValues(tags, "class"),
    damageTypes: tagValues(tags, "damage"),
    saves: tagValues(tags, "save"),
    conditions: tagValues(tags, "condition"),
    ...(attack ? { attack } : {}),
    aliases: tagValues(tags, "alias"),
    cast: spell.cast_rules,
  };
}

type TagLists = Record<"classes" | "damageTypes" | "saves" | "conditions" | "attacks" | "aliases", readonly string[]>;

/**
 * The spell's tag rows: the given lists, and what its cast says. One of each, ignoring case. A given attack
 * counts only while no step attacks, because a spell shows one (`addedSpellTags` reads it the same way).
 */
export function spellTagRows(lists: TagLists, cast: SpellCast): SpellTagDB[] {
  const own = castTags(cast);
  const lower = (...values: (readonly string[])[]) => values.flat().map(value => value.toLowerCase());
  const seen = new Set<string>();
  return ([
    ["class", lists.classes],
    ["damage", lower(own.damageTypes, lists.damageTypes)],
    ["save", lower(own.saves, lists.saves)],
    ["condition", lower(own.conditions, lists.conditions)],
    ["attack", own.attacks.length > 0 ? own.attacks : lists.attacks],
    ["alias", lists.aliases],
  ] as const).flatMap(([tagType, values]) => values.map(value => ({ tag_type: tagType, tag: value.trim() }))).filter(tag => {
    const key = `${tag.tag_type}|${tag.tag.toLowerCase()}`;
    if (!tag.tag || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A validated SpellInput (shared validateSpellInput) -> row + tags. Blank optional text becomes NULL.
export function spellInputToDb(input: SpellInput): { spell: SpellWriteDB; tags: SpellTagDB[] } {
  const optional = (value: string | undefined) => (value?.trim() ? value.trim() : null);
  const spell: SpellWriteDB = {
    name: input.name.trim(),
    source: input.source.trim(),
    page: input.page ?? null,
    level: input.level,
    school: input.school,
    ritual: input.ritual,
    concentration: input.concentration,
    casting_time: input.castingTime.trim(),
    casting_unit: input.castingUnit,
    casting_trigger: optional(input.castingTrigger),
    range_text: input.range.trim(),
    range_feet: input.rangeFeet ?? null,
    comp_v: input.components.v,
    comp_s: input.components.s,
    comp_m: input.components.m,
    material: input.components.m ? optional(input.material) : null,
    material_cost_cp: input.components.m ? input.materialCostCp ?? null : null,
    material_consumed: input.components.m && input.materialConsumed,
    duration: input.duration.trim(),
    description: input.description.trim(),
    higher_levels: optional(input.higherLevels),
    cast_rules: input.cast,
  };

  return { spell, tags: spellTagRows({ ...input, attacks: input.attack ? [input.attack] : [] }, input.cast) };
}
