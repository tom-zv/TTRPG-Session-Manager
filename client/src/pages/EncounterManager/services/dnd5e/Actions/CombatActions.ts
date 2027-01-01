import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import type { ReactionRequest } from "shared/DTO/pcSheets/reactions.js";
import type { PcArtificerCommand } from "shared/DTO/pcSheets/artificer.js";
import type { PcDruidCommand } from "shared/DTO/pcSheets/druid.js";
import type { SpendMark } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DraftKey } from "../../EncounterActions.js";

export type CastRequest = Omit<Extract<DnD5eEncounterEvent, { type: "useCast" }>["values"], "targetId">;
export type TradeRequest = Omit<Extract<DnD5eEncounterEvent, { type: "useTrade" }>["values"], "targetId">;
export type MarkMoveRequest = Omit<Extract<DnD5eEncounterEvent, { type: "moveMark" }>["values"], "targetId">;

export class DnD5eCombatActions {
  constructor(
    private emitEvent: (event: DnD5eEncounterEvent) => void,
    private sendEvent: (event: DnD5eEncounterEvent) => Promise<boolean>,
    private sendBatch: (events: DnD5eEncounterEvent[], expectedVersion: number) => Promise<boolean>,
    private sendFrom: (event: DnD5eEncounterEvent, openingVersion: number, draftKey?: DraftKey) => Promise<void>,
  ) {}

  /** Rejects with the reason. */
  useAction = (values: UseActionRequest, version: number, draftKey?: symbol): Promise<void> =>
    this.sendFrom({ type: "useAction", values }, version, draftKey);

  /** Without healing anybody. What runs on them stays on top. */
  setMaxHp = (targetId: number, hp: number): Promise<boolean> => this.sendEvent({ type: "setMaxHp", values: { targetId, hp } });

  /** For this fight. Null goes back to what is worked out. */
  setArmorClass = (targetId: number, ac: number | null): Promise<boolean> =>
    this.sendEvent({ type: "setArmorClass", values: { targetId, ac } });

  /** Resolves whether the server accepted the mark. It sets a named state, so a repeat never flips it back. */
  setSpend = (values: SpendMark): Promise<boolean> =>
    this.sendEvent({ type: "setSpend", values });

  /** Pays for a named reaction, marks it and records it, or does none of it. `openingVersion` is the board the user saw. Rejects with the reason. */
  useWizard = (targetId: number, command: WizardLiveCommand, openingVersion: number): Promise<void> =>
    this.sendFrom({ type: "useWizard", values: { targetId, command } }, openingVersion);

  /** Pays for a cast from the sheet or an item and marks what it takes of the turn, with Hunter's Mark on its quarry. */
  useCast = (targetId: number, cast: CastRequest, openingVersion: number): Promise<void> =>
    this.sendFrom({ type: "useCast", values: { targetId, ...cast } }, openingVersion);

  /** Trades one counter of the sheet for another. `draft`: after a lost answer the same one goes out again as it was first sent,
   * whatever the sheet and the board show by now, so it counts once. Any answer ends that. */
  useTrade = (targetId: number, trade: TradeRequest, openingVersion: number, draft?: symbol): Promise<void> =>
    this.sendFrom({ type: "useTrade", values: { targetId, ...trade } }, openingVersion, draft && { retryOriginal: draft, rejected: () => true });

  /** Puts the mark that the caster already holds on another creature. Nothing is paid. */
  moveMark = (targetId: number, move: MarkMoveRequest, openingVersion: number): Promise<void> =>
    this.sendFrom({ type: "moveMark", values: { targetId, ...move } }, openingVersion);

  useReaction = (targetId: number, request: ReactionRequest, openingVersion: number): Promise<void> =>
    this.sendFrom({ type: "useReaction", values: { targetId, ...request } }, openingVersion);

  useArtificer = (targetId: number, command: PcArtificerCommand, openingVersion: number): Promise<void> =>
    this.sendFrom({ type: "useArtificer", values: { targetId, command } }, openingVersion);

  useDruid = (targetId: number, command: PcDruidCommand, openingVersion: number): Promise<void> =>
    this.sendFrom({ type: "useDruid", values: { targetId, command } }, openingVersion);

  /** Resolves whether the server accepted it. `judgedVersion` is the board on which the GM saw what the move would end. */
  moveToGrave = (targetId: number, judgedVersion: number): Promise<boolean> =>
    this.sendBatch([{ type: "moveToGrave", values: { targetId } }], judgedVersion);

  /** Resolves whether the server accepted it. `expectedVersion` is the board whose turn timing the GM saw. */
  restoreFromGrave = (targetId: number, hp: number, expectedVersion?: number): Promise<boolean> =>
    this.sendEvent({ type: "restoreFromGrave", values: { targetId, hp, ...(expectedVersion !== undefined && { expectedVersion }) } });

  setHidden = (targetId: number, hidden: boolean): void => {
    this.emitEvent({ type: "setHidden", values: { targetId, hidden } });
  };

  setDeathSaves = (targetId: number, successes: number, failures: number): void => {
    this.emitEvent({ type: "setDeathSaves", values: { targetId, successes, failures } });
  };
}
