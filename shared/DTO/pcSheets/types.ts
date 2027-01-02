import type { PcCauldron, PcCauldronAction } from "./bubblingCauldron.js";
import type { PcStartingChoices, PcStartingReceipts } from "./startingGear.js";
import type { WinterCasting, WinterWalker } from "./winterWalker.js";
import type { ArtificerAction, ArtificerCast, ArtificerCopy, ArtificerState, TempHpChoice } from "./artificer.js";
import type { PcDruidAction, PcDruidBeastChoice, PcDruidLand, PcDruidOmen, PcDruidPlay } from "./druid.js";
import type { WarcraftAction, WarcraftRenown } from "./warcraft.js";
import type { PcSpellFacts, WizardAction, WizardBookAction, WizardCasting, WizardState, WizardVolumeAction, WizardBeastChoice } from "./wizard.js";
import type { FeatureUse } from "../../domain/dnd5e/featureUse.js";
import type { CoreEncounter } from "../../domain/encounters/coreEncounter.js";
import type { PaladinAction, PaladinAtonement, PaladinOathDecision, PaladinState } from "./paladin.js";
import type { BeastMastery, BondedBeast, CompanionBeastChoice, Drake, DrakeGrant, PrimalBeast, PrimalBeastAction, PrimalBeastGrant, PrimalBeastLongRest, PrimalBeastShortRest } from "./ranger.js";
import type { PcBrewChoice, PcMonkPlay } from "./monk.js";
import type { DnD5eEntityDetails, DnD5eEntityState, SpellEntry } from "../../domain/encounters/dnd5e/entity.js";
import type { DnD5eInventoryEntry } from "../../domain/encounters/dnd5e/inventory.js";
import type { PcCastingItem } from "../../domain/encounters/dnd5e/pcCastingItems.js";
import type { PLAYER_CHARACTER_SIZES } from "../../domain/encounters/dnd5e/playerCharacter.js";
import type { StatCard } from "../../domain/dnd5e/armorClass.js";
import type { BoardChange } from "../../domain/encounters/dnd5e/combat/changesNow.js";
import type { AttackCard, DamageCard, HitReason } from "../../domain/dnd5e/hitNumbers.js";
import type { ItemEffect, ItemRecharge, ItemSpellCost, ItemSpellTiming } from "../../domain/dnd5e/item.js";
import type {
  PcCastTerms, PcCatalogBranch, PcCatalogDefense, PcCatalogDice, PcCatalogKind, PcCatalogOrigin, PcCatalogMetadata, PcCatalogProficiency, PcCatalogResource, PcCatalogSpellGrant, PcCatalogSpellcastingRules, PcProgressionTable, PcSpellTerms,
} from "../pcCatalog/types.js";

type LocalId<Kind extends string> = string & { readonly pcIdKind: Kind };

export type PcClassId = LocalId<"class">;
export type PcAttackId = LocalId<"attack">;
export type PcFeatureId = LocalId<"feature">;
export type PcSpellSourceId = LocalId<"spell-source">;
export type PcSpellId = LocalId<"spell">;
export type PcManualPoolId = LocalId<"pool">;
export type PcArmorId = LocalId<"armor">;
export type PcConditionId = LocalId<"condition">;
export type PcCatalogOptionId = number;
export type PcInventoryRowId = string;
export type PcEncounterId = CoreEncounter["id"];
export type PcEncounterInstanceId = DnD5eEntityState["instanceId"];

export type PcAbility = keyof DnD5eEntityDetails["abilityScores"];
export type PcSize = typeof PLAYER_CHARACTER_SIZES[number];
export type PcSkill = typeof import("shared/domain/dnd5e/statChange.js").ROLL_SKILLS[number];
export type PcRank = "none" | "half" | "proficient" | "expertise";
export type PcTiming = "action" | "bonus action" | "reaction" | "other";

/** Prefix of the server-owned effect marks in PcOrigin.applied. */
export const PC_EFFECT_MARK = "effect.";

export interface PcOrigin {
  name: string;
  book?: string;
  page?: number;
  catalogId?: PcCatalogOptionId;
  /** Server-owned: the option's revision when it was acquired or last refreshed. */
  catalogRevision?: number;
  /** Server-owned contributions include increases, training, defenses and senses. */
  applied?: string[];
  /** A background's parts chosen instead of its standard ones (only `build.background` takes this). */
  custom?: PcOriginCustom;
  /**
   * Server-owned, only on a class, subclass, species or background (`PcBuildOrigin`, which requires it while linked): the
   * answers given to the option's own choices, one per catalog choice `key`, the same shape and redaction rule as a
   * feature's. Written from the `acquire` selections of the save that answers them, replaced per key when a choice is
   * answered again, removed with the origin. The answers are these and nothing is inferred. Typed (`manual`) answers and
   * increases stay `applied` marks.
   */
  choices?: PcFeatureChoice[];
}

/**
 * A class, subclass, species or background of a build. Linked to the catalog, it stores the answers to the option's own
 * choices (`choices`, `[]` until one is answered). Typed, it has none: an unlinked origin carries `choices` only as a
 * player reads a hidden one (its link dropped, its answers kept with their links stripped), which the server restores.
 */
export type PcBuildOrigin = PcOrigin & ({ catalogId: PcCatalogOptionId; choices: PcFeatureChoice[] } | { catalogId?: undefined });

/**
 * A background's custom parts. A present key replaces that standard part of a Compendium background (its
 * choices are not asked and its lines not applied) and is the whole of that part for a typed background.
 * The save applies each once, as the difference from the stored background (`applyPcBackgroundCustom`).
 */
export interface PcOriginCustom {
  /** The increases, +2/+1 or +1/+1/+1 on different abilities. A Compendium background's part is saved only when placed; an empty one counts as none placed. */
  abilities?: { ability: PcAbility; amount: 1 | 2 }[];
  /** The held feature (a feat) that stands in for the granted Origin feat. */
  feat?: PcFeatureId;
  skills?: PcSkill[];
  tools?: string[];
}

/** One catalog-linked origin of a build. */
export type PcOriginRef =
  | `class:${PcClassId}` | `subclass:${PcClassId}` | "species" | "background"
  | `feature:${PcFeatureId}` | `spellSource:${PcSpellSourceId}` | `pool:${PcManualPoolId}`;
/** `changed`: the option was edited after it was acquired. `removed`: it was deleted. */
export type PcCatalogState = "current" | "changed" | "removed";

export type PcRulesClass = "bard" | "cleric" | "druid" | "fighter" | "paladin" | "ranger" | "rogue" | "sorcerer" | "warlock" | "wizard" | "custom";

export interface PcClass {
  id: PcClassId;
  origin: PcBuildOrigin;
  subclass?: PcBuildOrigin;
  level: number;
  hitDie: 4 | 6 | 8 | 10 | 12 | 20;
  /**
   * Rules copied from the class and subclass at acquisition. Names never grant casting. A snapshot
   * takes precedence over `rulesClass`. Each block is server-owned while its class or subclass links the
   * catalog; a custom one is typed by the user. `unarmoredMovementByLevel` is the bonus to walking speed by this class's
   * own level while the character wears no armor and holds no shield (08).
   */
  rules?: {
    spellcasting?: PcCatalogSpellcastingRules; subclassSpellcasting?: PcCatalogSpellcastingRules; arcaneRecovery?: boolean;
    unarmoredMovementByLevel?: PcProgressionTable;
  };
  rulesClass?: PcRulesClass;
  /** Class/subclass table, indexed by level minus one. */
  preparedByLevel?: number[];
  spellcasting?: "full" | "half" | "third" | "pact" | "none";
}

