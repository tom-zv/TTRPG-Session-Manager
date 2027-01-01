import type { HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { isHitChange, weaponBonus, type HitChange } from "shared/domain/dnd5e/statChange.js";
import type { PcAbility, PcAttack, PcInventoryRow, PcInventoryRowId } from "shared/DTO/pcSheets/types.js";

// What held features change about the attack of an equipped weapon. An option names its rule by ID and the rule lives here,
// as with PC_ARMOR_FORMULAS: a mark holds only the ID, so it reads the same where the option is hidden, and two printings
// of one rule count once. Changed rules need a new ID.
export const PC_WEAPON_RULES = [
  /** XPHB p101: Dexterity with simple melee weapons and martial melee weapons that have the Light property. */
  "monk2024",
  /** PHB p76: Dexterity with shortswords and simple melee weapons without the Heavy or Two-Handed property. */
  "monk2014",
  /** Battle Ready (TCE p18, EFA p18): Intelligence with a magic weapon. */
  "magicIntelligence",
  /** Revenant Blade (ERLW p22): a double-bladed scimitar has the Finesse property. */
  "revenantBlade",
  /** PHB p72, XPHB p209: +2 to attack rolls with ranged weapons. A thrown melee weapon is none. */
  "archery",
  /** PHB p72, XPHB p209: +2 damage with a melee weapon in one hand and no other weapon. A shield is allowed. */
  "dueling",
  /** TCE p42, XPHB p210: +2 damage when a weapon with the Thrown property hits with a ranged attack. */
  "thrownWeapon",
  /** Aura of Hate (DMG p97): Charisma, at least 1, on melee weapon damage. Only the Paladin's own. */
  "auraOfHate",
  // The four below apply to the weapon marked as `build.pactWeaponId` alone (`pcMarkedWeaponAttack`).
  /** Pact of the Blade (XPHB p156): proficiency, and Charisma in place of the usual ability. */
  "pactBlade",
  /** Pact of the Blade (PHB p107): proficiency. */
  "pactBlade2014",
  /** Improved Pact Weapon (XGE p57): +1 to attack and damage, unless the weapon has a bonus of its own. */
  "improvedPactWeapon",
  /** Hex Warrior (XGE p55): Charisma with one weapon the holder is proficient with and without Two-Handed. */
  "hexWarrior",
  /** Dedicated Weapon (TCE p48): the weapon marked as `build.dedicatedWeaponId` counts as a Monk weapon. */
  "dedicatedWeapon",
] as const;
export type PcWeaponRule = typeof PC_WEAPON_RULES[number];
/** The rules that add a number to an attack, each a reason of its own. An attack added from Gear stores none of them. */
export const PC_WEAPON_BONUS_RULES: ReadonlySet<PcWeaponRule> = new Set(["archery", "dueling", "thrownWeapon", "auraOfHate"]);
export const isPcWeaponRule = (id: string): id is PcWeaponRule => PC_WEAPON_RULES.some(rule => rule === id);

/** A property by name, with or without its detail: "Thrown", "Two-Handed (unless mounted)". */
export const isProperty = (property: string, name: string): boolean => property.toLowerCase().split(" (")[0].trim() === name;
export const pcWeaponHas = (row: PcInventoryRow, name: string): boolean =>
  row.rules?.weapon?.properties?.some(property => isProperty(property, name)) ?? false;
/** The catalog's name for the item, which a renamed row keeps. */
const itemName = (row: PcInventoryRow): string => row.rules?.weapon?.name ?? row.name;

/**
 * A firearm, by the ammunition its record names: "Ammunition (firearm bullet)", "(renaissance bullet)", "(modern bullet)" or
 * "(energy cell)". Upstream's own `firearm` flag does not reach the row, and every firearm of the DMG, XDMG and PHB has one.
 */
export const isFirearm = (row: PcInventoryRow): boolean =>
  row.rules?.weapon?.properties?.some(property => /^ammunition \((?!sling\b).*\b(?:bullet|energy cell)s?\)/i.test(property)) ?? false;

export const isRangedWeapon = (row: PcInventoryRow): boolean => row.rules?.category === "ranged weapon";
/** A magic staff is a simple melee weapon with its own category. */
export const isMeleeWeapon = (row: PcInventoryRow): boolean =>
  row.rules?.category === "melee weapon" || (!isRangedWeapon(row) && row.rules?.weapon?.weaponCategory !== undefined);

/** A number that an item always adds to attack or damage rolls with itself. */
export const isOwnBonus = (effect: { kind: string; to?: unknown }): boolean =>
  isHitChange(effect) && typeof effect.amount === "number" && effect.when === undefined && (effect.only?.with?.includes("this") ?? false);

/**
 * Whether an item record says its weapon is magic: any rarity but `none` and `unknown` (upstream has `unknown (magic)` for a
 * magic item of no printed rarity), attunement, or an attack bonus of its own. A silvered PHB weapon is none of these.
 */
const isMagic = (row: PcInventoryRow): boolean => !["none", "unknown"].includes(row.rules?.weapon?.rarity ?? "none")
  || row.rules?.requiresAttunement === true
  || (row.rules?.effects?.some(isOwnBonus) ?? false);

const MONK_WEAPONS = {
  monk2024: row => isMeleeWeapon(row) && (row.rules?.weapon?.weaponCategory === "simple"
    || (row.rules?.weapon?.weaponCategory === "martial" && pcWeaponHas(row, "light"))),
  monk2014: row => isMeleeWeapon(row) && (/\bshortsword\b/i.test(itemName(row))
    || (row.rules?.weapon?.weaponCategory === "simple" && !pcWeaponHas(row, "heavy") && !pcWeaponHas(row, "two-handed"))),
} satisfies Partial<Record<PcWeaponRule, (row: PcInventoryRow) => boolean>>;

/** The equipped weapons. An equipped weapon counts as held. */
export const heldWeapons = (rows: readonly PcInventoryRow[]) => rows.filter(isInHand);

export type ExtraMonkWeapons = PcInventoryRowId | ReadonlySet<PcInventoryRowId>;

const isMonkWeapon = (rule: keyof typeof MONK_WEAPONS, row: PcInventoryRow, extra?: ExtraMonkWeapons) =>
  (typeof extra === "string" ? row.rowId === extra : extra?.has(row.rowId)) || MONK_WEAPONS[rule](row);

/**
 * Whether a Monk's benefits hold: no armor, no shield, and no equipped weapon but Monk weapons. Unarmed counts.
 * Includes Kensei and Dedicated Weapon types, plus damage-less weapons such as nets in the check.
 */
export const fightsAsMonk = (
  rule: keyof typeof MONK_WEAPONS, rows: readonly PcInventoryRow[], unarmored: boolean, extra?: ExtraMonkWeapons,
): boolean => unarmored && heldWeapons(rows).every(row => isMonkWeapon(rule, row, extra));

/** A PHB Net has no damage, so no weapon rules, and is still a weapon in hand. */
const isInHand = (row: PcInventoryRow): boolean =>
  !!row.equipped && (row.rules?.weapon !== undefined || row.rules?.category === "melee weapon" || row.rules?.category === "ranged weapon");

/** A Lance takes two hands on foot (PHB: its Special property; XPHB: "Two-Handed (unless mounted)"). */
const isLance = (row: PcInventoryRow): boolean => /\blance\b/i.test(itemName(row))
  && (pcWeaponHas(row, "special") || (row.rules?.weapon?.properties?.some(property => /\(unless mounted\)/i.test(property)) ?? false));

/**
 * One melee weapon in one hand. A row of several is a pair in hand, unless it is a supply to throw: Light ones are the two of
 * two-weapon fighting. A Lance does not count: the sheet does not know who is mounted, so it only gets a note.
 */
const isDueling = (row: PcInventoryRow, rows: readonly PcInventoryRow[]): boolean =>
  isMeleeWeapon(row) && !pcWeaponHas(row, "two-handed") && !isLance(row)
  && rows.filter(isInHand).length === 1 && (row.quantity === 1 || (pcWeaponHas(row, "thrown") && !pcWeaponHas(row, "light")));

/** The average of "2d6". Damage in other words counts as more than any die, so nothing replaces it. */
function averageRoll(dice: string | undefined): number {
  const match = /^(\d+)(?:d(\d+))?$/.exec(dice?.replaceAll(" ", "") ?? "");
  return match ? Number(match[1]) * (match[2] ? (Number(match[2]) + 1) / 2 : 1) : Infinity;
}

/** Whether a held rule makes a weapon the pact weapon, so the sheet offers the mark. */
export const hasPcPactRule = (rules: ReadonlySet<PcWeaponRule>): boolean =>
  rules.has("pactBlade") || rules.has("pactBlade2014") || rules.has("improvedPactWeapon");

export interface PcWeaponMarkEffect {
  /** Charisma competes with the weapon's usual abilities. */
  charisma?: boolean;
  proficient?: boolean;
  /** An infusion makes the weapon magic for a holder who may use Intelligence with one: it competes with the ability used. */
  magicIntelligence?: boolean;
  /** The weapon counts as a Monk weapon now: its usual abilities compete, and `die` replaces the weapon's own dice (`own`). */
  monk?: { die?: number; own: string };
}

/**
 * A marked weapon's attack as the sheet calculates it. The stored attack is never changed. `usual`: the abilities the weapon
 * may use without a mark that gives Charisma (`pcWeaponUse`), or Strength and Dexterity for an attack of no item. A stored
 * ability outside them is the player's own and stays, as a typed total does: except Strength or Dexterity, which the sheet
 * stores itself and which may not be usual just now (a Monk in armor). Other stored dice than the weapon's own stay too.
 */
export function pcMarkedWeaponAttack(
  attack: PcAttack, { charisma, proficient, magicIntelligence, monk }: PcWeaponMarkEffect, usual: readonly PcAbility[], abilities: Record<PcAbility, number>,
): PcAttack {
  const { roll } = attack;
  if (roll.kind !== "attack") return attack;
  const stored = roll.ability;
  const offered = [...charisma || monk ? usual : [], ...charisma ? ["cha" as const] : [], ...magicIntelligence ? ["int" as const] : []];
  const ability = offered.length > 0 && (offered.includes(stored) || stored === "str" || stored === "dex")
    ? offered.reduce((best, candidate) => abilities[candidate] > abilities[best] ? candidate : best, stored) : stored;
  return {
    ...attack,
    roll: { ...roll, ability, proficient: roll.proficient || !!proficient },
    // The weapon's own damage comes first.
    damage: attack.damage.map((part, index) => {
      const own = part.ability === stored ? { ...part, ability } : part;
      if (index > 0 || own.expression !== undefined || !monk?.die) return own;
      if (own.dice && `${own.dice.count}d${own.dice.sides}` === monk.own.replaceAll(" ", "")) return { ...own, dice: { count: 1, sides: monk.die } };
      if (!own.dice && own.flat !== undefined && /^\d+$/.test(monk.own)) {
        return { ...own, dice: { count: 1, sides: monk.die }, flat: own.flat - Number(monk.own) };
      }
      return own;
    }),
  };
}

export interface PcWeaponUse {
  /** The abilities the attack may use, its usual one first. */
  abilities: PcAbility[];
  /** Properties a rule gives this weapon for its holder. */
  properties: string[];
  /** The styles that add to this weapon as it is held now. */
  styles: HitReason[];
  /** The sides of one die the holder may roll instead of the weapon's own damage dice. */
  die?: number;
  /** How another use of the weapon differs, for the attack's notes. */
  notes: string[];
}

const addRow = (to: HitChange["to"], amount: HitChange["amount"], kind: NonNullable<NonNullable<HitChange["only"]>["with"]>[number]): HitChange =>
  ({ kind: "add", to, amount, only: { with: [kind] } });
const own = (rule: PcWeaponRule, source: string, ...rows: HitChange[]): HitReason => ({ source, id: `weapon:${rule}`, rows });
const IMPROVED_PACT_WEAPON = own("improvedPactWeapon", "Improved Pact Weapon", ...weaponBonus(1));
export const pcPactWeaponHit = (attack: string): HitReason => ({ ...IMPROVED_PACT_WEAPON, attack, later: true });

/** The rules that hold for every attack of a kind, whichever weapon it is. */
export const pcStyleHits = (rules: ReadonlySet<PcWeaponRule> = new Set()): HitReason[] => [
  ...rules.has("archery") ? [own("archery", "Archery", addRow("attack", 2, "rangedWeapon"))] : [],
  ...rules.has("auraOfHate") ? [own("auraOfHate", "Aura of Hate", addRow("damage", { of: "cha", atLeast: 1 }, "meleeWeapon"))] : [],
];

/**
 * How the holder uses one equipped weapon. `unarmored`: no armor worn and no shield held. A Monk's benefits need that and
 * "wielding only Monk weapons", so another equipped weapon ends them.
 * `martialArtsDie`: the die a Monk may roll now in place of a Monk weapon's own.
 * A note names what changes, not the feature, which can be hidden from the player.
 */
export function pcWeaponUse(
  row: PcInventoryRow, rows: readonly PcInventoryRow[], rules: ReadonlySet<PcWeaponRule>, unarmored: boolean, martialArtsDie?: number,
  dedicated?: ExtraMonkWeapons,
): PcWeaponUse {
  const properties = rules.has("revenantBlade") && /\bdouble-bladed scimitar\b/i.test(itemName(row)) && !pcWeaponHas(row, "finesse") ? ["Finesse"] : [];
  const abilities: PcAbility[] = isRangedWeapon(row) ? ["dex"] : ["str"];
  if (pcWeaponHas(row, "finesse") || properties.length > 0) abilities.push("dex");
  for (const rule of ["monk2024", "monk2014"] as const) {
    if (rules.has(rule) && fightsAsMonk(rule, rows, unarmored, dedicated)) abilities.push("dex");
  }
  if (rules.has("magicIntelligence") && isMagic(row)) abilities.push("int");
  const dueling = rules.has("dueling") && isDueling(row, rows);
  const mounted = rules.has("dueling") && isLance(row) && row.quantity === 1 && rows.filter(isInHand).length === 1;
  const thrown = rules.has("thrownWeapon") && pcWeaponHas(row, "thrown");
  const higher = (dice: string | undefined) => martialArtsDie !== undefined && (martialArtsDie + 1) / 2 > averageRoll(dice);
  const damageDice = row.rules?.weapon?.damage;
  const die = higher(damageDice?.dice) ? martialArtsDie : undefined;
  // A die as big as the two-handed one leaves nothing for a second hand to add.
  const twoHanded = die && (die + 1) / 2 >= averageRoll(damageDice?.versatileDice) ? undefined : damageDice?.versatileDice;
  return {
    abilities, properties, ...(die ? { die } : {}),
    styles: [
      ...dueling ? [own("dueling", "Dueling", addRow("damage", 2, "this"))] : [],
      // A ranged weapon with Thrown, such as a dart, makes no other attack.
      ...thrown && isRangedWeapon(row) ? [own("thrownWeapon", "Thrown Weapon Fighting", addRow("damage", 2, "this"))] : [],
    ].map(style => ({ ...style, attack: `item:${row.rowId}` })),
    notes: [
      ...(twoHanded ? [`Two-handed: ${twoHanded}${dueling ? ", without the +2 for one hand" : ""}`] : []),
      ...(thrown && !isRangedWeapon(row) ? ["Thrown: +2 damage"] : []),
      ...(mounted ? ["Mounted: +2 damage"] : []),
    ],
  };
}
