import type { PcAbility, PcAttack, PcBuild, PcCalculatedAttack, PcCalculatedSheet, PcClass, PcClassId, PcDamageValue, PcInventoryRow, PcItemModifier, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { attackNumber, damageNumbers, type AttackCard, type DamageCard, type DamagePart, type HitQuestion, type HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { isHitChange, type AttackKind, type ChangeDice, type HitChange } from "shared/domain/dnd5e/statChange.js";
import { castingItemReaches } from "./pcCastingItems.js";
import { pcFeaturePrint, printedAmount } from "./pcFeatureValues.js";
import { ABILITY_KEYS } from "./playerCharacter.js";
import { isPcUnarmedStrike } from "./pcUnarmedRules.js";
import { isMeleeWeapon, isProperty, isRangedWeapon, pcWeaponHas } from "./pcWeaponRules.js";
import type { PcVitalEffects } from "./pcVitals.js";

// What a character's sheet says about the attack and damage of its attacks: the attack without any of it, and each thing that
// adds to it as a reason with rows. `hitNumbers.ts` does the sum.

/** One attack of the sheet before anything is added to it. */
export interface PcPlainAttack {
  attack: PcAttack;
  /** What changes this attack alone. */
  reasons?: readonly HitReason[];
  /** What the items do, where that is not what they do for the other attacks. */
  items?: readonly HitReason[];
  with: readonly AttackKind[];
  /** Its Gear row, or null where that is gone. Absent: it is no attack of an item. */
  row?: PcInventoryRow | null;
  /** Its numbers were written when the sheet knew its item and the held style, so they hold both. */
  complete?: true;
}

export interface PcHitContext {
  abilities: Record<PcAbility, number>;
  proficiency: number;
}

/** The numbers of a character. The level of a class is known only beside the feature that it belongs to. */
export const numberOf = ({ abilities, proficiency }: PcHitContext): HitQuestion["number"] => of =>
  of === "proficiency" ? proficiency : of === "classLevel" ? undefined : abilities[of];
/** The same, from a whole sheet. */
export const sheetNumber = ({ abilities, proficiency }: Pick<PcCalculatedSheet, "abilities" | "proficiency">): HitQuestion["number"] => of =>
  of === "proficiency" ? proficiency : of === "classLevel" ? undefined : abilities[of].modifier;

const ANY_ATTACK: readonly AttackKind[] = ["meleeWeapon", "rangedWeapon", "unarmed", "meleeSpell", "rangedSpell"];
const WEAPONS: readonly AttackKind[] = ["meleeWeapon", "rangedWeapon"];
export const SPELL_ATTACK: readonly AttackKind[] = ["meleeSpell", "rangedSpell"];
const BUILT_IN: Readonly<Record<string, readonly AttackKind[]>> = {
  "unarmed:astral": ["unarmed"], "unarmed:sunBolt": ["rangedSpell"],
  "unarmed:lightningLauncher": ["rangedWeapon"], "unarmed:lightningLauncher2020": ["rangedWeapon"],
};

export const weaponKinds = (row: PcInventoryRow | undefined): readonly AttackKind[] =>
  row && isRangedWeapon(row) ? ["rangedWeapon"] : row && isMeleeWeapon(row) ? ["meleeWeapon"] : WEAPONS;

/** What an attack is made with. Typed by hand it does not say. */
export function pcAttackKinds({ id, roll }: Pick<PcAttack, "id" | "roll">, row?: PcInventoryRow): readonly AttackKind[] {
  if (roll.kind === "spell") return roll.roll === "attack" ? SPELL_ATTACK : ["spell"];
  if (id.startsWith("item:")) return weaponKinds(row);
  return BUILT_IN[id] ?? (isPcUnarmedStrike(id) ? ["unarmed"] : id.startsWith("unarmed:") ? ["meleeWeapon"] : ANY_ATTACK);
}

/** One spell of the sheet, by the name that a reason for it alone knows it by. */
export const spellAttackId = (sourceId: PcSpellSourceId, spellId: PcSpellId) => `spell:${sourceId}:${spellId}`;

/** The items in use, one reason for each. `caster`: the class whose spell it is, for an item that helps the spells of some classes only. */
export function pcItemHits(
  modifiers: readonly PcItemModifier[], items: readonly PcInventoryRow[], caster?: PcClass,
): HitReason[] {
  const rows = new Map<string, HitReason & { rows: HitChange[] }>();
  for (const { rowId, item, effect, castingItem, featureId } of modifiers) {
    if (!isHitChange(effect)) continue;
    // Its class limits what it gives to spells, never its own bonus as a weapon.
    if (effect.only?.with?.includes("spell") && !castingItemReaches(castingItem, caster)) continue;
    const key = `${rowId} ${featureId ?? ""}`, row = items.find(entry => entry.rowId === rowId);
    const held = rows.get(key) ?? {
      source: item, rows: [], id: featureId ? `feature:${featureId}` : row?.itemId ? `item:#${row.itemId}` : `item:${item.trim().toLowerCase()}`,
      ...((featureId || row?.rules?.weapon) && { attack: `item:${rowId}` }), ...((featureId || !row?.rules?.weapon) && { later: true as const }),
    };
    held.rows.push(effect);
    rows.set(key, held);
  }
  return [...rows.values()];
}

/** The level in the class that a feature belongs to. Undefined for one that belongs to none. */
export const classLevelOf = (build: Pick<PcBuild, "classes">, classId: PcClassId | undefined) => build.classes.find(entry => entry.id === classId)?.level;

/** What the options that the character holds add, with the class level and the number on the card of the feature that holds each. */
export const pcFeatureHits = ({ changes = [] }: PcVitalEffects, build: PcBuild, numbers: Parameters<typeof pcFeaturePrint>[2]): HitReason[] => changes.flatMap(({ source, id, rows, feature, classId }) => {
  const hits = rows.filter(isHitChange);
  if (!hits.length) return [];
  const classLevel = classLevelOf(build, classId), printed = feature && printedAmount(pcFeaturePrint(feature, build, numbers));
  return [{ source, id, rows: hits, later: true as const, ...(classLevel !== undefined && { classLevel }), ...(printed !== undefined && { printed }) }];
});

const sign = (value: number) => value === 0 ? "" : value > 0 ? `+${value}` : String(value);

/** Damage written as dice sums takes a number on its last one, and dice after it. Other words are the player's own. */
const SUM = /^\s*(?:\d*d)?\d+(?:\s*[+-]\s*(?:\d*d)?\d+)*\s*$/i;
function withAdded(expression: string, flat: number, dice: readonly ChangeDice[]): string {
  const last = flat ? /\s*([+-])\s*(\d+)\s*$/.exec(expression) : null;
  const sum = !flat ? expression : last ? `${expression.slice(0, last.index)}${sign(Number(`${last[1]}${last[2]}`) + flat)}` : `${expression.trim()}${sign(flat)}`;
  return `${sum}${dice.map(signedDice).join("")}`;
}
const signedDice = ({ count, sides }: ChangeDice) => `${count < 0 ? "-" : "+"}${Math.abs(count)}d${sides}`;

function damageText({ dice, flat, type = "", types }: DamagePart): PcDamageValue {
  const text = dice.map(signedDice).join("").replace(/^\+/, "");
  return { expression: dice.length ? `${text}${sign(flat)}` : String(Math.max(0, flat)), type: types ? types.join(" or ") : type };
}

/** What counts for every attack of the character: the items in use, and everything else. */
export interface PcSharedHits { items: readonly HitReason[]; others: readonly HitReason[] }

/** A card that says anything. */
export const saidCard = <Card extends Pick<AttackCard, "counts" | "calls" | "lost">>(card: Card | undefined) => card && (card.counts.length || card.calls.length || card.lost.length) ? card : undefined;

/** The numbers of one attack, with why where anything changes them. A spell's attack roll is the spell's own. */
export function pcAttackNumbers({ attack, reasons = [], items, with: kinds, row, complete }: PcPlainAttack, shared: PcSharedHits, context: PcHitContext, cantripMultiplier = 1) {
  const { roll } = attack;
  const question = (typed: HitQuestion["attack"]["typed"]): HitQuestion => ({
    attack: { id: roll.kind === "spell" ? spellAttackId(roll.sourceId, roll.spellId) : attack.id, with: kinds, ...(row !== undefined && { item: row && row.itemId }),
      ...(kinds.includes("meleeWeapon") && (row ? pcWeaponHas(row, "thrown") : attack.properties?.some(property => isProperty(property, "thrown"))) && { thrown: true }), abilities: roll.kind === "attack" ? [roll.ability] : [], typed },
    reasons: [...reasons, ...items ?? shared.items, ...shared.others], number: numberOf(context),
  });
  const typed = complete && "numbers";
  const hit = roll.kind === "attack" ? attackNumber(
    roll.override ?? context.abilities[roll.ability] + (roll.proficient ? context.proficiency : 0) + (roll.adjustment ?? 0),
    question(roll.override === undefined ? typed : "total")) : undefined;
  const own = attack.damage.map(({ dice, flat = 0, ability, expression, type }): DamagePart => expression !== undefined ? { dice: [], flat: 0, type } : {
    dice: dice ? [{ count: dice.count * (dice.cantripScaling === "dice" ? cantripMultiplier : 1), sides: dice.sides }] : [],
    flat: flat + (ability ? context.abilities[ability] : 0), type,
  });
  // A save or a roll in words is no attack that the sheet knows.
  const words = attack.damage[0]?.expression;
  const damage: DamageCard = roll.kind === "attack" || roll.kind === "spell"
    ? damageNumbers(own, question(words !== undefined && !SUM.test(words) ? "total" : typed)) : { parts: own, counts: [], calls: [], lost: [] };
  const damageValues = damage.parts.map((part, index): PcDamageValue => {
    const printed = attack.damage[index], value = damageText(part);
    return {
      ...value, ...(printed?.expression !== undefined && { expression: withAdded(printed.expression, part.flat, part.dice) }),
      beams: printed?.dice?.cantripScaling === "beams" ? cantripMultiplier : undefined,
    };
  });
  const why: Omit<DamageCard, "parts"> & Partial<Pick<DamageCard, "parts">> = { ...damage };
  delete why.parts;
  const cards: Pick<PcCalculatedAttack, "attackCard" | "damageCard"> = { ...(saidCard(hit) && { attackCard: hit }), ...(saidCard(why) && { damageCard: why }) };
  return { hit, damage, damageValues, cards };
}

/** An attack written down for good, with its item and style inside. For a weapon that links to no item. */
export function pcCompleteAttack(plain: PcPlainAttack, shared: PcSharedHits, context: PcHitContext): PcAttack {
  const { attack } = plain, { roll } = attack;
  if (roll.kind !== "attack") return attack;
  const stored = ({ later, running }: HitReason) => !later && !running;
  const { hit, damage } = pcAttackNumbers(plain, { items: shared.items.filter(stored), others: shared.others.filter(stored) }, context);
  const adjustment = hit!.total - context.abilities[roll.ability] - (roll.proficient ? context.proficiency : 0);
  return {
    ...attack, roll: { ...roll, ...(adjustment ? { adjustment } : {}) },
    damage: damage.parts.map(({ dice, flat: total, type = "" }, index) => {
      const written = attack.damage[index];
      if (!written) return { type, ...(dice[0] && { dice: dice[0] }), ...(total ? { flat: total } : {}) };
      if (written.expression !== undefined) return { ...written, expression: withAdded(written.expression, total, dice) };
      const part = { ...written }, flat = total - (written.ability ? context.abilities[written.ability] : 0);
      if (flat) part.flat = flat;
      else delete part.flat;
      return part;
    }),
  };
}

/** The attack roll of a spell. `own`: undefined where nothing says how it is rolled. Not every spell says with which ability. */
export function pcSpellAttack(
  own: number | undefined, { override, ability }: { override?: number; ability?: PcAbility }, reasons: readonly HitReason[], context: PcHitContext,
): AttackCard | undefined {
  const number = override ?? own;
  return number === undefined ? undefined : attackNumber(number, {
    attack: { id: "spell", with: SPELL_ATTACK, abilities: ability ? [ability] : ABILITY_KEYS, ...(override !== undefined && { typed: "total" }) }, reasons, number: numberOf(context),
  });
}
