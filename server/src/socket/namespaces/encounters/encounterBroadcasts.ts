import type { GalleryChanged, ImageShared } from "shared/sockets/campaigns/types.js";
import type { GalleryChange } from "src/api/gallery/galleryChanges.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { getSocketIO } from "src/socket/index.js";
import { EncounterOperation } from "shared/sockets/encounters/types.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { isVisibleTo } from "shared/domain/encounters/dnd5e/view.js";
import { CampaignSocketEvents, CurrentEncounterChanged } from "shared/sockets/campaigns/types.js";
import type { Namespace, Socket } from "socket.io";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterConnectionManager from "src/services/encounters/encounterConnectionManager.js";
import type { UserDB } from "src/api/users/types.js";
import { getCampaignRoom, getEncounterGmRoom, getEncounterPlayersRoom, getEncounterRoom } from "./encounterRooms.js";

/** A change signal only; receivers re-read the stored selection. Emit after the change committed. */
export const emitCurrentEncounterChanged = (namespace: Namespace, campaignId: number): void => {
  const payload: CurrentEncounterChanged = { campaignId };
  namespace.to(getCampaignRoom(campaignId)).emit(CampaignSocketEvents.CURRENT_ENCOUNTER_CHANGED, payload);
};

export const emitEncounterOperation = (
  namespace: Namespace,
  operation: EncounterOperation,
  playerOperation: EncounterOperation,
): void => {
  if (playerOperation !== operation) {
    namespace.to(getEncounterGmRoom(operation.encounterId)).emit(EncounterSocketEvents.OPERATION, operation);
    namespace.to(getEncounterPlayersRoom(operation.encounterId)).emit(EncounterSocketEvents.OPERATION, playerOperation);
    return;
  }
  namespace.to(getEncounterRoom(operation.encounterId)).emit(EncounterSocketEvents.OPERATION, operation);
};

const emitEncounterEnded = (namespace: Namespace, encounterId: number): void => {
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

const viewerOf = (socket: Socket) => socket.data.user as UserDB | undefined;

/** The board this socket has joined, or null. */
const joinedBoard = (socket: Socket) => encounterConnectionManager.getEncounterIdBySocketId(socket.id);

/** A sheet changed: everybody on a board that shows the character reads the numbers again. A copy out of sight is the GM's alone. */
export function emitNumbersChanged(namespace: Namespace, entityId: number) {
  const copiesOn = new Map<number, { hidden: boolean; inReserve?: boolean }[]>();
  for (const socket of namespace.sockets.values()) {
    const encounterId = joinedBoard(socket), user = viewerOf(socket);
    if (encounterId === null || !user) continue;
    if (!copiesOn.has(encounterId)) {
      copiesOn.set(encounterId, encounterEngineManager.getEngine(encounterId)?.snapshot().entityStates.filter(row => row.templateId === entityId) ?? []);
    }
    if (copiesOn.get(encounterId)!.some(row => isVisibleTo({ isGm: !!user.is_gm, userId: user.id }, row))) socket.emit(EncounterSocketEvents.NUMBERS_CHANGED);
  }
}

/**
 * A sheet changed: the GM and the character's controllers on a board that holds it read its reactions again. Nobody
 * else hears of it. A controller whose grant just ended is no longer among them: `templateUpdated` makes them read
 * again, so that what they read before goes. The party's own removal of a character leaves its controllers among them.
 */
export async function emitReactionsChanged(namespace: Namespace, entityId: number): Promise<void> {
  // A snapshot copies the whole board, so each board is looked at once, however many have joined it.
  const holding = new Map<number, boolean>();
  const holds = (encounterId: number) => {
    const known = holding.get(encounterId) ?? encounterEngineManager.getEngine(encounterId)?.snapshot().entityStates
      .some(member => member.templateId === entityId) ?? false;
    holding.set(encounterId, known);
    return known;
  };
  const joined = [...namespace.sockets.values()].filter(socket => {
    const encounterId = joinedBoard(socket);
    return encounterId !== null && holds(encounterId);
  });
  if (!joined.length) return;
  const [profile] = await getCombatProfiles([entityId]);
  const controllers = profile?.controllerUserIds ?? [];
  for (const socket of joined) {
    const user = viewerOf(socket);
    if (user && (user.is_gm || controllers.includes(user.id))) socket.emit(EncounterSocketEvents.REACTIONS_CHANGED);
  }
}

/** One member's access to a campaign changed, so that member alone reads again on its boards. */
export async function emitMemberReactionsChanged(namespace: Namespace, campaignId: number, userId: number): Promise<void> {
  for (const socket of namespace.sockets.values()) {
    const encounterId = joinedBoard(socket);
    if (encounterId === null || viewerOf(socket)?.id !== userId) continue;
    const encounter = await encounterModel.getEncounterDetailsById(encounterId);
    if (encounter?.campaign_id === campaignId) socket.emit(EncounterSocketEvents.REACTIONS_CHANGED);
  }
}

/** Private sends must not even invalidate an unrelated player's gallery. */
export function emitGalleryChange(namespace: Namespace, change: GalleryChange) {
  const { campaignId, players, liveShareId } = change;
  const room = namespace.adapter.rooms.get(getCampaignRoom(campaignId));
  if (!room) return;
  for (const socketId of room) {
    const socket = namespace.sockets.get(socketId);
    if (!socket) continue;
    const user = viewerOf(socket);
    if (!user || (user.is_gm ? change.playersOnly : players !== "all" && !players.includes(user.id))) continue;
    socket.emit(CampaignSocketEvents.GALLERY_CHANGED, { campaignId } satisfies GalleryChanged);
    if (!user.is_gm && liveShareId) {
      socket.emit(CampaignSocketEvents.IMAGE_SHARED, { campaignId, shareId: liveShareId } satisfies ImageShared);
    }
  }
}

/** Re-read under current access. No private answer or target travels in the signal. */
export function emitProposalsChanged(namespace: Namespace, encounterId: number, requesterId: number) {
  for (const socket of namespace.sockets.values()) {
    const user = viewerOf(socket);
    if ((user?.is_gm || user?.id === requesterId) && joinedBoard(socket) === encounterId) {
      socket.emit(EncounterSocketEvents.PROPOSALS_CHANGED);
    }
  }
}
