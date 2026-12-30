import type { PcAbility } from "../../../../DTO/pcSheets/types.js";
import type { BoundUse, UseDefinitionKey, UseDefinitionRef, UseLasting, UseTableFact, UseTargeting } from "./types.js";

/**
 * The reviewed uses, one per exact printing. A `text` is the fingerprint of the whole reviewed wording (`source.ts`), so
 * another printing, an erratum or a house rule never takes these rules. Raise `revision` whenever a rule here changes.
 */

/** Base dice and extra dice per slot level or cantrip tier. */
interface SpellDice {
  sides: number;
  count: number;
  perLevel: number;
}

type SpellResolution =
  | { kind: "restore"; lasting?: never }
  | { kind: "stabilize"; lasting?: never }
  | { kind: "tempHp"; dice: SpellDice; flat: number; flatPerLevel: number; lasting?: never }
  | { kind: "heal"; dice: SpellDice; plus: "castingModifier" }
  | { kind: "attacks"; unit: "Ray" | "Beam"; damageType: string; dice: { count: number; sides: number }; lasting?: never }
  | { kind: "attack"; melee?: boolean; damageType: string; dice: SpellDice; lasting?: UseLasting }
  | { kind: "save"; ability: PcAbility; damage?: { damageType: string; dice: SpellDice; woundedSides?: number; onPass: "half" | "zero" }; lasting?: UseLasting }
  | { kind: "buff"; lasting: UseLasting };

interface Reviewed {
  revision: number;
  name: string;
  book: string;
  text: string;
  timing: BoundUse["timing"];
  applies: boolean;
  /** What the table settles itself, beside anything a sheet adds. */
  byHand?: string[];
}

export interface SpellDefinition extends Reviewed {
  key: UseDefinitionKey;
  level: number;
  targeting: { who: UseTargeting["who"]; max: { base: number; perLevel: number } | null; facts: UseTableFact[] };
  resolution: SpellResolution;
  /** Restricted to a class level choice with the reviewed components. */
  ordinaryClass?: { classes: string[]; components: string };
  /** Other features change its amount or its save, so each is looked for before it is offered. */
  checks?: "healing" | "cold" | "piercing" | "psychic" | "acid" | "radiant" | "fire" | "force" | "lightning" | "thunder" | "necrotic" | "poison";
}

/** One shared roll, an extra die per slot level, and the same type for damage and caster feature checks. */
function saveForHalf(ability: PcAbility, damageType: "cold" | "fire" | "lightning" | "thunder" | "necrotic", count: number, sides: number, lasting?: UseLasting):
  Pick<SpellDefinition, "resolution" | "checks"> {
  return {
    resolution: { kind: "save", ability, ...(lasting && { lasting }), damage: { damageType, dice: { sides, count, perLevel: 1 }, onPass: "half" } },
    checks: damageType,
  };
}

const IGNITION = "Flammable objects that nobody wears or carries start burning.";

