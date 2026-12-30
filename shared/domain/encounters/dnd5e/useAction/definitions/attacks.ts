import type { SpellDefinition } from "../definitions.js";
import { BURST_CHOICE, ORB_CHOICE } from "./choices.js";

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
  {
    // PHB 2024 p. 249
    key: "xphb/chromatic-orb", revision: 1, name: "Chromatic Orb", book: "XPHB", level: 1, text: "0gbglukuyny", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Wizard"], components: "0po1sozq2l4" },
    school: "evocation", checksCast: true, choice: ORB_CHOICE,
    byHand: ["Check V, S and M (a diamond worth 50+ GP). Ranged attack within 90 feet."],
    slotByHand: level => `If two or more damage d8s match, the orb leaps to another creature within 30 feet, up to ${level} ${level === 1 ? "time" : "times"} from this slot and never to one twice. Resolve each leap with its own attack and Damage.`,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "attack", chosen: true, damageType: "", dice: { sides: 8, count: 3, perLevel: 1 } },
    checks: ["acid", "cold", "fire", "lightning", "poison", "thunder"],
  },
  {
    // PHB 2024 p. 318
    key: "xphb/sorcerous-burst", revision: 1, name: "Sorcerous Burst", book: "XPHB", level: 0, text: "12ztzpeix2v", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer"], components: "17g64q4awoz" },
    school: "evocation", choice: BURST_CHOICE,
    byHand: ["Check V and S. Ranged attack within 120 feet. Each 8 rolls another d8, up to your spellcasting modifier for the cast. A critical hit doubles only the base dice. Resolve objects at the table."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: { kind: "attack", chosen: true, burst: true, damageType: "", dice: { sides: 8, count: 1, perLevel: 1 } },
    checks: ["acid", "cold", "fire", "lightning", "poison", "psychic", "thunder"],
  },
  {
    // PHB 2024 p. 320
    key: "xphb/steel-wind-strike", revision: 1, name: "Steel Wind Strike", book: "XPHB", level: 5, text: "04wiegu6vit", timing: "action", applies: true,
    ordinaryClass: { classes: ["Ranger", "Wizard"], components: "15z869mbris" },
    school: "conjuration", checksCast: true,
    byHand: ["Check S and M (a melee weapon worth 1+ SP). Each target is within 30 feet. Then teleport to a space you can see within 5 feet of one of the targets."],
    targeting: { who: "creature", max: { base: 5, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "attacks", unit: "Strike", each: true, melee: true, damageType: "force", dice: { count: 6, sides: 10 } }, checks: "force",
  },
  {
    // PHB 2024 p. 343
    key: "xphb/witch-bolt", revision: 1, name: "Witch Bolt", book: "XPHB", level: 1, text: "1zahw187fj8", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Warlock", "Wizard"], components: "1bnx7zian3f" },
    school: "evocation", checksCast: true,
    byHand: ["Check V, S and M (a twig struck by lightning or a focus). Ranged attack within 60 feet. It concentrates even on a miss.",
      "On later turns a Bonus Action deals 1d12 Lightning with Damage. End the spell if the target leaves range or has Total Cover."],
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "attack", damageType: "lightning", dice: { sides: 12, count: 2, perLevel: 1 },
      lasting: { preset: "core/spells/witch-bolt", conditions: [], concentration: true, evenOnMiss: true },
    }, checks: "lightning",
  },
  {
    // PHB 2024 p. 297. The preset only reminds at that turn's end: it names no damage that comes due.
    key: "xphb/melfs-acid-arrow", revision: 1, name: "Melf's Acid Arrow", book: "XPHB", level: 2, text: "04f1nvtuin3", timing: "action", applies: true,
    ordinaryClass: { classes: ["Wizard"], components: "0294c3t083h" },
    school: "evocation", checksCast: true,
    byHand: ["Check V, S and M (powdered rhubarb leaf). Ranged attack within 90 feet. A miss deals half of the damage rolled and nothing later."],
    slotByHand: level => `After a hit, roll ${level}d4 Acid at the end of the target’s next turn and apply it with Damage. Whether a critical hit doubles those dice is the GM’s call.`,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "attack", onMiss: "half", damageType: "acid", dice: { sides: 4, count: 4, perLevel: 1 },
      lasting: { preset: "core/spells/melf-s-acid-arrow", conditions: [], concentration: false },
    }, checks: "acid",
  },
  {
    // PHB 2024 p. 337
    key: "xphb/vampiric-touch", revision: 1, name: "Vampiric Touch", book: "XPHB", level: 3, text: "1dicnsxchrv", timing: "action", applies: true,
    ordinaryClass: { classes: ["Sorcerer", "Warlock", "Wizard"], components: "17g64q4awoz" },
    school: "necromancy", checksCast: true,
    byHand: ["Check V and S. On a hit the caster regains half the damage dealt. It concentrates even on a miss."],
    slotByHand: level => `On later turns an Action repeats the attack for ${level}d6 Necrotic. Apply it with Damage and Heal.`,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: {
      kind: "attack", melee: true, drains: true, damageType: "necrotic", dice: { sides: 6, count: 3, perLevel: 1 },
      lasting: { preset: "core/spells/vampiric-touch", conditions: [], concentration: true, evenOnMiss: true, onCaster: true },
    }, checks: "necrotic",
  },
  {
    // PHB 2024 p. 287
    key: "xphb/ice-knife", revision: 1, name: "Ice Knife", book: "XPHB", level: 1, text: "1uosl3645hr", timing: "action", applies: true,
    ordinaryClass: { classes: ["Druid", "Sorcerer", "Wizard"], components: "2es25oag3bu" },
    school: "conjuration", checksCast: true,
    byHand: ["Check S and M (water, ice or a focus). Ranged attack within 60 feet. Hit or miss, include every creature within 5 feet of the attacked one. A critical hit doubles only the Piercing dice."],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    resolution: {
      kind: "attackSave",
      attack: { kind: "attacks", unit: "Attack", damageType: "piercing", dice: { count: 1, sides: 10 } },
      save: { kind: "save", ability: "dex", damage: { damageType: "cold", dice: { sides: 6, count: 2, perLevel: 1 }, onPass: "zero" } },
    }, checks: ["piercing", "cold"],
  },
];
