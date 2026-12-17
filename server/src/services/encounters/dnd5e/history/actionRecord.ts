import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";

export interface ActionRun {
  encounterId: number;
  runId: string;
}

/** Facts needed to filter an action even if a source or target has since left the board. */
export interface ActionParticipant {
  instanceId: number;
  templateId: number;
  publicName: string;
  role: DnD5eEntityDetails["role"] | null;
  hidden: boolean;
}

type BoardFields = Omit<DnD5eEncounterState, "id" | "system" | "version" | "entityStates">;

/** Only touched fields. A missing instance on one side denotes addition or removal. */
export type ActionChange =
  | { scope: "board"; before: Partial<BoardFields>; after: Partial<BoardFields> }
  | { scope: "entity"; instanceId: number; before: Partial<DnD5eEntityState> | null; after: Partial<DnD5eEntityState> | null };

/** Release and replacement end this binding even when no vitals changed. */
export interface PcAuthorityFact {
  kind: "claim" | "bound" | "release" | "replacement";
  entityId: number;
  encounterId: number;
  instanceId: number;
  bindingGeneration: string;
}

interface ReversalTarget {
  operationId: string;
  /** Null on the first undo. Detects stale targets even after an undo/redo cycle. */
  expectedLastReversalId: string | null;
}

export interface ActionReversal {
  kind: "undo" | "redo" | "rewind";
  targets: ReversalTarget[];
}

/** Server-only. appliedEvents includes generated consequences in canonical replay order. */
export interface NewAction extends ActionRun, EncounterOperation {
  schemaVersion: 1;
  actorUserId: number | null;
  source: "gm" | "player" | "system";
  kind: string;
  round: number;
  turnIndex: number;
  visibility: DnD5eEncounterState["settings"]["visibility"];
  participants: ActionParticipant[];
  changes: ActionChange[];
  readKeys: string[];
  writeKeys: string[];
  pcAuthority: PcAuthorityFact[];
  reversal?: ActionReversal;
}

export interface ActionRecord extends NewAction {
  isEffective: boolean;
  lastReversalId: string | null;
}
