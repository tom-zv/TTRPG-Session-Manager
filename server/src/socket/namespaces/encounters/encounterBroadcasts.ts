import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { getSocketIO } from "src/socket/index.js";
import { EncounterOperation } from "shared/sockets/encounters/types.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { CampaignSocketEvents, CurrentEncounterChanged } from "shared/sockets/campaigns/types.js";
import { Namespace } from "socket.io";
import { getCampaignRoom, getEncounterRoom } from "./encounterRooms.js";

/** A change signal only; receivers re-read the stored selection. Emit after the change committed. */
export const emitCurrentEncounterChanged = (namespace: Namespace, campaignId: number): void => {
  const payload: CurrentEncounterChanged = { campaignId };
  namespace.to(getCampaignRoom(campaignId)).emit(CampaignSocketEvents.CURRENT_ENCOUNTER_CHANGED, payload);
};

export const emitEncounterOperation = (
  namespace: Namespace,
  operation: EncounterOperation,
): void => {
  namespace.to(getEncounterRoom(operation.encounterId)).emit(EncounterSocketEvents.OPERATION, operation);
};

export const emitEncounterEnded = (namespace: Namespace, encounterId: number): void => {
  namespace.to(getEncounterRoom(encounterId)).emit(EncounterSocketEvents.END, { encounterId });
};

/**
 * Tells everyone still in a deleted encounter's room that it is gone, and the campaign's watchers
 * that its current encounter may have changed (the row cascades away only if it was current).
 */
export function notifyEncounterDeleted(encounterId: number, campaignId: number): void {
  const namespace = getSocketIO().of("/encounter");
  emitEncounterEnded(namespace, encounterId);
  emitCurrentEncounterChanged(namespace, campaignId);
}

/** Tells the campaign's watchers to re-read its current encounter (for example after an archive). */
export function notifyCurrentEncounterChanged(campaignId: number): void {
  emitCurrentEncounterChanged(getSocketIO().of("/encounter"), campaignId);
}

export function notifyEntityTemplateUpdated(templateId: number): void {
  const rooms = encounterEngineManager.getActiveEncounterIds()
    .filter((id) => encounterEngineManager.getEngine(id)?.snapshot().entityStates.some((entity) => entity.templateId === templateId))
    .map(getEncounterRoom);
  if (rooms.length) {
    getSocketIO().of("/encounter").to(rooms).emit(EncounterSocketEvents.TEMPLATE_UPDATED, { templateId });
  }
}
