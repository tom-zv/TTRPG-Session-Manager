import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { CombatEventRecord, CombatEventSource } from "./combatStats.js";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";

export interface HistoryCursor {
  runId: string;
  beforeVersion: number;
}

export interface HistoryPreview {
  encounterId: number;
  runId: string;
  version: number;
  kind: "undo" | "redo" | "rewind";
  anchorOperationId: string;
  /** Original operations in chronological order, including their current reversal guards. */
  targets: { operationId: string; expectedLastReversalId: string | null }[];
}

export type HistoryRefusal = {
  ok: false;
  reason: "stale" | "forbidden" | "boundary" | "handoff" | "dependency" | "mismatch" | "reminder" | "unavailable";
  blockerId?: string;
};

/** What a reversal would change on the board, found by comparing the board before and after it. */
export type OutcomeKind =
  /** Numbers. */
  | "hp" | "maxHp" | "tempHp" | "exhaustion" | "initiative"
  /** `up`, `down`, `dead` or `grave`. */
  | "life"
  /** `<successes>/<failures>`. */
  | "deathSaves"
  /** Whether it is used, held, active, asked for or owed. True on both sides means that it reads differently. */
  | "reaction" | "concentration" | "effect" | "check" | "damage"
  /** `scheduled`, `pending`, `done` or null. The name is its text. */
  | "reminder"
  /** `play`, `reserve` or null. */
  | "combatant"
  /** `Round <n> · <who>`. */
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
  /** The effect that it is about, or the creature that players recognise once its disguise is gone. */
  subject?: string;
  before: number | string | boolean | null;
  after: number | string | boolean | null;
}

/** Whether the GM has to look first, and what there is to see. */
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
}

export interface HistoryEntry extends HistorySummary {
  /** Null for read-only rows. Confirmations must be rechecked at commit. */
  correction: Correction | null;
  /** For the GM alone. The turn that the record names. Absent between turns, on older records and once nobody knows its name. */
  turn?: { id: number; name: string };
  /** For the GM alone. Who acted, when it was not their turn. */
  offTurn?: string;
}

/** The consequences are the GM's. Without `review` a correction must be reviewed.
 * They hold for the version in the preview alone, which is also all that a commit accepts. */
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
