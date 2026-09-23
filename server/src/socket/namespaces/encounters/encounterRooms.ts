import { Socket } from "socket.io";

export type EncounterRoomData = {
  encounterId: number;
};

export const getEncounterRoom = (encounterId: number): string => `encounter:${encounterId}`;

export const getEncounterGmRoom = (encounterId: number): string => `encounter:${encounterId}:gm`;

export const getEncounterPlayersRoom = (encounterId: number): string => `encounter:${encounterId}:players`;

export const getEncounterPlayerRoom = (encounterId: number, userId: number): string =>
  `encounter:${encounterId}:players:${userId}`;

/** Sockets watching a campaign for changes of its current encounter. */
export const getCampaignRoom = (campaignId: number): string => `campaign:${campaignId}`;

export const joinEncounterRooms = (socket: Socket, encounterId: number, isGm: boolean, userId: number): void => {
  socket.join(getEncounterRoom(encounterId));

  if (isGm) {
    socket.join(getEncounterGmRoom(encounterId));
  } else {
    socket.join(getEncounterPlayersRoom(encounterId));
  }

  socket.join(getEncounterPlayerRoom(encounterId, userId));
};

export const leaveEncounterRooms = (socket: Socket, encounterId: number, isGm: boolean, userId: number): void => {
  socket.leave(getEncounterRoom(encounterId));

  if (isGm) {
    socket.leave(getEncounterGmRoom(encounterId));
  } else {
    socket.leave(getEncounterPlayersRoom(encounterId));
  }

  socket.leave(getEncounterPlayerRoom(encounterId, userId));
};
