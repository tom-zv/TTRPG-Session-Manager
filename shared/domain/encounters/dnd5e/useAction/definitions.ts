import type { PcAbility } from "../../../../DTO/pcSheets/types.js";
import type { BoundUse, UseDefinitionKey, UseDefinitionRef, UseLasting, UseTableFact, UseTargeting } from "./types.js";

/**
 * The reviewed uses, one per exact printing. A `text` is the fingerprint of the whole reviewed wording (`source.ts`), so
 * another printing, an erratum or a house rule never takes these rules. Raise `revision` whenever a rule here changes.
 */

/** Dice for a cast at `from`, with more for each level above it. */
interface SlotDice {
  sides: number;
  count: number;
  perLevel: number;
}

type SpellResolution =
  | { kind: "heal"; dice: SlotDice; plus: "castingModifier" }
  | { kind: "attack"; damageType: string; dice: SlotDice; lasting?: UseLasting }
  | { kind: "save"; ability: PcAbility; damage?: { damageType: string; dice: SlotDice; onPass: "half" | "zero" }; lasting?: UseLasting }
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
  targeting: { who: Exclude<UseTargeting["who"], "self">; max: { base: number; perLevel: number } | null; facts: UseTableFact[] };
  resolution: SpellResolution;
  /** Other features change its amount or its save, so each is looked for before it is offered. */
  checks?: "healing" | "fire" | "lightning" | "thunder" | "necrotic" | "poison";
}

/** One shared roll, an extra die per slot level, and the same type for damage and caster feature checks. */
function saveForHalf(ability: PcAbility, damageType: "fire" | "lightning" | "thunder" | "necrotic", count: number, sides: number):
  Pick<SpellDefinition, "resolution" | "checks"> {
  return {
    resolution: { kind: "save", ability, damage: { damageType, dice: { sides, count, perLevel: 1 }, onPass: "half" } },
    checks: damageType,
  };
}

const IGNITION = "Flammable objects that nobody wears or carries start burning.";

export const SPELL_DEFINITIONS: readonly SpellDefinition[] = [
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
    key: "xphb/bless", revision: 1, name: "Bless", book: "XPHB", level: 1, text: "0v1k69fqzql", timing: "action", applies: true,
    byHand: ["Each target adds 1d4 to its attack rolls and saving throws."],
    targeting: { who: "creature", max: { base: 3, perLevel: 1 }, facts: ["range"] },
    resolution: { kind: "buff", lasting: { preset: "core/spells/bless", conditions: [], concentration: true } },
  },
  {
    // PHB 2024 p. 248
    key: "xphb/burning-hands", revision: 1, name: "Burning Hands", book: "XPHB", level: 1, text: "04v7jm35ku5", timing: "action", applies: true,
    byHand: ["15-foot cone from the caster. The caster chooses whether to include the origin.", IGNITION],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("dex", "fire", 3, 6),
  },
  {
    // PHB 2024 p. 251
    key: "xphb/color-spray", revision: 1, name: "Color Spray", book: "XPHB", level: 1, text: "11ru5ofz5sv", timing: "action", applies: true,
    byHand: ["15-foot cone from the caster. The caster chooses whether to include the origin. Blinded ends at the end of the caster’s next turn."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    resolution: { kind: "save", ability: "con", lasting: { preset: "core/spells/color-spray", conditions: ["blinded"], concentration: false } },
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
    // PHB 2024 p. 274
    key: "xphb/fireball", revision: 1, name: "Fireball", book: "XPHB", level: 3, text: "1lmehwqb0lo", timing: "action", applies: true,
    byHand: [IGNITION],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    ...saveForHalf("dex", "fire", 8, 6),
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
    // PHB 2024 p. 311. The revised spell has no save after the hit.
    key: "xphb/ray-of-sickness", revision: 1, name: "Ray of Sickness", book: "XPHB", level: 1, text: "18fm4f8hxmz", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range"] },
    resolution: {
      kind: "attack", damageType: "poison", dice: { sides: 8, count: 2, perLevel: 1 },
      lasting: { preset: "core/spells/ray-of-sickness", conditions: ["poisoned"], concentration: false },
    }, checks: "poison",
  },
  {
    // PHB 2024 p. 334
    key: "xphb/thunderwave", revision: 1, name: "Thunderwave", book: "XPHB", level: 1, text: "0ii7ei9x8ad", timing: "action", applies: true,
    byHand: ["15-foot cube from the caster. Move creatures that fail and unsecured objects entirely inside 10 feet away. The boom carries 300 feet."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...saveForHalf("con", "thunder", 2, 8),
  },
];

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
