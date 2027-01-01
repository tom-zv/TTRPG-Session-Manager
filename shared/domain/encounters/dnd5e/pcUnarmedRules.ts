import type { PcAbility, PcAttack, PcAttackId, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { isPcModelWeapon, PC_MODEL_WEAPONS, pcModelWeaponAttack, pcModelWeaponFollowsClass, pcModelWeaponHits, type PcModelWeapon } from "./pcModelWeapons.js";
import { fightsAsMonk, heldWeapons, type ExtraMonkWeapons, type PcWeaponRule } from "./pcWeaponRules.js";

// The unarmed strikes and natural attacks held features give. An option names its rule by ID, a mark holds only that ID, and
// the attack itself is made here, as with PC_WEAPON_RULES. Changed rules need a new ID.

/** Attacks a record prints by name, each a line of its own. */
interface NaturalAttack {
  name: string;
  die: number;
  type: string;
  /** The ability printed for the attack roll and for the damage. Without one: the unarmed strike's, normally Strength. */
  attack?: "con" | "finesse";
  damage?: "con" | "finesse";
  /** Unless this is a weapon, the named attack makes an Unarmed Strike. */
  weapon?: "simple" | "martial";
  properties?: string[];
  notes?: string;
}
const NATURAL_ATTACKS = {
  talons4: { name: "Talons", die: 4, type: "slashing" },
  talons6: { name: "Talons", die: 6, type: "slashing" },
  claws4: { name: "Claws", die: 4, type: "slashing" },
  claws6: { name: "Claws", die: 6, type: "slashing" },
  hooves4: { name: "Hooves", die: 4, type: "bludgeoning" },
  hooves6: { name: "Hooves", die: 6, type: "bludgeoning" },
  ram4: { name: "Ram", die: 4, type: "bludgeoning" },
  ram6: { name: "Ram", die: 6, type: "bludgeoning" },
  horns6: { name: "Horns", die: 6, type: "piercing" },
  /** PSA p19. */
  horns6Bludgeoning: { name: "Horns", die: 6, type: "bludgeoning" },
  bite4: { name: "Bite", die: 4, type: "piercing" },
  bite6: { name: "Bite", die: 6, type: "piercing" },
  /** MPMM p26. */
  bite6Slashing: { name: "Bite", die: 6, type: "slashing" },
  /** GGR p20: the appendages' own unarmed strike. */
  grapplingAppendage6: { name: "Grappling Appendage", die: 6, type: "bludgeoning", notes: "Can try to grapple as a bonus action after a hit" },
  constrict6: { name: "Constrict", die: 6, type: "bludgeoning" },
  /** RHW p28: an Unarmed Strike with Constitution for its damage alone. */
  vampiricBiteDamage: { name: "Vampiric Bite", die: 4, type: "piercing", damage: "con" },
  /** VRGR p16: a simple melee weapon with Constitution for both rolls. */
  vampiricBite: { name: "Vampiric Bite", die: 4, type: "piercing", attack: "con", damage: "con", weapon: "simple" },
  /** UATheMysticClass p7: a martial melee weapon with Finesse and Light. */
  psychicKnives: {
    name: "Psychic Knives", die: 8, type: "psychic", attack: "finesse", damage: "finesse", weapon: "martial",
    properties: ["Finesse", "Light"], notes: "Needs empty hands",
  },
} satisfies Record<string, NaturalAttack>;
/** GGR p20: a Dexterity save against 8 + Constitution + proficiency, 2d10 acid at level 5, 3d10 at 11 and 4d10 at 17: as a cantrip of one die. */
const ACID_SPIT = {
  name: "Acid Spit", timing: "action", roll: { kind: "save", ability: "con" }, range: "30 ft.",
  damage: [{ type: "acid", dice: { count: 1, sides: 10, cantripScaling: "dice" } }], notes: "Dexterity save, no damage on a success",
} satisfies Omit<PcAttack, "id">;
type NaturalRule = keyof typeof NATURAL_ATTACKS;
const isNatural = (rule: PcUnarmedRule): rule is NaturalRule => Object.hasOwn(NATURAL_ATTACKS, rule);

/** Model weapons, Acid Spit and both kinds of separate weapon share the prefix but aren't Unarmed Strikes. */
const strikes = new Set(["unarmed:strike", ...Object.entries(NATURAL_ATTACKS)
  .filter(([, attack]) => !("weapon" in attack)).map(([rule]) => "unarmed:" + rule)]);
export const isPcUnarmedStrike = (id: PcAttackId) => strikes.has(id);

/** Changes to the plain unarmed strike, which all of them share in one line. */
const STRIKE_RULES = [
  /** Martial Arts die (XPHB p101): 1d6, 1d8 at Monk level 5, 1d10 at 11, 1d12 at 17. */
  "monk2024",
  /** Martial Arts (PHB p76): 1d4, 1d6 at Monk level 5, 1d8 at 11, 1d10 at 17. */
  "monk2014",
  /** Bardic Damage (XPHB p64): without armor and shield, Dexterity to hit and the Bardic Inspiration die plus Dexterity. */
  "bardicDamage",
  /** Unarmed Fighting (TCE p42, XPHB p210): 1d6, or 1d8 with no weapon and no shield in hand. */
  "unarmedFighting",
  /** Tavern Brawler (PHB p170, XPHB p202): 1d4. */
  "tavernBrawler",
  /** Feral Pounce (RHW p30): slashing instead of bludgeoning. */
  "slashing",
] as const;

export type PcUnarmedRule = typeof STRIKE_RULES[number] | NaturalRule | PcModelWeapon | "acidSpit";
export const PC_UNARMED_RULES: readonly PcUnarmedRule[] = [...STRIKE_RULES, ...Object.keys(NATURAL_ATTACKS) as NaturalRule[], ...PC_MODEL_WEAPONS, "acidSpit"];
export const isPcUnarmedRule = (id: string): id is PcUnarmedRule => PC_UNARMED_RULES.some(rule => rule === id);

/** The held rules, each with the level of the class that gives it: 0 where no class does. */
export type PcUnarmedRules = ReadonlyMap<PcUnarmedRule, number>;

const DIE_BY_LEVEL = {
  monk2024: [[17, 12], [11, 10], [5, 8], [1, 6]],
  monk2014: [[17, 10], [11, 8], [5, 6], [1, 4]],
  bardicDamage: [[15, 12], [10, 10], [5, 8], [1, 6]],
} as const;
const dieAt = (rule: keyof typeof DIE_BY_LEVEL, rules: PcUnarmedRules): number | undefined => {
  const held = rules.get(rule);
  // Martial Arts prints its first die itself, so a holder without a Monk level has it. Bardic Damage uses the Bard's die.
  const at = held === undefined ? 0 : rule === "bardicDamage" ? held : Math.max(1, held);
  return DIE_BY_LEVEL[rule].find(([level]) => at >= level)?.[1];
};

/** A Monk rule's Martial Arts die at a level of its class. */
export const pcMartialArtsDieAt = (rule: "monk2024" | "monk2014", level: number): number | undefined =>
  DIE_BY_LEVEL[rule].find(([from]) => level >= from)?.[1];

/** Whether a rule's die grows with the class that gives it. */
export const pcUnarmedDieFollowsClass = (rule: PcUnarmedRule): boolean =>
  Object.hasOwn(DIE_BY_LEVEL, rule) || (isPcModelWeapon(rule) && pcModelWeaponFollowsClass(rule));

const MONKS = ["monk2024", "monk2014"] as const;
/** The Martial Arts die the holder may roll now for an unarmed strike or a Monk weapon. */
export function pcMartialArtsDie(
  rules: PcUnarmedRules, rows: readonly PcInventoryRow[], unarmored: boolean, dedicated?: ExtraMonkWeapons,
): number | undefined {
  const dice = MONKS.flatMap(rule => fightsAsMonk(rule, rows, unarmored, dedicated) ? dieAt(rule, rules) ?? [] : []);
  return dice.length ? Math.max(...dice) : undefined;
}

/** What worn armor adds to the weapons built into it. */
export const pcBuiltInHits = (rules: PcUnarmedRules = new Map()): HitReason[] =>
  [...rules].flatMap(([rule, level]) => isPcModelWeapon(rule) ? pcModelWeaponHits(rule, level) : []);

export interface PcUnarmedHolder {
  rows: readonly PcInventoryRow[];
  weaponRules: ReadonlySet<PcWeaponRule>;
  abilities: Record<PcAbility, number>;
  armor: boolean;
  shield: boolean;
  /** Whether simple weapons are trained. */
  simpleWeapons: boolean;
  /** Something in use adds to unarmed strikes, so there is one to add to. */
  plain?: boolean;
  /** The dedicated weapon and the held Kensei weapons, which count as Monk weapons. */
  dedicated?: ExtraMonkWeapons;
}

/**
 * One attack per printed natural attack, and one for the plain unarmed strike when a held feature or an item changes it, with the damage
 * that is highest on average. Everyone is proficient with these; the weapons of worn armor (`pcModelWeapons.ts`) are simple
 * weapons and need the armor. None is saved. Names and notes never say which feature gives an attack:
 * it can be hidden from the player.
 */
export function pcUnarmedAttacks(rules: PcUnarmedRules, { rows, weaponRules, abilities, armor, shield, simpleWeapons, plain, dedicated }: PcUnarmedHolder): PcAttack[] {
  const unarmored = !armor && !shield;
  const best = (...allowed: PcAbility[]) => allowed.reduce((held, next) => abilities[next] > abilities[held] ? next : held);
  // The Monk's Dexterity for unarmed strikes comes with that for Monk weapons, under the same condition.
  const dexterous = MONKS.some(rule => weaponRules.has(rule) && fightsAsMonk(rule, rows, unarmored, dedicated));
  const bard = rules.has("bardicDamage") && unarmored;
  const toHit = best("str", ...(dexterous || bard ? ["dex" as const] : []));
  const toDamage = best("str", ...(dexterous ? ["dex" as const] : []));
  const attack = (id: string, name: string, ability: PcAbility, damage: PcAttack["damage"][number], more: Partial<PcAttack> = {}): PcAttack => ({
    id: `unarmed:${id}` as PcAttackId, name, timing: "action", roll: { kind: "attack", ability, proficient: true }, damage: [damage], ...more,
  });

  const attacks: PcAttack[] = [];
  const martial = pcMartialArtsDie(rules, rows, unarmored, dedicated);
  if (STRIKE_RULES.some(rule => rules.has(rule)) || (plain && ![...rules.keys()].some(rule => isPcUnarmedStrike(`unarmed:${rule}` as PcAttackId)))) {
    const emptyHands = heldWeapons(rows).length === 0 && !shield;
    const options: { die?: number; ability: PcAbility; note?: string }[] = [{ ability: toDamage }];
    if (rules.has("tavernBrawler")) options.push({ die: 4, ability: toDamage });
    if (rules.has("unarmedFighting")) options.push(emptyHands
      ? { die: 8, ability: toDamage, note: "1d6 while holding a weapon or shield" } : { die: 6, ability: toDamage, note: "1d8 without a weapon or shield in hand" });
    if (martial) options.push({ die: martial, ability: toDamage });
    const bardic = bard ? dieAt("bardicDamage", rules) : undefined;
    if (bardic) options.push({ die: bardic, ability: "dex" });
    const average = ({ die, ability }: typeof options[number]) => (die ? (die + 1) / 2 : 1) + abilities[ability];
    const { die, ability, note } = options.reduce((held, next) => average(next) > average(held) ? next : held);
    const limited = (rules.has("bardicDamage") && !bard) || MONKS.some(rule => rules.has(rule) && !fightsAsMonk(rule, rows, unarmored, dedicated));
    const notes = [...(note ? [note] : []), ...(limited ? ["Limited by worn armor, a shield or an equipped weapon"] : [])];
    attacks.push(attack("strike", "Unarmed Strike", toHit, {
      type: rules.has("slashing") ? "slashing" : "bludgeoning", ...(die ? { dice: { count: 1, sides: die } } : { flat: 1 }), ability,
    }, notes.length ? { notes: notes.join(". ") } : {}));
  }
  const abilityOf = (printed: NaturalAttack["attack"], usual: PcAbility) =>
    printed === "finesse" ? best("str", "dex") : printed ?? usual;
  for (const rule of [...rules.keys()].filter(isNatural)) {
    const natural: NaturalAttack = NATURAL_ATTACKS[rule];
    const asMonk = (ability: PcAbility) => natural.weapon === "simple" && dexterous ? best(ability, "dex") : ability;
    // The RHW bite replaces the strike's entire damage with 1d4 + Con. The VRGR bite is a Monk weapon.
    const canScale = natural.weapon === "simple" || (!natural.weapon && !natural.damage && rules.has("monk2024"));
    const die = canScale && martial ? Math.max(natural.die, martial) : natural.die;
    attacks.push(attack(rule, natural.name, asMonk(abilityOf(natural.attack, toHit)),
      { type: natural.type, dice: { count: 1, sides: die }, ability: asMonk(abilityOf(natural.damage, toDamage)) },
      { ...(natural.properties ? { properties: [...natural.properties] } : {}), ...(natural.notes ? { notes: natural.notes } : {}) }));
  }
  for (const [rule, level] of armor ? rules : []) {
    if (isPcModelWeapon(rule)) attacks.push(pcModelWeaponAttack(rule, level, abilities, simpleWeapons));
  }
  if (rules.has("acidSpit")) attacks.push({ id: "unarmed:acidSpit" as PcAttackId, ...ACID_SPIT });
  return attacks;
}
