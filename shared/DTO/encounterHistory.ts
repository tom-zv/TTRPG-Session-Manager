import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { CombatEventRecord, CombatEventSource } from "./combatStats.js";
import type { ReactionUse } from "./pcSheets/reactions.js";
import type { PcAbility, PcPoolId } from "./pcSheets/types.js";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";

export interface HistoryCursor {
  runId: string;
  beforeVersion: number;
}

/** A pool on a character's sheet that a rewind leaves as it is, because it changed after a use in the range. */
export interface KeptPool {
  entityId: number;
  poolId: PcPoolId;
}

export interface HistoryPreview {
  encounterId: number;
  runId: string;
  version: number;
  kind: "undo" | "redo" | "rewind";
  anchorOperationId: string;
  /** Original operations in chronological order, including their current reversal guards. */
  targets: { operationId: string; expectedLastReversalId: string | null }[];
  /** Opaque guard when a sheet update can change the reviewed board result without advancing the encounter. */
  boardReview?: string;
  /** Only for the GM: what a rewind does not give back and its Redo does not take again, by character and pool ID.
   * Absent when it keeps nothing. */
  kept?: KeptPool[];
}

export type HistoryRefusal = {
  ok: false;
  reason: "stale" | "forbidden" | "boundary" | "handoff" | "dependency" | "mismatch" | "reminder" | "unavailable"
    /** What a use took from a sheet has changed since. A Redo of several is refused whole. A rewind keeps that pool instead.
     * Only for those who may read that sheet. */
    | "resource";
  blockerId?: string;
  /** For a player's list of originals: that action as they may read it, wherever its row is. */
  blocker?: HistorySummary;
};

/** What a reversal would change on the board, found by comparing the board before and after it. */
export type OutcomeKind =
  /** Numbers. */
  | "hp" | "maxHp" | "tempHp" | "exhaustion" | "initiative"
  /** `up`, `down`, `stable`, `dead` or `grave`. */
  | "life"
  /** `<successes>/<failures>`. */
  | "deathSaves"
  /** What is left of a pool on a character's sheet, which `subject` names. Only for those who may read that sheet. */
  | "resource"
  /** For the GM. A pool that a rewind or its Redo leaves alone: what is left of it on both sides, null once it is gone from the sheet. */
  | "keptResource"
  /** Whether it is spent (`subject` says what: an action, bonus action or reaction), held, active, asked for or owed. True on both sides means that it reads differently.
   * An effect that a turn ended, or that is back with it, is `active` or `ended`. */
  | "spend" | "concentration" | "effect" | "check" | "damage"
  /** For a player only of those they run. A check of a turn that comes or goes: `turnEnd` while only the end of the turn asks for it, `due`, `deferred`,
   * `passed`, `failed`, `dismissed` or null. */
  | "turnCheck"
  /** The same. A check of that turn that an action of its own settled, `passed`, `failed` or `dismissed` on both sides. It stays so. */
  | "settledCheck"
  /** `scheduled`, `pending`, `done` or null. The name is its text. */
  | "reminder"
  /** `play`, `reserve` or null. */
  | "combatant"
  /** `Round <n> · <who>`, for the GM with `Initiative <count>` after it. Its `turn` acts afterwards and its `subject` before. */
  | "turn"
  | "order"
  | "label" | "side"
  /** What players are shown as its name, null while out of their sight. `reveal` tells them something new. */
  | "identity" | "reveal"
  /** The name and disguise of someone out of players' sight, in the GM's words. */
  | "publicName"
  | "settings"
  /** Something this version cannot name. Without a combatant it is all that is known. */
  | "other";

export interface HistoryOutcome {
  kind: OutcomeKind;
  /** Null when it is not about one combatant. */
  instanceId: number | null;
  name: string;
  /** The effect that it is about, what was spent, or the creature that players recognise once its disguise is gone. */
  subject?: string;
  /** For the GM. What the effect came from, once two of one name on the same combatant are told of. */
  source?: string;
  /** For the GM. Who acts after a turn, or whose turn a check is of when several come or go. */
  turn?: string;
  /** With a `turnCheck` that also tells of its effect, which has no line of its own then: `stays`, or `ended` before the
   * reversal or after it. It ended by that check once the same side says `passed`, and by something else with null. */
  effect?: "stays" | "endedBefore" | "endedAfter";
  /** The ability of a check when its effect asks that combatant for several. */
  save?: PcAbility;
  before: number | string | boolean | null;
  after: number | string | boolean | null;
}

