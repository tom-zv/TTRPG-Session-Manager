import { EncounterError, EncounterErrorCode } from "shared/sockets/encounters/errors.js";
import { SocketAck } from "shared/sockets/types.js";
import { Socket } from "socket.io";

export type AckCallback = (ack: SocketAck) => void;

/** The acknowledgement argument comes from the client, so it may be missing or not a function. */
export const toAck = (callback: unknown): AckCallback | undefined =>
  typeof callback === "function" ? (callback as AckCallback) : undefined;

export const emitEncounterError = (
  socket: Socket,
  code: EncounterErrorCode,
  message: string,
  requestId?: string
): void => {
  const payload: EncounterError = {
    code,
    message,
    requestId,
    timestamp: Date.now(),
  };

  socket.emit("error", payload);
};
