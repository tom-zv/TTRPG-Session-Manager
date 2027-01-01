import { BUILT_IN_VOCABULARY } from "../../DTO/dnd5eLibrary/types.js";
import { isStandardCondition } from "./effects/conditionRules.js";
import type { AddedNumber } from "./useRules.js";

export const DEFENSE_MODES = ["resist", "immune", "vulnerable", "conditionImmune"] as const;

/** A defense that something gives its bearer. `value` is a damage type, or with `conditionImmune` a condition. */
export interface DefenseChange {
  kind: "defense";
  mode: typeof DEFENSE_MODES[number];
  value: string;
}

/** What must be worn for a row to count. The sheet knows it, so it is never a line that the table has to judge. */
export const WORN_NEEDS = ["noArmor", "noArmorOrShield", "noShield", "armor", "heavyArmor", "notHeavyArmor"] as const;
export type WornNeed = typeof WORN_NEEDS[number];

/** A plain number, a number of whoever it belongs to, or one that somebody types. */
export type ChangeAmount = number | HolderAmount | { ask: string };
export type HolderAmount = { of: Exclude<AddedNumber["of"], "classLevel">; times?: number; atLeast?: 1 };

export type ArmorAdd = {
  kind: "add"; to: "ac"; amount: ChangeAmount; needs?: WornNeed;
  /** Only the table can judge it: it stands beside the total and is never counted. */
  when?: string;
  /** Several of a group count once, the strongest. */
  group?: "cover";
};
/** A way to work out Armor Class. Only the best one counts. `dexCap`: the most its abilities add. */
export type ArmorBase = { kind: "base"; to: "ac"; base: number; abilities: HolderAmount["of"][]; dexCap?: number; needs?: WornNeed };
export type ArmorChange =
  | ArmorAdd
  | ArmorBase
  /** Lifts a lower total, after everything is added. */
  | { kind: "atLeast"; to: "ac"; amount: number };

/** What something changes about the creature that has it, for as long as it counts there. */
export type StatChange = DefenseChange | ArmorChange;

export const isDefenseChange = (row: { kind: string }): row is DefenseChange => row.kind === "defense";
export const isArmorChange = (row: { kind: string; to?: unknown }): row is ArmorChange => row.to === "ac";

export const DAMAGE_TYPE_NAMES: readonly string[] = BUILT_IN_VOCABULARY.damageType;

