import type { SpellDefinition } from "../definitions.js";

export const RECOVERY_SPELLS: readonly SpellDefinition[] = [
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
    // PHB 2024 p. 259
    key: "xphb/cure-wounds", revision: 1, name: "Cure Wounds", book: "XPHB", level: 1, text: "1diala2qtks", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "heal", dice: { sides: 8, count: 2, perLevel: 2 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 284
    key: "xphb/healing-word", revision: 1, name: "Healing Word", book: "XPHB", level: 1, text: "04dd0ggxnnw", timing: "bonus action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", dice: { sides: 4, count: 2, perLevel: 2 }, plus: "castingModifier" }, checks: "healing",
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
    resolution: { kind: "heal", dice: { sides: 8, count: 5, perLevel: 1 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 296
    key: "xphb/mass-healing-word", revision: 1, name: "Mass Healing Word", book: "XPHB", level: 3, text: "0adulrl05nu", timing: "bonus action", applies: true,
    byHand: ["Choose up to six creatures you can see within 60 feet."],
    targeting: { who: "creature", max: { base: 6, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", dice: { sides: 4, count: 2, perLevel: 1 }, plus: "castingModifier" }, checks: "healing",
  },
];