export interface PcConditionalBonus {
  amount: number;
  condition: string;
  source: string;
}

export interface PcModifierInput {
  rank?: PcRank;
  adjustment?: number;
  conditional?: PcConditionalBonus[];
  /** null opts into deriving the total in place of an explicit legacy value. */
  totalOverride?: number | string | null;
}

/** One active effect of a carried item. Unequipping or unattuning the row removes it. */
export interface PcItemModifier {
  /** Two copies of the same linked item still give their bonuses only once. */
  itemId?: PcInventoryRow["itemId"];
  /** Restricts an active spell bonus without changing the catalog's generic effect. */
  castingItem?: PcCastingItem;
  rowId: PcInventoryRowId;
  item: string;
  effect: Exclude<ItemEffect, { kind: "spell" }>;
  /** A manual Armor Class, a better armor or shield, or a higher score replaces it: it adds nothing now. */
  overruled?: true;
  /** The infusion or rune on the item that gives it (`pcItemPicks.ts`), and not the item itself. */
  featureId?: PcFeatureId;
}

export type PcItemCastPayment = { kind: "charges"; amount: number } | { kind: "perRest"; poolId: PcItemPoolId } | { kind: "atWill" };

export interface PcItemSpell {
  name: string;
  spellId?: number;
  source?: string;
  /** Cast at this level instead of the spell's own. */
  level?: number;
  /** The item's own numbers for this spell. They stand in for the source's `dc` and `attack`. */
  saveDc?: number;
  attackBonus?: number;
  /** The item's own casting time, in place of the spell's. */
  timing?: ItemSpellTiming;
  /** The item keeps the spell going by itself. */
  noConcentration?: true;
  /** What this item changes about the spell. */
  note?: string;
  /** Casting spends the row's charges or the linked per-rest pool. */
  cost: ItemSpellCost;
  poolId?: PcItemPoolId;
}

export interface PcItemSpellSource {
  rowId: PcInventoryRowId;
  item: string;
  attack: number;
  dc: number;
  /** The spellcasting ability modifier within both. */
  modifier: number;
  spells: PcItemSpell[];
}

export interface PcCalculatedModifier {
  card: import("shared/domain/dnd5e/rollNumbers.js").RollCard;
  ability: PcAbility;
  abilityModifier: number;
  rank: PcRank;
  proficiency: number;
  adjustment: number;
  conditional: PcConditionalBonus[];
  derived: number;
  total: number | string;
  override?: number | string;
  overrideText?: string;
}

export interface PcFeature {
  id: PcFeatureId;
  name: string;
  source: PcOrigin;
  category: "class" | "subclass" | "species" | "background" | "feat" | "item" | "other";
  /** Rules or catalog level, which can be a class level. */
  level?: number;
  /** The character level chosen for the Features timeline. */
  acquiredAtLevel?: number;
  /** Added by hand at a finished level, separately from its standard grants. */
  extra?: boolean;
  /**
   * The class whose (or whose subclass's) plan added it, or that the player chose for it ("Follows
   * class") when adding it by hand, so an option several classes reference is counted per class.
   * Unset on a feature acquired otherwise or saved before the link existed.
   */
  classId?: PcClassId;
  /**
   * Server-owned: the class, subclass, species, background or class feature whose choice this feature was acquired to
   * answer, and that choice's key. Unset on a feature acquired otherwise (a feat added from the Features tab), which answers no choice by
   * itself. Dropped when that origin goes or links another option.
   */
  from?: { ref: PcOriginRef; choice: string };
  /** Overrides automatic Combat maneuvers grouping when set. */
  combatManeuver?: boolean;
  choices: PcFeatureChoice[];
  timing?: PcTiming;
  actionLabel?: string;
  paragraphs: string[];
  /**
   * The text as acquired, kept while `paragraphs` holds this character's custom version. A save sends
   * it to change a catalog feature's text; without it the acquired text stays or comes back.
   */
  sourceParagraphs?: string[];
  poolIds?: PcPoolId[];
  pinned?: boolean;
  /**
   * The row in Gear an infusion or rune is on (`pcItemPicks.ts`). Kept as it is while that row is gone, so it can name none:
   * then the feature shows no item and gives nothing.
   */
  itemRowId?: PcInventoryRowId;
}

/**
 * One answered catalog choice, a character-owned snapshot. Linked picks carry their live link
 * (`catalogId` or `spellId`) apart from the readable label and paragraphs; a sheet response leaves
 * the link out when the target is outside the viewer's campaign scope, and saving that redacted
 * selection back under the same key keeps the stored one.
 */
export interface PcFeatureChoice {
  key: string;
  /** weightedAbility: the chosen distribution, whose ordered weights the selections take. */
  distribution?: number[];
  /** An `expertise` choice's answer, and an `upgrade` skill pick that was proficient already: it got Expertise, so it gives no proficiency. */
  rank?: "expertise";
  /**
   * A skill or proficiency choice's answer with untyped picks: the destination the server accepted them into, so a
   * later refresh that removes the choice can release what they gave (02-R15). Typed picks (`tool:lute`) name their own.
   */
  category?: PcCatalogProficiency["kind"];
  selections: PcFeatureChoiceSelection[];
}

export interface PcFeatureChoiceSelection {
  key: string;
  label: string;
  paragraphs?: string[];
  /** Lineage, variant, catalog, feat and optional-feature picks: the selected catalog option. */
  catalogId?: PcCatalogOptionId;
  /** Spell picks: the selected compendium spell. */
  spellId?: number;
  /** weightedAbility picks: the weight from `distribution` at the same position. */
  weight?: number;
}

export interface PcSpellSource {
  id: PcSpellSourceId;
  origin: PcOrigin;
  classId?: PcClassId;
  featureId?: PcFeatureId;
  ability?: PcAbility;
  attackOverride?: number;
  dcOverride?: number;
  /** Optional source-specific limit, excluding cantrips and always-prepared spells. */
  preparedLimit?: number;
  ritualFromSpellbook?: boolean;
  spells: PcSpell[];
}

/** The owning origin's spell mark identifies the grant, branch, level gate and local row. */
export type PcSpellBinding =
  | (Extract<PcSpellTerms, { kind: "resource" }> & { classId: PcClassId })
  | (Extract<PcSpellTerms, { kind: "limited" }> & { poolId: PcPoolId; withSlot: boolean })
  | (Extract<PcSpellTerms, { kind: "atWill" }> & { withSlot: boolean })
  /** `poolId` is the grant's own use, spent together with the Pact Magic slot the cast names. */
  | (Extract<PcSpellTerms, { kind: "pactSlot" }> & { poolId: PcPoolId })
  | Extract<PcSpellTerms, { kind: "ritual" | "chain" }>;

