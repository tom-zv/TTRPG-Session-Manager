import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { AppliedFrom } from "shared/DTO/effects/library.js";
import type { EffectOverrides, EffectSnapshot } from "shared/DTO/effects/types.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import type { UseRules } from "shared/domain/dnd5e/useRules.js";
import type { DnD5eCombatCondition } from "../entity.js";
import type { SlotId } from "./rosterTypes.js";
import type { BuriedTurn, EffectClock } from "./timing.js";

export type ApplicationSource = number | "manual" | "environment";
/** The spells whose casting goes to another creature once theirs has dropped to 0 HP. */
export type MovingSpell = "huntersMark" | "hex";
export type SpellRider = "bladeWard" | "chillTouch" | "viciousMockery" | "guidingBolt" | "shockingGrasp" | "armsOfHadar" | "deathWard";

/**
 * What a use belongs to: a spell of the Compendium, a feature or an item by its catalog record and the key of the use, or a
 * creature by its stat block and the section and name of the action.
 */
export type UseOwner = {
  id: number;
  /** What its effect is called. */
  name: string;
  /** Whether this use's effect is held by concentration. A feature's never is. */
  concentration: boolean;
} & (Pick<Spell, "source" | "origin" | "school"> & { kind: "spell"; revision: number } | { kind: "feature" | "item"; revision: number; key: string } | { kind: "creature"; key: string });

/** A use as it was made, for its later steps. An edit of its owner or the sheet never reaches it. */
export interface ActiveUse {
  /** Chosen at casting. A later entrant never inherits the choice. */
  heightened?: number[];
  owner: UseOwner;
  rules: UseRules;
  /** A creature made it, by an action or a spell. What it does later is the GM's to know, also once that creature has left. */
  byCreature?: true;
  /** The spell's own level. Zero for a cantrip and anything that is no spell. */
  level: number;
  castLevel: number;
  paidLevel?: number;
  characterLevel: number;
  modifier: number;
  dc?: number;
  attack?: number;
  /** How much of `attack` came from what changed attacks then. What changes them now takes its place. */
  attackAdds?: number;
  /** The spell on its caster's sheet that it was made with. */
  attackOf?: string;
}

export interface EffectRecipient {
  /** Repeat saves against this casting have Disadvantage. */
  heightened?: true;
  readonly id: number;
  instanceId: number;
  /** At Start, wait for both participants to enter play. Parking a live effect only freezes it. */
  dormant?: true;
  /** Explicit edits only, with dynamic DCs frozen at the time of the edit. */
  overrides: EffectOverrides;
  /** Which of its attacks an effect on a weapon means, by its ID on the sheet. */
  attack?: string;
  /** The item that this weapon was then. */
  item?: number;
  /** Absent inherits the shared clock. Null explicitly selects manual duration. */
  clock?: EffectClock | null;
}

/** Tells the effects of one use from those of any other, the same one used again included. */
export const useOf = ({ id, useId }: Pick<EffectApplication, "id" | "useId">) => useId ?? id;

export interface EffectApplication {
  readonly id: number;
  revision: number;
  /** What it was applied from. Never read again. One from before spells held their own effect has no kind. */
  readonly preset?: AppliedFrom;
  source: ApplicationSource;
  /** Combatants that were the source before an edit. Its text can still name them, whatever tracks it now. */
  formerSources?: number[];
  /** Only on a board made for a player: the names that its texts must not say. Never stored. */
  unnamed?: string[];
  /** The verified cast that put it here, set by the server alone. An edit keeps it. */
  readonly cast?: { name: MovingSpell; printing: "revised" | "older" }
    | { name: SpellRider; printing: "revised" };
  /** On the one effect that keeps a use with later steps going. It goes when the effect is given another source. */
  active?: ActiveUse;
  /** Selected variant and resolved values only. No library ownership or sharing data. */
  snapshot: EffectSnapshot;
  /** Frozen on application. Older entries always included the standard implications. */
  impliedConditions?: false;
  clock: EffectClock | null;
  /** Turns still counted for a source or anchor in the grave. */
  buried?: BuriedTurn[];
  /** For sourceConcentrationEnds: the concentration held on application. Zero is manual concentration. */
  boundTo?: number;
  /** The effect of the use that this one is an extra of. It ends with that one, on each creature that has both. */
  endsWith?: number;
  /** The first effect of the use that left this one too, at once or by a later step. Absent for that first one. */
  useId?: number;
  /** What its source has one of at a time. The next use with this name ends it. Absent on one from before that was kept. */
  readonly single?: string;
  recipients: EffectRecipient[];
}

