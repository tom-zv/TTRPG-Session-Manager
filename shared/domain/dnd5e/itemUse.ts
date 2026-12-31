import type { PcTiming } from "../../DTO/pcSheets/types.js";
import { at, list, object, oneOf, optional, when, whole, type Check } from "../shapeChecks.js";
import type { WriteValidation } from "../writeValidation.js";
import { useKey, useText } from "./featureUse.js";
import { rulesFormat, USE_ABILITIES, type UseAbility, type UseRules } from "./useRules.js";

/**
 * One thing an item lets whoever carries it do: `uses` of a catalog item. It says what happens in the format every use has,
 * and beside it what the item prints: its price and its own numbers. An item that casts a spell has that spell as an effect instead.
 */
export interface ItemUse extends UseRules {
  /** Names the use within its item. */
  key: string;
  name: string;
  timing?: Exclude<PcTiming, "other">;
  /** Absent: it costs nothing. */
  cost?: ItemUseCost;
  /** Once per turn, whoever's turn it is. */
  limit?: "turn";
  /** Its effect is held by concentration. */
  concentration?: true;
  /** The number its saves are made against, those of its effect with `sourceDC` as well. */
  dc?: ItemNumber;
  attack?: ItemNumber;
}

/** The item's own number, or the ability of whoever uses it: with their Proficiency Bonus an attack bonus, and with 8 more a DC. */
export type ItemNumber = number | UseAbility;

/** Charges of the item itself, or one of it. */
export type ItemUseCost = { charges: number; one?: never } | { one: true; charges?: never };

export const ITEM_USE_LIMITS = { uses: 20, key: 64, name: 80, charges: 99, dc: 40, attack: 30 } as const;

const { fields, fit } = rulesFormat({ growing: {}, amount: {}, effect: {}, variantRules: {} });
const cost: Check = (value, path) => {
  const issues = object({ charges: optional(whole(1, ITEM_USE_LIMITS.charges)), one: optional(oneOf(true)) })(value, path);
  return issues.length > 0 ? issues : when(Object.keys(value as object).length === 1, path, "Expected one price: a number of charges, or one of the item.");
};
const numberOf = (min: number, max: number): Check => (value, path) => typeof value === "string" ? oneOf(...USE_ABILITIES)(value, path) : whole(min, max)(value, path);
const use = object({
  key: useKey, name: useText(ITEM_USE_LIMITS.name), timing: optional(oneOf("action", "bonus action", "reaction")),
  cost: optional(cost), limit: optional(oneOf("turn")), concentration: optional(oneOf(true)),
  dc: optional(numberOf(1, ITEM_USE_LIMITS.dc)), attack: optional(numberOf(-ITEM_USE_LIMITS.attack, ITEM_USE_LIMITS.attack)), ...fields,
}, fit);

const uses: Check = (value, path) => {
  const issues = list(use, 0, ITEM_USE_LIMITS.uses)(value, path);
  if (issues.length > 0) return issues;
  const keys = (value as ItemUse[]).map(row => row.key);
  return keys.flatMap((own, index) => when(keys.indexOf(own) === index, at(at(path, index), "key"), "Another use has this key."));
};

/** Refuses any field, kind or combination the format does not name, and reports every problem by input path. */
export function validateItemUses(input: unknown, path = ""): WriteValidation<ItemUse[]> {
  const issues = uses(input, path);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: input as ItemUse[] };
}

const proficient = (ability: UseAbility) => `${ability.charAt(0).toUpperCase()}${ability.slice(1)} + proficiency`;

/** What a use costs and how often it can be made, in a few words. */
export const termsOfItemUse = ({ cost: price, limit, concentration, dc, attack }: ItemUse): string[] => [
  ...price?.charges ? [`${price.charges} ${price.charges === 1 ? "charge" : "charges"}`] : [], ...price?.one ? ["uses it up"] : [],
  ...limit ? ["once per turn"] : [], ...concentration ? ["Concentration"] : [], ...dc === undefined ? [] : [`DC ${typeof dc === "number" ? dc : `8 + ${proficient(dc)}`}`],
  ...attack === undefined ? [] : [`attack ${typeof attack === "number" ? `${attack < 0 ? "−" : "+"}${Math.abs(attack)}` : proficient(attack)}`],
];