export interface PcSpell extends SpellEntry {
  /** Imported casting data for school and spellbook effects. Set by the server. */
  magic?: PcSpellFacts;
  binding?: PcSpellBinding;
  id: PcSpellId;
  level: number;
  availability: "learned" | "preparable" | "alwaysPrepared";
  inSpellbook?: boolean;
  ritual?: boolean;
  withSlot?: boolean;
  atWill?: boolean;
  /** Set by its grant: the level a free use or an at will cast is made at. */
  castLevel?: number;
  /** Set by its grant too: how that cast differs from the spell. */
  castTerms?: PcCastTerms;
  freeUsePoolId?: PcPoolId;
  ability?: PcAbility;
  attackOverride?: number;
  dcOverride?: number;
  details?: {
    castingTime: string;
    range: string;
    duration: string;
    concentration?: boolean;
    components: string;
    materialCost?: string;
    paragraphs: string[];
    higherLevels?: string[];
  };
}

/** A spell that a feature lets its class cast without having it. */
export interface PcLentSpell { classId: PcClassId; spell: PcSpell }

/** A catalog alternative. Its owner keeps only the formula ID in an effect mark. */
export interface PcArmorFormula {
  id: PcArmorId;
  label: string;
  base: number;
  abilities: PcAbility[];
  maximumAbilityBonus?: number;
  /** Whether worn armor ends it (`none`) or is ignored (`any`). `cannotWear` is only in older catalog rows. */
  armor: "none" | "cannotWear" | "any";
  shield: "allowed" | "forbidden";
}

export interface PcCalculatedArmorFormula extends PcArmorFormula {
  classGranted: boolean;
  total: number;
  eligible: boolean;
  reason?: string;
}

export interface PcArmorOption {
  id: PcArmorId;
  label: string;
  base: number;
  ability?: PcAbility;
  maximumAbilityBonus?: number;
  shieldBonus?: number;
  adjustment?: number;
  condition?: string;
}

type PcAttackRoll =
  | { kind: "attack"; ability: PcAbility; proficient: boolean; adjustment?: number; override?: number }
  | { kind: "save"; ability: PcAbility; adjustment?: number; override?: number }
  | { kind: "spell"; sourceId: PcSpellSourceId; spellId: PcSpellId; roll: "attack" | "save" }
  | { kind: "manual"; text: string };

export interface PcAttack {
  id: PcAttackId;
  /**
   * The catalog item an attack added from Gear (`item:<row>`) follows: its numbers are the weapon's own and the player's, and
   * the sheet adds the held fighting style and the item's bonuses when it calculates. With another item linked to the row
   * the attack stays at those numbers. Absent: the numbers are complete as they are.
   */
  followsItem?: number;
  name: string;
  timing: PcTiming;
  roll: PcAttackRoll;
  damage: {
    type: string;
    dice?: { count: number; sides: number; cantripScaling?: "dice" | "beams" };
    flat?: number;
    ability?: PcAbility;
    expression?: string;
  }[];
  range?: string;
  mastery?: string;
  properties?: string[];
  ammunition?: string;
  notes?: string;
  /** The feature this attack belongs to. Play draws the two as one action, with the feature's uses and text. */
  featureId?: PcFeatureId;
}

export interface PcStory {
  appearance?: string;
  alignment?: string;
  personality?: string;
  ideals?: string;
  bonds?: string;
  flaws?: string;
  allies?: string;
  backstory?: string;
  notes?: string;
  /** The player's own reminders, kept on the Play tab rather than Story. */
  playNotes?: string;
}

/** Uses of one spell of a carried item: `item:<row>:<spell name>`. */
export type PcItemPoolId = `item:${PcInventoryRowId}:${string}`;
export type PcSlotPoolId = `slot:${number}`;
export type PcPoolId = PcManualPoolId | PcItemPoolId | `hd:${PcClassId}` | PcSlotPoolId | "slot:innervate" | `pact:${PcClassId}` | `arcane-recovery:${PcClassId}`;
export type PcRestKind = "short" | "long";
/** A level gate reads the pool's owning class. Without that link a gated rule is inactive. */
export type PcRecoveryRule = { fromLevel?: number } & (
  | { on: PcRestKind; kind: "all" }
  | { on: PcRestKind; kind: "fixed" | "choice"; amount: number; condition?: string }
  | { on: "initiative"; kind: "fixed"; amount: number; whenEmpty?: true }
  | { on: "initiative"; kind: "floor"; amount: number }
  /** The allowance is a resource key on the same class, resolved to a pool ID at play time. */
  | (({ on: "initiative" } | { on: "short" }) & { kind: "optional"; allowance: string; levelFactor?: number; healsLevelPlusDie?: true })
  | { on: "dawn" | "manual"; kind: "manual"; description?: string }
);

/** Another class that fills a pool shared across classes, with its own maximum by its level. */
export interface PcPoolSharer {
  classId: PcClassId;
  table: PcProgressionTable;
}

export interface PcPoolDefinition {
  id: PcManualPoolId;
  label: string;
  /** The manual number, ignored while `scaling` is present. */
  capacity: number;
  /**
   * `classId` names the class whose level `by: "classLevel"` reads. Server-owned on a catalog pool:
   * a save can only leave it out, which makes the pool manual. `sharers`: the other classes of a pool shared
   * across classes (`acrossClasses`), whose maximum is the largest of all of them.
   */
  scaling?: PcCatalogResource["capacity"] & { classId?: PcClassId; sharers?: PcPoolSharer[] };
  source: PcOrigin;
  /** Server-owned: the `PcCatalogResource` of the source option this pool tracks. */
  resourceKey?: string;
  recovery: PcRecoveryRule[];
  /** Accepted from stored builds but not read; `playChoices.limitedUses` decides what Play counts. */
  pinned?: boolean;
}

export type PcPlayModule = "actions" | "limitedUses";
/**
 * What the player shows (true) or hides (false) in a Play module, by entry key: an attack, feature or
 * pool ID, `spell:<source>:<spell>`, `item:<row>` or `slots`. A missing key follows Play's default.
 */
export type PcPlayChoices = Partial<Record<PcPlayModule, Record<string, boolean>>>;

/** One character level as it was taken. */
export interface PcLevelRecord {
  /** Character level, 1 to 20. */
  level: number;
  classId: PcClassId;
  /**
   * Hit points gained at this level before Constitution. Missing when the save could not write hit
   * points (the character was in a live encounter).
   */
  hp?: { method: "max" | "average" | "roll" | "manual"; value: number };
  /**
   * The level's hit points are not in the maximum yet: it was taken during an encounter, or moved to another class and
   * gave its roll up. Never beside `hp`. A level with neither (an older record, a maximum kept or typed) counts as in it.
   */
  rollOwed?: true;
  /**
   * Beside `rollOwed`: a whole maximum typed at the later level `by` counts this level too, so its roll is not asked. The
   * level holds what its Constitution modifier gained since `modifier`, the own one the total was typed at, moved by each
   * later change that moved no hit points (`pcWithRebasedCovered`). When the hit points of level `by` go, that gain goes and
   * the roll is owed again. A roll owed without it is in no maximum.
   */
  covered?: { by: number; modifier: number };
  /** The class spells picked at this level (compendium spell IDs), written by the save that takes the level: `[]` when it picked none. */
  spells: number[];
  /** AU pp11–12. Server-recorded local spell pairs, retained so removing this level restores the prior list. */
  mysticChanges?: { from: PcSpellId; to: PcSpellId }[];
}

/** The six scores before any increase the build applied, and how they were chosen. */
export interface PcOriginScores {
  method: "array" | "pointBuy" | "manual";
  base: Record<PcAbility, number>;
}

