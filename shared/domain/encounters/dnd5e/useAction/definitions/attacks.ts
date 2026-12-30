import type { SpellDefinition } from "../definitions.js";

export const ATTACK_SPELLS: readonly SpellDefinition[] = [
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
    key: "xphb/scorching-ray", revision: 1, name: "Scorching Ray", book: "XPHB", level: 2, text: "2evdffugga9", timing: "action", applies: true,
    byHand: ["Ranged spell attacks within 120 feet. Use Damage for additional effects or other attack modifiers."],
    targeting: { who: "creature", max: { base: 3, perLevel: 1 }, facts: ["range"] },
    resolution: { kind: "attacks", unit: "Ray", damageType: "fire", dice: { count: 2, sides: 6 } }, checks: "fire",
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
];
