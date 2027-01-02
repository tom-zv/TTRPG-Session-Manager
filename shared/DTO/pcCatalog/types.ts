import type { FighterUse } from "shared/domain/encounters/dnd5e/pcFighterResources.js";
import type { TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { PcAbility, PcArmorFormula, PcRecoveryRule, PcSize } from "../pcSheets/types.js";
import type { OwnChange } from "shared/domain/dnd5e/statChange.js";
import type { SPELL_SCHOOLS, SpellCastingUnit } from "shared/domain/dnd5e/spell.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { PcUnarmedRule } from "shared/domain/encounters/dnd5e/pcUnarmedRules.js";
import type { PcWeaponRule } from "shared/domain/encounters/dnd5e/pcWeaponRules.js";
import type { PaladinGrant } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import type { PcMonkRule } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import type { WarcraftRule } from "shared/DTO/pcSheets/warcraft.js";
import type { WizardRule } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { CompendiumCampaigns, CompendiumGmState, CompendiumPlacement } from "shared/domain/compendiumScope.js";

export const PC_CATALOG_KINDS = [
  "class", "subclass", "classFeature", "subclassFeature", "species", "lineage", "background", "feat", "optionalFeature",
] as const;

export type PcCatalogKind = typeof PC_CATALOG_KINDS[number];
export type PcCatalogEdition = "2014" | "2024";
export const PC_CATALOG_ORIGINS = ["imported", "edited", "homebrew"] as const;
/** `edited`: an imported option changed in the app. */
export type PcCatalogOrigin = typeof PC_CATALOG_ORIGINS[number];

export interface PcCatalogOptionIdentity {
  id: number;
  kind: PcCatalogKind;
  name: string;
  source: string;
  origin: PcCatalogOrigin;
  /** The official WoW Demon Hunter class or subclass, including a locally edited printing. */
  demonHunter?: true;
  edition?: PcCatalogEdition;
  level?: number;
  families?: string[];
}

/** An option that another option's detail links to: a reference's target or a choice's offer. */
export interface PcCatalogLinkedOption extends PcCatalogOptionIdentity {
  /**
   * GM reads only: players in the read's campaign cannot see this option (hidden there, or below a hidden
   * option), so it cannot be given to a character there. Absent when it can, and in every player read.
   */
  hidden?: true;
  /**
   * A choice's target only: the feats and optional features the import names as its other printings (`reprintedAs`,
   * either way). A held answer to the choice that links one of them is an answer with this target.
   */
  printings?: number[];
  /** A feat that can be taken more than once, by its own `metadata.repeatable`. */
  repeatable?: true;
}

/** The option's campaigns and visibility as the read's campaign sees them. */
export interface PcCatalogPlacement extends CompendiumGmState {
  /** Null for an every-campaign option, else the campaign this read is in (`campaignIds` has them all). */
  campaignId: number | null;
}

export interface PcCatalogOptionSummary extends PcCatalogOptionIdentity {
  parent?: PcCatalogOptionIdentity;
  /** Included for GM administration. */
  placement?: PcCatalogPlacement;
}

export interface PcCatalogSection {
  title?: string;
  text: string;
}

export type PcCatalogRelationKind = "parent" | "progression" | "feature" | "variant" | "grant" | "mention";

export interface PcCatalogReference {
  relation: PcCatalogRelationKind;
  option: PcCatalogLinkedOption;
  level?: number;
  grantsSubclass?: boolean;
}

export type PcCatalogDefense = "resistances" | "immunities" | "vulnerabilities" | "conditionImmunities";
export type PcCatalogTrainingRank = "proficient" | "expertise";

/** Select one alternative per group. Children in the same branch share that decision. */
export interface PcCatalogBranch {
  groupId: string;
  alternativeId: string;
}

export interface PcCatalogValue {
  /** For a categorized offer the answer ID is `category:key`, e.g. `skill:arcana`. */
  value: string;
  label: string;
  category?: PcCatalogProficiency["kind"] | PcCatalogDefense;
  rank?: PcCatalogTrainingRank;
  /** Evaluated before this grant, including earlier accepted training. */
  eligibility?: "proficient" | "untrained";
  /** The Compendium item this value names, by name and source. */
  item?: { name: string; source?: string };
  /** A weapon mastery kind's category, so one the character is not trained with can be marked (XPHB p209). */
  weaponCategory?: "simple" | "martial";
  /** The level that opens it. Only a group's question has it, from its alternative. */
  level?: number;
}

interface PcCatalogChoiceBase {
  key: string;
  label: string;
  level?: number;
  branch?: PcCatalogBranch;
  /** What of a saved answer may be exchanged and when (C6c-3). Shown, never enforced. `feature`: only for a holder of it. */
  allowances?: { text: string; feature?: string }[];
}

export type PcSpellAllowance = {
  kind: "limited";
  capacity: { kind: "fixed"; uses: number } | { kind: "ability"; ability: PcAbility } | { kind: "proficiency" };
  /** Short also recovers on a long rest. Ability capacity has a minimum of one. */
  recovery: "short" | "long";
} & ({ per: "spell" } | { per: "group"; bucketId: string });

export type PcSpellTerms =
  | PcSpellAllowance
  | { kind: "resource"; resourceKey: "channel-divinity" | "focus-points" | "ki-points" | "rages" | "sorcery-points"; amount: number }
  | { kind: "ritual" }
  /** `noRitual`: the Magic action alone (WoW Pact of the Legion). */
  | { kind: "chain"; noRitual?: true }
  /** `whilePrepared`: only while the same spell is prepared on its source by itself. The grant never prepares it (2014 Spell Mastery). */
  | { kind: "atWill"; whilePrepared?: true }
  /** Each use of the grant's own `daily` allowance also spends a Pact Magic slot, and the cast is made at that slot's level. */
  | { kind: "pactSlot" };

/**
 * How a cast differs from the spell's own, apart from what pays for it. A grant that says so
 * takes no slots. Read by `castTermsOf` and `pcCastTiming`, for the sheet's Cast and the fight's form.
 */
export interface PcCastTerms {
  /** What it takes of the turn in place of the spell's casting time. */
  takes?: "action" | "bonus action" | "nothing";
  /** It lasts a minute and needs no Concentration. `true`: it also ends with its caster's ability to act, and the next one replaces it. */
  brief?: true | "minute";
  /** Its dice are not rolled: each gives its highest number. */
  highest?: true;
  noMaterials?: true;
  /** What the table keeps in mind. Nothing is refused over it. */
  note?: string;
}

export interface PcCatalogSpellGrant {
  /** Requires explicit withSlot. At will spends nothing, and slots pay too where `withSlot` says so. Chain grants both the Magic action and ritual. */
  terms?: PcSpellTerms;
  groupId: string;
  /** Gate on the enclosing suggestion or choice's level. A resource cost without a level still says here that it follows a class. */
  levelBasis?: "characterLevel" | "classLevel" | "slotLevel";
  withSlot?: boolean;
  /** The record writes the spell in the owning class's spellbook: preparable, outside the class's own additions. */
  book?: true;
  /** The level the grant's own cast is made at, where the record prints one above the spell's. A slot casts at its own level. */
  castLevel?: number;
  /** How the grant's own cast differs from the spell. */
  castTerms?: PcCastTerms;
  /** "group" shares uses within one daily list (group ID, mode, level basis and unlock level). "spell" gives each spell its own uses. */
  daily?: { uses: number; per: "group" | "spell"; recovery: "short" | "long" };
}

export interface PcCatalogSpellGroup {
  id: string;
  label: string;
  branch?: PcCatalogBranch;
  ability?: PcAbility;
  /** Key of a single spellcasting ability choice in this branch, or of the option's own unbranched single increase it casts with. */
  abilityChoiceKey?: string;
}

export interface PcCatalogSpellList {
  groupId: string;
  /** Class level, omitted for expansions gated only by ordinary spell rank limits. */
  level?: number;
  classes?: string[];
  sources?: string[];
  levels?: number[];
}

export interface PcCatalogSpellFilter {
  names?: string[];
  ritual?: true;
  ownList?: true;
  /** Only spells on the spell list of the class that owns this choice (never another class on a multiclass build). */
  classList?: true;
  schools?: (typeof SPELL_SCHOOLS)[number][];
  levels?: number[];
  classes?: string[];
  sources?: string[];
  damageTypes?: string[];
  known?: boolean;
  /** Only spells written in the spellbook of the class the choice follows. */
  inSpellbook?: true;
  castingUnit?: SpellCastingUnit;
}

export type PcCatalogChoice =
  | (PcCatalogChoiceBase & {
      /**
       * `expertise`: Expertise in skills from `values` that the character is proficient in (a skill it
       * lacks, or has Expertise in from another answer, is not offered).
       */
      kind: "ability" | "skill" | "proficiency" | "expertise";
      values: PcCatalogValue[];
      count: number;
      amount?: number;
      ceiling?: number;
      /** One ability answer also grants its save, optionally excluding saves already held. */
      linkedSave?: "any" | "untrained";
      /** Offer these values only if the named fixed proficiency was already held. */
      substituteFor?: string;
      /** A `skill` choice whose pick the character is proficient in gets Expertise instead (XPHB p205, Keen Mind). */
      upgrade?: true;
      /** A finite weapon-kind answer that grants no proficiency. */
      mastery?: true;
      /** `lineage`: every lineage of the species settles it, so it is asked only once the pick leaves it open. */
      context?: "starting" | "multiclass" | "spellcasting" | "lineage";
    })
  | (PcCatalogChoiceBase & {
      kind: "weightedAbility";
      values: PcCatalogValue[];
      /** Choose a distribution and apply its ordered weights to different allowed abilities. */
      distributions: number[][];
      ceiling?: number;
    })
  | (PcCatalogChoiceBase & { kind: "lineage" | "variant" | "catalog"; count: number; options: PcCatalogLinkedOption[] })
  | (PcCatalogChoiceBase & {
      kind: "feat" | "optionalFeature";
      count: number;
      filter: { families: string[]; sources?: string[] };
    })
  | (PcCatalogChoiceBase & {
      kind: "spell"; count: number; filter: PcCatalogSpellFilter;
      /** The spell the text says you know until you exchange it: the question starts on that printing of it. */
      startsAs?: { name: string; source: string };
      /** An addition to the owning class's spellbook, independent of ordinary spell grants. */
      destination?: "book";
      mode?: PcCatalogSuggestion["mode"]; spellGrant?: PcCatalogSpellGrant;
    })
  | (PcCatalogChoiceBase & {
      kind: "manual"; text: string;
      /** Only a typed fallback grants training. Other free text stays a note. */
      training?: { kind: PcCatalogProficiency["kind"]; count: number };
      /** A class's fallback asked only of its starting or its multiclass character, as its finite choices are. */
      context?: "starting" | "multiclass";
    });

export interface PcCatalogProficiency {
  kind: "skill" | "tool" | "language" | "weapon" | "armor" | "save";
  value: string;
  label: string;
  source?: string;
  grantId?: string;
  rank?: PcCatalogTrainingRank;
  branch?: PcCatalogBranch;
}

interface PcCatalogEquipmentDisplay {
  /** Zero-based within the option, independent of the displayed group key. */
  pack?: number;
  displayName?: string;
  /** Display only. Never roll or add currency automatically. */
  rollLabel?: string;
}

/** A spell or Compendium item the option names, by name and source. */
export interface PcCatalogSuggestion extends PcCatalogEquipmentDisplay {
  /** Read only. The fixed grant's original key when a spell rename repaired this suggestion. */
  printedGrantKey?: string;
  name: string;
  source: string;
  label?: string;
  level?: number;
  quantity?: number;
  group?: string;
  mode?: "innate" | "known" | "prepared" | "expanded";
  spellGrant?: PcCatalogSpellGrant;
}

/**
 * Starting equipment that names no Compendium item: an instrument of the player's choice, coins
 * ("11 GP"), a keepsake. It is shown as written; nothing looks it up, counts it as a use of an item
 * or renames it.
 */
export interface PcCatalogTextSuggestion extends PcCatalogEquipmentDisplay {
  kind: "text";
  label: string;
  quantity?: number;
  group?: string;
}

/** An entry of `equipmentSuggestions`: a Compendium item, or text. */
export type PcCatalogEquipmentSuggestion = PcCatalogSuggestion | PcCatalogTextSuggestion;

export const isTextSuggestion = (suggestion: PcCatalogEquipmentSuggestion): suggestion is PcCatalogTextSuggestion =>
  "kind" in suggestion && suggestion.kind === "text";

/** Indexed by level minus one. A table shorter than the level keeps its last entry. */
export type PcProgressionTable = number[];

export interface PcPactSlots {
  slots: number;
  slotLevel: number;
}

export interface PcCatalogSpellcasting {
  ability?: PcAbility;
  /** Without `ability`: the ability of the alternative the owner's answers select (a Spellcaster Sidekick's role). */
  abilityBranches?: Array<{ ability: PcAbility; branch: PcCatalogBranch }>;
  /** How this class or subclass feeds the shared slot table. */
  progression: "full" | "half" | "third" | "pact" | "custom" | "none";
  /**
   * half/third/custom: round the multiclass contribution up instead of down. A lone half or third
   * caster then has slots from class level 1 (Artificer, 2024 Paladin) instead of 2 or 3.
   */
  roundUp?: boolean;
  /**
   * `custom`: slots per spell level for each class level, used when this is the character's only
   * source of shared slots. In a multiclass it adds `multiclassWeight` (default 0) per class level.
   */
  slotsByLevel?: number[][];
  /** `custom`: from 0 to 1, where 1 counts every class level like a full caster. */
  multiclassWeight?: number;
  /** `pact`: slot count and slot level per class level. Defaults to the Warlock table. */
  pactByLevel?: PcPactSlots[];
  cantripsByLevel?: PcProgressionTable;
  preparation: "prepared" | "known" | "none";
  /** Prepared or known spells per level. */
  countByLevel?: PcProgressionTable;
  /** Used when no table is given: ability modifier + floor(level × levelFactor), minimum 1. */
  countFormula?: { ability: PcAbility; levelFactor: number };
  ritualCasting?: boolean;
}

/** Catalog-only additions until accepted class rules also carry these tables. */
export interface PcCatalogSpellcastingRules extends PcCatalogSpellcasting {
  /** Additions at each class level, independent of preparation. */
  bookByLevel?: PcProgressionTable;
  allowLowerBookLevels?: boolean;
  /** Each pick at this class level is one spell of exactly spellLevel, once per long rest. */
  fixedUnlocks?: Array<{ level: number; spellLevel: number; count: number }>;
}

export interface PcCatalogResource {
  /** Stable within the option. */
  key: string;
  label: string;
  /** Only this alternative of a group gives it. */
  branch?: PcCatalogBranch;
  capacity: {
    /** The owning class must reach this level before the counter can be taken, spent or recovered. */
    fromClassLevel?: number;
    /** The total bonus at each level of the owning class, added after the minimum. */
    bonusByClassLevel?: PcProgressionTable;
  } & (
    | { kind: "fixed"; amount: number }
    | {
        kind: "table";
        by: "classLevel" | "characterLevel";
        table: PcProgressionTable;
        /** Classes whose resource of the same key also says so fill one pool of the largest maximum (2014 Channel Divinity). */
        acrossClasses?: true;
        /** The level from which the uses have no limit (2014 Rage at 20). The table keeps the last number below it. */
        unlimitedFrom?: number;
      }
    | {
        /** floor(level or proficiency × factor) + plus + ability modifier, at least `minimum` (default 0). */
        kind: "formula";
        by: "classLevel" | "characterLevel" | "proficiency";
        factor: number;
        plus?: number;
        ability?: PcAbility;
        /** How often the ability modifier counts: "twice your Intelligence modifier". Once without it. */
        abilityTimes?: number;
        minimum?: number;
      }
  );
  recovery: PcRecoveryRule[];
}

/**
 * A change an option makes to a counter it or another held option gave, read each time the sheet is calculated: the counter
 * of `resourceKey`, or the free cast of `spell` that the option `of` gave.
 */
export type PcCatalogPoolRule = ({ resourceKey: string } | { spell: string; of: { name: string; book: string } }) & {
  /** Also comes back on a Short Rest. */
  shortRest?: true;
  /** The maximum: the proficiency bonus, or the modifier of the ability answered on this option's choice of that key. */
  uses?: "proficiency" | { abilityOf: string };
};

export interface PcCatalogDice {
  count: number;
  faces: 4 | 6 | 8 | 10 | 12 | 20;
}

/** A level or a number of the character's that a feature value takes. An ability means its modifier. */
export type PcCatalogValueTerm = PcAbility | "proficiency" | "classLevel" | "characterLevel";

interface PcCatalogBonusTerms {
  abilities: PcAbility[];
  answeredBy?: string;
  from?: number;
}

/**
 * One value a feature prints that the sheet calculates: dice, a save DC, an attack bonus or a plain number. The terms are
 * closed, never a formula. `label` names the trait or effect where the feature's name does not.
 */
export type PcCatalogFeatureValue = { label?: string } & (
  /** Dice by level, the last step reached counting. `count` replaces the number of dice with that number, at least one. */
  | { kind: "dice"; by: "classLevel" | "characterLevel";
      steps: Array<{ level: number; count: number; faces?: PcCatalogDice["faces"] }>;
      /** The steps name no die: it is the Martial Arts die of the class the feature is linked to, in that class's edition. */
      facesFrom?: "martialArts";
      count?: PcAbility | "proficiency"; plus?: PcCatalogValueTerm;
      /** Gives its die to the value of the same label another held feature prints, and shows nothing itself. */
      upgrade?: true }
  | { kind: "number"; by: "classLevel" | "characterLevel"; steps: Array<{ level: number; value: number }> }
  /**
   * 8 (a `dc` only) + Proficiency Bonus + the higher modifier of `abilities`. With `answeredBy`, the ability is the one
   * answered on the held feature of that name among them. `from`: the character level it starts at. `spell`: it is the
   * spell save DC of the class the feature follows, with what its items add.
   */
  | ({ kind: "dc"; spell?: true } & PcCatalogBonusTerms)
  | ({ kind: "attack" } & PcCatalogBonusTerms)
);

/** Turns a spell slot into as many points as its level, and points into a slot. The feature's text says when. */
export interface PcCatalogSlotConversion {
  /** The points, a resource of the class the feature follows. */
  resourceKey: string;
  /** `create`: an extra slot until the next Long Rest. `recover`: one expended slot comes back. */
  slot: "create" | "recover";
  /** The price of one slot, from slot level one. `level`: the lowest class level that may pay it. */
  costs: Array<{ points: number; level?: number }>;
  /** What making a slot and making points take of a turn. Absent: nothing. */
  takes?: { slot?: TurnKind; points?: TurnKind };
}

/** What gives one use of a spent counter back, or pays for one more use of it. */
/** One spell slot of this level or higher (`exact`: of this level alone), or one Pact Magic slot and no other. */
export type PcSlotPrice = { kind: "slot"; level: number; exact?: true } | { kind: "pact" };

export interface PcCatalogUseRestore {
  /** The counter, a resource of this feature or of the class it follows. */
  resourceKey: string;
  /** A slot, or points of the same class. */
  price: PcSlotPrice | { kind: "points"; resourceKey: string; amount: number };
  /** Printed as a payment to use it again: the counter stays spent, and the time of that use is taken with it. */
  again?: true;
  /** With `again`: what that use takes of the turn, where no use of the feature says it. */
  takes?: TurnKind;
  /** Only while this feature is running. The table judges that, the sheet says it. */
  during?: true;
}

/** Scores that are all needed together. */
export type PcAbilityMinimums = Partial<Record<PcAbility, number>>;

/** What an infusion or a rune does for the character while the picked item is in use (`pcItemPicks.ts`). */
export interface PcCatalogItemPick {
  /** An infusion counts while its item is worn or wielded, a rune while it is carried. An item bears one of each by print. */
  bond: "infusion" | "rune";
  /** The kinds of item it can go on. `object`: anything worn or held. */
  items: ("armor" | "shield" | "weapon" | "ammunitionWeapon" | "thrownWeapon" | "rodStaffWand" | "object")[];
  /** The item then requires attunement. Shown as a note alone. */
  attunement?: true;
  /** `weapon`: attack and damage rolls with the item. `raised`: the amount from that level of the owning class on. */
  bonus?: { to: "armorClass" | "weapon" | "spellAttack"; amount: number; raised?: { level: number; amount: number } };
  /** Feet added to the walking speed. */
  speed?: number;
  /** A magic melee weapon that is part of the item, which its wearer is proficient with. */
  attack?: { name: string; count: number; sides: number; type: string; range?: string; properties?: string[]; notes?: string };
  /** Doubled proficiency bonus for checks with every tool the character is proficient with. */
  toolExpertise?: true;
  resistances?: string[];
}

/** A column of the printed class table that no rule holds: its heading and the words at class levels 1 to 20. */
export interface PcCatalogTableColumn {
  label: string;
  cells: string[];
}

export interface PcCatalogMetadata {
  /** Identifies the printed Paladin rule to keep with the class, oath or feature on acquisition. */
  paladin?: PaladinGrant;
  fighterUse?: FighterUse;
  wizardRule?: WizardRule;
  warcraftRule?: WarcraftRule;
  spellRecall?: true;
  psionicSorcery?: true;
  hitDie?: PcCatalogDice;
  /** Full dice at each class level, starting with level one. */
  featureDice?: PcCatalogDice[];
  /** The values beside those dice: with an addend or a count of their own, a save DC, an attack bonus or a number. */
  featureValues?: PcCatalogFeatureValue[];
  /** What it lets its holder do. A sheet keeps no copy: a use is read here through the feature's link. */
  uses?: FeatureUse[];
  /** Attacks per Attack action at each class level, starting with level one. The highest of a character's features counts. */
  attacksByLevel?: number[];
  /**
   * The counter of `resourceKey` is a spell slot of half the character level, rounded up, at most 5, for the spells this
   * option and the held feats of `family` granted. Those feats' list additions are also prepared by a character with
   * Spellcasting or Pact Magic.
   */
  featSpellSlot?: { resourceKey: string; family: string };
  /**
   * The option's counter pays for one cast of any spell it grants. `castLevelAt`: the character levels from which that
   * cast is made at level 1, 2 and so on.
   */
  spellUse?: { resourceKey: string; castLevelAt: number[] };
  /** Attacks per Attack action with the character's pact weapon only. */
  pactWeaponAttacks?: number;
  savingThrows?: string[];
  startingProficiencies?: PcCatalogProficiency[];
  multiclassProficiencies?: PcCatalogProficiency[];
  proficiencies?: PcCatalogProficiency[];
  abilityIncreases?: Array<{ ability: string; amount: number; ceiling?: number; grantId?: string; branch?: PcCatalogBranch }>;
  /**
   * `distinct`: another option can ask for the same thing under the same group ID, and an alternative one of them holds is
   * marked as taken, never refused. `textOnly`: the alternative gives nothing the sheet calculates. It is offered and saved anyway.
   * `level`: asked from this class level of a class's option, else this character level. `except`: another group of the option
   * with alternatives of the same IDs. Neither question offers the one the other holds. `unless`:
   * another group's alternative; while that is the answer this group is not asked, selects nothing and a save drops its answer. `printed`: the alternative the
   * option prints, beside optional replacements of it. It is held without asking while no replacement can be taken, and its
   * picks (and the replacement's) come with the alternative, never asked. Two such groups may name one target.
   * `list`: the groups whose IDs are `<list>-…`, here or on another option, choose from one list. Within the option none
   * offers what another holds; what another option's question holds is marked as taken. An alternative the player completes
   * with typed text is another one with each text. An alternative's `level` opens it: the level of the class the option
   * follows, else the character's. One held above it stays. `allowances`: as a choice's.
   */
  groups?: Array<{ id: string; label: string; distinct?: true; level?: number; except?: string; unless?: PcCatalogBranch; printed?: string; list?: string; allowances?: PcCatalogChoiceBase["allowances"]; alternatives: Array<{ id: string; label: string; textOnly?: true; level?: number }> }>;
  /** Lineage overrides name specific parent grant IDs or choice keys. */
  replacesParentGrants?: string[];
  /** A subclass only: the class features its text takes the place of. Never granted beside it. */
  replacesClassFeatures?: { name: string; source: string; level: number }[];
  subclassEntryLevel?: number;
  sizes?: string[];
  sizeByLevel?: { level: number; size: PcSize }[];
  hitPointBonus?: { by: "level" | "class" | "flat"; amount: number };
  armorFormulas?: PcArmorFormula[];
  /** What it changes about whoever has it, always or with one answer. */
  changes?: { row: OwnChange; branch?: PcCatalogBranch }[];
  /** The most Dexterity medium armor adds. */
  mediumArmorDexterity?: number;
  speeds?: Record<string, number>;
  /** The `speeds` that only one alternative of a group gives, by mode. Never the walking speed. */
  speedBranches?: Partial<Record<"climb" | "swim" | "fly" | "burrow", PcCatalogBranch>>;
  senses?: Record<string, number>;
  /** `level`: the class level it starts at, for a defense of a class or subclass that a later feature prints. */
  defenses?: Array<{ category: PcCatalogDefense; value: string; grantId?: string; branch?: PcCatalogBranch; conditionNote?: string; level?: number }>;
  /** Unconditional absolute ranges remain in senses. A condition is descriptive only. */
  senseEffects?: Array<{
    sense: "darkvision" | "blindsight" | "tremorsense" | "truesight";
    mode: "absolute" | "add"; distance: number; conditionNote?: string; grantId?: string; branch?: PcCatalogBranch;
  }>;
  walkingSpeeds?: Array<{ mode: "climb" | "swim" | "fly" | "burrow"; restriction?: "noHeavyArmor" | "noMediumOrHeavyArmor"; branch?: PcCatalogBranch }>;
  /** Worn armor that takes one of `speeds` away. */
  speedRestrictions?: Array<{ mode: "climb" | "swim" | "fly" | "burrow"; restriction: "noHeavyArmor" | "noMediumOrHeavyArmor" }>;
  /** A bonus to speeds the character already has. With `branches`, held only while one of those alternatives is. */
  speedBonus?: { amount: number; modes: Array<"walk" | "climb" | "swim">; when?: "noHeavyArmor" | "armor"; branches?: PcCatalogBranch[] };
  /** Proficiency in the `to` save instead of a held one in `from`, while its alternative is held. */
  saveSwaps?: Array<{ from: PcAbility; to: PcAbility; branch: PcCatalogBranch }>;
  /** The effect belongs to one item of the character's Gear, which the player picks on the feature (`PcFeature.itemRowId`). */
  itemPick?: PcCatalogItemPick;
  /** Rules for the attacks of equipped weapons, by ID. */
  weaponRules?: PcWeaponRule[];
  /** Reviewed Monk printing. Only an imported, unmodified option gives the play rule. */
  monkRule?: PcMonkRule;
  /** Unarmed strikes and natural attacks, by ID. */
  unarmedRules?: PcUnarmedRule[];
  /** The `unarmedRules` that only one alternative of a group gives, by ID. */
  unarmedBranches?: Partial<Record<PcUnarmedRule, PcCatalogBranch>>;
  /** Bonus by owning class level, only without armor or shield. */
  unarmoredMovementByLevel?: PcProgressionTable;
  jackOfAllTrades?: "skills" | "skillsAndInitiative";
  /** Doubled Proficiency Bonus on every tool check the character is proficient in, tools learned later too (TCE p9, Tool Expertise). */
  toolExpertise?: true;
  attunementLimit?: number;
  arcaneRecovery?: boolean;
  /** Link only to an existing resource in this owner. No automatic spending. */
  consumes?: Array<{ resourceKey: string; amount: number }>;
  slotConversion?: PcCatalogSlotConversion;
  useRestores?: PcCatalogUseRestore[];
  /** Restores expended Pact Magic slots when this feature's counter is spent (`half` rounded up, or `all`). */
  pactRecovery?: "half" | "all";
  spellGroups?: PcCatalogSpellGroup[];
  spellLists?: PcCatalogSpellList[];
  spellSuggestions?: PcCatalogSuggestion[];
  equipmentSuggestions?: PcCatalogEquipmentSuggestion[];
  /** Older stored rows only. New rows write `spellcasting.ability`. */
  spellcastingAbility?: string;
  spellcasting?: PcCatalogSpellcastingRules;
  /** A caster's reviewed note of what may be replaced and when (C9-1). A line with a level waits for that class level. */
  spellChanges?: { text: string; level?: number }[];
  /** Printed as repeatable (D2): a second copy is judged by its target, not marked "Already taken" itself. */
  repeatable?: true;
  resources?: PcCatalogResource[];
  /**
   * A class or subclass: printed table columns the rules above do not hold. Shown on its page only. No sheet copies or
   * compares them, and an import that changes nothing else keeps the option's `revision`.
   */
  tableColumns?: PcCatalogTableColumn[];
  /** Changes to counters, kept as marks on the option (`pcPoolRules.ts`). */
  poolRules?: PcCatalogPoolRule[];
  primaryAbilities?: PcAbility[];
  /**
   * What multiclassing asks of this class, going in or out: one of these sets of ability minimums. Absent: unknown,
   * nothing is marked.
   */
  multiclassRequirements?: PcAbilityMinimums[];
  /** The species that may take this option, by name, lineages included; a reviewed restriction, marked and never enforced. */
  requiredSpecies?: string[];
  /**
   * A background only: what its book prints none of, ability increases or a feat, so the 2024 rules have it ask for them.
   * A printed feat this catalog leaves out is not owed.
   */
  owes?: Array<"abilities" | "feat">;
  /**
   * A background only: the packages its text leaves open in the feat it grants, by alternative id (Lorehold Student's
   * Strixhaven Initiate). The same feat from anywhere else offers them all.
   */
  grantedPackages?: string[];
}

export interface PcCatalogOptionDetail extends PcCatalogOptionSummary {
  /** Edited TCE Fey Wanderer on revised Ranger still has the original fixed spell list. */
  inheritedFeySpells?: true;
  /** Official Deft Explorer with its printed parent, for retaining saved language choices through edits. */
  deftExplorer?: "demonHunter" | "ranger";
  page?: number;
  sections: PcCatalogSection[];
  prerequisiteText?: string;
  metadata: PcCatalogMetadata;
  choices: PcCatalogChoice[];
  references: PcCatalogReference[];
  /**
   * GM-only authoring copy. Send it with `expectedRevision` on `PUT /:id` to keep every
   * guard, prerequisite branch, link and choice target. Player responses never include it.
   */
  authoring?: PcCatalogOptionAuthoring;
  /** A background that prints a feat players of the campaign cannot take: not imported, or hidden from them. Says no more about it. */
  unavailableFeat?: true;
  /**
   * A player's record only, of an option that grants spells: its pairs of packages where one names a spell and the other
   * gives a different one if it is known already. Always sent, for a reader to tell them without the name.
   */
  spellPairs?: { groupId: string; named: string; other: string }[];
  /** Player preview only. Fixed PHB grants with a usable revised printing for an eligible class. */
  revisedSpellNames?: string[];
  /** Rises whenever the option's rules, text or links change. */
  revision?: number;
  /** GM only: the option this one was duplicated from. */
  derivedFromId?: number;
}

/** `PUT /:id` and `POST /:id/reset`. `renamed`: the name, source or kind changed. */
export interface PcCatalogWriteResult extends PcCatalogOptionDetail {
  renamed?: RenameResult;
}

export interface PcCatalogAssignmentQuery {
  campaignId: number;
  optionId: number;
}

export interface PcCatalogQuery {
  campaignId?: number;
  q?: string;
  /** "name": `q` searches names only, not the rules text. */
  match?: "name";
  kind?: PcCatalogKind;
  source?: string;
  edition?: PcCatalogEdition;
  family?: string;
  parentId?: number;
  level?: number;
  origin?: PcCatalogOrigin;
  limit?: number;
  offset?: number;
}

export interface PcCatalogPage {
  rows: PcCatalogOptionSummary[];
  total: number;
  offset: number;
  limit: number;
}

type LinkedChoice = Extract<PcCatalogChoice, { options: PcCatalogOptionIdentity[] }>;

export type PcCatalogChoiceInput =
  | Exclude<PcCatalogChoice, LinkedChoice>
  | (Omit<LinkedChoice, "options"> & {
      optionIds: number[];
      /** Server-issued: choices whose option is not imported yet. Send them back unchanged. */
      pendingKeys?: string[];
    });

export interface PcCatalogSectionInput extends PcCatalogSection {
  /** Hide this text when a linked option is outside the reader's visibility. */
  requiresOptionIds?: number[];
  /** Server-issued: guards whose option is not imported yet. Send them back unchanged. */
  requiresPendingKeys?: string[];
}

export interface PcCatalogReferenceInput {
  relation: Exclude<PcCatalogRelationKind, "parent">;
  optionId: number;
  level?: number;
  grantsSubclass?: boolean;
}

export interface PcCatalogOptionInput {
  kind: PcCatalogKind;
  name: string;
  /** Supply a description, at least one section, or both. */
  description?: string;
  sections?: PcCatalogSectionInput[];
  source?: string;
  edition?: PcCatalogEdition;
  level?: number;
  families?: string[];
  prerequisiteText?: string;
  prerequisites?: PcCatalogSectionInput[];
  metadata?: PcCatalogMetadata;
  choices?: PcCatalogChoiceInput[];
  parentId?: number;
  references?: PcCatalogReferenceInput[];
}

/**
 * The stored option in its write shape. The description is the first entry of `sections`, and each
 * prerequisite branch keeps its own guards. `references` lists every non-parent link in stored
 * order, including the mentions created for guards and choices, so a replacement keeps link order.
 */
export type PcCatalogOptionAuthoring = Omit<PcCatalogOptionInput, "description" | "prerequisiteText">
  & Required<Pick<PcCatalogOptionInput, "sections" | "source" | "metadata" | "choices" | "references">>;

/** Whole replacement, based on the revision the GM edited or explicitly chose to overwrite. */
export interface PcCatalogReplaceInput extends PcCatalogOptionInput {
  expectedRevision: number;
}

/** 409 on replacement. Both fields come from the same locked option. */
export interface PcCatalogRevisionConflict {
  code: "stale-option";
  revision: number;
  authoring: PcCatalogOptionAuthoring;
}

export interface PcCatalogCreateInput extends PcCatalogOptionInput {
  /**
   * Defaults to the current campaign if supplied, otherwise global. "global" and "campaign" start
   * visible; the object form names the campaigns and the starting visibility.
   */
  placement?: "global" | "campaign" | CompendiumPlacement;
}

/** See CompendiumVisibilityInput. Without a scope it applies to the read's campaign, else the library. */
export interface PcCatalogVisibilityInput {
  hidden: boolean | null;
  scope?: "campaign" | "library";
}

/** `GET` and `PUT /:id/campaigns` (GM). See CompendiumCampaignsInput. */
export interface PcCatalogCampaigns {
  campaignIds: CompendiumCampaigns;
}

/** The option as the read's campaign sees it, or null once that campaign no longer has it. */
export interface PcCatalogCampaignsResult {
  option: PcCatalogOptionDetail | null;
}

/** `POST /:id/duplicate` (GM). The copy starts hidden, in the read's campaign or else the library. */
export interface PcCatalogDuplicateInput {
  /** Defaults to the original's name with "(copy)". */
  name?: string;
  /** Defaults to "homebrew". */
  source?: string;
}

/** The 409 details of `DELETE /:id` without `?cascade=1` while other options belong to this one, or with `&expected=n` when the real count differs. */
export interface PcCatalogDeleteConflict {
  descendants: number;
}
