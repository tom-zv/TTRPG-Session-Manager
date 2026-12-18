import type { DnD5eEncounterEvent, TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterSettingsPatch } from "shared/domain/encounters/dnd5e/settings.js";

type SendEvent = (event: DnD5eEncounterEvent) => Promise<boolean>;

export class DnD5eGlobalActions {
  updateEncounterSettings = (patch: EncounterSettingsPatch): void => {
    this.emitEvent({ type: "updateEncounterSettings", values: { patch } });
  };
  constructor(
    private readonly sendEvent: SendEvent,
  ) {}

  private emitEvent(event: DnD5eEncounterEvent): void {
    void this.sendEvent(event);
  }

  addParty = (): Promise<boolean> => this.sendEvent({ type: "addParty", values: {} });

  /** `hidden` adds the entity without showing it to players, for example waiting reinforcements. */
  addEntity = (templateId: number, name: string, hp: number, hidden = false): void => {
    this.emitEvent({
      type: "addEntity",
      values: { templateId, name, hp, ...(hidden ? { hidden: true } : {}) },
    });
  };

  removeEntity = (instanceId: number): void => {
    this.emitEvent({
      type: "removeEntity",
      values: { instanceId },
    });
  };

  startCombat = (): void => {
    this.emitEvent({ type: "startCombat", values: {} });
  };

  endCombat = (): void => {
    this.emitEvent({ type: "endCombat", values: {} });
  };

  nextTurn = (values: TurnAdvance): Promise<boolean> => this.sendEvent({ type: "advanceTurn", values });

  resetEncounter = (): void => {
    this.emitEvent({
      type: "resetEncounter",
      values: {},
    });
  };

}
