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

export type SlotId = `group:${number}` | `actor:${number}`;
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

/** Only unplayed slots. The current slot is always addressed by currentTurn in initiativeOrder. */
export interface TurnSchedule {
  actNext: SlotId[];
  remaining: SlotId[];
  /** During an inserted turn, normal deployments still compare against the interrupted position. */
  interrupted?: { id: SlotId; initiative: number };
}

export interface Roster {
  version: 1;
  groups: TurnGroup[];
  nextGroupId: number;
  lastCopyNumber: Record<number, number>;
  schedule: TurnSchedule;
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
