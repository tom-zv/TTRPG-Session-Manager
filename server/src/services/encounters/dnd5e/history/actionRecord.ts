import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PublicIdentity } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { CombatChange } from "shared/domain/encounters/dnd5e/combat/restore.js";
import type { KeptPool } from "shared/DTO/encounterHistory.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import type { PaidReaction } from "src/api/pcSheets/pcReactionUse.js";
import type { PreparedDamage } from "../damageRequest.js";
import type { KeptField } from "./fieldReplay.js";
import type { OwnerTurn } from "./ownerTurnReplay.js";

export interface ActionRun {
  encounterId: number;
  runId: string;
}

/** Facts needed to filter an action even if a source or target has since left the board. */
export interface ActionParticipant {
  instanceId: number;
  templateId: number;
  publicName: string;
  /** What players knew them as just before the action, also for someone they could not see (`hidden`). Every
   * combat event's target and named source is a participant of the action with its version. Absent on older
   * records, where nobody may be taken as revealed. */
  identity?: PublicIdentity;
  role: DnD5eEntityDetails["role"] | null;
  hidden: boolean;
}

/** A template as it was when the action was recorded. Later edits must not rewrite who acted. */
export interface ActionTemplate {
  id: number;
  name: string;
  role: DnD5eEntityDetails["role"];
}

/** Only touched fields. A missing instance on one side denotes addition or removal. */
export type ActionChange = CombatChange;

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
  /** The pools it left alone. A Redo of a rewind reads them here: a count can stand where the use found it without having
   * been given back. Private, and absent when there are none, as on older records. */
  kept?: KeptPool[];
  /** Private reaction operations preserved by this Rewind, including ones without a pool. */
  keptArtificer?: string[];
  /** One Defensive Field per bound character. Redo preserves the same private ownership decisions. */
  keptArtificerFields?: number[];
  /** Server-only class fields preserved across the whole range. */
  keptFields?: KeptField[];
  /** Server-only. Both turn records of a companion's owner as this correction left them. Absent on older records. */
  turns?: OwnerTurn[];
  /** Public board corrections made after applying the originals. */
  repairs?: { operationId: string; step: number }[];
  /** An earlier Undo can cross a later, still-undone writer's correction. Remember
   * which changes it inverted, until Redo puts them back in version order. */
  suspendedRepairs?: { reversalId: string; step: number; change: number }[];
}

/** One reviewed hit as entered and decided. The outcomes keep prevented recipients, which have no HP event.
 * Private: the facts name defenses, and the inputs show amounts a viewer may not be allowed to see. */
export interface ReviewedDamage {
  command: PreparedDamage["history"];
  outcomes: PreparedDamage["results"];
}

/** A named reaction and the exact cost it took from the sheet. Private: the counts and IDs are for those who may read it. */
export interface SheetUse extends PaidReaction {
  entityId: number;
}

/** Server-only. appliedEvents includes generated consequences in canonical replay order. */
export interface NewAction extends ActionRun, EncounterOperation {
  schemaVersion: 1;
  actorUserId: number | null;
  source: "gm" | "player" | "system";
  kind: string;
  round: number;
  turnIndex: number;
  /** The turn it was taken in, apart from the member's other one and from a turn taken again after an
   * undo. An advance names the turn it ended. Absent on older records and between turns. */
  occurrence?: { id: number; slotId: SlotId };
  visibility: DnD5eEncounterState["settings"]["visibility"];
  participants: ActionParticipant[];
  changes: ActionChange[];
  /** Everyone on the board, not only the participants, for a later correction of the combat events recorded
   * with this action. Absent on other actions and on older records. */
  templates?: ActionTemplate[];
  readKeys: string[];
  writeKeys: string[];
  pcAuthority: PcAuthorityFact[];
  reversal?: ActionReversal;
  /** Absent on amount-only hits and every other action. */
  reviewedDamage?: ReviewedDamage;
  /** Private original intent. The public replay contains its board consequences only. */
  actionUse?: {
    request: import("shared/domain/encounters/dnd5e/useActionRequest.js").UseActionRequest;
    label: string;
    alreadyMarked?: boolean;
    attack?: "hit" | "critical" | "miss";
    /** In casting order. Misses have no damage review, prevented hits have a zero outcome. */
    strikes?: ({ targetId: number; attack: "miss" } | { targetId: number; attack: "hit" | "critical"; damage: ReviewedDamage })[];
    /** What the save after the attack dealt, to everyone who failed and was still up. Absent when it reached nobody. */
    blast?: ReviewedDamage;
    /** The player whose submission the GM approved. Private. */
    requestedBy?: number;
    /** The targets that submission named, for a use whose other targets the player is never told. */
    requestedTargets?: number[];
  };
  /** Exact sheet counters changed by a reaction or action. */
  sheetUse?: SheetUse;
  /** Private effects changed by this board action. Never added to the public replay. */
  paladin?: import("./paladinHistory.js").PaladinChange[];
  /** Bound Defensive Fields raised, refreshed or spent by this action. Private journal data only. */
  artificerFields?: import("./artificerField.js").ArtificerFieldChange[];
  /** Private sheet costs and status changes. Never replayed to clients. */
  druid?: import("./druidHistory.js").DruidChange[];
  /** Automatic duration and condition changes on bound sheets. Never sent on the board. */
  beasts?: import("./beastHistory.js").BeastChange[];
  monk?: import("./monkHistory.js").MonkBoardChange[];
  /** Private reversible PC facts. Never included in an encounter operation. */
  wizard?: import("./wizardHistory.js").WizardChange[];
}

export interface ActionRecord extends NewAction {
  isEffective: boolean;
  lastReversalId: string | null;
}