/** Whether one has to look first, and what there is to see. A player who has to look can have nothing listed. */
export interface Consequences {
  review: boolean;
  outcomes: HistoryOutcome[];
}

/** What happened to one recipient. */
export interface HistoryResult {
  instanceId: number;
  name: string;
  /** Null when the recipient was hit but every point was prevented. Correct credit by `event.id`. */
  event: CombatEventRecord | null;
}

/** How the summary of an action that ended a turn begins. What was answered with it follows. */
export const TURN_ADVANCED = "Turn advanced";

export interface HistorySummary {
  operationId: string;
  version: number;
  round: number;
  createdAt: string;
  actorUserId: number | null;
  source: "gm" | "player" | "system";
  summary: string;
  affected: { instanceId: number; name: string }[];
  /** Same records as the statistics log, kept while the action is undone. Empty for a player who does
   * not see every participant's HP exactly, and without results the GM excluded. */
  results: HistoryResult[];
  isEffective: boolean;
  reversal: HistoryPreview["kind"] | null;
  /** A named reaction of the one affected combatant, with the name it had then. What everyone who sees them may read. */
  use?: ReactionUse;
  /** The reviewed use, only for the GM and the person who submitted it. */
  actionLabel?: string;
}

export interface HistoryEntry extends HistorySummary {
  /** Null for read-only rows. Confirmations must be rechecked at commit. */
  correction: Correction | null;
  /** For the GM alone. The turn that the record names. Absent between turns, on older records and once nobody knows its name. */
  turn?: { id: number; name: string };
  /** For the GM alone. Who acted, when it was not their turn. */
  offTurn?: string;
}

/** A player gets the consequences only in the list of originals (`mine`). Without `review` a correction must be reviewed.
 * They hold for the version in the preview, which is all that a commit accepts from the GM. A player's holds after
 * private work of the GM too, which none of their lines can tell of. */
export type Correction = { ok: true; preview: HistoryPreview } & Partial<Consequences> | HistoryRefusal;

/** Activity as filtered by what stands. Counted over the whole run, for this viewer. */
export interface UndoneActions {
  /** Original actions that are undone. */
  count: number;
  /** What the newest undo that still stands took back, with its Redo. The first of them after a rewind. */
  last: HistoryEntry | null;
}

export interface EncounterHistory {
  encounterId: number;
  runId: string | null;
  version: number;
  phase: EncounterPhase;
  /** Newest first. */
  entries: HistoryEntry[];
  nextCursor: HistoryCursor | null;
  /** Only when the request chose whether undone actions are listed. */
  undone?: UndoneActions;
}

/** Everything one grouped reversal covers, a rewind or the Redo of one. */
export type RewindPreview = ({ ok: true; preview: HistoryPreview; actions: HistorySummary[] } & Consequences) | HistoryRefusal;

/** What was sent, as a draft can send it again. Null when it was not one kind with one value. */
export type RecordedInput =
  | { type: "damage"; request: DamageRequest }
  | { type: "damage" | "heal" | "setTempHp" | "correctTempHp" | "setCurrentHp"; amount: number;
      /** One per recipient, as recorded. Null for a value that credits nobody. */
      targets: { recipient: { instanceId: number; templateId: number }; source: CombatEventSource | null }[] };

/** One action read by its ID, whatever a page lists. For the GM alone. */
export interface HistoryAction {
  encounterId: number;
  runId: string;
  version: number;
  entry: HistoryEntry;
  lastReversalId: string | null;
  input: RecordedInput | null;
}

/** The submitter can check a lost acknowledgement without opening private history. */
export type ActionUseReceipt =
  | { saved: false }
  | { saved: true; operationId: string; version: number; isEffective: boolean };
