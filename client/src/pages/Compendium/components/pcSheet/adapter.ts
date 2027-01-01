import type { spellTurn } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { PcTradeCommand } from "shared/domain/encounters/dnd5e/pcTrade.js";
import type { SpendSeen, TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { createContext, useContext, type ReactNode } from "react";
import type { PcBuildSave, PcConflictReason, PcSheet, PcSheetCommand, PcSheetCommandKind, PcSheetContext, PcFeatureId, PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { ReactionRequest } from "shared/DTO/pcSheets/reactions.js";
import type { HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { UsePick } from "src/pages/EncounterManager/components/dnd5e/Shared/UseAction/useDraft.js";
import type { GearInventoryEdit } from "./gear/useInventoryWriter.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";

/** The build/Story save input: step 01's revisioned build save. */
export type PcBuildChange = PcBuildSave;

export type PcCommandOutcome =
  | { kind: "ok"; sheet: PcSheet }
  /** 409 with the current scoped state. */
  | { kind: "conflict"; sheet: PcSheet; reason: string; code?: PcConflictReason }
  /** 404 or loss of permission. `stored`: the write was accepted, but its host closed before the answer could be shown. */
  | { kind: "unavailable"; stored?: true }
  /** 400 field issues. */
  | { kind: "invalid"; issues: WriteIssue[] }
  | { kind: "failed"; message: string; retryable: boolean };

/** What came of one use. `unanswered`: no reply came, and the board and the sheet have been read again since. Nothing is known about the use. */
export type PcReactionOutcome = PcCommandOutcome | { kind: "unanswered"; sheet: PcSheet };

/** Trades between counters on this board. The board keeps one whose answer was lost, so it outlives the controls here. */
export type PcTradeDesk = {
  /** Trades one counter for another, with what that takes of the turn. The same one again after a lost answer goes out as it
   * did the first time. */
  send(command: PcTradeCommand, takes: TurnKind | null): Promise<PcCommandOutcome>;
  /** The trade with this counter that has no answer yet and would go out again. */
  unanswered(poolId: PcPoolId): { command: PcTradeCommand; spends: { kind: TurnKind } | null } | undefined;
  /** The next trade with this counter is another one. */
  forget(poolId: PcPoolId): void;
};

/** How a running fight uses this character's named reactions. Only a live board gives one. */
export type PcReactionDesk = {
  /** The character's public name, for what a use costs them. */
  name: string;
  /** The reaction as the board shows it. */
  spent: boolean;
  /** What this turn's action, bonus action or reaction went on, once it is gone. */
  used(kind: TurnKind): string | undefined;
  /** That a cast already spent a slot in the turn being played, for a character whose rules allow one. */
  slotUsed?: string;
  spellTurn?: ReturnType<typeof spellTurn>;
  /** The turn it is counted from and what was spent since, which the server compares. */
  seen: SpendSeen;
  /** The character's own turn while it lasts, a new value for each one. */
  turn?: string;
  /** A use or a mark is under way, or its answer was lost and the board is not read again yet. */
  locked: boolean;
  /** The character is in the Grave: no reaction can be used or marked. */
  barred?: boolean;
  /** The current board's reason a named use is unavailable. Null clears a condition in a cached sheet. */
  blockedReason?: string | null;
  /** Pays, marks the reaction and records it at once. Absent for a copy the sheet is not bound to: its Cast stays an ordinary one. */
  use?(label: string, request: ReactionRequest): Promise<PcReactionOutcome>;
  /** The board's own mark. It marks and pays nothing. */
  mark?: ReactNode;
};

type PcCast = Extract<PcSheetCommand, { kind: "cast" }>;

export type PcMarkBoard = {
  /** By the names this viewer knows them. Empty while the caster cannot act on the board. */
  quarries: { id: number; name: string }[];
  /** The concentration the caster holds now, and what this viewer may be told ends with it. */
  held?: HeldConcentration;
  ends?: string;
  /** It is a mark that a cast put there. Any other cast that needs concentration ends it on the board too. */
  marked?: boolean;
  /** The caster's temporary HP on this board, which a sheet still being read can lag behind. */
  tempHp?: number;
  /** Pays for the cast and marks the quarry, or does neither. `held` is what the user saw ending. */
  cast?(command: PcCast, quarryId: number, held?: HeldConcentration): Promise<PcCommandOutcome>;
};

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
  /** Absent outside a running fight: a Cast is then an ordinary one, and features have no Use. */
  reactions?: PcReactionDesk;
  /** Only the active copy can grant a Field or mark a reaction at the same time as a workshop action. */
  artificerBoard?: boolean;
  /** The bound copy can combine Druid spending with HP and reaction changes on this board. */
  druidBoard?: boolean;
  /** Whether the bound copy can submit a joint spell and encounter change. */
  wizardBoard?: boolean;
  /** The bound copy on this board: whom Hunter's Mark can be put on, and what a cast there ends. */
  markBoard?: PcMarkBoard;
  /** Absent outside a running fight: a trade is then a plain command. */
  trade?: PcTradeDesk;
  /** Takes a supported use to the running fight. Absent where the host knows of none, so the sheet offers no such action. */
  useInEncounter?: (pick: UsePick) => void;
  /** Told when an unsent choice (a Cast chooser) is retired because this character can no longer pay. */
  retired?: (note: string) => void;
  /** One sheet command (resource spend/restore, HP outside binding, inspiration, rest, preparation, attunement, coins, consume). */
  run(command: PcSheetCommand): Promise<PcCommandOutcome>;
  /** The whole list of Gear, for the shield that Armor Class takes up or puts away. Absent while nothing may be saved. */
  inventoryEdit?: GearInventoryEdit;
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
