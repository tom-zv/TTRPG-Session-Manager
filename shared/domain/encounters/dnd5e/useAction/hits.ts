import { attackNumber, damageNumbers, type DamageCard, type DamagePart, type HitCall, type HitCount, type HitQuestion } from "shared/domain/dnd5e/hitNumbers.js";
import { isHitChange, type AttackKind, type ChangeDice, type StatChange } from "shared/domain/dnd5e/statChange.js";
import type { LastingRules, UseStep } from "../../../dnd5e/useRules.js";

// What changes the attack and the damage of one row of a use: the same question as for an attack on the sheet, with a target.

export type UseHitter = Pick<HitQuestion, "reasons" | "number"> & {
  /** What the user's own attack bonus says already: a spell's on the sheet holds everything that needs no target. */
  told?: true;
  abilities: HitQuestion["attack"]["abilities"];
  /** What a creature's text says that it attacks with. */
  printed?: readonly AttackKind[];
  isSpell: boolean;
};

/** What a step attacks with. A spell that only asks for a save is a spell all the same. Anything else without an attack is no attack. */
function kindsOf({ test }: UseStep, { isSpell, printed }: UseHitter): readonly AttackKind[] {
  if (test?.kind !== "attack") return isSpell ? ["spell"] : [];
  if (isSpell) return [test.reach === "melee" ? "meleeSpell" : "rangedSpell"];
  const may = test.reach === "melee" ? ["meleeWeapon", "unarmed", "meleeSpell"] as const : ["rangedWeapon", "rangedSpell"] as const;
  const known = may.filter(kind => printed?.includes(kind));
  return known.length ? known : may;
}

export interface UseHits { attack: { bonus: number; dice: ChangeDice[]; calls: HitCall[] }; damage: Pick<DamageCard, "counts" | "calls"> }

export function hitsOfUse(step: UseStep, hitter: UseHitter, { target, ticked }: Pick<HitQuestion, "target" | "ticked">): UseHits {
  const { reasons, number, abilities, told } = hitter, kinds = kindsOf(step, hitter);
  if (!kinds.length) return { attack: { bonus: 0, dice: [], calls: [] }, damage: { counts: [], calls: [] } };
  const question: HitQuestion = { attack: { id: "use", with: kinds, abilities }, reasons, number, ticked, ...(target !== undefined && { target }) };
  const { total, dice, calls } = attackNumber(0, question);
  const known = told ? attackNumber(0, { ...question, target: undefined, ticked: undefined }).total : 0;
  const own = step.results.flatMap((result): DamagePart[] => result.kind === "damage" ? [{ dice: [], flat: 0, ...(result.damageTypes.length === 1 && { type: result.damageTypes[0] }) }] : []);
  return { attack: { bonus: total - known, dice, calls }, damage: damageNumbers(own, question) };
}

/** What lowers the damage is no damage of its own, so the table takes it off. */
export const lowers = ({ amount }: Pick<HitCount, "amount">) => (typeof amount === "number" ? amount : amount.count) < 0;

/** Whether an effect is for one weapon, which somebody has to name. */
export const isForWeapon = ({ changes = [] }: Pick<LastingRules, "changes">) => changes.some((row: StatChange) => isHitChange(row) && !!row.only?.with?.includes("this"));
