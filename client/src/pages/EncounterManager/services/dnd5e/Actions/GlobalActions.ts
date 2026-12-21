import type { DnD5eEncounterEvent, OpeningHp, TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";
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

  /** False leaves the board in setup, or its outcome unknown. Review again instead of resending. */
  startWithOpeningHp = (openingHp: OpeningHp): Promise<boolean> =>
    this.sendEvent({ type: "startCombat", values: { openingHp } });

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