/** A decision answered outside the standard, kept because it cannot be recomputed. */
export interface PcCustomNote {
  /** A decision key (`level:3:subclass`, `origin:species`, `hp`, ...). */
  decision: string;
  kind: "outsideList" | "ruleAside" | "typedValue";
  /** What the player sees in the Custom choices list, written when the note is made. */
  label: string;
}

export type PcLanguageTable = "standard" | "alliance" | "horde" | "unaffiliated";

export interface PcBuild {
  paladinAtonement?: PaladinAtonement;
  version: 1;
  startingClassId?: PcClassId;
  classes: PcClass[];
  species?: PcBuildOrigin;
  lineage?: string;
  background?: PcBuildOrigin;
  advancement: "xp" | "milestone";
  progressionNotes?: string;
  training: { armor: string[]; weapons: string[]; tools: string[]; languages: string[] };
  /** Tools (names in `training.tools`) at Expertise. A tool's proficiency stays in `training.tools`. */
  toolExpertise?: string[];
  story: PcStory;
  features: PcFeature[];
  spellSources: PcSpellSource[];
  pools: PcPoolDefinition[];
  attacks: PcAttack[];
  /**
   * The attack the player marked as the pact weapon's (`item:<row>` included). Kept as it is while that attack, its item or
   * the invocation is gone, so it can name none of the build's attacks.
   */
  pactWeaponId?: PcAttackId;
  /** The attack the player marked as the Monk's dedicated weapon (TCE p48), kept and ignored in the same way. */
  dedicatedWeaponId?: PcAttackId;
  skills: Partial<Record<PcSkill, PcModifierInput>>;
  saves: Partial<Record<PcAbility, PcModifierInput>>;
  /**
   * The player's own Jack of All Trades setting. Unset, an accepted owner's `effect.jack` mark gives it (08), and a class
   * without catalog rules still gets it by name as a Bard of level 2 or more.
   */
  jackOfAllTrades?: boolean;
  proficiencyOverride?: number;
  /** The player's own values. Granted changes add their rank or bonus beside them. */
  initiative?: PcModifierInput;
  passivePerceptionOverride?: number | null;
  /**
   * Server-owned amount of the HP bonus (granted, and from items that change Constitution) the maximum already includes.
   * What an encounter kept a change of the own Constitution from moving is taken off it, so it stays owed. Can be negative.
   * Defaults to zero.
   */
  hpCredit?: number;
  /** Applies only while the species grants a size progression. Null resumes that progression. */
  sizeOverride?: PcSize | null;
  /**
   * A missing `manual` without a selected option reads the stat block's AC as a manual one. null
   * opts into deriving: from the selected option or unarmored, plus equipped items.
   */
  armor: { options: PcArmorOption[]; selectedId?: PcArmorId; /** A total typed for good. Null: the sheet works it out. */ manual: number | null };
  attunementLimit?: number;
  /** Defaults to reducing exhaustion and clearing ordinary temporary HP on a long rest. */
  rest?: { keepExhaustion?: boolean; keepTempHp?: boolean };
  playChoices?: PcPlayChoices;
  /** Overrides for reader rows, including stat-block entries and choices projected from a feature. */
  featurePlacements?: { key: string; hidden?: boolean; level?: number }[];
  /** One record per class level, in character level order. May be omitted at level zero. */
  levels?: PcLevelRecord[];
  /** The first maximum to use after undo, or a deliberate decision to keep the existing one instead of taking a die. */
  startingHitPoints?: "max" | "keep";
  originScores?: PcOriginScores;
  /** The character's opt-in table and just the names Origin added to training (including a fixed language). */
  originLanguages?: { table: PcLanguageTable; learned: string[] };
  customNotes?: PcCustomNote[];
}

export interface PcCondition {
  id: PcConditionId;
  name: string;
  source?: string;
  expiresOn?: PcRestKind;
  expiresAt?: string;
}

export type PcCoin = "cp" | "sp" | "ep" | "gp" | "pp";
export type PcPurse = Record<PcCoin, number>;

export interface PcRecoveryOffer {
  poolId: PcPoolId;
  /** The pool itself identifies a once-per-Start offer without a separate payment. */
  allowanceId: PcPoolId;
  /** For a combat offer this is fixed at Start, before any further spending. */
  restores: number;
}

export interface PcRecoveryOfferView extends PcRecoveryOffer {
  poolLabel: string;
  allowanceLabel: string;
  healing?: { level: number; die?: PcCatalogDice };
}

export interface PcOptionalRecovery extends PcRecoveryOffer {
  poolLabel: string;
  allowanceLabel: string;
  unavailable?: string;
}

/** The last committed Boon of Spell Recall roll. Only local spell IDs are kept. */
export interface PcSpellRecall {
  revision: number;
  slotLevel: number;
  roll: number;
  retained: boolean;
  spell?: PcSpellId;
}

export interface PcPlayState {
  cauldron?: PcCauldron;
  startingGear?: PcStartingReceipts;
  artificer?: ArtificerState;
  druid?: PcDruidPlay;
  /** Instantaneous gifts, in the order received. Only a self-cast slot has an owning class. */
  innervate?: { at: number; classId?: PcClassId }[];
  version: 1;
  paladin?: PaladinState;
  /** The Ranger's Primal Companion. Absent: no beast yet. */
  primalBeast?: PrimalBeast;
  /** The bound Ranger died. Reset alone can discard that death. */
  beastOnReset?: PrimalBeast;
  /** The 2014 Beast Master's companion. Never beside a `primalBeast`. */
  bondedBeast?: BondedBeast;
  drake?: Drake;
  /** As `beastOnReset`. */
  drakeOnReset?: Drake;
  /** Only while the corresponding FTD counter is absent after a build change. */
  retiredDrakeUses?: Partial<Record<"summon" | "breath" | "resistance", number>>;
  /** A Warcraft Hunter's weapon mastery given up for the beast's. Absent: not asked yet. */
  beastMastery?: BeastMastery;
  /** The beast's specialization spell is used until its Ranger completes a Long Rest. */
  beastSpellSpent?: true;
  monk?: PcMonkPlay;
  xp: number;
  inspired: boolean;
  tempHp: number;
  conditions: PcCondition[];
  exhaustion: number;
  preparedSpellIds: PcSpellId[];
  /** Earlier ordinary picks displaced by a class's always-prepared grants, retained for Undo. */
  releasedPreparations?: { classId: PcClassId; id: PcSpellId; level: number; index: number }[];
  wizards?: WizardState[];
  warcraftRenown?: WarcraftRenown;
  spellRecall?: PcSpellRecall;
  /** Expended counts by stable ID, including counts above a reduced capacity. */
  spent: Partial<Record<PcPoolId, number>>;
  /**
   * Spell slots made from points this day, on top of the normal ones, by slot pool. Their spent uses count in `spent` with
   * the others of the level. A Long Rest removes the key. Read through `pcCreatedSlots`.
   */
  createdSlots?: Partial<Record<PcSlotPoolId, number>>;
  /** Only combat start creates offers. */
  offers?: PcRecoveryOffer[];
  coins: PcPurse;
  /** The highest character level the GM has granted. Not validated on storage. */
  grantedLevel?: number;
}

