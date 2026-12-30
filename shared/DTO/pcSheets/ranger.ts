import type { PetFamily } from "shared/domain/encounters/dnd5e/pcPetFamilies.js";
import type { PcDruidBeast, PcDruidBeastChoice } from "./druid.js";
import type { PcClassId, PcFeatureId, PcOriginRef, PcPoolId } from "./types.js";

export const BEAST_FORMS = ["land", "sea", "sky"] as const;
export type BeastForm = typeof BEAST_FORMS[number];
export const BEAST_DAMAGE = ["bludgeoning", "piercing", "slashing"] as const;
export type BeastDamage = typeof BEAST_DAMAGE[number];

/** The right to one Primal Companion, proven on the saved build. `form` is the saved level 3 answer, once there is one. */
export interface PrimalBeastGrant {
  classId: PcClassId;
  featureId: PcFeatureId;
  form?: BeastForm;
  /** The later awards of the same subclass and printing, resolved before redaction. */
  training?: true;
  fury?: true;
  share?: true;
  /** Bonus die for the owner's paid mark, including marks already on a saved board. */
  markDie?: "1d10";
  /** The 2014 Beast Master's own companion (`phb`), or the Primal Companion that replaces it (`tce`). Absent: the revised one. */
  printing?: "phb" | "tce";
  /** A Warcraft Hunter with a revised Beast Master: each beast belongs to a pet family, which decides its form in place of the saved answer. */
  warcraft?: {
    /** Beast Mastery's level 6 feature is held. Survival keeps Roving instead. */
    specialized?: true;
    /** The weapon masteries the character holds, any of which can pay for the beast's. */
    masteries: WeaponMasteryPick[];
  };
}

/** One answered weapon mastery: its owner, award and weapon. */
export interface WeaponMasteryPick { ref: PcOriginRef; key: string; weapon: string; label: string }

/** The weapon mastery to give up for the beast's, or none at all. The beast's family decides the property. */
export type BeastMasteryAnswer = Pick<WeaponMasteryPick, "ref" | "key" | "weapon"> | "none";

/** The Hunter's own commitment. It outlasts a body, and only a completed Long Rest changes it. */
export interface BeastMastery {
  classId: PcClassId;
  featureId: PcFeatureId;
  /** A Long Rest was completed without a beast. The next summon may still answer. */
  open?: true;
  /** The weapon of that one award, and the pet family it was given up for. No other weapon pays, and no other family uses it. */
  given?: Omit<WeaponMasteryPick, "label"> & { family: PetFamily };
}

export const BEAST_ORDERS = ["strike", "multiattack", "dash", "disengage", "dodge", "help", "other"] as const;
export type BeastOrderName = typeof BEAST_ORDERS[number];
export const BEAST_MANEUVERS = ["dash", "disengage", "dodge", "help"] as const;
export interface BeastTurn {
  /** `spell`: the one of its specialization, cast by the beast itself. */
  order?: BeastOrderName | "spell";
  /** `action`: a 2014 companion's command. */
  cost?: "bonus" | "attack" | "free" | "action";
  maneuver?: typeof BEAST_MANEUVERS[number];
  /** Attacks of the owner: made, or traded away. */
  attacks?: number;
  /** `command`: a 2014 companion was told to Attack, which can leave its Ranger one attack. `order`: told anything else.
   * `drakeBreath`: exhaled by the drake, not by its Ranger. */
  action?: "magic" | "spell" | "command" | "order" | "breath" | "drakeBreath";
  bonus?: true;
  reaction?: true;
  markedHit?: "1d6" | "1d10";
  /** Last cast the table can confirm also targeted the companion. */
  spell?: { name: string; at: number; shared?: true };
}

/** The drake acts right after its Ranger. Kept beside the body, because its Ranger's costs outlast a drake that is gone. */
export interface DrakeTurn extends BeastTurn {
  classId: PcClassId;
  featureId: PcFeatureId;
  /** From the end of its Ranger's turn until the next turn ends. Without an order it Dodges. */
  due?: { order?: BeastTurn["order"]; acted?: BeastOrderName };
}

export type BeastOrder =
  | { type: "order"; stamp: number; cost: NonNullable<BeastTurn["cost"]>; order: BeastOrderName; maneuver?: BeastTurn["maneuver"];
    /** A 2014 companion acts on its own while its Ranger is away. Only the table knows. */
    absent?: true }
  /** Without a `stamp`: a Drakewarden's own attack while no drake is present. */
  | { type: "attack"; stamp?: number }
  | { type: "reaction"; stamp: number }
  /** The drake takes its turn. Its order is chosen only when its Ranger could give none. */
  | { type: "act"; stamp: number; order: BeastOrderName }
  | { type: "markedHit"; stamp: number; applicationId: number; quarryId: number }
  | { type: "share"; stamp: number; castAt: number; selfWithin30: true };

