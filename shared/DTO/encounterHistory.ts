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
  reason: "stale" | "forbidden" | "boundary" | "handoff" | "dependency" | "mismatch" | "unavailable";
  blockerId?: string;
};

export interface HistorySummary {
  operationId: string;
  version: number;
  round: number;
  createdAt: string;
  actorUserId: number | null;
  source: "gm" | "player" | "system";
  summary: string;
  affected: { instanceId: number; name: string }[];
  isEffective: boolean;
  reversal: HistoryPreview["kind"] | null;
}

export interface HistoryEntry extends HistorySummary {
  /** Null for read-only rows. Confirmations must be rechecked at commit. */
  correction: { ok: true; preview: HistoryPreview } | HistoryRefusal | null;
}

export interface EncounterHistory {
  encounterId: number;
  runId: string | null;
  version: number;
  phase: EncounterPhase;
  /** Newest first. */
  entries: HistoryEntry[];
  nextCursor: HistoryCursor | null;
}

export type RewindPreview = { ok: true; preview: HistoryPreview; actions: HistorySummary[] } | HistoryRefusal;