export interface PcPoolView {
  id: PcPoolId;
  label: string;
  source: PcOrigin;
  capacity: number;
  current: number;
  /** Never above the capacity for a pool with `scaling`. Other pools show the stored count. */
  spent: number;
  /** Uses without a limit (`unlimitedFrom`): nothing is counted, and the stored count waits for a level below it. */
  unlimited?: true;
  /** A special-purpose spell slot (`slotLevel`) can cast only these spells. */
  slotFor?: PcSpellId[];
  /**
   * An item spell's uses spent before its effect was linked to the spell's ID, under the spell's name.
   * Counted while `id` holds no count; any write to the pool clears it.
   */
  legacyId?: PcPoolId;
  scaling?: PcPoolDefinition["scaling"];
  recovery: PcRecoveryRule[];
  pinned?: boolean;
  kind: "manual" | "hitDie" | "slot" | "pact" | "arcaneRecovery" | "item";
  classId?: PcClassId;
  die?: PcClass["hitDie"];
  slotLevel?: number;
  /** Slots of `capacity` made from points, which end on a Long Rest. */
  created?: number;
}

export interface PcSpellView extends PcSpell {
  /** A custom, edited, mismatched or unavailable link keeps ordinary casting only. */
  unpublished?: true;
  /** On the actual Fey Wanderer awards only: casting guidance, and the right to a one-minute Summon Fey (`feyMinute`). */
  rangerGrant?: "reinforcements" | "wanderer";
  druidGrant?: "circle" | "companion" | "dreams";
  psionicPoolId?: PcPoolId;
  starMapStowed?: true;
  potentSpellcasting?: number;
  /** Also accessible in a currently attuned physical spellbook, even if the original was lost. */
  inVolume?: true;
  /** Closed set for a bound spell. Missing pool means the corresponding debit is unavailable. */
  rights?: { withSlot: boolean; ritual: boolean; atWill: boolean; poolId?: PcPoolId };
  sourceId: PcSpellSourceId;
  eligible: boolean;
  /** Ready to cast, including a known caster's known spells. */
  prepared: boolean;
  canPrepare: boolean;
  attack?: number;
  attackCard?: AttackCard;
  dcCard?: import("shared/domain/dnd5e/rollNumbers.js").RollCard;
  dc?: number;
  abilityModifier?: number;
  proficiency: number;
}

export interface PcDamageValue { expression: string; type: string; beams?: number }
export type PcCalculatedAttack = PcAttack & {
  rollValue: number | string | undefined;
  damageValues: PcDamageValue[];
  /** Why the numbers are what they are, where anything changes them. */
  attackCard?: AttackCard;
  damageCard?: Omit<DamageCard, "parts">;
};

export interface PcCalculatedSheet {
  /** A class can override the species type without changing the original entity. */
  creatureType?: "undead";
  /** Effective armor worn without training. A Shield alone only loses its AC bonus. */
  untrainedArmor?: { categories: ("light" | "medium" | "heavy")[]; reason: string };
  druidForm?: { name: string; senses: string[] };
  level: number;
  proficiency: number;
  derivedProficiency: number;
  abilities: Record<PcAbility, { score: number; modifier: number }>;
  rolls: import("shared/domain/dnd5e/rollNumbers.js").RollReason[];
  checks: Record<PcAbility, PcCalculatedModifier>;
  concentration: import("shared/domain/dnd5e/rollNumbers.js").RollCard;
  death: import("shared/domain/dnd5e/rollNumbers.js").RollCard;
  skills: Record<PcSkill, PcCalculatedModifier>;
  saves: Record<PcAbility, PcCalculatedModifier>;
  customSkills: Record<string, string>;
  customSaves: Record<string, string>;
  passivePerception: { total: number; derived: number; override?: number };
  initiative: PcCalculatedModifier;
  hp: { bonus: number; owed: number };
  size: DnD5eEntityDetails["size"];
  ac: {
    untrainedShield?: true;
    total: number; unarmored: number; manual?: number; selectedId?: PcArmorId; options: (PcArmorOption & { total: number })[];
    formulas: PcCalculatedArmorFormula[];
    /** Why it is this number. */
    card: StatCard;
  };
  /** The build's attacks, then the unarmed strikes and natural attacks of held features (`unarmed:<id>`), which are never saved. */
  attacks: PcCalculatedAttack[];
  /** What changes them, for an attack made away from the sheet. */
  hits: HitReason[];
  /** One per equipped weapon, with its bonuses, under the ID `item:<row>`. Not part of the build until the player adds it. */
  suggestedAttacks: (PcCalculatedAttack & {
    rowId: PcInventoryRowId;
    /**
     * The attack to add: the weapon alone, marked `followsItem`, before a style, a bonus, Martial Arts or an infusion. A
     * weapon with no catalog link has nothing to follow, so its attack holds the style and the bonus and no mark.
     */
    stored: PcAttack;
  })[];
  /** Attacks one Attack action gives with any weapon, 1 without a feature that says more. */
  attacksPerAction: number;
  /** Only with a feature that gives the pact weapon its own number. `attackId`: the marked attack, while it can be made. */
  /** `hexOffered`: the mark is Hex Warrior's alone, and these are the attacks that may take it. */
  pactWeapon?: { attacks?: number; attackId?: PcAttackId; hexOffered?: PcAttackId[] };
  /** Present while a feature gives the mark: the attacks that may take it, and the one it counts on now. */
  dedicatedWeapon?: { offered: PcAttackId[]; attackId?: PcAttackId };
  itemModifiers: PcItemModifier[];
  itemSpells: PcItemSpellSource[];
  /** The stat block's speeds and defenses with those of items. The stat block itself never holds item effects on them. */
  speeds: DnD5eEntityDetails["speeds"];
  speedCard?: import("../../domain/dnd5e/speed.js").SpeedCard;
  defenses: Record<"resist" | "immune" | "vulnerable" | "conditionImmune", {
    value: string;
    /** A qualifier the damage resolver must ask about. */
    note?: string;
    /** Display only. A named, active defense may have no remaining conditions. */
    sourceLabel?: string;
    rowId?: PcInventoryRowId;
    item?: string;
  }[]>;
  /** Changes a critical hit to a normal hit unless Incapacitated. Never modifies a typed damage total. */
  criticalProtection?: "fungalBody";
  cantripMultiplier: number;
  spells: PcSpellView[];
  spellPreparation: {
    sourceId: PcSpellSourceId;
    maxLevel: number;
    limit?: number;
    count: number;
    cantripLimit?: number;
    /** The class knows its spells: `limit` and `count` cover spells known, which need no preparation. */
    known?: true;
  }[];
  effectiveCasterLevel: number;
  pools: PcPoolView[];
  offers: PcRecoveryOfferView[];
  optionalRecoveries: PcOptionalRecovery[];
  copperValue: number;
  attunement: { limit: number; used: number; available: number };
}

export interface PcInventoryRow extends DnD5eInventoryEntry {
  rowId: PcInventoryRowId;
  /** Current, player-visible printings granted by an attuned spellbook. Never part of a gear write. */
  wizardPages?: Omit<PcSpell, "id" | "availability">[];
  /** Charge capacity of the visible linked item (or custom item), before this copy has its own charge state. */
  chargeCapacity?: number;
  /** Of a visible linked item that has as many charges as are rolled for each copy: "1d8 + 1". The table sets them. */
  chargeRoll?: string;
  /** Explicit attunement eligibility of a visible linked item (requires_attunement or optional attunement). */
  attunement?: { prerequisite?: string; optional?: true };
  copy?: PcItemCopyState;
}

