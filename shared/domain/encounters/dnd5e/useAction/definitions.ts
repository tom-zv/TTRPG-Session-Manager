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
  checks?: "healing" | "fire" | "lightning" | "poison";
}

/** One shared roll, an extra d6 per slot level, and the same element for damage and caster feature checks. */
function evocationArea(damageType: "fire" | "lightning", count: number): Pick<SpellDefinition, "resolution" | "checks"> {
  return {
    resolution: { kind: "save", ability: "dex", damage: { damageType, dice: { sides: 6, count, perLevel: 1 }, onPass: "half" } },
    checks: damageType,
  };
}

const IGNITION = "Flammable objects that nobody wears or carries start burning.";

export const SPELL_DEFINITIONS: readonly SpellDefinition[] = [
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
    ...evocationArea("fire", 3),
  },
  {
    // PHB 2024 p. 259
    key: "xphb/cure-wounds", revision: 1, name: "Cure Wounds", book: "XPHB", level: 1, text: "1diala2qtks", timing: "action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["touch"] },
    resolution: { kind: "heal", dice: { sides: 8, count: 2, perLevel: 2 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 274
    key: "xphb/fireball", revision: 1, name: "Fireball", book: "XPHB", level: 3, text: "1lmehwqb0lo", timing: "action", applies: true,
    byHand: [IGNITION],
    targeting: { who: "creature", max: null, facts: ["range", "area"] },
    ...evocationArea("fire", 8),
  },
  {
    // PHB 2024 p. 284
    key: "xphb/healing-word", revision: 1, name: "Healing Word", book: "XPHB", level: 1, text: "04dd0ggxnnw", timing: "bonus action", applies: true,
    targeting: { who: "creature", max: { base: 1, perLevel: 0 }, facts: ["range", "sight"] },
    resolution: { kind: "heal", dice: { sides: 4, count: 2, perLevel: 2 }, plus: "castingModifier" }, checks: "healing",
  },
  {
    // PHB 2024 p. 286
    key: "xphb/hold-person", revision: 1, name: "Hold Person", book: "XPHB", level: 2, text: "0zirh3vxw67", timing: "action", applies: true,
    targeting: { who: "humanoid", max: { base: 1, perLevel: 1 }, facts: ["range", "sight", "humanoid"] },
    resolution: { kind: "save", ability: "wis", lasting: { preset: "core/spells/hold-person", conditions: ["paralyzed"], concentration: true } },
  },
  {
    // PHB 2024 p. 292
    key: "xphb/lightning-bolt", revision: 1, name: "Lightning Bolt", book: "XPHB", level: 3, text: "02i1c0xnojq", timing: "action", applies: true,
    byHand: ["Line from the caster, 100 feet long and 5 feet wide. The caster chooses whether to include the origin."],
    targeting: { who: "creature", max: null, facts: ["area"] },
    ...evocationArea("lightning", 8),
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
];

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
