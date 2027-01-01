import { attackNumber, damageNumbers, type DamagePart, type HitCall, type HitCount, type HitQuestion } from "shared/domain/dnd5e/hitNumbers.js";
import { isHitChange, type AttackKind, type ChangeDice, type StatChange } from "shared/domain/dnd5e/statChange.js";
import type { LastingRules, UseStep } from "../../../dnd5e/useRules.js";

// What changes the attack and the damage of one row of a use: the same question as for an attack on the sheet, with a target.

export type UseHitter = Pick<HitQuestion, "reasons" | "number"> & {
  /** What the user's own attack bonus says already: a spell's on the sheet holds everything that needs no target. As a number, what it held when it was written down. */
  told?: true | number;
  /** Which attack or spell of the sheet it is, for what is on that one alone. */
  id?: string;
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

/** One damage result that a row gets, by its place in the step, with the type chosen for it. */
export interface DealtResult { result: number; type?: string }
/** `dealt`: the damage of the step that it adds to. Where that has several types and nothing says which, `types` are theirs, to choose from. */
export interface UseCount extends HitCount { dealt?: DealtResult }
export interface UseHits { attack: { bonus: number; dice: ChangeDice[]; calls: HitCall[] }; damage: { counts: UseCount[]; calls: HitCall[] } }

/** `deals`: the damage results that the row gets. Without one of them nothing adds to the damage, unless it is an attack that has none to begin with. */
export function hitsOfUse(step: UseStep, hitter: UseHitter, { target, ticked, deals }: Pick<HitQuestion, "target" | "ticked"> & { deals: readonly DealtResult[] }): UseHits {
  const { reasons, number, id = "use", abilities, told } = hitter, kinds = kindsOf(step, hitter), none = { counts: [], calls: [] };
  if (!kinds.length) return { attack: { bonus: 0, dice: [], calls: [] }, damage: none };
  const question: HitQuestion = { attack: { id, with: kinds, abilities }, reasons, number, ticked, ...(target !== undefined && { target }) };
  const { total, dice, calls } = attackNumber(0, question);
  const known = typeof told === "number" ? told : told ? attackNumber(0, { ...question, target: undefined, ticked: undefined }).total : 0;
  const damage = deals.length || step.test?.kind === "attack" && step.results.every(({ kind }) => kind !== "damage") ? damageNumbers(deals.map(({ type }): DamagePart => ({ dice: [], flat: 0, ...(type && { type }) })), question) : none;
  return { attack: { bonus: total - known, dice, calls }, damage: { calls: damage.calls, counts: damage.counts.map((count): UseCount => {
    const { part, type, types } = count, open = [...new Set(deals.flatMap(({ type }) => type ?? []))];
    return { ...count, dealt: deals.at(part ?? 0), ...(part === undefined && !type && !types && open.length > 1 && { types: open }) };
  }) } };
}

/** What lowers the damage is no damage of its own, so the table takes it off. */
export const lowers = ({ amount }: Pick<HitCount, "amount">) => (typeof amount === "number" ? amount : amount.count) < 0;

/** Whether an effect is for one weapon, which somebody has to name. */
export const isForWeapon = ({ changes = [] }: Pick<LastingRules, "changes">) => changes.some((row: StatChange) => isHitChange(row) && !!row.only?.with?.includes("this"));