export interface PcItemCopyState {
  cauldron?: true;
  artificer?: ArtificerCopy;
  attuned?: true;
  /** Server-owned marker and shared item identity for copies of a custom item. */
  customAttunement?: { identity: string };
  charges?: { current: number; max: number };
  /** The one damage type of this copy, where its item has a row that is `fixed`. Absent: asked at every hit. */
  damageType?: string;
}

/** Trusted item properties for rule evaluation. Projected gear can redact the catalog link. */
export interface PcItemRules {
  attunement?: { identity: string; prerequisite?: string; optional?: true };
  chargeCapacity?: number;
  chargeRoll?: string;
  recharge?: ItemRecharge;
}

export interface PcRevisions {
  build: number;
  play: number;
  inventory: number;
}

/** As they are stored. `maxHp` is the character's own maximum, without what runs on them. */
export interface PcVitals {
  currentHp: number;
  maxHp: number;
  tempHp: number;
  conditions: PcPlayState["conditions"];
  exhaustion: number;
}

/** As the sheet shows them. */
export type PcSheetVitals = Omit<PcVitals, "maxHp"> & {
  /** The maximum in use. Nothing adds to it, and nothing stores it. */
  fullHp: number;
  /** What it is made of, while something changes it. */
  hpCard?: StatCard;
};

export type PcSheetAuthority =
  | { kind: "persistent" }
  | { kind: "other-scope" }
  | {
      kind: "live";
      encounterId: PcEncounterId;
      instanceId: PcEncounterInstanceId;
      encounterName?: string;
      operationVersion: number;
      /** The current board round when an action starts a timed effect. */
      currentRound?: number;
      vitals: PcVitals;
      combat: Pick<DnD5eEntityState, "conditions" | "deathSaveSuccesses" | "deathSaveFailures" | "stable" | "isConcentrating">
        & { reactionSpent: boolean;
        /** What its effects change, and those that it put on others for itself. */
        changes?: BoardChange[];
        /** Typed on the board for this fight. */
        typedAc?: number };
    };

export interface PcSheetContext {
  campaignId: number;
  authority: PcSheetAuthority;
  capabilities: { editBuild: boolean; commands: PcSheetCommandKind[]; liveActions: boolean };
}

export type PcSpecialFeatureFamily = "maneuver" | "invocation" | "metamagic";

export const TRANSMUTABLE = ["acid", "cold", "fire", "lightning", "poison", "thunder"] as const;
export type Transmutable = typeof TRANSMUTABLE[number];

/** A held cast option as it was read. The server determines the price. */
export interface PcCastOption {
  swap?: { from: Transmutable; to: Transmutable };
  featureId: PcFeatureId;
  use: string;
  option: { id: number; revision: number };
  poolId?: PcPoolId;
}

export interface PcFeatureCatalogEntry {
  kind: PcCatalogKind;
  revision: number;
  /** What the option lets its holder do, as the Compendium has it now. */
  uses?: FeatureUse[];
  origin: PcCatalogOrigin;
  family?: PcSpecialFeatureFamily;
  originFeat?: true;
  /** Class levels attached to the source option's catalog choices. */
  progression?: { key: string; level: number }[];
  /** Visible fixed feat awards that already have a link in this build. */
  grantedFeatIds?: PcCatalogOptionId[];
  /** A background: the build links every feat it grants outright, one the viewer cannot see included. */
  grantedFeatsHeld?: true;
}

export interface PcSheet {
  /** A stat-block edit can advance the revision while the build is still virtual. */
  hasStoredBuild: boolean;
  /** Held Ranger benefits resolved before hiding catalog links. Only character-local IDs leave the server. */
  ranger?: {
    reserved: PcPoolId[];
    marks: { sourceId: PcSpellSourceId; spellId: PcSpellId; poolId?: PcPoolId }[];
    tireless: PcPoolId[];
    shortRest: boolean;
    beasts?: PrimalBeastGrant[];
    drake?: DrakeGrant;
    /** Counters an earlier Build granted for the beast's spell. Each is the same single use as `play.beastSpellSpent`. */
    beastSpellPools?: PcPoolId[];
  };
  /** While an encounter holds the character: the copies of an official Hunter's Mark. A cast has to say who the quarry is, or that they are off the board. */
  huntersMarks?: { sourceId: PcSpellSourceId; spellId: PcSpellId; printing: "revised" | "older" }[];
  /** Only while its one cast is planned. Never sent or stored. */
  lent?: PcLentSpell;
  winterWalker?: WinterWalker;
  wizardBeasts?: WizardBeastChoice[];
  /** The Beasts a 2014 Beast Master may bond with now. */
  companionBeasts?: CompanionBeastChoice[];
  druidBeasts?: PcDruidBeastChoice[];
  /** Local Druid spell copies with a visible, unedited printed profile for use on Play. */
  druidCalls?: PcSpellId[];
  entity: DnD5eEntityDetails;
  build: PcBuild;
  play: PcPlayState;
  inventory: { items: PcInventoryRow[]; revision: number };
  revisions: PcRevisions;
  context: PcSheetContext;
  vitals: PcSheetVitals;
  calculated: PcCalculatedSheet;
  legacyFeatures: PcFeature[];
  /** Local feature held for the species' lineage choice, even when the catalog links are hidden. */
  lineageFeatureId?: PcFeatureId;
  /** Catalog metadata for visible options linked from this build. */
  featureCatalog?: Partial<Record<PcCatalogOptionId, PcFeatureCatalogEntry>>;
  /**
   * Each origin acquired from the catalog, also one whose link the viewer cannot see. An option that
   * is hidden or outside the campaign reads as `current` where the viewer cannot see it.
   */
  catalogStates?: Partial<Record<PcOriginRef, PcCatalogState>>;
  /**
   * Per class, the feature options it does not give while a subclass the viewer cannot see is held (that subclass's
   * `replacesClassFeatures`). Computed on each read, only of options the viewer can see.
   */
  leftOutClassFeatures?: Partial<Record<PcClassId, PcCatalogOptionId[]>>;
  /**
   * Per origin that reads `changed`, the keys of the plan lines the player turned down, which the review of its Update
   * starts unticked. Computed on each read, only of lines this viewer's own record of the option offers.
   */
  turnedDownLines?: Partial<Record<PcOriginRef, string[]>>;
  /** Only in the answer to `refreshOrigin`: the choices that no longer fit and were dropped, and what a lineage took from its species. */
  refreshIssues?: PcFieldIssue[];
}

export type PcSpeedBonus = NonNullable<PcCatalogMetadata["speedBonus"]>;
export type PcWalkingSpeed = NonNullable<PcCatalogMetadata["walkingSpeeds"]>[number];

/** The entity fields an acquired option can change. */
export type PcAcquireEntity = Pick<DnD5eEntityDetails, "abilityScores" | "speeds" | "senses" | PcCatalogDefense>;

