import { BUILT_IN_VOCABULARY } from "../../DTO/dnd5eLibrary/types.js";
import { isStandardCondition } from "./effects/conditionRules.js";
import type { AddedNumber } from "./useRules.js";

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;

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

export type AskedAmount = { ask: string; subtract?: true };
/** A plain number, a number of whoever it belongs to, or one that somebody types. */
export type ChangeAmount = number | HolderAmount | AskedAmount;
export type HolderAmount = { of: Exclude<AddedNumber["of"], "classLevel">; times?: number; atLeast?: 1 };

export type ArmorAdd = {
  kind: "add"; to: "ac"; amount: ChangeAmount; needs?: WornNeed;
  /** Only the table can judge it: it stands beside the total and is never counted. */
  when?: string;
  /** Several of a group count once, the strongest. */
  group?: "cover";
  reach?: number;
};
/** A way to work out Armor Class. Only the best one counts. `dexCap`: the most its abilities add. */
export type ArmorBase = { kind: "base"; to: "ac"; base: number; abilities: HolderAmount["of"][]; dexCap?: number; needs?: WornNeed };
export type ArmorChange =
  | ArmorAdd
  | ArmorBase
  /** Lifts a lower total, after everything is added. */
  | { kind: "atLeast"; to: "ac"; amount: number };

/** What an attack or a damage roll is made with. A spell attack is a `spell` too, which also names damage without an attack. */
export const ATTACK_KINDS = ["meleeWeapon", "rangedWeapon", "unarmed", "meleeSpell", "rangedSpell", "spell"] as const;
export type AttackKind = typeof ATTACK_KINDS[number];
/** With a negative `count` they are taken away. */
export interface ChangeDice { count: number; sides: number }
export const GROWS_BY = ["slot", "classLevel"] as const;
/** From each level of the slot or the class on, lowest first. */
export type GrowingAmount = { by: typeof GROWS_BY[number]; steps: [from: number, amount: number | ChangeDice][] };
export type HitAmount = number | AskedAmount | AddedNumber & { atLeast?: 1 } | ChangeDice | GrowingAmount
  /** What the card of its feature shows. */
  | { printed: true };

/** Any one of each list is enough. `this`: the weapon it belongs to, or the one that was picked for it. */
export interface HitLimits {
  with?: (AttackKind | "this")[];
  abilities?: typeof ABILITIES[number][];
  /** Asked of the attack. A melee weapon that is thrown makes a ranged one, while `with` still finds the weapon. */
  reach?: "melee";
  /** A damage type that the roll deals anyway. */
  types?: string[];
}
export type HitChange = {
  kind: "add"; to: "attack" | "damage"; amount: HitAmount;
  /** Damage of this type, or of one of these. Without either it is more of what the attack deals. */
  type?: string; types?: string[];
  only?: HitLimits;
  /** Only the table can judge it. */
  when?: string;
  /** For whoever put it there, against the creature that has it. */
  of?: "caster";
};

export const ROLL_SKILLS = ["acrobatics", "animal handling", "arcana", "athletics", "deception", "history", "insight", "intimidation", "investigation", "medicine", "nature", "perception", "performance", "persuasion", "religion", "sleight of hand", "stealth", "survival"] as const;
const ROLL_STATS = ["save", "check", "initiative", "dc"] as const;
export type RollChange = {
  kind: "add"; to: typeof ROLL_STATS[number]; amount: HitAmount;
  only?: {
    abilities?: typeof ABILITIES[number][];
    skills?: typeof ROLL_SKILLS[number][];
    /** Key of the owner's skill choice. */
    picked?: string;
    purpose?: "death" | "concentration" | "passive" | "spell" | "monk" | "druid";
    /** Use the recipient's proficiency on a skill that has it once. */
    proficient?: true;
  };
  /** A grant competes with training. A plain amount based on proficiency adds to it. */
  rank?: "full" | "halfUp" | "halfDown";
  perAttuned?: true;
  positive?: true;
  /** Feet from the bearer. */
  reach?: number;
  group?: "cover";
  when?: string;
  /** Printings of the same rule share a key. */
  rule?: string;
};

export type HitPointAmount = number | { ask: string } | GrowingAmount
  /** The character's whole level. Only an item has it, and the sheet reads it. */
  | { of: "level" };
/** More Hit Points at full. `current`: current Hit Points rise along with it, once. What has ended takes only what is over the maximum. */
export type HitPointChange = { kind: "add"; to: "hpMax"; amount: HitPointAmount; current?: true };

