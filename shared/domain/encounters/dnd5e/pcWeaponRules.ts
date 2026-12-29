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
/** The rules that add a number to a weapon's own attack. An attack added from Gear stores none of them. */
export const PC_WEAPON_BONUS_RULES: ReadonlySet<PcWeaponRule> = new Set(["archery", "dueling", "thrownWeapon", "auraOfHate"]);
export const isPcWeaponRule = (id: string): id is PcWeaponRule => PC_WEAPON_RULES.some(rule => rule === id);

/** A property by name, with or without its detail: "Thrown", "Two-Handed (unless mounted)". */
export const pcWeaponHas = (row: PcInventoryRow, name: string): boolean =>
  row.rules?.weapon?.properties?.some(property => property.toLowerCase().split(" (")[0].trim() === name) ?? false;
/** The catalog's name for the item, which a renamed row keeps. */
const itemName = (row: PcInventoryRow): string => row.rules?.weapon?.name ?? row.name;

/**
 * A firearm, by the ammunition its record names: "Ammunition (firearm bullet)", "(renaissance bullet)", "(modern bullet)" or
 * "(energy cell)". Upstream's own `firearm` flag does not reach the row, and every firearm of the DMG, XDMG and PHB has one.
 */
export const isFirearm = (row: PcInventoryRow): boolean =>
  row.rules?.weapon?.properties?.some(property => /^ammunition \((?!sling\b).*\b(?:bullet|energy cell)s?\)/i.test(property)) ?? false;

const isRanged = (row: PcInventoryRow): boolean => row.rules?.category === "ranged weapon";
/** A magic staff is a simple melee weapon with its own category. */
export const isMelee = (row: PcInventoryRow): boolean =>
  row.rules?.category === "melee weapon" || (!isRanged(row) && row.rules?.weapon?.weaponCategory !== undefined);

/**
 * Whether an item record says its weapon is magic: any rarity but `none` and `unknown` (upstream has `unknown (magic)` for a
 * magic item of no printed rarity), attunement, or an attack bonus of its own. A silvered PHB weapon is none of these.
 */
const isMagic = (row: PcInventoryRow): boolean => !["none", "unknown"].includes(row.rules?.weapon?.rarity ?? "none")
  || row.rules?.requiresAttunement === true
  || (row.rules?.effects?.some(effect => effect.kind === "attack") ?? false);

const MONK_WEAPONS = {
  monk2024: row => isMelee(row) && (row.rules?.weapon?.weaponCategory === "simple"
    || (row.rules?.weapon?.weaponCategory === "martial" && pcWeaponHas(row, "light"))),
  monk2014: row => isMelee(row) && (/\bshortsword\b/i.test(itemName(row))
    || (row.rules?.weapon?.weaponCategory === "simple" && !pcWeaponHas(row, "heavy") && !pcWeaponHas(row, "two-handed"))),
} satisfies Partial<Record<PcWeaponRule, (row: PcInventoryRow) => boolean>>;

/** The equipped weapons. An equipped weapon counts as held. */
export const heldWeapons = (rows: readonly PcInventoryRow[]) => rows.filter(isInHand);

export type ExtraMonkWeapons = PcInventoryRowId | ReadonlySet<PcInventoryRowId>;

export const isMonkWeapon = (rule: keyof typeof MONK_WEAPONS, row: PcInventoryRow, extra?: ExtraMonkWeapons) =>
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
  isMelee(row) && !pcWeaponHas(row, "two-handed") && !isLance(row)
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
  /** Added to the attack roll and to the damage. */
  extra?: number;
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
  attack: PcAttack, { charisma, proficient, magicIntelligence, extra, monk }: PcWeaponMarkEffect, usual: readonly PcAbility[], abilities: Record<PcAbility, number>,
): PcAttack {
  const { roll } = attack;
  if (roll.kind !== "attack") return attack;
  const stored = roll.ability;
  const offered = [...charisma || monk ? usual : [], ...charisma ? ["cha" as const] : [], ...magicIntelligence ? ["int" as const] : []];
  const ability = offered.length > 0 && (offered.includes(stored) || stored === "str" || stored === "dex")
    ? offered.reduce((best, candidate) => abilities[candidate] > abilities[best] ? candidate : best, stored) : stored;
  return {
    ...attack,
    roll: {
      ...roll, ability, proficient: roll.proficient || !!proficient,
      ...(extra ? { adjustment: (roll.adjustment ?? 0) + extra } : {}),
    },
    // The weapon's own damage comes first: another part of the attack keeps its bonus.
    damage: attack.damage.map((part, index) => {
      let own = part.ability === stored ? { ...part, ability } : part;
      if (index > 0 || own.expression !== undefined) return own;
      if (monk?.die && own.dice && `${own.dice.count}d${own.dice.sides}` === monk.own.replaceAll(" ", "")) {
        own = { ...own, dice: { count: 1, sides: monk.die } };
      } else if (monk?.die && !own.dice && own.flat !== undefined && /^\d+$/.test(monk.own)) {
        own = { ...own, dice: { count: 1, sides: monk.die }, flat: own.flat - Number(monk.own) };
      }
      return extra ? { ...own, flat: (own.flat ?? 0) + extra } : own;
    }),
  };
}

export interface PcWeaponUse {
  /** The abilities the attack may use, its usual one first. */
  abilities: PcAbility[];
  /** Properties a rule gives this weapon for its holder. */
  properties: string[];
  /** Added to the attack roll and to the damage. */
  attack: number;
  damage: number;
  /** The sides of one die the holder may roll instead of the weapon's own damage dice. */
  die?: number;
  /** How another use of the weapon differs, for the attack's notes. */
  notes: string[];
}

/**
 * How the holder uses one equipped weapon. `unarmored`: no armor worn and no shield held. A Monk's benefits need that and
 * "wielding only Monk weapons", so another equipped weapon ends them.
 * `martialArtsDie`: the die a Monk may roll now in place of a Monk weapon's own.
 * A note names what changes, not the feature, which can be hidden from the player.
 */
export function pcWeaponUse(
  row: PcInventoryRow, rows: readonly PcInventoryRow[], rules: ReadonlySet<PcWeaponRule>, unarmored: boolean, charisma: number, martialArtsDie?: number,
  dedicated?: ExtraMonkWeapons,
): PcWeaponUse {
  const properties = rules.has("revenantBlade") && /\bdouble-bladed scimitar\b/i.test(itemName(row)) && !pcWeaponHas(row, "finesse") ? ["Finesse"] : [];
  const abilities: PcAbility[] = isRanged(row) ? ["dex"] : ["str"];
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
    attack: rules.has("archery") && isRanged(row) ? 2 : 0,
    // A ranged weapon with Thrown, such as a dart, makes no other attack.
    damage: (dueling ? 2 : 0) + (thrown && isRanged(row) ? 2 : 0) + (rules.has("auraOfHate") && isMelee(row) ? Math.max(1, charisma) : 0),
    notes: [
      ...(twoHanded ? [`Two-handed: ${twoHanded}${dueling ? ", without the +2 for one hand" : ""}`] : []),
      ...(thrown && !isRanged(row) ? ["Thrown: +2 damage"] : []),
      ...(mounted ? ["Mounted: +2 damage"] : []),
    ],
  };
}