/** The present body. Its maximum HP, AC, attack, DC and dice are worked out from the Ranger on each read. */
export interface PrimalBeast {
  classId: PcClassId;
  featureId: PcFeatureId;
  /** The form it was summoned in. A later answer waits for the next body. */
  form: BeastForm;
  /** TCE's beast. Absent: the revised one. */
  printing?: "tce";
  /** Chosen at a revised summon. TCE prints its own type for each form. */
  damage?: BeastDamage;
  /** Chosen at the summon by a Warcraft Hunter. Its form, specialization and mastery property are read from the table. */
  family?: PetFamily;
  /** The table says it is more than 60 feet from its Ranger. */
  apart?: true;
  /** 0: fallen. The body waits for a paid return or a replacement. */
  hp: number;
  tempHp?: number;
  hitDiceSpent?: number;
  /** The slot is paid. The fallen beast returns once the minute has passed. */
  returning?: true;
  /** Only on the bound Ranger's body. */
  turn?: BeastTurn;
  returnRound?: number;
  /** The play revision that brought this body. Every command names it, so none reaches a later body. */
  stamp: number;
}

/** A Beast the player can see in this campaign and may bond with. */
export type CompanionBeastChoice = Omit<PcDruidBeastChoice, "creatureType" | "handbook">;
/** The 2014 Ranger's Companion: the creature as it was at the bond. A later change to the Compendium entry never reaches it. */
export interface BondedBeast {
  classId: PcClassId;
  featureId: PcFeatureId;
  beast: Omit<PcDruidBeast, "creatureType" | "handbook">;
  hp: number;
  tempHp?: number;
  hitDiceSpent?: number;
  /** Only on the bound Ranger's body. */
  turn?: BeastTurn;
  /** As `PrimalBeast.stamp`. */
  stamp: number;
}

/** `tamed`: the GM agrees that the Hunter can tame a family that needs a separate ability. */
export interface BeastFamilyChoice { family?: PetFamily; tamed?: true }

export const DRAKE_ESSENCES = ["acid", "cold", "fire", "lightning", "poison"] as const;
export type DrakeEssence = typeof DRAKE_ESSENCES[number];

/** The FTD awards and their own counters, resolved before catalog links are hidden. */
export interface DrakeGrant {
  classId: PcClassId;
  featureId: PcFeatureId;
  summon?: PcPoolId;
  fang: boolean;
  breath?: PcPoolId;
  perfected: boolean;
  resistance?: PcPoolId;
}

export interface Drake extends Pick<PrimalBeast, "classId" | "featureId" | "hp" | "tempHp" | "hitDiceSpent" | "stamp"> {
  essence: DrakeEssence;
}

export type PrimalBeastAction =
  | BeastOrder
  /** Only a replacement names a body. Only a repeat names a slot. */
  | { type: "summonDrake"; essence: DrakeEssence; stamp?: number; poolId?: PcPoolId }
  /** The cone starts at the Ranger, even with no drake, or at the drake that `stamp` names. */
  | { type: "breath"; damage: DrakeEssence; poolId?: PcPoolId; stamp?: number }
  | ({ type: "summon"; damage?: BeastDamage; mastery?: BeastMasteryAnswer } & BeastFamilyChoice)
  | { type: "damage" | "heal" | "tempHp"; stamp: number; amount: number }
  /** A 2014 companion. After the first one, `stamp` names the dead beast, and the table confirms the 8 hours with the new one. */
  | { type: "bond"; beastId: number; stamp?: number; hoursSpent?: true }
  /** Touch, a Magic action and a slot. The table confirms the hour. */
  | { type: "revive"; stamp: number; poolId: PcPoolId; withinHour: true }
  /** The table confirms the minute. */
  | { type: "return"; stamp: number; minutePassed: true }
  /** The table decides whether both are within 60 feet of each other. */
  | { type: "distance"; stamp: number; within: boolean }
  /** The beast casts the spell of its specialization, once per Long Rest of its Ranger. In an encounter it is the beast's action, so the
   * order names its cost. It never takes the place of an attack. */
  | { type: "spell"; stamp: number; cost?: "bonus" | "free"; maneuver?: BeastTurn["maneuver"] }
  /** The Ranger died, not merely fell. The beast vanishes. */
  | { type: "ownerDied"; stamp: number };

export interface PrimalBeastShortRest { stamp: number; hitDice: number[] }
/** A replacement, a changed mastery or both. `replace`: the new Strike's damage, or `true` for TCE's beast, which prints its own. */
export interface PrimalBeastLongRest extends BeastFamilyChoice { stamp: number; replace?: BeastDamage | true; mastery?: BeastMasteryAnswer }