/** What a magic weapon adds to the attacks made with it. */
export const weaponBonus = (attack: number, damage = attack): HitChange[] => ([["attack", attack], ["damage", damage]] as const).flatMap(([to, amount]) =>
  amount ? [{ kind: "add" as const, to, amount, only: { with: ["this" as const] } }] : []);
export const spellAttackBonus = (amount: number): HitChange => ({ kind: "add", to: "attack", amount, only: { with: ["spell"] } });
export const isSpellAttackBonus = ({ to, only }: HitChange): boolean => to === "attack" && only?.with?.length === 1 && only.with[0] === "spell";

/** What something changes about the creature that has it, for as long as it counts there. */
export const MOVEMENTS = ["walk", "climb", "swim", "fly", "burrow"] as const;
export type Movement = typeof MOVEMENTS[number];
type SpeedScope = { only?: { modes: Movement[] } };
export type SpeedChange = { to: "speed"; when?: string } & (
  | { kind: "gives"; mode: Movement; amount: number | "walk" | "walk x2"; hover?: true }
  | SpeedScope & ({ kind: "add"; amount: number | AskedAmount | GrowingAmount }
    | { kind: "times"; by: 0.5 | 2; while?: "stunned" }
    | { kind: "atMost"; amount: number; while?: "charmed" | "stunned" })
);

export const isSpeedChange = (row: { kind: string; to?: unknown }): row is SpeedChange => row.to === "speed";

export function validSpeedChange(row: unknown): row is SpeedChange {
  if (!isRow(row) || row.to !== "speed" || row.when !== undefined && !isText(row.when)) return false;
  const keys = ["kind", "to", "when"];
  if (row.kind === "gives") return only(row, ...keys, "mode", "amount", "hover") && MOVEMENTS.some(mode => mode === row.mode)
    && (row.hover === undefined || row.mode === "fly" && row.hover === true)
    && (whole(row.amount, 0, 1000) || row.amount === "walk" || row.amount === "walk x2");
  if (row.only !== undefined && !(isRow(row.only) && only(row.only, "modes") && someOf(MOVEMENTS, row.only.modes))) return false;
  keys.push("only");
  if (row.kind === "times") return only(row, ...keys, "by", "while") && oneOf(["stunned"], row.while) && (row.by === 2 || row.by === 0.5);
  if (row.kind === "atMost") return only(row, ...keys, "amount", "while") && whole(row.amount, 0, 1000) && oneOf(["charmed", "stunned"], row.while);
  const feet = (n: unknown) => whole(n, -1000, 1000) && n !== 0;
  const a = row.amount;
  return row.kind === "add" && only(row, ...keys, "amount") && (feet(a) || isRow(a)
    && ("ask" in a && validAmount(a) || a.by === "slot" && validHitAmount(a, feet)));
}

export function speedChangeText(row: SpeedChange): string {
  const label = row.kind === "gives" ? row.mode : row.only?.modes.join("/");
  const name = label ? capitalize(label) + " speed" : "Speed";
  const value = row.kind === "times" ? (row.by === 2 ? "doubled" : "halved") + (row.while ? " while Stunned" : "")
    : row.kind === "gives" ? (typeof row.amount === "number" ? row.amount + " ft" : row.amount === "walk" ? "equal to walking speed" : "twice walking speed") + (row.hover ? " (hover)" : "")
    : row.kind === "atMost" ? "at most " + row.amount + " ft" + (row.while ? " while " + capitalize(row.while) : "")
    : amountWithUnit(row.amount, " ft");
  return [name + " " + value, row.when].filter(Boolean).join(", ");
}

export type StatChange = SpeedChange | DefenseChange | ArmorChange | HitChange | RollChange | HitPointChange;

export const isDefenseChange = (row: { kind: string }): row is DefenseChange => row.kind === "defense";
export const isArmorChange = (row: { kind: string; to?: unknown }): row is ArmorChange => row.to === "ac";
export const isRollChange = (row: { kind: string; to?: unknown }): row is RollChange => ROLL_STATS.some(to => row.to === to);
export const isHitChange = (row: { kind: string; to?: unknown }): row is HitChange => row.to === "attack" || row.to === "damage";

export const isHitPointChange = (row: { kind: string; to?: unknown }): row is HitPointChange => row.to === "hpMax";

export const DAMAGE_TYPE_NAMES: readonly string[] = BUILT_IN_VOCABULARY.damageType;

export const STAT_CHANGE_LIMITS = { amount: 30, base: 99, text: 100, times: 20, dice: 20, hitPoints: 99 } as const;

