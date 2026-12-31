import type {
  FiveEToolsEntityImportPayload,
  FiveEToolsMonster,
} from "./types.js";
import {
  normalizeAc,
  normalizeCreatureType,
  normalizeCr,
  normalizeHp,
  normalizeImageUrl,
  normalizeLegendaryActionCount,
  normalizeLegendaryHeader,
  normalizeSize,
  normalizeSpeeds,
  normalizeStringArray,
  normalizeStringRecord,
  normalizeTypeTags,
  printedAlignment,
} from "./core-normalizers.js";
import {
  normalizeActions,
  normalizeNamedEntries,
  normalizeVariants,
  printedReactions,
  withPrintedDice,
} from "./entry-normalizers.js";
import {
  normalizeConditionImmunities,
  normalizeDamageModifiers,
} from "./modifier-normalizers.js";
import { normalizeRuleTraits, type UntypedDefenses } from "./rule-traits.js";
import { printedDetails } from "./printed-details.js";
import { normalizeSpellcasting } from "./spellcasting-normalizer.js";
import { MONSTER_TEXT_OPTIONS } from "./constants.js";
import type { RenderOptions } from "./text-renderer.js";
import { buildTags } from "./tag-normalizer.js";
import { asArray, asNumber, asString, fitField } from "./primitives.js";
import { withCreatureUses } from "./creatureUses/index.js";
import { replaceCreatureReferences, type Replacements } from "./replacements.js";

export { parse5eToolsMonsters } from "./monster-parser.js";
export type {
  FiveEToolsEntityImportPayload,
  FiveEToolsMonster,
  EntityTagDB,
} from "./types.js";

export function transform5eToolsMonster(
  upstream: FiveEToolsMonster,
  replacements: Replacements = {},
): FiveEToolsEntityImportPayload {
  const warnings: string[] = [];
  const text: RenderOptions = { ...MONSTER_TEXT_OPTIONS, links: replacements };
  const monster = withPrintedDice(upstream);
  const source = asString(monster.source);
  const page = asNumber(monster.page);
  const name = fitField(asString(monster.name) ?? "Unnamed Creature", 128, "name", warnings);
  const hp = normalizeHp(monster.hp, warnings);
  const legendaryActionCount = normalizeLegendaryActionCount(monster, asArray(monster.legendary));
  const untyped: UntypedDefenses = { resist: [], immune: [], vulnerable: [] };
  const resistances = normalizeDamageModifiers(monster.resist, "resist", warnings, untyped.resist);
  const immunities = normalizeDamageModifiers(monster.immune, "immune", warnings, untyped.immune);
  const vulnerabilities = normalizeDamageModifiers(monster.vulnerable, "vulnerable", warnings, untyped.vulnerable);
  // Rules without a field of their own stand where the book prints them: the lines above the traits
  // first ("see Draconic Ancestry below"), the variant boxes last.
  const traits = [
    ...normalizeRuleTraits(monster, untyped),
    ...normalizeNamedEntries(monster.trait, "trait", text, warnings),
    ...normalizeVariants(monster.variant, text, warnings),
  ].map((trait, index) => ({ ...trait, sort_order: index }));

  const entity: FiveEToolsEntityImportPayload["entity"] = {
    name,
    image_url: normalizeImageUrl(monster, warnings),
    role: "creature",
    creature_type: normalizeCreatureType(monster.type),
    type_tags: normalizeTypeTags(monster.type),
    cr: normalizeCr(monster.cr),
    ac: normalizeAc(monster.ac),
    hp: hp.average,
    hp_formula: hp.formula,
    printed_details: printedDetails(monster, warnings),
    speeds: normalizeSpeeds(monster.speed),
    size: normalizeSize(monster.size),
    alignment: printedAlignment(monster, warnings),
    ability_scores: {
      str: asNumber(monster.str) ?? 10,
      dex: asNumber(monster.dex) ?? 10,
      con: asNumber(monster.con) ?? 10,
      int: asNumber(monster.int) ?? 10,
      wis: asNumber(monster.wis) ?? 10,
      cha: asNumber(monster.cha) ?? 10,
    },
    saves: normalizeStringRecord(monster.save),
    skills: normalizeStringRecord(monster.skill),
    passive_perception: asNumber(monster.passive),
    // dnd5e.entity_senses.sense
    senses: normalizeStringArray(monster.senses)?.map(sense => fitField(sense, 128, "sense", warnings)),
    languages: normalizeStringArray(monster.languages),
    resistances,
    immunities,
    vulnerabilities,
    condition_immunities: normalizeConditionImmunities(monster.conditionImmune, warnings),
    traits,
    actions: normalizeActions(monster, traits, text, warnings),
    spellcasting: normalizeSpellcasting(monster.spellcasting, warnings, text),
    legendary_action_count: legendaryActionCount,
    legendary_header: normalizeLegendaryHeader(monster, legendaryActionCount, text),
  };

  return {
    entity: replaceCreatureReferences(withCreatureUses(entity, source), replacements),
    tags: buildTags(monster, warnings),
    source,
    page,
    ...printedReactions(entity),
    warnings,
  };
}
