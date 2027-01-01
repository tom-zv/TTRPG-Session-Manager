import type { HitQuestion, HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import type { AttackKind } from "shared/domain/dnd5e/statChange.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { ABILITY_KEYS } from "../playerCharacter.js";

const REACHES: Record<"melee" | "ranged", readonly AttackKind[]> = {
  melee: ["meleeWeapon", "unarmed", "meleeSpell"], ranged: ["rangedWeapon", "rangedSpell"],
};
const isSpellKind = (kind: AttackKind) => kind.endsWith("Spell");

/** What the text of an action says that it attacks with. Newer stat blocks say only whether it is melee or ranged, and some attacks are both. */
export function printedKinds(text: string): AttackKind[] {
  const reaches = (["melee", "ranged"] as const).filter(reach => new RegExp(String.raw`\b${reach}\b`, "i").test(text));
  const all = (reaches.length ? reaches : ["melee", "ranged"] as const).flatMap(reach => REACHES[reach]);
  return /\bspell attack\b/i.test(text) ? all.filter(isSpellKind) : /\bweapon attack\b/i.test(text) ? all.filter(kind => !isSpellKind(kind)) : all;
}

/** The question about one attack of a creature. Its text names no ability, and its printed numbers are the base. */
export const creatureQuestion = ({ abilityScores }: Pick<DnD5eEntityDetails, "abilityScores">, reasons: readonly HitReason[], kinds: readonly AttackKind[]): HitQuestion => ({
  attack: { id: "printed", with: kinds, abilities: ABILITY_KEYS }, reasons,
  // An effect holds settled numbers.
  number: of => of === "proficiency" || of === "classLevel" ? 0 : scoreModifier(abilityScores[of]) ?? 0,
});
