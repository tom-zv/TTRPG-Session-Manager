import type { DnD5eEncounterState } from "../encounter.js";
import type { DnD5eEntityState, PublicIdentityChoice } from "../entity.js";

export type Affiliation = "party" | "ally" | "neutral" | "enemy";

export interface RosterMember extends DnD5eEntityState {
  /** displayName remains the public override. Neither label determines the copy number. */
  privateLabel?: string;
  copyNumber: number;
  affiliation: Affiliation;
  initiativeEntered: boolean;
  inReserve: boolean;
}

export interface TurnGroup {
  id: number;
  name: string;
  memberIds: number[];
  rollerId: number;
  initiative: number;
  initiativeEntered: boolean;
  /** The GM's choice for statistics. Without one, copies of one NPC template pool their credit. */
  credit?: GroupCredit;
}

export type GroupCredit = "pooled" | "individual";

/** The second position of one ungrouped combatant. Its main position is `actor:`. */
export type ExtraSlotId = `extra:${number}`;
/** A stable position in the round. An actual turn taken there is a `TurnOccurrence`. */
export type SlotId = `group:${number}` | `actor:${number}` | ExtraSlotId;
/** What a position keeps through splits, merges and deaths: its members, or its own ID for an extra turn. */
export type TurnKey = number | ExtraSlotId;
export interface TurnSlot {
  id: SlotId;
  memberIds: number[];
  initiative: number;
}

export interface TurnToken {
  runId: string;
  turnGeneration: number;
  slotId: SlotId;
}

/** One combatant's second turn each round. Everything else about the member stays single. */
export interface ExtraTurn {
  instanceId: number;
  initiative: number;
  initiativeEntered: boolean;
  /** Placed before this index of initiativeOrder, which lists each member once. Absent while out of play. */
  at?: number;
}

/** The turn that actually began, as stored. A roster edit can move `position`, never `id`. */
export interface StoredOccurrence {
  /** The generation its start produced, so it is never reused in a run. Undo brings the old one back. */
  id: number;
  position: SlotId;
  /** Furthest initiative count of the round so far, so it never rises again before the round wraps.
   * An insert, or a waiting turn rescored above it, crosses none. Null is the tail of turns without a
   * score after a blank-last Start. */
  reached: number | null;
  /** The position that reached it, when that is neither this one nor the interrupted one. */
  at?: SlotId;
}

/** `actNext` and `remaining` hold only unplayed positions, so a position in neither has been spent.
 * currentTurn indexes the acting member in initiativeOrder. Only `occurrence` tells its positions apart. */
export interface TurnSchedule {
  actNext: SlotId[];
  remaining: SlotId[];
  /** During an inserted turn, normal deployments still compare against the interrupted position. */
  interrupted?: { id: SlotId; initiative: number };
  /** Absent outside combat, and on a turn that began before occurrences were stored. The last one stays
   * while nobody is left to act. */
  occurrence?: StoredOccurrence;
  /** Positions out of play that held a place in the round. Kept across rounds until they return. */
  away?: AwayTurn[];
}

/** The place in the round of a position whose member is in the grave or reserve. */
export interface AwayTurn {
  key: TurnKey;
  /** Turns at the same count that came first when it left. Absent once rescored: it then ties last. */
  ahead?: TurnKey[];
  /** Taken or passed this round. Returning does not give it another. */
  spent?: true;
}

export interface Roster {
  version: 1;
  groups: TurnGroup[];
  nextGroupId: number;
  lastCopyNumber: Record<number, number>;
  schedule: TurnSchedule;
  /** In turn order, then those out of play. Absent when everyone has one turn. */
  extraTurns?: ExtraTurn[];
  /** Set by a Start recorded with the blank-last rule. A turn that never got a score then stays
   * behind every entered total, negative ones included, through every live edit. A board without it
   * (setup, and every Start recorded before the rule) orders by the stored number alone. */
  blanksLast?: true;
}

export interface RosterState extends DnD5eEncounterState {
  entityStates: RosterMember[];
  roster: Roster;
  turnGeneration: number;
}

/** Deterministic domain edits after template, carry, permission and request validation. */
export type RosterChange =
  | { type: "add"; member: Omit<DnD5eEntityState, "instanceId">; name: string; partyMember: boolean;
      inReserve?: boolean; initiativeEntered?: boolean }
  | { type: "remove" | "bury" | "restore"; instanceId: number }
  | { type: "edit"; instanceId: number; displayName?: string; privateLabel?: string | null;
      affiliation?: Affiliation; hidden?: boolean }
  /** Resolved by `resolvePublicIdentity`. Null clears the saved field. */
  | { type: "identity"; instanceId: number; displayName: string | null;
      displayNameSource: "automatic" | "explicit" | null; publicIdentity: PublicIdentityChoice | null }
  | { type: "initiative"; instanceId: number; initiative: number | null }
  | { type: "group"; memberIds: number[]; name: string; rollerId: number }
  | { type: "join"; memberIds: number[]; groupId: number }
  | { type: "split"; memberIds: number[] }
  | { type: "editGroup"; groupId: number; name?: string; rollerId?: number; memberIds?: number[];
      /** Null returns to the default. */
      credit?: GroupCredit | null }
  | { type: "order"; initiativeOrder: number[] }
  | { type: "park"; memberIds: number[] }
  | { type: "deploy"; memberIds: number[]; hidden: boolean; timing: "normal" | "actNext" };
