import { once, settledAmount } from "./reasons.js";
import { askedText, hitAmountText, hitLimitText, isHitChange, type AttackKind, type ChangeDice, type HitAmount, type HitChange, type HitLimits, type StatChange } from "./statChange.js";
import type { AddedNumber } from "./useRules.js";

// The one place that adds up what an attack rolls and deals, for one attack at a time. The sheet, the board and the use form
// say what their reasons are and never add anything themselves.

/** What the amounts of a reason are worked out from. */
export interface HitHolder {
  /** In the class that holds the feature. */
  classLevel?: number;
  /** The level of the slot that it was cast with. */
  slot?: number;
  /** What the card of the feature shows. */
  printed?: number | ChangeDice;
}

/** Something that changes attacks now. An item that is not in use or an effect that has ended is not one. */
export interface HitReason extends HitHolder {
  /** As the reader may see it. */
  source: string;
  /** What counts once: the spell, the feature, the item. Absent: every reason counts beside the others. */
  id?: string;
  rows: readonly StatChange[];
  /** The attack that "this weapon" means. Absent: nobody has picked one. */
  attack?: string;
  /** The item that this weapon was then. With another in its place the attack is another weapon. */
  item?: number;
  /** No stored attack ever held any of it, but a typed total stands for it. */
  later?: true;
  /** The board adds it. A number typed on the attack does not stand for it. */
  running?: true;
  /** An effect that the attacker put on somebody else. Only its rows for the caster count. Without a name the reader may not know of it. */
  on?: { id: number; name?: string };
}

export interface HitQuestion {
  attack: {
    id: string;
    /** The item it is made with, or null where that is gone. Absent: its reader may not know. */
    item?: number | null;
    /** What it is made with. Several: one of them, and nobody knows which. */
    with: readonly AttackKind[];
    /** A melee weapon that can be thrown, so nobody knows whether this is a melee attack. */
    thrown?: boolean;
    /** The same for the ability that it uses. */
    abilities: readonly NonNullable<HitLimits["abilities"]>[number][];
    /** `numbers`: they hold the plain bonus of the weapon and its style, and never a die or a condition. `total`: everything that the sheet knows. */
    typed?: "numbers" | "total";
  };
  reasons: readonly HitReason[];
  /** A number of whoever has the reasons. Undefined where nobody knows it, which the table then has to say. */
  number: (of: AddedNumber["of"]) => number | undefined;
  /** Whom it is made against, where that is known. */
  target?: number;
  /** The quiet lines that count this time, by `key`. */
  ticked?: ReadonlySet<string>;
}

/** `key`: the row it comes from, so that an answer about it finds it again. `part`: which of the attack's own damage its type names. */
export interface HitCount { key: string; source: string; amount: number | ChangeDice; type?: string; types?: string[]; part?: number }
/** Only the table can say whether it counts. Without an amount somebody still has to name it. */
export interface HitCall extends Omit<HitCount, "amount">, Partial<Pick<HitCount, "amount">> { when: string }
interface HitReasons { counts: HitCount[]; calls: HitCall[]; lost: { source: string; why: string }[] }
export interface AttackCard extends HitReasons { total: number; dice: ChangeDice[] }
/** `types`: whoever rolls it chooses one. */
export interface DamagePart { dice: ChangeDice[]; flat: number; type?: string; types?: string[] }
export interface DamageCard extends HitReasons { parts: DamagePart[] }

/** A number or dice. Undefined while somebody still has to type it, or where its holder has no such number. */
export function settledHit(amount: HitAmount, number: HitQuestion["number"], { classLevel, slot, printed }: HitHolder): number | ChangeDice | undefined {
  if (typeof amount === "number" || "ask" in amount || "of" in amount) return settledAmount(amount, of => of === "classLevel" ? classLevel ?? number(of) : number(of));
  if ("count" in amount) return amount;
  if ("printed" in amount) return printed;
  const level = amount.by === "slot" ? slot : classLevel;
  return level === undefined ? undefined : amount.steps.filter(([from]) => from <= level).at(-1)?.[1];
}

/** A number that nobody knows here, in words. */
const unknownText = (amount: HitAmount) => typeof amount === "object" && "printed" in amount ? "its number is not known" : hitAmountText(amount);

const isSpell = (kind: AttackKind) => kind === "spell" || kind === "meleeSpell" || kind === "rangedSpell";
const isMelee = (kind: AttackKind) => kind === "meleeWeapon" || kind === "unarmed" || kind === "meleeSpell";
const isWeapon = (kind: AttackKind) => kind === "meleeWeapon" || kind === "rangedWeapon";
type Answer = "yes" | "no" | "unknown";
function among<T>(may: readonly T[], fits: (value: T) => boolean): Answer {
  const some = may.some(fits);
  return some && may.every(fits) ? "yes" : some ? "unknown" : "no";
}

