import type { SpellDefinition } from "../definitions.js";

export const BUFF_SPELLS: readonly SpellDefinition[] = [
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
    // PHB 2024 p. 260
    key: "xphb/darkvision", revision: 1, name: "Darkvision", book: "XPHB", level: 2, text: "1m5ddbukzui", timing: "action", applies: true,
    byHand: ["Choose a willing creature. It gains Darkvision out to 150 feet for 8 hours."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/darkvision", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 276
    key: "xphb/fly", revision: 1, name: "Fly", book: "XPHB", level: 3, text: "1dp36evrtjo", timing: "action", applies: true,
    byHand: ["Choose willing creatures. Concentration, up to 10 minutes. Each gains a Fly Speed of 60 feet and can hover. Check for falling when the spell ends."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/fly", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 290
    key: "xphb/jump", revision: 1, name: "Jump", book: "XPHB", level: 1, text: "120bq9vpuw7", timing: "bonus action", applies: true,
    byHand: ["Choose willing creatures. For 1 minute, each can use 10 feet of movement to jump up to 30 feet once on each of its turns."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/jump", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 293
    key: "xphb/longstrider", revision: 1, name: "Longstrider", book: "XPHB", level: 1, text: "0wy9z60hv96", timing: "action", applies: true,
    byHand: ["Add 10 feet to each target’s Speed for 1 hour."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/longstrider", conditions: [], concentration: false } },
  },
  {
    // PHB 2024 p. 316
    key: "xphb/shield-of-faith", revision: 1, name: "Shield of Faith", book: "XPHB", level: 1, text: "0sd6h1hiqnd", timing: "bonus action", applies: true,
    byHand: ["Choose one creature within 60 feet. Add 2 to its AC. Concentration, up to 10 minutes. Use the sheet for the Channel Divinity version."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/shield-of-faith", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 319
    key: "xphb/spider-climb", revision: 1, name: "Spider Climb", book: "XPHB", level: 2, text: "0spfosyid6f", timing: "action", applies: true,
    byHand: ["Choose willing creatures. Concentration, up to 1 hour. Each gains a Climb Speed equal to its Speed and can climb walls and ceilings hands-free."],
    targeting: { who: "creature", max: { base: 1, perLevel: 1 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/spider-climb", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 334
    key: "xphb/tongues", revision: 1, name: "Tongues", book: "XPHB", level: 3, text: "1r5utiv0bao", timing: "action", applies: true,
    byHand: ["For 1 hour, the target understands spoken and signed languages. Creatures that know a language understand its speech and signs."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/tongues", conditions: [], concentration: false } },
  },
];