/** What one acquire-plan line adds. IDs, rules text and spell details are filled in when it is applied. */
export type PcBuildPatch =
  | { kind: "hitDie"; hitDie: PcClass["hitDie"] }
  | { kind: "classRules"; block: "spellcasting" | "subclassSpellcasting"; spellcasting?: PcCatalogSpellcastingRules }
  | { kind: "save"; ability: PcAbility }
  /** `rank`: Expertise in a skill the character is proficient in, else proficiency. */
  | { kind: "skill"; skill: PcSkill; rank?: "expertise" }
  /** `rank`: Expertise in a tool the character holds (`toolExpertise`), else proficiency. */
  | { kind: "training"; list: keyof PcBuild["training"]; value: string; rank?: "expertise" }
  | { kind: "speed"; mode: string; distance: number; branch?: PcCatalogBranch }
  /** A speed equal to the current walking speed, unusable under its restriction (08). */
  | { kind: "speed"; mode: PcWalkingSpeed["mode"]; relativeTo: "walk"; restriction?: PcWalkingSpeed["restriction"]; branch?: PcCatalogBranch }
  | { kind: "sense"; sense: string; distance: number; mode?: "absolute" | "add"; grantId?: string; conditionNote?: string; branch?: PcCatalogBranch }
  | { kind: "defense"; category: PcCatalogDefense; value: string; conditionNote?: string; grantId?: string; choice?: string; branch?: PcCatalogBranch }
  /** `capped`: a fixed increase whose maximum leaves only `amount` of its printed points. */
  | { kind: "abilityIncrease"; ability: PcAbility; amount: number; mark: string; capped?: boolean }
  | { kind: "spellSource" }
  | { kind: "spell"; spell: {
    name: string; source?: string; spellId?: number; mode: "known" | "innate" | "prepared";
    /** A fixed PHB grant on a revised subclass. The catalog's source still identifies the original grant line. */
    preferRevised?: true;
    spellGrant?: PcCatalogSpellGrant; level?: number; ability?: PcAbility; choice?: string; branch?: PcCatalogBranch;
  } }
  | { kind: "pool"; resource: PcCatalogResource }
  | { kind: "feature"; optionId: PcCatalogOptionId; name: string; optionKind: PcCatalogKind; level?: number };

export interface PcAcquireLine {
  /** Stable: `<optionId>:<kind>:<detail>`. */
  key: string;
  kind: PcBuildPatch["kind"];
  label: string;
  /** Missing while the line waits for a choice or a class; its key is refused until then. */
  apply?: PcBuildPatch;
  /** The build already has it. Its key is accepted and adds nothing. */
  alreadyPresent?: true;
  /**
   * The class level (class or subclass option) or character level (otherwise) at which the line
   * arrives. Missing means "with the option itself".
   */
  level?: number;
  /** Why the line starts unticked: an open choice, an increase the user may have made, or no class to scale with. */
  unticked?: "choice" | "abilityIncrease" | "class";
}

export interface PcAcquirePlan {
  lines: PcAcquireLine[];
}

/**
 * The confirmed lines of one option's plan. The save's build already holds the class, subclass, species
 * or background itself. Anything else is held as a feature: `featureId`, else the last one from this
 * option, else the plan's own `feature` line adds it. One entry covers one option; a granted feature's
 * own pools, spells and nested features come from a further entry for that feature.
 */
export interface PcAcquireRequest {
  optionId: PcCatalogOptionId;
  /** Required for a class or subclass; for a feature, the class its level and uses follow. */
  classId?: PcClassId;
  /** Defaults to the class's level in the saved build, and is never above it. */
  classLevel?: number;
  featureId?: PcFeatureId;
  /** Answers to the option's choices. On a feature they replace its stored answers to the same choices. */
  selections?: PcFeatureChoice[];
  keys: string[];
}

export interface PcBuildSave {
  paladinOath?: PaladinOathDecision;
  /** DM permission for a new Demon Hunter with fewer than three levels available. */
  earlyDemonHunter?: true;
  expectedRevision: number;
  /** Fill open places on this newly advanced class, in selection order, under the same lock as the level. */
  levelPreparation?: { classId: PcClassId; spellIds: number[]; expectedPlay: number };
  /** One cantrip and one leveled spell can be exchanged at a new Mystic Arts Monk level. */
  mysticReplacements?: { from: PcSpellId; spellId: number }[];
  /**
   * The resulting maximum HP and HP credit the preview showed when confirming a change. When the save under lock
   * would store others, it is refused as stale and nothing changes. Absent: the save is not checked.
   */
  confirmedMaximum?: { maximum: number; credit: number };
  /**
   * `entity.hp` is the whole maximum the player typed (Details, the Level stop's "Type a total"): it is stored as sent and
   * the HP bonus still owed counts as inside it, so nothing is added. Absent, `entity.hp` is a base (a level's
   * gain, an Undo) counted at the Constitution held before the save. The server moves it for the Constitution increases
   * the save takes or gives up, and adds the owed bonus. Only with `entity.hp`.
   */
  typedMaximum?: true;
  /**
   * The ability scores sent (the Origin stop's typed ones) count for the maximum HP. An `entity.hp` sent with them holds the
   * change already. Without one, or while an encounter holds the hit points, the server works it out, and in an encounter it
   * stays owed. Absent, scores typed move no hit points. Only with `entity.abilityScores`.
   */
  scoresCountForMaximum?: true;
  build: PcBuild;
  entity?: Partial<Pick<DnD5eEntityDetails,
    "name" | "imageUrl" | "abilityScores" | "hp" | "ac" | "speeds" | "size" | "alignment" | "passivePerception"
    | "saves" | "skills" | "senses" | "languages" | "resistances" | "immunities" | "vulnerabilities" | "conditionImmunities"
    | "traits" | "actions" | "spellcasting">>;
  /** Applied in order to `build` and `entity`. The server resolves every plan itself. */
  acquire?: PcAcquireRequest[];
  /**
   * The preparations the confirmed level change unprepares above a lowered limit (Q69), as its preview showed. When the
   * save under lock would unprepare others, it is refused as stale and nothing changes. Absent: the save is not checked.
   */
  unprepared?: PcSpellId[];
  /** Adds the printed text of the species and background the build links and shows no entry for, as its players read it. */
  originTexts?: true;
}

export interface PcMonkRest {
  dedicatedWeaponId?: PcAttackId;
  brew?: PcBrewChoice;
}
interface PcRestSelection extends PcMonkRest {
  naturalRecovery?: { slots: { poolId: PcPoolId; amount: number }[] };
  walkerInDreams?: { spellId: PcSpellId; hasDestination?: boolean };
  /** AU p. 12. Recover one expended spell slot after normal short-rest recovery. */
  mysticSlot?: PcPoolId;
  /** Allowance IDs selected for this short rest. */
  optional?: PcPoolId[];
  hitDice?: { poolId: PcPoolId; roll: number }[];
  recoveries?: { poolId: PcPoolId; amount: number; conditionMet?: true }[];
  arcaneRecovery?: { classId: PcClassId; holdingBook?: boolean; slots: { poolId: PcPoolId; amount: number }[] };
}

export type PcRest =
  | ({ kind: "short"; completed: true; beast?: PrimalBeastShortRest } & PcRestSelection)
  /** `dawn`: the rest spans a dawn, so pools that recover at dawn refill too. */
  | ({ kind: "long"; completed: true; druidOmen?: PcDruidOmen; druidLand?: PcDruidLand; dawn?: boolean; cenarionSanctuary?: true; earthenSanctuary?: true; recoveries?: PcRestSelection["recoveries"]; beast?: PrimalBeastLongRest } & PcMonkRest)
  | { kind: "short"; completed: false }
  | { kind: "long"; completed: false; completedShortRest?: PcRestSelection & { beast?: PrimalBeastShortRest } };

