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

export const byClassLevel = (amount: HitAmount): boolean => typeof amount === "object" && ("of" in amount && amount.of === "classLevel" || "by" in amount && amount.by === "classLevel");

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
    /** A feature freezes the id of its class when used, including a class borrowing that feature. */
    spellClass?: "holder" | { id: string };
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

/** What is wrong with a row, by the field that holds it ("amount", "only.skills"). "" is the row itself. */
export type ChangeIssue = { path: string; message: string };
type Check = [ok: boolean, path: string, message: string];
const failed = (...checks: Check[]): ChangeIssue[] => checks.flatMap(([ok, path, message]) => ok ? [] : [{ path, message }]);

const fits = (row: Row, ...keys: string[]): Check => [only(row, "kind", "to", ...keys), "", "It holds something that this change does not have."];
const judged = ({ when }: Row): Check => [when === undefined || isText(when), "when", `Say when in at most ${STAT_CHANGE_LIMITS.text} characters, without “|”.`];
const near = ({ reach }: Row): Check => [reach === undefined || whole(reach, 1, 1000), "reach", "Enter a distance from 1 to 1000 feet."];
const sameKind = (row: Row, ...kinds: string[]): Check => [kinds.some(kind => kind === row.kind), "kind", "Choose what it does to that number."];

/** What to say about an amount that is refused. */
function amountIssue(ok: boolean, amount: unknown, numbers: string): Check {
  const message = !isRow(amount) ? numbers
    : "ask" in amount ? `Name the number that is asked for, in at most ${STAT_CHANGE_LIMITS.text} characters, without “|”.`
    : "by" in amount ? "Give each level once, lowest first, with an amount beside it."
    : "count" in amount ? `Enter up to ${STAT_CHANGE_LIMITS.dice} dice of 4, 6, 8, 10, 12 or 20 sides.`
    : "Choose a number that this change can use.";
  return [ok, "amount", message];
}
const between = (min: number, max: number) => `Enter a whole number from ${min < 0 ? `−${-min}` : min} to ${max}${min < 0 ? ", but not 0" : ""}.`;
const NUMBER_TEXT = between(-STAT_CHANGE_LIMITS.amount, STAT_CHANGE_LIMITS.amount), NUMBER_OR_DICE = NUMBER_TEXT.replace(".", ", or dice such as 1d4.");