const NUMBERS: readonly unknown[] = ["proficiency", ...ABILITIES];
type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const only = (row: Row, ...keys: string[]) => Object.keys(row).every(key => keys.includes(key));
const whole = (value: unknown, min: number, max: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
/** `|` ends a stored mark, so no text holds one. */
const isText = (value: unknown) => typeof value === "string" && value !== "" && value.length <= STAT_CHANGE_LIMITS.text && value === value.trim() && !value.includes("|");
const oneOf = (values: readonly unknown[], value: unknown) => value === undefined || values.includes(value);

const someOf = (values: readonly unknown[], list: unknown, min = 1) => Array.isArray(list) && list.length >= min
  && new Set(list).size === list.length && list.every(value => values.includes(value));

function validAmount(value: unknown, numbers = NUMBERS): boolean {
  if (!isRow(value)) return whole(value, -STAT_CHANGE_LIMITS.amount, STAT_CHANGE_LIMITS.amount) && value !== 0;
  if ("ask" in value) return only(value, "ask", "subtract") && isText(value.ask) && oneOf([true], value.subtract);
  return only(value, "of", "times", "atLeast") && numbers.includes(value.of) && oneOf([1], value.atLeast)
    && (value.times === undefined || value.times === 0.5 || whole(value.times, 2, STAT_CHANGE_LIMITS.times));
}

export function validArmorChange(row: unknown): row is ArmorChange {
  if (!isRow(row) || row.to !== "ac" || !oneOf(WORN_NEEDS, row.needs)) return false;
  switch (row.kind) {
    case "add": return only(row, "kind", "to", "amount", "needs", "when", "group", "reach") && (row.reach === undefined || whole(row.reach, 1, 1000)) && validAmount(row.amount)
      && (row.when === undefined || isText(row.when)) && oneOf(["cover"], row.group);
    case "base": return only(row, "kind", "to", "base", "abilities", "dexCap", "needs") && whole(row.base, 0, STAT_CHANGE_LIMITS.base)
      && Array.isArray(row.abilities) && new Set(row.abilities).size === row.abilities.length
      && row.abilities.every(ability => ABILITIES.some(known => known === ability))
      && (row.dexCap === undefined || row.abilities.length > 0 && whole(row.dexCap, 1, STAT_CHANGE_LIMITS.amount));
    case "atLeast": return only(row, "kind", "to", "amount") && whole(row.amount, 1, STAT_CHANGE_LIMITS.base);
    default: return false;
  }
}

const validDice = (value: unknown) => isRow(value) && only(value, "count", "sides") && value.count !== 0
  && whole(value.count, -STAT_CHANGE_LIMITS.dice, STAT_CHANGE_LIMITS.dice) && [4, 6, 8, 10, 12, 20].includes(value.sides as number);

function validHitAmount(value: unknown, points?: (value: unknown) => boolean): boolean {
  if (!isRow(value)) return validAmount(value);
  if ("count" in value) return validDice(value);
  if ("printed" in value) return only(value, "printed") && value.printed === true;
  if (!("by" in value)) return validAmount(value, [...NUMBERS, "classLevel"]);
  if (!only(value, "by", "steps") || !GROWS_BY.some(by => by === value.by) || !Array.isArray(value.steps) || !value.steps.length) return false;
  let before = 0;
  return value.steps.every((step: unknown) => {
    if (!Array.isArray(step) || step.length !== 2 || !whole(step[0], before + 1, value.by === "slot" ? 9 : 20)) return false;
    before = step[0] as number;
    return points ? points(step[1]) : isRow(step[1]) ? validDice(step[1]) : validAmount(step[1]);
  });
}

export function validHitChange(row: unknown): row is HitChange {
  if (!isRow(row) || row.kind !== "add" || !only(row, "kind", "to", "amount", "type", "types", "only", "when", "of")) return false;
  const damage = row.to === "damage", limits = row.only;
  if (!damage && (row.to !== "attack" || row.type !== undefined || row.types !== undefined)) return false;
  return validHitAmount(row.amount) && oneOf(DAMAGE_TYPE_NAMES, row.type)
    && (row.types === undefined || row.type === undefined && someOf(DAMAGE_TYPE_NAMES, row.types, 2))
    && (row.when === undefined || isText(row.when)) && oneOf(["caster"], row.of)
    && (limits === undefined || isRow(limits) && Object.keys(limits).length > 0 && only(limits, "with", "abilities", "reach", ...damage ? ["types"] : [])
      && (!("with" in limits) || someOf(["this", ...ATTACK_KINDS], limits.with)) && (!("abilities" in limits) || someOf(ABILITIES, limits.abilities)) && (!("reach" in limits) || limits.reach === "melee")
      && (!("types" in limits) || someOf(DAMAGE_TYPE_NAMES, limits.types)));
}

export function validRollChange(row: unknown): row is RollChange {
  if (!isRow(row) || row.kind !== "add" || !ROLL_STATS.some(to => row.to === to)
    || !only(row, "kind", "to", "amount", "only", "rank", "perAttuned", "positive", "reach", "group", "when", "rule")) return false;
  const { to, amount, only: limits, rank, reach, group, when, rule } = row;
  if (!validHitAmount(amount) || to === "dc" && !validAmount(amount)) return false;
  if (rank !== undefined && (!oneOf(["full", "halfUp", "halfDown"], rank) || !isRow(amount) || amount.of !== "proficiency" || !only(amount, "of")
    || to !== "check" && to !== "initiative" || when !== undefined || reach !== undefined)) return false;
  if (reach !== undefined && !whole(reach, 1, 1000) || group !== undefined && (to !== "save" || group !== "cover")
    || when !== undefined && !isText(when) || rule !== undefined && !isText(rule)
    || row.perAttuned !== undefined && (row.perAttuned !== true || typeof amount !== "number")
    || row.positive !== undefined && (row.positive !== true || !isRow(amount) || !("of" in amount))) return false;
  if (limits === undefined) return true;
  if (!isRow(limits) || !Object.keys(limits).length || !only(limits, "abilities", "skills", "picked", "purpose", "proficient")) return false;
  const { abilities, skills, picked, purpose, proficient } = limits;
  return (abilities === undefined || someOf(ABILITIES, abilities))
    && (skills === undefined || to === "check" && someOf(ROLL_SKILLS, skills))
    && (picked === undefined || to === "check" && skills === undefined && isText(picked))
    && (proficient === undefined || to === "check" && skills !== undefined && proficient === true && isRow(amount) && amount.of === "proficiency")
    && oneOf(to === "save" ? ["concentration", "death"] : to === "check" ? ["passive"] : to === "dc" ? ["spell", "monk", "druid"] : [], purpose);
}

export function validHitPointChange(row: unknown): row is HitPointChange {
  if (!isRow(row) || row.kind !== "add" || row.to !== "hpMax" || !only(row, "kind", "to", "amount", "current") || !oneOf([true], row.current)) return false;
  const { amount } = row, points = (value: unknown) => whole(value, 1, STAT_CHANGE_LIMITS.hitPoints);
  if (!isRow(amount)) return points(amount);
  if ("ask" in amount) return only(amount, "ask") && isText(amount.ask);
  if ("of" in amount) return only(amount, "of") && amount.of === "level";
  return "by" in amount && validHitAmount(amount, points);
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
    if (!validSpeedChange(row) && !validDefense(row) && !validArmorChange(row) && !validHitChange(row) && !validRollChange(row) && !validHitPointChange(row)) return false;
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

export const askedText = ({ ask, subtract }: AskedAmount) => `${subtract ? "minus" : "plus"} ${ask}`;

export function amountText(amount: ChangeAmount): string {
  if (typeof amount === "number") return amount < 0 ? `−${-amount}` : `+${amount}`;
  if ("ask" in amount) return `${amount.subtract ? "−" : "+"} ${amount.ask}`;
  return holderText(amount, NUMBER_NAMES[amount.of]);
}
const holderText = ({ times = 1, atLeast }: Omit<HolderAmount, "of">, name: string) =>
  `+ ${times === 0.5 ? "half " : times > 1 ? `${times} × ` : ""}${name}${atLeast ? ` (at least ${atLeast})` : ""}`;

/** "+1d6", "−1d4", "+1d4 (+1d6 from level 11)". */
export const hitAmountText = (amount: HitAmount): string => amountWithUnit(amount, "");

function amountWithUnit(amount: HitAmount, unit: string): string {
  if (typeof amount === "number" || "ask" in amount) return amountText(amount) + unit;
  if ("count" in amount) return `${amount.count < 0 ? "−" : "+"}${Math.abs(amount.count)}d${amount.sides}`;
  if ("printed" in amount) return "+ the number of its feature";
  if ("of" in amount) return amount.of === "classLevel" ? holderText(amount, "class level") : amountText({ ...amount, of: amount.of });
  const [[, first], ...later] = amount.steps;
  const from = amount.by === "slot" ? "from a slot of level" : "from level";
  return `${amountWithUnit(first, unit)}${later.length ? ` (${later.map(([level, more]) => `${amountWithUnit(more, unit)} ${from} ${level}`).join(", ")})` : ""}`;
}

const or = new Intl.ListFormat("en", { type: "disjunction" });
const KIND_TEXT: Record<AttackKind | "this", string> = {
  this: "this weapon", meleeWeapon: "a melee weapon", rangedWeapon: "a ranged weapon", unarmed: "an Unarmed Strike",
  meleeSpell: "a melee spell attack", rangedSpell: "a ranged spell attack", spell: "a spell",
};
const typeNames = (types: readonly string[]) => or.format(types.map(capitalize));

/** "with this weapon", "with a melee weapon using Strength". */
export const hitLimitText = ({ with: kinds, abilities, reach, types }: HitLimits): string => [
  kinds && `with ${or.format(kinds.map(kind => KIND_TEXT[kind]))}`, abilities && `using ${or.format(abilities.map(ability => NUMBER_NAMES[ability].split(" ")[0]))}`,
  reach && "as a melee attack", types && `that deals ${typeNames(types)}`,
].filter(Boolean).join(" ");

/** "Attack +1 with this weapon", "Damage +2d6 Fire with this weapon, while ablaze". */
export function hitChangeText({ to, amount, type, types, only: limits, when, of }: HitChange): string {
  return [`${to === "attack" ? "Attack" : "Damage"} ${hitAmountText(amount)}`, type ? capitalize(type) : types && typeNames(types), limits && hitLimitText(limits),
    of && "for the caster"].filter(Boolean).join(" ") + (when ? `, ${when}` : "");
}

/** "AC +2", "AC 13 + Dex without armor", "AC at least 17". */
export function armorChangeText(row: ArmorChange, name = "AC"): string {
  if (row.kind === "atLeast") return `${name} at least ${row.amount}`;
  const needs = row.needs ? ` ${WORN_TEXT[row.needs]}` : "";
  if (row.kind === "base") {
    const abilities = row.abilities.map(ability => ` + ${ABILITY_SHORT[ability]}`).join("");
    return `${name} ${row.base}${abilities}${row.dexCap === undefined ? "" : ` (max ${row.dexCap})`}${needs}`;
  }
  return `${name} ${amountText(row.amount)}${needs}${row.reach ? ` within ${row.reach} ft` : ""}${row.group ? " from cover" : ""}${row.when ? `, ${row.when}` : ""}`;
}

export function rollChangeText({ to, amount, only: limits, when, reach, rank, perAttuned }: RollChange): string {
  if (!limits && !when && !rank && !reach && !perAttuned && (to === "save" || to === "check"))
    return `${hitAmountText(amount)} to ${to === "save" ? "saving throws" : "ability checks"}`;
  const stat = { save: "Saves", check: "Checks", initiative: "Initiative", dc: "DC" }[to];
  const scope = limits?.purpose && { death: "Death", concentration: "Concentration", passive: "Passive", spell: "Spell", monk: "Monk", druid: "Druid spell" }[limits.purpose];
  const what = [scope, limits?.abilities && or.format(limits.abilities.map(key => ABILITY_SHORT[key])), limits?.skills && or.format(limits.skills.map(capitalize)), limits?.picked && "Chosen skill", stat].filter(Boolean).join(" ");
  const value = rank ? { full: "+ Proficiency Bonus", halfUp: "+ half Proficiency Bonus (round up)", halfDown: "+ half Proficiency Bonus" }[rank] : hitAmountText(amount);
  return [what, value, perAttuned && "per attuned item", reach && `within ${reach} ft`, limits?.proficient && "if proficient without expertise"].filter(Boolean).join(" ") + (when ? `, ${when}` : "");
}

/** "Hit Point maximum +5", "Hit Point maximum and current Hit Points + the 2d10". */
export const hitPointChangeText = ({ amount, current }: HitPointChange): string =>
  `Hit Point maximum${current ? " and current Hit Points" : ""} ${typeof amount === "object" && "of" in amount ? "+ character level" : hitAmountText(amount)}`;

/** One phrase for each kind of change: "AC +2", "Resistance to Cold and Fire damage", "Immunity to Frightened". */
export function statChangeTexts(changes: readonly StatChange[] = []): string[] {
  const defenses = changes.filter(isDefenseChange);
  return [...changes.filter(isArmorChange).map(row => armorChangeText(row)), ...changes.filter(isHitChange).map(hitChangeText), ...changes.filter(isRollChange).map(rollChangeText), ...changes.filter(isHitPointChange).map(hitPointChangeText), ...changes.filter(isSpeedChange).map(speedChangeText), ...DEFENSE_MODES.flatMap(mode => {
    const values = defenses.filter(row => row.mode === mode).map(row => row.value);
    if (!values.length) return [];
    return `${WORDS[mode]} ${mode === "conditionImmune" ? and.format(values.map(capitalize)) : damageText(values)}`;
  })];
}