type PcExpected<K extends keyof PcRevisions> = { expected: Pick<PcRevisions, K> };
export type PcPlantGrowth = "overgrowth" | "enrichment";
/** How many dice to take from one Hit Die pool. */
export interface PcHitDiceSpend {
  poolId: PcPoolId;
  count: number;
}

export type PcCastingPayment =
  | { kind: "slot"; poolId: PcPoolId }
  | { kind: "freeUse"; poolId: PcPoolId }
  | { kind: "resource"; poolId: PcPoolId }
  | { kind: "atWill" }
  | { kind: "ritual" };

/**
 * Applies the HP bonus still owed (`calculated.hp.owed`), from while an encounter held the character's vitals or an item changed in the Compendium:
 * the maximum moves by it (clamped) and the credit becomes the bonus. Nothing owed: no change. Refused while bound.
 */
export type PcSettleMaxHpCommand = PcExpected<"build" | "play"> & { kind: "settleMaxHp" };

export type PcSheetCommand =
  | (PcExpected<"build" | "play" | "inventory"> & { kind: "tireless"; poolId: PcPoolId; roll: number; tempHp?: TempHpChoice })
  | (PcExpected<"build" | "play" | "inventory"> & { kind: "cauldron"; action: PcCauldronAction })
  | (PcExpected<"build" | "play" | "inventory"> & { kind: "startingGear"; choices: PcStartingChoices })
  | (PcExpected<"build" | "play" | "inventory"> & { kind: "artificer"; action: ArtificerAction })
  | (PcExpected<"build" | "play"> & (
    | { kind: "warcraft"; action: WarcraftAction }
    | { kind: "wizard"; classId: PcClassId; action: WizardAction }
    | { kind: "wizardBook"; classId: PcClassId; action: WizardBookAction }
    | { kind: "setHp"; hp: number }
    | { kind: "damage"; amount: number }
    | { kind: "paladin"; action: PaladinAction }
    | { kind: "setPrepared"; sourceId: PcSpellSourceId; spellId: PcSpellId; prepared: boolean }
    /** `also`: so much of another counter goes with it. Only a use in a fight says so, never a request. */
    | { kind: "spendPool" | "restorePool" | "correctPool"; poolId: PcPoolId; amount: number; also?: { poolId: PcPoolId; amount: number } }
    | { kind: "druid"; action: PcDruidAction }
    | { kind: "primalBeast"; action: PrimalBeastAction }
    | { kind: "exchangePool"; poolId: PcPoolId; payerId: PcPoolId }
    /** Spends one use of `poolId` to restore expended Pact Magic slots (Magical Cunning / Eldritch Master). */
    | { kind: "recoverPactSlots"; poolId: PcPoolId }
    /** One spell slot into points of `poolId`, or points into one slot, as the held feature's `slotConversion` allows. */
    | { kind: "convertSlot"; poolId: PcPoolId; slotPoolId: PcPoolId; gain: "points" | "slot" }
    | { kind: "cast"; sourceId: PcSpellSourceId; spellId: PcSpellId; payment: PcCastingPayment; options?: PcCastOption[]; plantGrowth?: PcPlantGrowth; feyMinute?: true; noQuarry?: true; winter?: WinterCasting; potionId?: number; artificer?: ArtificerCast; druidChoice?: number; wizard?: WizardCasting;
      /** The Hit Dice Arcane Vigor spends with its slot. No other spell takes them. */
      hitDice?: PcHitDiceSpend[] }
    | { kind: "rest"; rest: PcRest }
    | { kind: "answerRecovery"; allowanceId: PcPoolId; accept: boolean; mysticSlot?: PcPoolId }
  ))
  | (PcExpected<"build" | "play" | "inventory"> & {
    kind: "wizardVolume"; classId: PcClassId; rowId: PcInventoryRowId; action: WizardVolumeAction;
  })
  | (PcExpected<"build" | "play" | "inventory"> & {
    kind: "castItem"; rowId: PcInventoryRowId; name: string; level?: number; payment: PcItemCastPayment;
  })
  | PcSettleMaxHpCommand
  | (PcExpected<"play"> & (
    | { kind: "setTempHp"; hp: number }
    | { kind: "setConditions"; conditions: PcCondition[] }
    | { kind: "setExhaustion"; level: number }
    | { kind: "setInspiration"; inspired: boolean }
    | { kind: "setXp"; xp: number }
    /** GM only. Sets `play.grantedLevel`; 0 to 20. */
    | { kind: "grantLevel"; level: number }
    | { kind: "addCoin" | "spendCoin"; coin: PcCoin; amount: number }
  ))
  | (PcExpected<"inventory"> & (
    /** `used`: a use of the item takes it, so its attunement and its charges go with it. */
    | { kind: "consumeItem"; rowId: PcInventoryRowId; amount: number; used?: true }
    | { kind: "spendCharge"; rowId: PcInventoryRowId; amount: number }
    /** `rolled`: `current` is what was rolled for a copy whose item has no fixed number, so it is its maximum too. */
    | { kind: "setCharges"; rowId: PcInventoryRowId; current: number; rolled?: true }
    /** Without a type it is asked at every hit again. */
    | { kind: "setDamageType"; rowId: PcInventoryRowId; damageType?: string }
    | { kind: "endAttunement"; rowId: PcInventoryRowId; completedRest: true }
  ))
  /**
   * Updates one origin to its option's current text and rules, with the pools and spell sources that
   * came with it. Custom text stays. `keys` also adds those lines of the option's acquire plan. `acquire` are the requests a
   * save sends after them: what the features this update adds bring themselves, or another copy of one the option grants twice.
   */
  | (PcExpected<"build"> & { kind: "refreshOrigin"; originRef: PcOriginRef; keys?: string[]; acquire?: PcAcquireRequest[] })
  | (PcExpected<"build" | "inventory"> & {
    kind: "attune"; rowId: PcInventoryRowId; completedRest: true; prerequisiteMet?: true;
  });

export type PcSheetCommandKind = PcSheetCommand["kind"];

export type PcConflictReason = "stale" | "capability" | "liveAuthority" | "resource" | "stock" | "eligibility";
export interface PcFieldIssue { field: string; message: string }
export type PcCommandIssue =
  | { kind: "invalid"; issues: PcFieldIssue[] }
  | { kind: "conflict"; reason: PcConflictReason; message: string; domain?: keyof PcRevisions };

export interface PcSheetConflict {
  message: string;
  reason: PcConflictReason;
  domain?: keyof PcRevisions;
  sheet: PcSheet;
}

/** One party character's levels, for the GM's party and grant screens. */
export interface PcPartyLevelRow {
  entityId: number;
  name: string;
  /** Usernames of the controlling players who are members of the campaign. */
  players: string[];
  /** The total class level. */
  level: number;
  /** The highest total level the character may hold now. */
  availableLevel: number;
  advancement: PcBuild["advancement"];
}
export interface PcPartyLevels { party: PcPartyLevelRow[] }
/** Each entry raises the character's granted level to `toLevel` (1 to 20) when it is higher. */
export interface PcPartyLevelGrant { grants: { entityId: number; toLevel: number }[] }
