import type { PcAbility } from "../../../../DTO/pcSheets/types.js";
import type { BoundUse, UseAttacks, UseChoice, UseDefinitionKey, UseDefinitionRef, UseLasting, UseResolution, UseRolls, UseSave, UseSaveMark, UseTableFact, UseTargeting } from "./types.js";
import { ATTACK_SPELLS } from "./definitions/attacks.js";
import { BUFF_SPELLS } from "./definitions/buffs.js";
import { RECOVERY_SPELLS } from "./definitions/recovery.js";
import { SAVE_SPELLS } from "./definitions/saves.js";
import { THRESHOLD_SPELLS } from "./definitions/thresholds.js";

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

interface SaveDamage {
  damageType: string;
  dice: SpellDice;
  /** A fixed amount added to the first roll. No slot changes it. */
  flat?: number;
  /** Further types, each with its own roll and scaling. */
  others?: { damageType: string; dice: SpellDice }[];
  /** The caster names the last type. The one listed stands in until then. */
  choice?: boolean;
  woundedSides?: number;
  onPass: "half" | "zero";
}

type DamageCheck = "bludgeoning" | "cold" | "piercing" | "psychic" | "acid" | "radiant" | "fire" | "force" | "lightning" | "thunder" | "necrotic" | "poison";

interface SpellAttacks { kind: "attacks"; unit: UseAttacks["unit"]; damageType: string; dice: { count: number; sides: number }; each?: true; melee?: boolean; lasting?: never }
interface SpellSave { kind: "save"; ability: PcAbility; damage?: SaveDamage; lasting?: UseLasting;
  /** See the bound one. */
  lastingOnPass?: UseLasting }

type SpellBranch = { does: "dies" } | { does: "damage"; damageType: string; dice: SpellDice } | { does: "lasting"; lasting: UseLasting };

type SpellResolution =
  | { kind: "restore"; lasting?: never }
  | { kind: "stabilize"; lasting?: never }
  | { kind: "tempHp"; dice: SpellDice; flat: number; flatPerLevel: number; lasting?: UseLasting }
  | ({ kind: "heal"; lasting?: never } & (
    | { by: "roll"; dice: SpellDice; plus: "castingModifier" }
    | { by: "fixed"; base: number; perLevel: number }
    | { by: "full" }
    | { by: "pool"; total: number; temporary?: true }
    /** `most` dice at the spell's own level and one more for each slot level above, plus the casting modifier once. */
    | { by: "hitDice"; most: number }
  ))
  | SpellAttacks
  /** `chosen`: `damageType` is empty and the definition's `choice` names it. `burst`: see `UseRoll.burst`.
   * `onMiss` and `drains`: see the bound attack. */
  | { kind: "attack"; melee?: boolean; damageType: string; chosen?: true; burst?: true; onMiss?: "half"; drains?: true; dice: SpellDice; lasting?: UseLasting }
  | SpellSave
  /** See the bound one. */
  | { kind: "attackSave"; attack: SpellAttacks; save: SpellSave; lasting?: never }
  /** See the bound one. */
  | { kind: "threshold"; limit: number; atMost: SpellBranch; above: SpellBranch; repeats?: PcAbility; lasting?: never }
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
  /** Restricted to a class level choice with the reviewed components. `consumed`: the cast uses its material up. */
  ordinaryClass?: { classes: string[]; components: string; consumed?: true };
  choice?: UseChoice;
  /** The preset's variant for the slot used, keyed by the lowest slot level it covers. */
  slotVariants?: Record<number, string>;
  /** A reminder that names an amount of the slot used, from the slot levels above the spell's own. */
  slotReminder?: (above: number) => string;
  /** What the table does by hand that depends on the slot used. */
  slotByHand?: (castLevel: number) => string;
  /** What the table adds for a caster with one of these features, by the feature's name. */
  featureNotes?: Record<string, string>;
  /** Other features change its amount or its save, so each is looked for before it is offered. */
  checks?: "healing" | DamageCheck | DamageCheck[];
  /** Where the damage type suggests another school, or a feature follows casts of this one. */
  school?: "abjuration" | "conjuration" | "divination" | "enchantment" | "evocation" | "illusion" | "necromancy" | "transmutation";
  /** Also look for a surge, a recovered slot, a school feature and a target whose own defense changes the whole result. */
  checksCast?: true;
  /** The first save has one result for this creature type. `exception`: what the GM does instead of marking the other. */
  typeDecides?: { type: string; mark: UseSaveMark; exception: string };
}

export const SPELL_DEFINITIONS: readonly SpellDefinition[] = [
  ...ATTACK_SPELLS,
  ...BUFF_SPELLS,
  ...RECOVERY_SPELLS,
  ...SAVE_SPELLS,
  ...THRESHOLD_SPELLS,
];

export const choiceName = (key: UseDefinitionKey, choice: string) =>
  spellDefinition(key)?.choice?.options.find(option => option.key === choice)?.label;

export const grantsTempHp = (key: UseDefinitionKey) => {
  const resolution = spellDefinition(key)?.resolution;
  return resolution?.kind === "heal" && resolution.by === "pool" && !!resolution.temporary;
};

const attackOf = (key: UseDefinitionKey) => {
  const resolution = spellDefinition(key)?.resolution;
  return resolution?.kind === "attack" ? resolution : undefined;
};
/** A miss deals a share of its damage, so it takes a total and the target's defenses as a hit does. */
export const damagesOnMiss = (key: UseDefinitionKey) => !!attackOf(key)?.onMiss;
/** A hit heals the caster for half the damage it deals. */
export const drainsTarget = (key: UseDefinitionKey) => !!attackOf(key)?.drains;

/** The save a use asks for: on its own, after an attack, or later from a target it leaves an effect on. */
export const saveOf = (resolution?: UseResolution): UseSave | undefined =>
  resolution?.kind === "save" ? resolution : resolution?.kind === "attackSave" ? resolution.save
    : resolution?.kind === "threshold" ? resolution.repeats : undefined;

/** What these answers do of a use that goes by the target's HP. Undefined until a branch is answered. */
export const branchOf = (key: UseDefinitionKey, rolls: UseRolls) => {
  const resolution = spellDefinition(key)?.resolution;
  return resolution?.kind === "threshold" && rolls.kind === "threshold" && rolls.branch ? resolution[rolls.branch] : undefined;
};

/** Every lasting application a definition can leave. */
export const lastingsOf = ({ resolution }: SpellDefinition): UseLasting[] => resolution.kind === "threshold"
  ? [resolution.atMost, resolution.above].flatMap(branch => branch.does === "lasting" ? [branch.lasting] : [])
  : [...resolution.lasting ? [resolution.lasting] : [],
    ...resolution.kind === "save" && resolution.lastingOnPass ? [resolution.lastingOnPass] : []];

export const selfOnly = (key?: UseDefinitionKey) => key === "xphb/second-wind" || !!key && spellDefinition(key)?.targeting.who === "self";

/** The creature type a use asks of its targets. Only the GM's board can check it. */
export const targetType = (who: UseTargeting["who"]) => who === "humanoid" ? "Humanoid" : who === "beast" ? "Beast" : undefined;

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
