import type { SpellDefinition } from "../definitions.js";

/** Spells that go by the target's current HP instead of an attack or a save. */
export const THRESHOLD_SPELLS: readonly SpellDefinition[] = [
  {
    // PHB 2024 pp. 61, 306
    key: "xphb/power-word-kill", revision: 1, name: "Power Word Kill", book: "XPHB", level: 9, text: "11ejmagijr7", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "1i84upx9yz5" },
    school: "enchantment", checks: "psychic", checksCast: true,
    byHand: ["Check V. Choose one creature you can see within 60 feet."],
    featureNotes: { "Words of Creation": "Words of Creation can target a second creature within 10 feet of the first. Resolve that one by hand." },
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "threshold", limit: 100, atMost: { does: "dies" },
      above: { does: "damage", damageType: "psychic", dice: { count: 12, sides: 12, perLevel: 0 } } },
  },
  {
    // PHB 2024 p. 306
    key: "xphb/power-word-stun", revision: 1, name: "Power Word Stun", book: "XPHB", level: 8, text: "0bqcivsrhvb", timing: "action", applies: true,
    ordinaryClass: { classes: ["Bard", "Sorcerer", "Warlock", "Wizard"], components: "1i84upx9yz5" },
    school: "enchantment", checksCast: true,
    byHand: ["Check V. Choose one creature you can see within 60 feet."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "threshold", limit: 150, repeats: "con",
      atMost: { does: "lasting", lasting: { preset: "core/spells/power-word-stun", conditions: ["stunned"], concentration: false,
        reminder: "Repeats the CON save at the end of each of its turns. Only a success ends it." } },
      above: { does: "lasting", lasting: { preset: "core/spells/power-word-stun", variantKey: "above-150-hp", conditions: [], concentration: false,
        reminder: "Speed is 0 until the start of the caster's next turn." } } },
  },
];