export const SPELL_DEFINITIONS: readonly SpellDefinition[] = [
  {
    // PHB 2024 pp. 29, 318
    key: "xphb/spare-the-dying", revision: 1, name: "Spare the Dying", book: "XPHB", level: 0, text: "293yluolchi", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "stabilize" },
  },
  {
    // PHB 2024 pp. 29, 271
    key: "xphb/false-life", revision: 1, name: "False Life", book: "XPHB", level: 1, text: "2bfm6jo2p6f", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "0iym1hdy18w" },
    byHand: ["Check V, S and M (a drop of alcohol or a focus). Temporary HP last until depleted, replaced or you finish a Long Rest."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "tempHp", dice: { count: 2, sides: 4, perLevel: 0 }, flat: 4, flatPerLevel: 5 },
  },
  {
    // PHB 2024 p. 239
    key: "xphb/acid-splash", revision: 1, name: "Acid Splash", book: "XPHB", level: 0, text: "0bk6pobeuwg", timing: "action", applies: true,
    byHand: ["Include every creature in the 5-foot-radius sphere around a point within 60 feet."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "acid", dice: { sides: 6, count: 1, perLevel: 1 }, onPass: "zero" } },
    checks: "acid",
  },
  {
    // PHB 2024 pp. 243, 366
    key: "xphb/arms-of-hadar", revision: 1, name: "Arms of Hadar", book: "XPHB", level: 1, text: "1p2bmzc0mvt", timing: "action", applies: true,
    byHand: ["Include every creature in the 10-foot Emanation. The caster can include themselves. A failed save prevents Reactions until that creature’s next turn starts."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("str", "necrotic", 2, 6, { preset: "core/spells/arms-of-hadar", conditions: [], concentration: false }),
  },
  {
    // PHB 2024 p. 245
    key: "xphb/bane", revision: 1, name: "Bane", book: "XPHB", level: 1, text: "1n0tb1ccf37", timing: "action", applies: true,
    byHand: ["Within 30 feet. Concentration, up to 1 minute. Each affected creature subtracts 1d4 from attack rolls and saving throws."],
    targeting: { who: "creature", max: { base: 3, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "cha", lasting: { preset: "core/spells/bane", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 245
    key: "xphb/barkskin", revision: 1, name: "Barkskin", book: "XPHB", level: 2, text: "0dkq2c2nev8", timing: "bonus action", applies: true,
    byHand: ["Choose a willing creature. For 1 hour, use AC 17 if its AC is lower."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/barkskin", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 247
    key: "xphb/blade-ward", revision: 1, name: "Blade Ward", book: "XPHB", level: 0, text: "230iuu5c8co", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Concentration, up to 1 minute. Outside Use, subtract a fresh 1d4 from each attack roll against you. Resolve modified casts on the sheet."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/blade-ward", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 247
    key: "xphb/bless", revision: 1, name: "Bless", book: "XPHB", level: 1, text: "0v1k69fqzql", timing: "action", applies: true,
    byHand: ["Each target adds 1d4 to its attack rolls and saving throws."],
    targeting: { who: "creature", max: { base: 3, perLevel: 1 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/bless", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 247
    key: "xphb/blight", revision: 1, name: "Blight", book: "XPHB", level: 4, text: "07nqu28o7mm", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    byHand: ["Choose one creature you can see within 30 feet. Plants automatically fail. Resolve noncreature plants and exceptions at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    ...saveForHalf("con", "necrotic", 8, 8),
  },
  {
    // PHB 2024 pp. 238, 248. The caster selects the preset variant in the draft.
    key: "xphb/blindness-deafness", revision: 1, name: "Blindness/Deafness", book: "XPHB", level: 2, text: "0hb0yhx1z82", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric", "Sorcerer", "Wizard"], components: "1i84upx9yz5" },
    byHand: ["Choose visible creatures within 120 feet without Total Cover. Use Effect for different choices or overlapping casts."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "con", lasting: { preset: "core/spells/blindness-deafness", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 248
    key: "xphb/burning-hands", revision: 1, name: "Burning Hands", book: "XPHB", level: 1, text: "04v7jm35ku5", timing: "action", applies: true,
    byHand: ["15-foot cone from the caster. The caster chooses whether to include the origin.", IGNITION],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("dex", "fire", 3, 6),
  },
  {
    // PHB 2024 p. 249
    key: "xphb/chill-touch", revision: 1, name: "Chill Touch", book: "XPHB", level: 0, text: "0y1jytzu7fa", timing: "action", applies: true,
    byHand: ["On a hit the target can’t regain HP until the end of the caster’s next turn. Resolve object attacks at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: {
      kind: "attack", melee: true, damageType: "necrotic", dice: { sides: 10, count: 1, perLevel: 1 },
      lasting: { preset: "core/spells/chill-touch", conditions: [], concentration: false },
    }, checks: "necrotic",
  },
  {
    // PHB 2024 pp. 237, 250, 374
    key: "xphb/circle-of-death", revision: 1, name: "Circle of Death", book: "XPHB", level: 6, text: "0jlst9ju6ux", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "0glh4h23pad" },
    byHand: ["Check for at least 500 GP of crushed black pearl powder. A focus cannot replace it. Keep the powder after casting.",
      "Include every creature in a 60-foot-radius sphere centered within 150 feet. Check Total Cover."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "necrotic", dice: { sides: 8, count: 8, perLevel: 2 }, onPass: "half" } },
    checks: "necrotic",
  },
  {
    // PHB 2024 p. 251
    key: "xphb/color-spray", revision: 1, name: "Color Spray", book: "XPHB", level: 1, text: "11ru5ofz5sv", timing: "action", applies: true,
    byHand: ["15-foot cone from the caster. The caster chooses whether to include the origin. Blinded ends at the end of the caster’s next turn."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    resolution: { kind: "save", ability: "con", lasting: { preset: "core/spells/color-spray", conditions: ["blinded"], concentration: false } },
  },
  {
    // PHB 2024 pp. 253, 361, 364
    key: "xphb/cone-of-cold", revision: 1, name: "Cone of Cold", book: "XPHB", level: 5, text: "00who76buz5", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Sorcerer", "Wizard"], components: "0q9r51185vv" },
    byHand: ["Include every creature in the 60-foot cone from the caster. The caster can include the origin. Check Total Cover.",
      "A creature killed by this damage freezes into a statue until it thaws. Track this at the table."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("con", "cold", 8, 8),
  },
  {
    // PHB 2024 p. 254
    key: "xphb/conjure-barrage", revision: 1, name: "Conjure Barrage", book: "XPHB", level: 3, text: "2dcozo05pae", timing: "action", applies: true,
    byHand: ["Brandish a melee or ranged weapon worth at least 1 CP. Ammunition or a focus alone won’t do. Choose creatures you can see in a 60-foot cone from you."],
    targeting: { who: "creature", max: null, facts: ["area", "sight"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "force", dice: { sides: 8, count: 5, perLevel: 1 }, onPass: "half" } },
    checks: "force",
  },
  {
    // PHB 2024 p. 255
    key: "xphb/conjure-volley", revision: 1, name: "Conjure Volley", book: "XPHB", level: 5, text: "0a1fyiyd5x6", timing: "action", applies: true,
    byHand: ["Brandish a melee or ranged weapon worth at least 1 CP. Ammunition or a focus alone won’t do. Choose creatures you can see in a cylinder 40 feet in radius and 20 feet high, centered within 150 feet."],
    targeting: { who: "creature", max: null, facts: ["range", "area", "sight"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "force", dice: { sides: 8, count: 8, perLevel: 0 }, onPass: "half" } },
    checks: "force",
  },
  {
    // PHB 2024 p. 259
    key: "xphb/cure-wounds", revision: 1, name: "Cure Wounds", book: "XPHB", level: 1, text: "1diala2qtks", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "heal", dice: { sides: 8, count: 2, perLevel: 2 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 260
    key: "xphb/darkvision", revision: 1, name: "Darkvision", book: "XPHB", level: 2, text: "1m5ddbukzui", timing: "action", applies: true,
    byHand: ["Choose a willing creature. It gains Darkvision out to 150 feet for 8 hours."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/darkvision", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 267
    key: "xphb/eldritch-blast", revision: 1, name: "Eldritch Blast", book: "XPHB", level: 0, text: "1iq5wiss7a0", timing: "action", applies: true,
    byHand: ["Ranged spell attacks within 120 feet. Use Damage for additional effects or other attack modifiers."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["range"] },
    resolution: { kind: "attacks", unit: "Beam", damageType: "force", dice: { count: 1, sides: 10 } }, checks: "force",
  },
  {
    // PHB 2024 p. 274
    key: "xphb/fire-bolt", revision: 1, name: "Fire Bolt", book: "XPHB", level: 0, text: "0fa9glxofmm", timing: "action", applies: true,
    byHand: ["Ranged attack within 120 feet. Resolve attacks against objects and any ignition at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "attack", damageType: "fire", dice: { sides: 10, count: 1, perLevel: 1 } }, checks: "fire",
  },
  {
    // PHB 2024 p. 274
    key: "xphb/fireball", revision: 1, name: "Fireball", book: "XPHB", level: 3, text: "1lmehwqb0lo", timing: "action", applies: true,
    byHand: [IGNITION],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    ...saveForHalf("dex", "fire", 8, 6),
  },
  {
    // PHB 2024 p. 276
    key: "xphb/fly", revision: 1, name: "Fly", book: "XPHB", level: 3, text: "1dp36evrtjo", timing: "action", applies: true,
    byHand: ["Choose willing creatures. Concentration, up to 10 minutes. Each gains a Fly Speed of 60 feet and can hover. Check for falling when the spell ends."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/fly", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 282
    key: "xphb/guiding-bolt", revision: 1, name: "Guiding Bolt", book: "XPHB", level: 1, text: "16pcdjtgcgk", timing: "action", applies: true,
    byHand: ["Within 120 feet. On a hit, the next attack against this creature has Advantage until the end of your next turn. End the effect after an attack outside Use."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "attack", damageType: "radiant", dice: { sides: 6, count: 4, perLevel: 1 },
      lasting: { preset: "core/spells/guiding-bolt", conditions: [], concentration: false },
    }, checks: "radiant",
  },
  {
    // PHB 2024 p. 284
    key: "xphb/healing-word", revision: 1, name: "Healing Word", book: "XPHB", level: 1, text: "04dd0ggxnnw", timing: "bonus action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", dice: { sides: 4, count: 2, perLevel: 2 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 285
    key: "xphb/hold-monster", revision: 1, name: "Hold Monster", book: "XPHB", level: 5, text: "0nz7summc3x", timing: "action", applies: true,
    byHand: ["Within 90 feet. Concentration, up to 1 minute. Each Paralyzed creature repeats the Wisdom save at the end of each of its turns."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/hold-monster", conditions: ["paralyzed"], concentration: true } },
  },
  {
    // PHB 2024 p. 286
    key: "xphb/hold-person", revision: 1, name: "Hold Person", book: "XPHB", level: 2, text: "0zirh3vxw67", timing: "action", applies: true,
    targeting: { who: "humanoid", max: { base: 1, perLevel: 1 }, facts: ["range", "sight", "humanoid"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/hold-person", conditions: ["paralyzed"], concentration: true } },
  },
  {
    // PHB 2024 p. 288
    key: "xphb/inflict-wounds", revision: 1, name: "Inflict Wounds", book: "XPHB", level: 1, text: "01vyatwlqka", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    ...saveForHalf("con", "necrotic", 2, 10),
  },
  {
    // PHB 2024 p. 290
    key: "xphb/jump", revision: 1, name: "Jump", book: "XPHB", level: 1, text: "120bq9vpuw7", timing: "bonus action", applies: true,
    byHand: ["Choose willing creatures. For 1 minute, each can use 10 feet of movement to jump up to 30 feet once on each of its turns."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/jump", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 pp. 248, 291
    key: "xphb/lesser-restoration", revision: 1, name: "Lesser Restoration", book: "XPHB", level: 2, text: "2f1xu98ddpr", timing: "bonus action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric", "Druid", "Paladin", "Ranger"], components: "17g64q4awoz" },
    byHand: ["End one condition from Blindness/Deafness, Color Spray or Ray of Sickness. Use the sheet and Effect for other causes or special cures."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "restore" },
  },
  {
    // PHB 2024 p. 292
    key: "xphb/lightning-bolt", revision: 1, name: "Lightning Bolt", book: "XPHB", level: 3, text: "02i1c0xnojq", timing: "action", applies: true,
    byHand: ["Line from the caster, 100 feet long and 5 feet wide. The caster chooses whether to include the origin."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("dex", "lightning", 8, 6),
  },
  {
    // PHB 2024 p. 293
    key: "xphb/longstrider", revision: 1, name: "Longstrider", book: "XPHB", level: 1, text: "0wy9z60hv96", timing: "action", applies: true,
    byHand: ["Add 10 feet to each target’s Speed for 1 hour."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/longstrider", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 296
    key: "xphb/mass-cure-wounds", revision: 1, name: "Mass Cure Wounds", book: "XPHB", level: 5, text: "0m1ealthvnv", timing: "action", applies: true,
    byHand: ["Choose a point you can see within 60 feet, then up to six creatures in a 30-foot-radius sphere around it."],
    targeting: { who: "creature", max: { base: 6, perLevel: 0 }, facts: ["range", "area"] },
    resolution: { kind: "heal", dice: { sides: 8, count: 5, perLevel: 1 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 296
    key: "xphb/mass-healing-word", revision: 1, name: "Mass Healing Word", book: "XPHB", level: 3, text: "0adulrl05nu", timing: "bonus action", applies: true,
    byHand: ["Choose up to six creatures you can see within 60 feet."],
    targeting: { who: "creature", max: { base: 6, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", dice: { sides: 4, count: 2, perLevel: 1 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 306
    key: "xphb/poison-spray", revision: 1, name: "Poison Spray", book: "XPHB", level: 0, text: "0se18j3oost", timing: "action", applies: true,
    byHand: ["Ranged attack against one creature within 30 feet."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "attack", damageType: "poison", dice: { sides: 12, count: 1, perLevel: 1 } }, checks: "poison",
  },
  {
    // PHB 2024 p. 311
    key: "xphb/ray-of-frost", revision: 1, name: "Ray of Frost", book: "XPHB", level: 0, text: "2artz0ozmc0", timing: "action", applies: true,
    byHand: ["Within 60 feet. On a hit reduce Speed by 10 feet until the start of the caster’s next turn."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "attack", damageType: "cold", dice: { sides: 8, count: 1, perLevel: 1 },
      lasting: { preset: "core/spells/ray-of-frost", conditions: [], concentration: false },
    }, checks: "cold",
  },
  {
    // PHB 2024 p. 311. The revised spell has no save after the hit.
    key: "xphb/ray-of-sickness", revision: 1, name: "Ray of Sickness", book: "XPHB", level: 1, text: "18fm4f8hxmz", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "attack", damageType: "poison", dice: { sides: 8, count: 2, perLevel: 1 },
      lasting: { preset: "core/spells/ray-of-sickness", conditions: ["poisoned"], concentration: false },
    }, checks: "poison",
  },
  {
    // PHB 2024 p. 313
    key: "xphb/sacred-flame", revision: 1, name: "Sacred Flame", book: "XPHB", level: 0, text: "1n59z0j9iki", timing: "action", applies: true,
    byHand: ["Choose a creature you can see within 60 feet. Ignore Half Cover and Three-Quarters Cover for this save."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "radiant", dice: { sides: 8, count: 1, perLevel: 1 }, onPass: "zero" } },
    checks: "radiant",
  },
  {
    // PHB 2024 p. 313
    key: "xphb/scorching-ray", revision: 1, name: "Scorching Ray", book: "XPHB", level: 2, text: "2evdffugga9", timing: "action", applies: true,
    byHand: ["Ranged spell attacks within 120 feet. Use Damage for additional effects or other attack modifiers."],
    targeting: { who: "creature", max: { base: 3, perLevel: 1 }, facts: ["range"] },
    resolution: { kind: "attacks", unit: "Ray", damageType: "fire", dice: { count: 2, sides: 6 } }, checks: "fire",
  },
  {
    // PHB 2024 p. 316
    key: "xphb/shatter", revision: 1, name: "Shatter", book: "XPHB", level: 2, text: "04mogbfs3ji", timing: "action", applies: true,
    byHand: ["Include every creature in a 10-foot-radius sphere centered within 60 feet. Constructs save with Disadvantage.",
      "At the table, apply full damage to nonmagical objects nobody wears or carries."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    ...saveForHalf("con", "thunder", 3, 8),
  },
  {
    // PHB 2024 p. 316
    key: "xphb/shield-of-faith", revision: 1, name: "Shield of Faith", book: "XPHB", level: 1, text: "0sd6h1hiqnd", timing: "bonus action", applies: true,
    byHand: ["Choose one creature within 60 feet. Add 2 to its AC. Concentration, up to 10 minutes. Use the sheet for the Channel Divinity version."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/shield-of-faith", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 316
    key: "xphb/shocking-grasp", revision: 1, name: "Shocking Grasp", book: "XPHB", level: 0, text: "1xj96rg8aox", timing: "action", applies: true,
    byHand: ["On a hit, the target can’t make Opportunity Attacks until its next turn starts. Other Reactions remain available."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: {
      kind: "attack", melee: true, damageType: "lightning", dice: { sides: 8, count: 1, perLevel: 1 },
      lasting: { preset: "core/spells/shocking-grasp", conditions: [], concentration: false },
    }, checks: "lightning",
  },
  {
    // PHB 2024 p. 319
    key: "xphb/spider-climb", revision: 1, name: "Spider Climb", book: "XPHB", level: 2, text: "0spfosyid6f", timing: "action", applies: true,
    byHand: ["Choose willing creatures. Concentration, up to 1 hour. Each gains a Climb Speed equal to its Speed and can climb walls and ceilings hands-free."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/spider-climb", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 320
    key: "xphb/starry-wisp", revision: 1, name: "Starry Wisp", book: "XPHB", level: 0, text: "1zrypfot688", timing: "action", applies: true,
    byHand: ["Within 60 feet. On a hit the target sheds Dim Light for 10 feet and gains no Invisible benefits until the end of the caster’s next turn. Handle objects at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "attack", damageType: "radiant", dice: { sides: 8, count: 1, perLevel: 1 },
      lasting: { preset: "core/spells/starry-wisp", conditions: [], concentration: false },
    }, checks: "radiant",
  },
  {
    // PHB 2024 p. 333
    key: "xphb/thorn-whip", revision: 1, name: "Thorn Whip", book: "XPHB", level: 0, text: "2gg7hj7frgu", timing: "action", applies: true,
    byHand: ["Within 30 feet. Use a thorny stem, pouch or suitable focus. On a hit you can pull a Large or smaller creature up to 10 feet closer."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "attack", melee: true, damageType: "piercing", dice: { sides: 6, count: 1, perLevel: 1 } }, checks: "piercing",
  },
  {
    // PHB 2024 pp. 333, 366
    key: "xphb/thunderclap", revision: 1, name: "Thunderclap", book: "XPHB", level: 0, text: "18c0mwxriv2", timing: "action", applies: true,
    byHand: ["Include every creature in the 5-foot Emanation, even unseen creatures and allies. The caster can include themselves. Audible for 100 feet."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "thunder", dice: { sides: 6, count: 1, perLevel: 1 }, onPass: "zero" } },
    checks: "thunder",
  },
  {
    // PHB 2024 p. 334
    key: "xphb/thunderwave", revision: 1, name: "Thunderwave", book: "XPHB", level: 1, text: "0ii7ei9x8ad", timing: "action", applies: true,
    byHand: ["15-foot cube from the caster. Move creatures that fail and unsecured objects entirely inside 10 feet away. The boom carries 300 feet."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("con", "thunder", 2, 8),
  },
  {
    // PHB 2024 p. 334
    key: "xphb/toll-the-dead", revision: 1, name: "Toll the Dead", book: "XPHB", level: 0, text: "155eckke5yp", timing: "action", applies: true,
    byHand: ["Choose a creature you can see within 60 feet. The GM enters damage after a failed save, using d12s for missing HP or d8s at full HP."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "save", ability: "wis", damage: { damageType: "necrotic", dice: { sides: 8, count: 1, perLevel: 1 }, woundedSides: 12, onPass: "zero" } },
    checks: "necrotic",
  },
  {
    // PHB 2024 p. 334
    key: "xphb/tongues", revision: 1, name: "Tongues", book: "XPHB", level: 3, text: "1r5utiv0bao", timing: "action", applies: true,
    byHand: ["For 1 hour, the target understands spoken and signed languages. Creatures that know a language understand its speech and signs."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/tongues", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 337
    key: "xphb/vicious-mockery", revision: 1, name: "Vicious Mockery", book: "XPHB", level: 0, text: "2fmuwyp04g9", timing: "action", applies: true,
    byHand: ["Choose one creature you can see or hear within 60 feet. On a failed save its next attack roll before the end of its next turn has Disadvantage. End the effect after an attack outside Use."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "save", ability: "wis", damage: { damageType: "psychic", dice: { sides: 6, count: 1, perLevel: 1 }, onPass: "zero" },
      lasting: { preset: "core/spells/vicious-mockery", conditions: [], concentration: false },
    }, checks: "psychic",
  },
  {
    // PHB 2024 pp. 343, 366
    key: "xphb/word-of-radiance", revision: 1, name: "Word of Radiance", book: "XPHB", level: 0, text: "0vz3ij9ssjj", timing: "action", applies: true,
    byHand: ["Use a sunburst token, pouch or suitable focus. Choose creatures the caster can see in the 5-foot Emanation. The caster can include themselves."],
    targeting: { who: "creature", max: null, facts: ["area", "sight"] },
    resolution: { kind: "save", ability: "con", damage: { damageType: "radiant", dice: { sides: 6, count: 1, perLevel: 1 }, onPass: "zero" } },
    checks: "radiant",
  },
];

export const selfOnly = (key?: UseDefinitionKey) => key === "xphb/second-wind" || !!key && spellDefinition(key)?.targeting.who === "self";

export const spellDefinition = (key: UseDefinitionKey) => SPELL_DEFINITIONS.find(spell => spell.key === key);

/** PHB 2024 pp. 91–92: a Bonus Action, 1d10 plus the Fighter level, from the class's own counter. */
export const SECOND_WIND = {
  key: "xphb/second-wind", revision: 1, name: "Second Wind", book: "XPHB", text: "06by87cu74c", timing: "bonus action", applies: true,
  className: "Fighter", resourceKey: "second-wind", sides: 10,
} as const satisfies Reviewed & { key: UseDefinitionKey } & Record<string, unknown>;

/** MM 2024: an action that is one attack with nothing beside its printed damage. The text itself is the rule (`creature.ts`). */
export const PRINTED_ATTACK = { key: "xmm/printed-attack", revision: 1, book: "XMM" } as const satisfies UseDefinitionRef & { book: string };

/** MM 2024 p. 66 with the official correction: Constitution, not the first printing's Dexterity. */
export const PARALYZING_TENTACLES = {
  key: "xmm/carrion-crawler/paralyzing-tentacles", revision: 1, creature: "Carrion Crawler", name: "Paralyzing Tentacles", book: "XMM",
  text: "1puhveeew4h", timing: "action", applies: true, ability: "con", dc: 12,
  lasting: { preset: "core/monsters/carrion-crawler-paralyzing-tentacles", conditions: ["poisoned", "paralyzed"], concentration: false } as UseLasting,
} as const satisfies Reviewed & { key: UseDefinitionKey } & Record<string, unknown>;
