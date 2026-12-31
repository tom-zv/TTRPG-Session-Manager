import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcConflictReason, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { PcCommandResult } from "../pcResources.js";
import type { PaladinCatalog } from "./choices.js";
import type { Paladin } from "./traits.js";

export type Refusal = Extract<PcCommandResult, { ok: false }>;
export type PaladinPlan = Omit<Extract<PcCommandResult, { ok: true }>, "ok" | "revisions"> | Refusal;
export interface PaladinPayments {
  catalog?: PaladinCatalog;
  planSpell: (sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "cast" }>) => PaladinPlan;
}
export interface PaladinUse extends PaladinPayments {
  sheet: PcSheet;
  paladin: Paladin;
  /** A draft. A refused command leaves the sheet's own state alone. */
  state: PaladinState;
}

export const refuse = (message: string, reason: PcConflictReason = "eligibility"): Refusal =>
  ({ ok: false, issue: { kind: "conflict", reason, message, domain: "play" } });
