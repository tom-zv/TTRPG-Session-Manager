import type { PcAbility } from "../../../../../DTO/pcSheets/types.js";
import type { UseLasting } from "../types.js";
import type { SpellDefinition } from "../definitions.js";

/** One shared roll, an extra die per slot level, and the same type for damage and caster feature checks. */
function saveForHalf(ability: PcAbility, damageType: "cold" | "fire" | "lightning" | "thunder" | "necrotic", count: number, sides: number, lasting?: UseLasting):
  Pick<SpellDefinition, "resolution" | "checks"> {
  return {
    resolution: { kind: "save", ability, ...(lasting && { lasting }), damage: { damageType, dice: { sides, count, perLevel: 1 }, onPass: "half" } },
    checks: damageType,
  };
}

const IGNITION = "Flammable objects that nobody wears or carries start burning.";

export const SAVE_SPELLS: readonly SpellDefinition[] = [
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
    // PHB 2024 p. 274
    key: "xphb/fireball", revision: 1, name: "Fireball", book: "XPHB", level: 3, text: "1lmehwqb0lo", timing: "action", applies: true,
    byHand: [IGNITION],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    ...saveForHalf("dex", "fire", 8, 6),
  },
  {
    // PHB 2024 p. 275
    key: "xphb/fire-storm", revision: 1, name: "Fire Storm", book: "XPHB", level: 7, text: "0169vilmfma", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid", "Sorcerer"], components: "17g64q4awoz" },
    byHand: ["Check V and S. Arrange up to ten 10-foot cubes within 150 feet. Each must touch at least one other cube. Include every creature in the area.",
      "Mark saves by hand for cover, Dodge or Corona of Light. Enemies in the aura’s Bright Light have Disadvantage.", IGNITION],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: { kind: "save", ability: "dex", damage: { damageType: "fire", dice: { sides: 10, count: 7, perLevel: 0 }, onPass: "half" } },
    checks: "fire",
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
    // PHB 2024 p. 292
    key: "xphb/lightning-bolt", revision: 1, name: "Lightning Bolt", book: "XPHB", level: 3, text: "02i1c0xnojq", timing: "action", applies: true,
    byHand: ["Line from the caster, 100 feet long and 5 feet wide. The caster chooses whether to include the origin."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("dex", "lightning", 8, 6),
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
    // PHB 2024 p. 316
    key: "xphb/shatter", revision: 1, name: "Shatter", book: "XPHB", level: 2, text: "04mogbfs3ji", timing: "action", applies: true,
    byHand: ["Include every creature in a 10-foot-radius sphere centered within 60 feet. Constructs save with Disadvantage.",
      "At the table, apply full damage to nonmagical objects nobody wears or carries."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    ...saveForHalf("con", "thunder", 3, 8),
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
