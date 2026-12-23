import type { CompositionDefinition } from "shared/DTO/encounterLibrary.js";
import type { OmissionAnswers } from "./composition.js";
import type { PublicIdentityEdit } from "../publicIdentity.js";
import type { Affiliation, ArrivalPlace, DeparturePlace, InsertPlace, RegroupPlace, RosterChange, SlotId, TiePlace } from "./rosterTypes.js";

/** POST to the GM library. Only authored starting effects use these local keys.
 * The server reads labels, placement and groups from the indicated board version. */
export interface SaveRosterSelection extends Omit<CompositionDefinition, "members" | "groups" | "reminders"> {
  selection: {
    encounterId: number;
    expectedVersion: number;
    members: { instanceId: number; key: string }[];
    includeInitiative?: boolean;
    /** Everything the GM planned on that board. Only a template takes it. */
    includeReminders?: boolean;
    /** What becomes of each shared turn and reminder that names someone left out. */
    answers?: OmissionAnswers;
  };
}

/** Without a group, each copy has its own turn. A new group may span several picks.
 * Both indices are zero-based. The roller index counts copies in the finished group. */
export interface PrepPick {
  templateId: number;
  quantity?: number;
  hidden?: boolean;
  inReserve?: boolean;
  displayName?: string;
  /** Public icon of a copy with a public name, which always starts disguised. */
  icon?: string;
  /** Also disguise a copy without a public name. It keeps its automatic name, numbered on its new roster. */
  disguised?: true;
  privateLabel?: string;
  affiliation?: Affiliation;
  hp?: "average" | "roll" | number;
  initiative?: "roll" | number;
  /** A second turn each round, blank without a total. */
  extraTurn?: { initiative?: number };
  group?:
    | { kind: "new"; name: string; rollerIndex?: number }
    | { kind: "same"; pickIndex: number }
    | { kind: "existing"; groupId: number };
  /** One new creature turn acts once out of order, after this position: the last one queued, or the one being
   * taken. Another position there means the GM chose it on an older order. */
  actNext?: SlotId;
}

/** A roll targets one slot by any member. Null means no client-supplied total.
 * Only a plain initiative command without a roll clears an entry. `extra` rolls the member's second turn. */
export type PrepCommand =
  | { type: "applyComposition"; id: number; revision: number }
  | ({ type: "add" } & PrepPick)
  | { type: "initiative"; instanceId: number; initiative: null; roll: "missing" | "reroll"; extra?: true };

/** What players may know of one copy. Omitted fields stay as saved, so send `name` only when the GM changed it. */
export type IdentityCommand = { type: "identity"; instanceId: number } & PublicIdentityEdit;

/** `initiative` answers members whose entered totals disagree, in preparation only: the total the shared
 * turn keeps, or null to leave it blank. The server resolves everything else itself. */
export type ShareRequest = Unplaced<Extract<RosterChange, { type: "group" | "join" }>> & { initiative?: number | null };

type Unplaced<T> = T extends unknown ? Omit<T, keyof TiePlace | keyof ArrivalPlace | keyof DeparturePlace | keyof RegroupPlace | keyof InsertPlace> : never;
/** The server decides the place in a tie. */
export type ScoreRequest = Unplaced<Extract<RosterChange, { type: "initiative" | "addTurn" }>>;

/** Into reserve in preparation only, or out of it. `initiative` gives the arriving turn a score, blanks it
 * with null or asks the server for one roll per blank. Left out, the turn keeps what it was staged with. */
export type PlacementRequest =
  | Unplaced<Extract<RosterChange, { type: "park" }>>
  | (Unplaced<Extract<RosterChange, { type: "deploy" }>> & { initiative?: number | null | "roll" });

/** The server fills in template, party and carry facts. Removal and grave commands
 * keep their existing event shapes and authority hooks. */
export type RosterRequest =
  | PrepCommand
  | IdentityCommand
  | ShareRequest
  | ScoreRequest
  | Unplaced<Extract<RosterChange, { type: "split" }>>
  | Extract<RosterChange, { type: "edit" | "removeTurn" | "editGroup" | "order" }>
  | PlacementRequest;

/** A fresh copy may enter an existing group directly. Only resolved events
 * carry this destination, never an ordinary add request. */
export type RosterEdit =
  | (Extract<RosterChange, { type: "add" }> & { groupId?: number })
  | Exclude<RosterChange, { type: "add" }>;

export type ResolvedRosterChange = Exclude<RosterEdit, { type: "remove" | "bury" | "restore" }>;
