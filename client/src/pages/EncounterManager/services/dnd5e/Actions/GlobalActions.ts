import type { DnD5eEncounterEvent, OpeningHp, TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";
import type { ScheduleCommand } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { EncounterSettingsPatch } from "shared/domain/encounters/dnd5e/settings.js";

type SendEvent = (event: DnD5eEncounterEvent) => Promise<boolean>;

export class DnD5eGlobalActions {
  updateEncounterSettings = (patch: EncounterSettingsPatch): Promise<boolean> => {
    return this.sendEvent({ type: "updateEncounterSettings", values: { patch } });
  };
  constructor(
    private readonly sendEvent: SendEvent,
  ) {}

  private emitEvent(event: DnD5eEncounterEvent): void {
    void this.sendEvent(event);
  }

  addParty = (): Promise<boolean> => this.sendEvent({ type: "addParty", values: {} });

  removeEntity = (instanceId: number): void => {
    this.emitEvent({
      type: "removeEntity",
      values: { instanceId },
    });
  };

  /** Plain Start with its outcome: false leaves the board in setup, or its outcome unknown. */
  start = (): Promise<boolean> => this.sendEvent({ type: "startCombat", values: {} });

  /** False leaves the board in setup, or its outcome unknown. Review again instead of resending. */
  startWithOpeningHp = (openingHp: OpeningHp): Promise<boolean> =>
    this.sendEvent({ type: "startCombat", values: { openingHp } });

  confirmLifecycle = (type: "endCombat" | "resetEncounter", review: string): Promise<boolean> =>
    this.sendEvent({ type, values: { review } });

  /** One change to the GM's private reminders. */
  schedule = (command: ScheduleCommand): Promise<boolean> => this.sendEvent({ type: "schedule", values: command });

  nextTurn = (values: TurnAdvance): Promise<boolean> => this.sendEvent({ type: "advanceTurn", values });
}
