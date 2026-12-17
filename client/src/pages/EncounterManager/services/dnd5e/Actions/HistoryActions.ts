import type { HistoryPreview } from "shared/DTO/encounterHistory.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";

export class DnD5eHistoryActions {
  constructor(private sendEvent: (event: DnD5eEncounterEvent) => Promise<boolean>) {}

  /** Confirm the exact preview shown to the user. Only the broadcast changes the board. */
  confirm(preview: HistoryPreview): Promise<boolean> {
    return this.sendEvent({ type: "history", values: preview });
  }
}
