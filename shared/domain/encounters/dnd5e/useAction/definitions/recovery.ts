import type { SpellDefinition } from "../definitions.js";

export const RECOVERY_SPELLS: readonly SpellDefinition[] = [
  {
    // PHB 2024 pp. 29, 318
    key: "xphb/spare-the-dying", revision: 1, name: "Spare the Dying", book: "XPHB", level: 0, text: "293yluolchi", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "stabilize" },
  },
  {
    // PHB 2024 p. 242
    key: "xphb/arcane-vigor", revision: 1, name: "Arcane Vigor", book: "XPHB", level: 2, text: "0jala8h8gke", timing: "bonus action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "17g64q4awoz" },
    school: "abjuration",
    byHand: ["Check V and S. Roll the Hit Dice you pick and enter their total with your spellcasting modifier added once. The dice are spent with the slot.",
      "Beacon of Hope makes each die its highest number. For a Periapt of Wound Closure or another item that changes Hit Dice, cast from the sheet and use Heal."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "heal", by: "hitDice", most: 2 }, checks: "healing", checksCast: true,
  },
  {
    // PHB 2024 p. 243
    key: "xphb/armor-of-agathys", revision: 1, name: "Armor of Agathys", book: "XPHB", level: 1, text: "13n3aqwzmc3", timing: "bonus action", applies: true,
    ordinaryClass: { classes: ["Warlock"], components: "0gc8pena920" },
    school: "abjuration",
    byHand: ["Check V, S and M (a shard of blue glass). It lasts 1 hour without concentration and ends early once you have no temporary HP.",
      "The table deals the Cold damage to a creature that hits you with a melee attack roll.",
      "Keeping your current temporary HP still starts the effect. The spell does not say, so this is our reading."],
    targeting: { who: "self", max: { base: 1, perLevel: 0 }, facts: [] },
    resolution: { kind: "tempHp", dice: { count: 0, sides: 0, perLevel: 0 }, flat: 5, flatPerLevel: 5,
      lasting: { preset: "core/spells/armor-of-agathys", conditions: [], concentration: false } },
    slotReminder: above => `A creature that hits with a melee attack roll takes ${5 * (above + 1)} Cold damage. Deal it with Damage. Ends when no Temporary HP remain.`,
  },
  {
    // PHB 2024 p. 284
    key: "xphb/heal", revision: 1, name: "Heal", book: "XPHB", level: 6, text: "0w4590uy78z", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric", "Druid"], components: "17g64q4awoz" },
    school: "abjuration",
    byHand: ["Check V and S. Heal also ends Blinded, Deafened and Poisoned on the target. End those with Effect."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", by: "fixed", base: 70, perLevel: 10 }, checks: "healing",
  },
  {
    // PHB 2024 p. 296
    key: "xphb/mass-heal", revision: 1, name: "Mass Heal", book: "XPHB", level: 9, text: "0ebhue0mhpy", timing: "action", applies: true,
    ordinaryClass: { classes: ["Cleric"], components: "17g64q4awoz" },
    school: "abjuration",
    byHand: ["Check V and S. Each creature this heals also loses Blinded, Deafened and Poisoned. End those with Effect."],
    targeting: { who: "creature", max: null, facts: ["range", "sight"] },
    resolution: { kind: "heal", by: "pool", total: 700 }, checks: "healing",
  },
  {
    // PHB 2024 pp. 61, 306
    key: "xphb/power-word-heal", revision: 1, name: "Power Word Heal", book: "XPHB", level: 9, text: "1h3j2g08utq", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric"], components: "17g64q4awoz" },
    school: "enchantment",
    byHand: ["Check V and S. Power Word Heal also ends Charmed, Frightened, Paralyzed, Poisoned and Stunned on the target. End those with Effect.",
      "A Prone target can use its Reaction to stand. Mark that at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", by: "full" }, checks: "healing",
    featureNotes: { "Words of Creation": "Words of Creation can target a second creature within 10 feet of the first. Give it its healing and endings by hand." },
  },
  {
    // PHB 2024 pp. 29, 306
    key: "xphb/power-word-fortify", revision: 1, name: "Power Word Fortify", book: "XPHB", level: 7, text: "0aogya24xx5", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Cleric"], components: "1i84upx9yz5" },
    school: "enchantment", checksCast: true,
    byHand: ["Check V. A target that already has as many temporary HP keeps its own. The app settles that when the action is applied."],
    targeting: { who: "creature", max: { base: 6, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", by: "pool", total: 120, temporary: true },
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
    // PHB 2024 p. 259
    key: "xphb/cure-wounds", revision: 1, name: "Cure Wounds", book: "XPHB", level: 1, text: "1diala2qtks", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "heal", by: "roll", dice: { sides: 8, count: 2, perLevel: 2 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 284
    key: "xphb/healing-word", revision: 1, name: "Healing Word", book: "XPHB", level: 1, text: "04dd0ggxnnw", timing: "bonus action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", by: "roll", dice: { sides: 4, count: 2, perLevel: 2 }, plus: "castingModifier" }, checks: "healing",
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
    // PHB 2024 p. 296
    key: "xphb/mass-cure-wounds", revision: 1, name: "Mass Cure Wounds", book: "XPHB", level: 5, text: "0m1ealthvnv", timing: "action", applies: true,
    byHand: ["Choose a point you can see within 60 feet, then up to six creatures in a 30-foot-radius sphere around it."],
    targeting: { who: "creature", max: { base: 6, perLevel: 0 }, facts: ["range", "area"] },
    resolution: { kind: "heal", by: "roll", dice: { sides: 8, count: 5, perLevel: 1 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 296
    key: "xphb/mass-healing-word", revision: 1, name: "Mass Healing Word", book: "XPHB", level: 3, text: "0adulrl05nu", timing: "bonus action", applies: true,
    byHand: ["Choose up to six creatures you can see within 60 feet."],
    targeting: { who: "creature", max: { base: 6, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", by: "roll", dice: { sides: 4, count: 2, perLevel: 1 }, plus: "castingModifier" }, checks: "healing",
  },
];
