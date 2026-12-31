import type { SpellAttackKind } from "./spell.js";
import type { SpellCast } from "./spellCast.js";
import type { UseAbility } from "./useRules.js";
import { ABILITY_NAMES } from "./effects/words.js";

/** The lists a spell is filtered by that its cast can fill. */
export interface CastTags {
  damageTypes: string[];
  saves: string[];
  conditions: string[];
  attacks: SpellAttackKind[];
}

const unique = <T>(values: T[]): T[] => [...new Set(values)];
const saveName = (ability: UseAbility) => ABILITY_NAMES[ability].toLowerCase();

/** What the steps and the effect say about damage, saves, attacks and conditions. */
export function castTags({ steps, effect }: SpellCast): CastTags {
  const rules = effect ? [effect, ...(effect.variants ?? []).map(variant => variant.rules)] : [];
  const tests = steps.flatMap(({ test }) => test ?? []);
  return {
    damageTypes: unique(steps.flatMap(({ results }) => results.flatMap(result => result.kind === "damage" ? result.damageTypes : []))),
    saves: unique([...tests.flatMap(test => test.kind === "save" ? test.ability : []), ...rules.flatMap(({ saves = [] }) => saves.map(({ ability }) => ability))].map(saveName)),
    conditions: unique(rules.flatMap(({ conditions = [] }) => conditions.map(({ name }) => name))),
    attacks: unique(tests.flatMap(test => test.kind === "attack" ? test.reach : [])),
  };
}

type TaggedSpell = { damageTypes: string[]; saves: string[]; conditions: string[]; attack?: SpellAttackKind; cast: SpellCast };

/**
 * The tags a person added: those of a spell that its cast does not say. Nothing marks them in storage. An added
 * attack counts only while the steps have none, because a spell shows one.
 */
export function addedSpellTags({ damageTypes, saves, conditions, attack, cast }: TaggedSpell): Omit<TaggedSpell, "cast"> {
  const derived = castTags(cast);
  const beyond = (tags: string[], own: string[]) => tags.filter(tag => !own.includes(tag.toLowerCase()));
  return {
    damageTypes: beyond(damageTypes, derived.damageTypes),
    saves: beyond(saves, derived.saves),
    conditions: beyond(conditions, derived.conditions),
    ...(attack && derived.attacks.length === 0 ? { attack } : {}),
  };
}