export const STAT_CHANGE_LIMITS = { amount: 30, base: 99, text: 100, times: 20 } as const;

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;
const NUMBERS: readonly unknown[] = ["proficiency", ...ABILITIES];
type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const only = (row: Row, ...keys: string[]) => Object.keys(row).every(key => keys.includes(key));
const whole = (value: unknown, min: number, max: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
/** `|` ends a stored mark, so no text holds one. */
const isText = (value: unknown) => typeof value === "string" && value !== "" && value.length <= STAT_CHANGE_LIMITS.text && value === value.trim() && !value.includes("|");
const oneOf = (values: readonly unknown[], value: unknown) => value === undefined || values.includes(value);

function validAmount(value: unknown): boolean {
  if (!isRow(value)) return whole(value, -STAT_CHANGE_LIMITS.amount, STAT_CHANGE_LIMITS.amount) && value !== 0;
  if ("ask" in value) return only(value, "ask") && isText(value.ask);
  return only(value, "of", "times", "atLeast") && NUMBERS.includes(value.of) && oneOf([1], value.atLeast)
    && (value.times === undefined || value.times === 0.5 || whole(value.times, 2, STAT_CHANGE_LIMITS.times));
}

export function validArmorChange(row: unknown): row is ArmorChange {
  if (!isRow(row) || row.to !== "ac" || !oneOf(WORN_NEEDS, row.needs)) return false;
  switch (row.kind) {
    case "add": return only(row, "kind", "to", "amount", "needs", "when", "group") && validAmount(row.amount)
      && (row.when === undefined || isText(row.when)) && oneOf(["cover"], row.group);
    case "base": return only(row, "kind", "to", "base", "abilities", "dexCap", "needs") && whole(row.base, 0, STAT_CHANGE_LIMITS.base)
      && Array.isArray(row.abilities) && new Set(row.abilities).size === row.abilities.length
      && row.abilities.every(ability => ABILITIES.some(known => known === ability))
      && (row.dexCap === undefined || row.abilities.length > 0 && whole(row.dexCap, 1, STAT_CHANGE_LIMITS.amount));
    case "atLeast": return only(row, "kind", "to", "amount") && whole(row.amount, 1, STAT_CHANGE_LIMITS.base);
    default: return false;
  }
}

function validDefense(row: unknown): row is DefenseChange {
  if (!isRow(row) || row.kind !== "defense" || !only(row, "kind", "mode", "value")) return false;
  const { mode, value } = row;
  if (!DEFENSE_MODES.some(known => known === mode)) return false;
  return mode === "conditionImmune" ? isStandardCondition(value) : DAMAGE_TYPE_NAMES.some(type => type === value);
}

/** Known rows, each once. Defenses name the built-in damage types and conditions. */
export function validStatChanges(input: unknown): input is StatChange[] {
  if (!Array.isArray(input)) return false;
  const seen = new Set<string>();
  return Array.from(input as unknown[]).every(row => {
    if (!validDefense(row) && !validArmorChange(row)) return false;
    const key = isDefenseChange(row) ? `${row.mode}:${row.value}` : JSON.stringify(Object.entries(row).sort(([a], [b]) => a < b ? -1 : 1));
    return !seen.has(key) && !!seen.add(key);
  });
}

const WORDS: Record<DefenseChange["mode"], string> = {
  resist: "Resistance to", immune: "Immunity to", vulnerable: "Vulnerability to", conditionImmune: "Immunity to",
};
const and = new Intl.ListFormat("en", { type: "conjunction" });
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function damageText(values: readonly string[]) {
  const others = DAMAGE_TYPE_NAMES.filter(type => !values.includes(type));
  if (!others.length) return "all damage";
  if (others.length <= 4) return `all damage except ${and.format(others.map(capitalize))}`;
  return `${and.format(values.map(capitalize))} damage`;
}

export const NUMBER_NAMES: Record<HolderAmount["of"], string> = {
  proficiency: "Proficiency Bonus", str: "Strength modifier", dex: "Dexterity modifier", con: "Constitution modifier",
  int: "Intelligence modifier", wis: "Wisdom modifier", cha: "Charisma modifier",
};
export const WORN_TEXT: Record<WornNeed, string> = {
  noArmor: "without armor", noArmorOrShield: "without armor or a Shield", noShield: "without a Shield",
  armor: "while wearing armor", heavyArmor: "while wearing Heavy armor", notHeavyArmor: "without Heavy armor",
};
const ABILITY_SHORT: Record<string, string> = { str: "Str", dex: "Dex", con: "Con", int: "Int", wis: "Wis", cha: "Cha" };

export function amountText(amount: ChangeAmount): string {
  if (typeof amount === "number") return amount < 0 ? `−${-amount}` : `+${amount}`;
  if ("ask" in amount) return `+ ${amount.ask}`;
  const { of, times = 1, atLeast } = amount;
  return `+ ${times === 0.5 ? "half " : times > 1 ? `${times} × ` : ""}${NUMBER_NAMES[of]}${atLeast ? ` (at least ${atLeast})` : ""}`;
}

/** "AC +2", "AC 13 + Dex without armor", "AC at least 17". */
export function armorChangeText(row: ArmorChange, name = "AC"): string {
  if (row.kind === "atLeast") return `${name} at least ${row.amount}`;
  const needs = row.needs ? ` ${WORN_TEXT[row.needs]}` : "";
  if (row.kind === "base") {
    const abilities = row.abilities.map(ability => ` + ${ABILITY_SHORT[ability]}`).join("");
    return `${name} ${row.base}${abilities}${row.dexCap === undefined ? "" : ` (max ${row.dexCap})`}${needs}`;
  }
  return `${name} ${amountText(row.amount)}${needs}${row.group ? " from cover" : ""}${row.when ? `, ${row.when}` : ""}`;
}

/** One phrase for each kind of change: "AC +2", "Resistance to Cold and Fire damage", "Immunity to Frightened". */
export function statChangeTexts(changes: readonly StatChange[] = []): string[] {
  const defenses = changes.filter(isDefenseChange);
  return [...changes.filter(isArmorChange).map(row => armorChangeText(row)), ...DEFENSE_MODES.flatMap(mode => {
    const values = defenses.filter(row => row.mode === mode).map(row => row.value);
    if (!values.length) return [];
    return `${WORDS[mode]} ${mode === "conditionImmune" ? and.format(values.map(capitalize)) : damageText(values)}`;
  })];
}
