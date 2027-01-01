import { PrepActions } from "./Actions/PrepActions.js";
import { EffectActions } from "./Actions/EffectActions.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { RosterActions } from "./Actions/RosterActions.js";
import { QueryClient } from "@tanstack/react-query";
import { DnD5eLocalStateManager } from "./DnD5eLocalStateManager.js";
import { DnD5eHpActions } from "./Actions/HpActions.js";
import { DnD5eHistoryActions } from "./Actions/HistoryActions.js";
import { EncounterActions, type TransmitBatch } from "../EncounterActions.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { DnD5eStatActions } from "./Actions/StatActions.js";
import { DnD5eGlobalActions } from "./Actions/GlobalActions.js";
import { DnD5eCombatActions } from "./Actions/CombatActions.js";

/**
 * D&D 5e specific encounter actions
 */
export class DnD5eEncounterActions extends EncounterActions<
  DnD5eEncounterState,
  DnD5eEncounterEvent
> {
  public readonly hp: DnD5eHpActions;
  public readonly effects: EffectActions;
  public readonly prep: PrepActions;
  public readonly roster: RosterActions;
  public readonly history: DnD5eHistoryActions;
  public readonly stats: DnD5eStatActions;
  public readonly global: DnD5eGlobalActions;
  public readonly combat: DnD5eCombatActions;
  
  constructor(
    stateManager: DnD5eLocalStateManager,
    encounterId: number,
    transmit: (event: DnD5eEncounterEvent) => Promise<void>,
    transmitBatch?: TransmitBatch<DnD5eEncounterEvent>
  ) {
    super(stateManager, encounterId, transmit, transmitBatch);

    // The session reports a rejected event to the user; the result only says whether it applied.
    const sendEvent = (event: DnD5eEncounterEvent): Promise<boolean> =>
      this.dispatch(event).then(() => true, (error: unknown) => {
        console.error("Failed to dispatch encounter event", error);
        return false;
      });
    // Most UI handlers fire and forget.
    const emitEvent = (event: DnD5eEncounterEvent): void => {
      void sendEvent(event);
    };

    this.hp = new DnD5eHpActions(sendEvent, (events, version, key) => this.dispatchBatch(events, version, undefined, key));
    this.effects = new EffectActions((events, expected, opening, key) => this.dispatchBatch(events, expected, opening, key));
    this.prep = new PrepActions((version, commands) => this.applyRosterBatch(version, commands));
    this.roster = new RosterActions(sendEvent);
    this.history = new DnD5eHistoryActions(sendEvent);
    this.stats = new DnD5eStatActions(emitEvent);
    this.global = new DnD5eGlobalActions(sendEvent);
    this.combat = new DnD5eCombatActions(emitEvent, sendEvent, (events, version) => this.dispatchBatch(events, version),
      (event, version, key) => this.dispatchFrom(event, version, key));
  }

  applyRosterBatch(expectedVersion: number, commands: readonly RosterRequest[], draftKey?: symbol): Promise<boolean> {
    if (commands.length > 100) return Promise.resolve(false);
    return this.dispatchBatch(commands.map(command => ({
      type: "roster", values: { expectedVersion, command },
    })), expectedVersion, undefined, draftKey);
  }

  /**
   * Factory method for instantiation
   */
  static create(
    queryClient: QueryClient,
    encounterId: number,
    transmit: (event: DnD5eEncounterEvent) => Promise<void>,
    transmitBatch?: TransmitBatch<DnD5eEncounterEvent>
  ): DnD5eEncounterActions {
    const stateManager = new DnD5eLocalStateManager(queryClient);
    return new DnD5eEncounterActions(stateManager, encounterId, transmit, transmitBatch);
  }
}
