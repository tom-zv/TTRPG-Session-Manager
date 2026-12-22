import { createContext, useContext } from "react";
import type { PcBuildSave, PcConflictReason, PcSheet, PcSheetCommand, PcSheetCommandKind, PcSheetContext, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";

/** The build/Story save input: step 01's revisioned build save. */
export type PcBuildChange = PcBuildSave;

export type PcCommandOutcome =
  | { kind: "ok"; sheet: PcSheet }
  /** 409 with the current scoped state. */
  | { kind: "conflict"; sheet: PcSheet; reason: string; code?: PcConflictReason }
  /** 404 or loss of permission. */
  | { kind: "unavailable" }
  /** 400 field issues. */
  | { kind: "invalid"; issues: WriteIssue[] }
  | { kind: "failed"; message: string; retryable: boolean };

/** The client-side seam every sheet host implements (surfaces U6). */
export type PcSheetAdapter = {
  /** Canonical, viewer-projected sheet. Components never display anything else. */
  sheet: PcSheet;
  /** Capabilities and binding (storage S3). Usually `sheet.context`. */
  context: PcSheetContext;
  role: "gm" | "owner";
  /** The encounter holds this character in its Grave: reading and resource corrections only, no Cast or Use. */
  inGrave?: boolean;
  /** The public name of the character a payment charges, set when the player controls several. */
  owner?: string;
  /** Told when an unsent choice (a Cast chooser) is retired because this character can no longer pay. */
  retired?: (note: string) => void;
  /** One sheet command (resource spend/restore, HP outside binding, inspiration, rest, preparation, attunement, coins, consume). */
  run(command: PcSheetCommand): Promise<PcCommandOutcome>;
  /** Build/Story edit with the expected build revision. */
  saveBuild(change: PcBuildChange): Promise<PcCommandOutcome>;
  /** The newest canonical sheet, which can be ahead of the rendered `sheet` right after a write. */
  latest?(): PcSheet | undefined;
  /** Re-read after a failed transport; never re-sends a command. */
  refresh(): Promise<void>;
  /** Optional die roller; absent means manual entry only. */
  rollDie?: (sides: number) => number;
};

export const PcSheetAdapterContext = createContext<PcSheetAdapter | null>(null);

export function usePcSheetAdapter(): PcSheetAdapter {
  const adapter = useContext(PcSheetAdapterContext);
  if (!adapter) throw new Error("usePcSheetAdapter must be used inside a PcSheetAdapterContext provider.");
  return adapter;
}

export type PcSheetTab = "play" | "spells" | "features" | "gear" | "story";
export const PC_SHEET_TABS: readonly PcSheetTab[] = ["play", "spells", "features", "gear", "story"];

/** Optional target when switching tabs, e.g. a feature opened from a Play preview. */
export type PcSheetFocus = { featureId: PcFeatureId } | { spellKey: string };
export type PcSheetTabChange = (tab: PcSheetTab, focus?: PcSheetFocus) => void;

/** Whether the viewer's context allows a command kind. The server re-checks. */
export function canRun(context: PcSheetContext, kind: PcSheetCommandKind): boolean {
  return context.capabilities.commands.includes(kind);
}

/** Whether persistent vitals and rests are controlled by an encounter. */
export function isBound(context: PcSheetContext): boolean {
  return context.authority.kind !== "persistent";
}