/** Does the row speak about this attack? Where nobody knows, `open` are the limits that somebody has to judge. */
function reaches({ with: kinds, abilities, reach, types }: HitLimits, reason: HitReason, { id, item, ...attack }: HitQuestion["attack"], deals: readonly (string | undefined)[]): { reach: Answer; open: HitLimits } {
  const answers: Answer[] = [], open: HitLimits = {};
  const answer = (limit: HitLimits, given: Answer) => {
    answers.push(given);
    if (given === "unknown") Object.assign(open, limit);
  };
  // A spell without an attack roll is no attack, so only what names spells reaches it.
  if (!kinds && attack.with.every(kind => kind === "spell")) return { reach: "no", open };
  if (kinds) {
    const listed = among(attack.with, kind => kinds.includes(kind) || kinds.includes("spell") && isSpell(kind));
    const own = !kinds.includes("this") ? "no" : reason.attack !== undefined ? reason.attack === id && (reason.item === undefined || item === undefined || item === reason.item) ? "yes" : "no" : attack.with.some(isWeapon) ? "unknown" : "no";
    answer({ with: kinds }, listed === "yes" || own === "yes" ? "yes" : listed === "no" && own === "no" ? "no" : "unknown");
  }
  if (abilities) answer({ abilities }, among(attack.abilities, ability => abilities.includes(ability)));
  if (reach) answer({ reach }, attack.thrown && attack.with.some(isMelee) ? "unknown" : among(attack.with, isMelee));
  if (types) answer({ types }, deals.some(type => type && types.includes(type)) ? "yes" : deals.every(type => type) ? "no" : "unknown");
  return { reach: answers.includes("no") ? "no" : answers.includes("unknown") ? "unknown" : "yes", open };
}

/** Dice weigh their average. */
export const weight = (amount: number | ChangeDice) => typeof amount === "number" ? amount : amount.count * (amount.sides + 1) / 2;
const isNumber = (amount: number | ChangeDice): amount is number => typeof amount === "number";
const isDice = (amount: number | ChangeDice): amount is ChangeDice => typeof amount !== "number";
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

interface Counted { key: string; row: HitChange; amount: number | ChangeDice }
interface Part { reason: HitReason; rows: Counted[] }

function reasonsFor(to: HitChange["to"], { attack, reasons, number, target, ticked }: HitQuestion, deals: readonly (string | undefined)[]) {
  const calls: HitCall[] = [], lost: HitReasons["lost"] = [], parts: Part[] = [];
  for (const [at, reason] of reasons.entries()) {
    const name = reason.id ?? reason.source, copy = reasons.slice(0, at).filter(other => (other.id ?? other.source) === name).length;
    const counted: Counted[] = [];
    for (const [index, row] of reason.rows.entries()) {
      if (!isHitChange(row) || row.to !== to || (row.of === "caster") !== (reason.on !== undefined)) continue;
      // Somebody who may not know of the target gets no line about it, and a line about one target is none about another.
      if (reason.on && reason.on.id !== target && (target !== undefined || reason.on.name === undefined)) continue;
      // More of what it deals, where it deals nothing.
      if (to === "damage" && !deals.length && !row.type && !row.types) continue;
      const { reach, open } = reaches(row.only ?? {}, reason, attack, deals);
      if (reach === "no") continue;
      const amount = settledHit(row.amount, number, reason), stored = !reason.later && typeof amount === "number" && !row.when;
      if (attack.typed && !reason.running && (stored || attack.typed === "total")) {
        if (!lost.some(({ source }) => source === reason.source)) lost.push({ source: reason.source, why: "the typed number stands for it" });
        continue;
      }
      const key = `${name}#${copy}.${index}`;
      const when = [
        amount === undefined && (typeof row.amount === "object" && "ask" in row.amount ? askedText(row.amount) : unknownText(row.amount)),
        reach === "unknown" && hitLimitText(open), reason.on && target === undefined && `against ${reason.on.name}`, row.when,
      ].filter(Boolean).join(", ");
      if (amount === 0) continue;
      if (amount !== undefined && (!when || ticked?.has(key))) counted.push({ key, row, amount });
      else calls.push({ key, source: reason.source, ...(amount !== undefined && { amount }), ...typesOf(row), when });
    }
    if (counted.length) parts.push({ reason, rows: counted });
  }
  const counts = once(parts, ({ reason, rows }) => reason.id ?? rows, ({ rows }) => sum(rows.map(({ amount }) => weight(amount))),
    ({ reason: { source } }, why) => lost.push({ source, why }), ({ reason }) => !!reason.running);
  return { calls, lost, rows: counts.flatMap(({ rows }) => rows),
    counts: counts.flatMap(({ reason: { source }, rows }) => rows.map(({ key, row, amount }): HitCount => ({ key, source, amount, ...typesOf(row) }))) };
}
const typesOf = ({ type, types }: HitChange) => ({ ...(type && { type }), ...(types && { types }) });

/** `own`: what the attack has without any reason, or the number that was typed on it. */
export function attackNumber(own: number, question: HitQuestion): AttackCard {
  const { rows, ...reasons } = reasonsFor("attack", question, []);
  const amounts = rows.map(({ amount }) => amount);
  return { total: own + sum(amounts.filter(isNumber)), dice: amounts.filter(isDice), ...reasons };
}

/** `own`: what the attack deals without any reason. Damage of a type that it deals already joins that part. */
export function damageNumbers(own: readonly DamagePart[], question: HitQuestion): DamageCard {
  const { rows, ...reasons } = reasonsFor("damage", question, own.map(({ type }) => type));
  const parts = own.map(part => ({ ...part, dice: [...part.dice] }));
  const counts = reasons.counts.map((count, at) => {
    const { type, only } = rows[at].row;
    const part = own.findIndex(part => part.type && (type ? part.type === type : only?.types?.includes(part.type)));
    return part < 0 ? count : { ...count, part };
  });
  for (const [at, { row: { type, types }, amount }] of rows.entries()) {
    let part = types ? undefined : type ? parts.find(part => part.type === type) : parts.at(counts[at].part ?? 0);
    if (!part) parts.push(part = { dice: [], flat: 0, ...(type && { type }), ...(types && { types }) });
    if (isNumber(amount)) part.flat += amount;
    else part.dice.push(amount);
  }
  return { parts, ...reasons, counts };
}