function validAmount(value: unknown, numbers = NUMBERS): boolean {
  if (!isRow(value)) return whole(value, -STAT_CHANGE_LIMITS.amount, STAT_CHANGE_LIMITS.amount) && value !== 0;
  if ("ask" in value) return only(value, "ask", "subtract") && isText(value.ask) && oneOf([true], value.subtract);
  return only(value, "of", "times", "atLeast") && numbers.includes(value.of) && oneOf([1], value.atLeast)
    && (value.times === undefined || value.times === 0.5 || whole(value.times, 2, STAT_CHANGE_LIMITS.times));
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

function speedIssues(row: Row): ChangeIssue[] {
  const { kind, amount, mode, only: limits } = row, feet = (n: unknown) => whole(n, -1000, 1000) && n !== 0;
  const scope: Check = [limits === undefined || isRow(limits) && only(limits, "modes") && someOf(MOVEMENTS, limits.modes), "only.modes", "Choose the movements it is for."];
  const wrong = (...conditions: string[]): Check => [oneOf(conditions, row.while), "while", "This condition does not fit here."];
  switch (kind) {
    case "gives": return failed(fits(row, "when", "mode", "amount", "hover"), judged(row), [MOVEMENTS.some(known => known === mode), "mode", "Choose a movement."],
      [row.hover === undefined || mode === "fly" && row.hover === true, "hover", "Only a flying speed can hover."],
      [whole(amount, 0, 1000) || amount === "walk" || amount === "walk x2", "amount", between(0, 1000)]);
    case "times": return failed(fits(row, "when", "only", "by", "while"), judged(row), scope, wrong("stunned"), [row.by === 2 || row.by === 0.5, "by", "A speed is doubled or halved."]);
    case "atMost": return failed(fits(row, "when", "only", "amount", "while"), judged(row), scope, wrong("charmed", "stunned"), [whole(amount, 0, 1000), "amount", between(0, 1000)]);
    case "add": return failed(fits(row, "when", "only", "amount"), judged(row), scope,
      amountIssue(feet(amount) || isRow(amount) && ("ask" in amount && validAmount(amount) || amount.by === "slot" && validHitAmount(amount, feet)), amount, between(-1000, 1000)));
    default: return failed(sameKind(row));
  }
}

function armorIssues(row: Row): ChangeIssue[] {
  const worn: Check = [oneOf(WORN_NEEDS, row.needs), "needs", "Choose what must be worn."], { base, abilities, dexCap } = row;
  switch (row.kind) {
    case "add": return failed(fits(row, "amount", "needs", "when", "group", "reach"), amountIssue(validAmount(row.amount), row.amount, NUMBER_TEXT), worn, near(row), judged(row),
      [oneOf(["cover"], row.group), "group", "Cover is the only group."]);
    case "base": return failed(fits(row, "base", "abilities", "dexCap", "needs"), [whole(base, 0, STAT_CHANGE_LIMITS.base), "base", between(0, STAT_CHANGE_LIMITS.base)], worn,
      [Array.isArray(abilities) && someOf(ABILITIES, abilities, 0), "abilities", "Choose the abilities that add to it."],
      [dexCap === undefined || Array.isArray(abilities) && abilities.length > 0 && whole(dexCap, 1, STAT_CHANGE_LIMITS.amount), "dexCap", between(1, STAT_CHANGE_LIMITS.amount)]);
    case "atLeast": return failed(fits(row, "amount"), [whole(row.amount, 1, STAT_CHANGE_LIMITS.base), "amount", between(1, STAT_CHANGE_LIMITS.base)]);
    default: return failed(sameKind(row));
  }
}

const ONLY = "Choose at least one, each once.";

function hitIssues(row: Row): ChangeIssue[] {
  const damage = row.to === "damage", limits = row.only, held = isRow(limits) ? limits : {};
  return failed(sameKind(row, "add"), fits(row, "amount", "only", "when", "of", ...damage ? ["type", "types"] : []),
    amountIssue(validHitAmount(row.amount), row.amount, NUMBER_OR_DICE), judged(row),
    [oneOf(DAMAGE_TYPE_NAMES, row.type), "type", "Choose a damage type."],
    [row.types === undefined || row.type === undefined && someOf(DAMAGE_TYPE_NAMES, row.types, 2), "types", "Choose two damage types or more, each once."],
    [oneOf(["caster"], row.of), "of", "It counts for its bearer or for whoever put it there."],
    [limits === undefined || isRow(limits) && Object.keys(limits).length > 0 && only(limits, "with", "abilities", "reach", ...damage ? ["types"] : []), "only", "This limit does not fit here."],
    [!("with" in held) || someOf(["this", ...ATTACK_KINDS], held.with), "only.with", ONLY],
    [!("abilities" in held) || someOf(ABILITIES, held.abilities), "only.abilities", ONLY],
    [!("reach" in held) || held.reach === "melee", "only.reach", "Only a melee attack can be asked for."],
    [!("types" in held) || someOf(DAMAGE_TYPE_NAMES, held.types), "only.types", ONLY]);
}

function rollIssues(row: Row): ChangeIssue[] {
  const { to, amount, only: limits, rank, reach, group, when, rule } = row, held = isRow(limits) ? limits : {};
  const { abilities, skills, picked, purpose, proficient, spellClass } = held, number = isRow(amount) ? amount : {};
  const purposes = to === "save" ? ["concentration", "death"] : to === "check" ? ["passive"] : to === "dc" ? ["spell", "monk", "druid"] : [];
  return failed(sameKind(row, "add"), fits(row, "amount", "only", "rank", "perAttuned", "positive", "reach", "group", "when", "rule"),
    amountIssue(to === "dc" ? validAmount(amount) : validHitAmount(amount), amount, to === "dc" ? NUMBER_TEXT : NUMBER_OR_DICE), near(row), judged(row),
    [rank === undefined || oneOf(["full", "halfUp", "halfDown"], rank) && number.of === "proficiency" && only(number, "of") && (to === "check" || to === "initiative")
      && when === undefined && reach === undefined, "rank", "A training grant is the Proficiency Bonus, without a condition or a distance."],
    [group === undefined || to === "save" && group === "cover", "group", "Only saves have cover."],
    [rule === undefined || isText(rule), "rule", "Name the rule that it shares."],
    [row.perAttuned === undefined || row.perAttuned === true && (amount === undefined || typeof amount === "number"), "perAttuned", "Only a plain number counts for each attuned item."],
    [row.positive === undefined || row.positive === true && "of" in number, "positive", "Only a number of the character can be kept above 0."],
    [limits === undefined || isRow(limits) && Object.keys(limits).length > 0 && only(limits, "abilities", "skills", "picked", "purpose", "proficient", "spellClass"), "only", "This limit does not fit here."],
    [abilities === undefined || someOf(ABILITIES, abilities), "only.abilities", ONLY],
    [skills === undefined || to === "check" && someOf(ROLL_SKILLS, skills), "only.skills", ONLY],
    [picked === undefined || to === "check" && skills === undefined && isText(picked), "only.picked", "This skill choice does not fit here."],
    [proficient === undefined || to === "check" && skills !== undefined && proficient === true && number.of === "proficiency", "only.proficient", "It needs a skill and the Proficiency Bonus."],
    [spellClass === undefined || to === "dc" && purpose === "spell" && (spellClass === "holder"
      || isRow(spellClass) && only(spellClass, "id") && typeof spellClass.id === "string" && spellClass.id.length > 0 && spellClass.id.length <= 200),
    "only.spellClass", "Choose the class whose spells gain the bonus."],
    [oneOf(purposes, purpose), "only.purpose", "This kind of roll does not fit here."]);
}

function hitPointIssues(row: Row): ChangeIssue[] {
  const { amount, current } = row, points = (value: unknown) => whole(value, 1, STAT_CHANGE_LIMITS.hitPoints);
  const ok = !isRow(amount) ? points(amount) : "ask" in amount ? only(amount, "ask") && isText(amount.ask)
    : "of" in amount ? only(amount, "of") && amount.of === "level" : "by" in amount && validHitAmount(amount, points);
  return failed(sameKind(row, "add"), fits(row, "amount", "current"), amountIssue(ok, amount, between(1, STAT_CHANGE_LIMITS.hitPoints)),
    [oneOf([true], current), "current", "Current Hit Points rise with it or not."]);
}

function defenseIssues(row: Row): ChangeIssue[] {
  const { mode, value } = row, condition = mode === "conditionImmune";
  return failed([only(row, "kind", "mode", "value"), "", "A defense has no other limits."], [DEFENSE_MODES.some(known => known === mode), "mode", "Choose a defense."],
    [condition ? isStandardCondition(value) : DAMAGE_TYPE_NAMES.some(type => type === value), "value", condition ? "Choose a condition." : "Choose a damage type."]);
}

/** Every reason that a row is refused, or none. The one set of rules for effects, items, features and what is typed on the board. */
export function statChangeIssues(row: unknown): ChangeIssue[] {
  if (!isRow(row)) return failed([false, "", "Expected a change."]);
  if (row.kind === "defense") return defenseIssues(row);
  switch (row.to) {
    case "speed": return speedIssues(row);
    case "ac": return armorIssues(row);
    case "attack":
    case "damage": return hitIssues(row);
    case "hpMax": return hitPointIssues(row);
    default: return ROLL_STATS.some(to => to === row.to) ? rollIssues(row) : failed([false, "to", "Choose what it changes."]);
  }
}
const isStatChange = (row: unknown): row is StatChange => !statChangeIssues(row).length;
/** The rows that a feature has of its own. Its Hit Points, speeds and defenses have fields of their own. */
export type OwnChange = ArmorChange | HitChange | RollChange;
export const validOwnChange = (row: unknown): row is OwnChange => isStatChange(row) && (isArmorChange(row) || isHitChange(row) || isRollChange(row));

const sameRow = (row: StatChange) => isDefenseChange(row) ? `${row.mode}:${row.value}` : JSON.stringify(Object.entries(row).sort(([a], [b]) => a < b ? -1 : 1));
/** The place of the first row that an earlier one already says. */
export function repeatedChange(rows: readonly StatChange[]): number | undefined {
  const keys = rows.map(sameRow), at = keys.findIndex((key, index) => keys.indexOf(key) < index);
  return at < 0 ? undefined : at;
}

/** Known rows, each once. Defenses name the built-in damage types and conditions. */
export const validStatChanges = (input: unknown): input is StatChange[] =>
  Array.isArray(input) && Array.from(input as unknown[]).every(isStatChange) && repeatedChange(input) === undefined;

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

/** "+1d6", "−1d4", "+1d4 (+1d6 from level 11)", "+1 from level 5". */
export const hitAmountText = (amount: HitAmount): string => amountWithUnit(amount, "");

function amountWithUnit(amount: HitAmount, unit: string): string {
  if (typeof amount === "number" || "ask" in amount) return amountText(amount) + unit;
  if ("count" in amount) return `${amount.count < 0 ? "−" : "+"}${Math.abs(amount.count)}d${amount.sides}`;
  if ("printed" in amount) return "+ the number of its feature";
  if ("of" in amount) return amount.of === "classLevel" ? holderText(amount, "class level") : amountText({ ...amount, of: amount.of });
  const [[start, first], ...later] = amount.steps;
  const from = amount.by === "slot" ? "from a slot of level" : "from level";
  return `${amountWithUnit(first, unit)}${start > 1 ? ` ${from} ${start}` : ""}${later.length ? ` (${later.map(([level, more]) => `${amountWithUnit(more, unit)} ${from} ${level}`).join(", ")})` : ""}`;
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

export function rollChangeText({ to, amount, only: limits, when, reach, rank, perAttuned, positive, group }: RollChange): string {
  if (!limits && !when && !rank && !reach && !perAttuned && !positive && !group && (to === "save" || to === "check"))
    return `${hitAmountText(amount)} to ${to === "save" ? "saving throws" : "ability checks"}`;
  const stat = { save: "Saves", check: "Checks", initiative: "Initiative", dc: "DC" }[to];
  const scope = limits?.spellClass ? "Class spell" : limits?.purpose && { death: "Death", concentration: "Concentration", passive: "Passive", spell: "Spell", monk: "Monk", druid: "Druid spell" }[limits.purpose];
  const what = [scope, limits?.abilities && or.format(limits.abilities.map(key => ABILITY_SHORT[key])), limits?.skills && or.format(limits.skills.map(capitalize)), limits?.picked && "Chosen skill", stat].filter(Boolean).join(" ");
  const value = rank ? { full: "+ Proficiency Bonus", halfUp: "+ half Proficiency Bonus (round up)", halfDown: "+ half Proficiency Bonus" }[rank] : hitAmountText(amount);
  return [what, value, positive && "(at least 0)", perAttuned && "per attuned item", reach && `within ${reach} ft`, group && "from cover", limits?.proficient && "if proficient without expertise"].filter(Boolean).join(" ") + (when ? `, ${when}` : "");
}

/** "Hit Point maximum +5", "Hit Point maximum and current Hit Points + the 2d10". */
export const hitPointChangeText = ({ amount, current }: HitPointChange): string =>
  `Hit Point maximum${current ? " and current Hit Points" : ""} ${typeof amount === "object" && "of" in amount ? "+ character level" : hitAmountText(amount)}`;

/**
 * The same bonus to attack and damage rolls is one line to read, though each roll has a row of its own. The rows themselves are
 * compared, since a text may leave something out. Lines that differ in anything else, such as when they count, stay apart.
 */
export function joinHitTexts<Line extends { text: string; row: { kind: string } }>(lines: readonly Line[]): Line[] {
  const bonus = ({ row }: Line) => JSON.stringify(Object.entries(row).filter(([key]) => key !== "to").sort(([a], [b]) => a < b ? -1 : 1));
  const pair = (line?: Line, next?: Line) => !!line && !!next && "to" in line.row && line.row.to === "attack" && "to" in next.row && next.row.to === "damage"
    && next.text === line.text.replace("Attack", "Damage") && bonus(line) === bonus(next)
    && (Object.keys({ ...line, ...next }) as (keyof Line)[]).every(key => key === "text" || key === "row" || line[key] === next[key]);
  return lines.flatMap((line, at) => pair(lines[at - 1], line) ? [] : pair(line, lines[at + 1]) ? [{ ...line, text: line.text.replace("Attack", "Attack and damage") }] : [line]);
}

/**
 * Whether its text can be written. What only a list of a GM or a field of an item knows is no fault here, and neither is a text
 * that grew when a hidden name in it was replaced.
 */
function isReadable(row: StatChange): boolean {
  const amount = (row as Row).amount, asks = isRow(amount) && typeof amount.ask === "string" && amount.ask.trim() !== "";
  return statChangeIssues(asks ? { ...row, amount: { ...amount, ask: "x" } } : row).every(({ path }) => path === "" || path === "value" || path === "when");
}
const UNFINISHED = "Unfinished change";

/** One phrase for each kind of change: "AC +2", "Resistance to Cold and Fire damage", "Immunity to Frightened". A row that is still being typed says so. */
export function statChangeTexts(rows: readonly StatChange[] = []): string[] {
  const changes = rows.filter(isReadable);
  return changes.length === rows.length ? finishedTexts(changes) : [...finishedTexts(changes), UNFINISHED];
}

function finishedTexts(changes: readonly StatChange[]): string[] {
  const defenses = changes.filter(isDefenseChange);
  return [...changes.filter(isArmorChange).map(row => armorChangeText(row)), ...joinHitTexts(changes.filter(isHitChange).map(row => ({ row, text: hitChangeText(row) }))).map(({ text }) => text), ...changes.filter(isRollChange).map(rollChangeText), ...changes.filter(isHitPointChange).map(hitPointChangeText), ...changes.filter(isSpeedChange).map(speedChangeText), ...DEFENSE_MODES.flatMap(mode => {
    const values = defenses.filter(row => row.mode === mode).map(row => row.value);
    if (!values.length) return [];
    return `${WORDS[mode]} ${mode === "conditionImmune" ? and.format(values.map(capitalize)) : damageText(values)}`;
  })];
}