/** What the next use with this name ends, for its user alone. */
export const earlierSingle = (effects: EffectsState | undefined, user: number, name: string) =>
  (effects?.applications ?? []).filter(({ source, single }) => source === user && single === name);

/** With the application, recipient, boundary and rule this identifies a save across a new forecast,
 * whose allocated IDs can move. */
export interface SaveTurn {
  /** Null for the passed turn of a buried combatant, or one that began before occurrences were stored. */
  occurrence: number | null;
  slotId: SlotId;
  round: number;
}

export interface PendingEffect {
  id: number;
  occurrenceId: number;
  revision: number;
  applicationId: number;
  recipientId: number | null;
  instanceId: number;
  reason: "repeat" | "concentration";
  save: EffectSnapshot["saves"][number];
  /** Which of the recipient's own rules asks for a repeat save, so that two equal rules stay two checks. Prompts from
   * before this was stored lack it. */
  saveIndex?: number;
  /** Repeat saves name the turn that asked. The same rule asks again at the member's other turn. */
  turn?: SaveTurn;
  status: "due" | "deferred";
}

/** A turn that asked for damage from an effect. Its ID tells two turns of one round apart. It goes with its effect. */
export interface DueDamage {
  id: number;
  applicationId: number;
  /** Whose turn it was. */
  instanceId: number;
  turn: SaveTurn;
  boundary: "start" | "end";
  /** That combatant was in the grave, so only its former position passed. */
  former?: true;
  /** Recipient rows of the application, as they stood then. */
  recipients: number[];
}

/** What came of one hit for one recipient. Only Reset clears it, so that its HP can be put back after the effect ended. */
export interface DamageSettlement {
  id: number;
  applicationId: number;
  /** Null for a hit of an effect without timing. Such a hit settles nothing. */
  dueId: number | null;
  recipientId: number;
  instanceId: number;
  /** The first ID of those settled together. */
  hitId: number;
  round: number;
  outcome: { kind: "hit"; amount: number; source: CombatEventSource } | { kind: "prevented" } | { kind: "none" };
}

/** The marked creature of a paid Hunter's Mark fell to 0 HP while the spell lasted. Healing does not take that back.
 * Apart from the application, so that what the clock or an edit does to it leaves the hit reversible. */
export interface MarkDrop {
  /** The application. */
  id: number;
  /** Null when nobody was acting. */
  turn: SaveTurn | null;
}

/** What a use left ended on these creatures, and says that something follows. It waits until the table did that or waved it off. */
export interface FollowUp {
  id: number;
  /** The effect goes on, and what follows is that they failed its save again. */
  applicationId?: number;
  source: ApplicationSource;
  formerSources?: number[];
  active: ActiveUse;
  instanceIds: number[];
}

export interface LegacyCondition {
  id: number;
  instanceId: number;
  condition: DnD5eCombatCondition;
  clock: EffectClock | null;
}

export interface EffectsState {
  version: 1;
  /** One server allocation sequence across applications, recipients, legacy facts and prompts. */
  nextId: number;
  applications: EffectApplication[];
  pending: PendingEffect[];
  legacy: LegacyCondition[];
  manualConcentration: number[];
  /** Falling is a transition. Standing up clears this independently of its cause. */
  fallenProne: number[];
  /** Both are left out while empty. Boards and records from before they existed lack them. */
  dueDamage?: DueDamage[];
  settlements?: DamageSettlement[];
  /** Left out while empty, as the two above. */
  markDrops?: MarkDrop[];
  followUps?: FollowUp[];
}
