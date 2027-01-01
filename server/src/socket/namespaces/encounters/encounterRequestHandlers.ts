import { EncounterRequest } from "shared/sockets/encounters/types.js";
import { EncounterErrorCode } from "shared/sockets/encounters/errors.js";
import { Namespace, Socket } from "socket.io";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import encounterConnectionManager from "src/services/encounters/encounterConnectionManager.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { validateRequest, validateUser } from "./encounterRequestValidator.js";
import { EncounterHandlerError } from "./encounterHandlerError.js";
import encounterRateLimiter from "./encounterRateLimiter.js";
import { emitCurrentEncounterChanged, emitEncounterOperation } from "./encounterBroadcasts.js";
import { emitEncounterError, toAck } from "./encounterReplies.js";
import { EncounterAuthorizationError } from "src/services/encounters/EncounterAuthorizationError.js";
import { EncounterNotFoundError } from "src/services/encounters/encounterSystems.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { preparePlayerCommit } from "./encounterAccess.js";
import { isServerEnding, SERVER_ENDING } from "src/serverEnding.js";

const assertSocketJoinedEncounter = (socket: Socket, encounterId: number): void => {
  const trackedEncounterId = encounterConnectionManager.getEncounterIdBySocketId(socket.id);

  if (trackedEncounterId !== encounterId) {
    throw new EncounterHandlerError(
      EncounterErrorCode.NOT_AUTHORIZED,
      "Join the encounter before sending requests"
    );
  }
};

export const registerEncounterRequestHandlers = (namespace: Namespace, socket: Socket): void => {
  socket.on(EncounterSocketEvents.REQUEST, async (payload: unknown, ackCallback?: unknown) => {
    console.log("REQUEST", payload);

    // The payload is untrusted until validated; the error path must not assume its shape.
    const callback = toAck(ackCallback);
    const requestId = typeof (payload as { requestId?: unknown } | null)?.requestId === "string"
      ? (payload as { requestId: string }).requestId
      : undefined;

    try {
      if (isServerEnding()) throw new EncounterHandlerError(EncounterErrorCode.REQUEST_FAILED, SERVER_ENDING);

      const requestValidation = validateRequest(payload);
      if (!requestValidation.valid) {
        throw new EncounterHandlerError(requestValidation.code, requestValidation.error);
      }
      const request = payload as EncounterRequest;

      const userValidation = validateUser(socket);
      if (!userValidation.valid) {
        throw new EncounterHandlerError(userValidation.code, userValidation.error);
      }

      assertSocketJoinedEncounter(socket, request.encounterId);

      const userId = socket.data.user.id;
      if (encounterRateLimiter.isRateLimited(String(userId))) {
        throw new EncounterHandlerError(
          EncounterErrorCode.RATE_LIMITED,
          "Too many requests, slow down"
        );
      }

      const { operation, playerOperation, currentEncounterChangedIn, publishChanges, recovered, privateNotes } = await encounterRequestQueue.enqueue(request.encounterId, async () => {
        const encounterEngine = await encounterEngineManager.getOrLoadEngine(request.encounterId);
        const checkBeforeCommit = await preparePlayerCommit(socket.data.user, request.encounterId);
        encounterEngine.assertClientRequest?.(request);
        const commit = await encounterEngine.commit(request, socket.data.user, checkBeforeCommit);
        return { ...commit, playerOperation: encounterEngine.playerOperation(commit.operation) };
      });

      if (!recovered) emitEncounterOperation(namespace, operation, playerOperation);
      // After the commit and after the operation, so a watcher that re-reads finds the new board.
      if (currentEncounterChangedIn !== null) emitCurrentEncounterChanged(namespace, currentEncounterChangedIn);
      publishChanges?.();
      callback?.({ success: true, ...(recovered && { recovered: true }), ...(privateNotes && { privateNotes }) });
    } catch (error) {
      if (error instanceof EncounterHandlerError) {
        emitEncounterError(socket, error.code, error.message, requestId);
        callback?.({ success: false, error: error.message });
        return;
      }

      if (error instanceof EncounterNotFoundError) {
        emitEncounterError(socket, EncounterErrorCode.ENCOUNTER_NOT_FOUND, error.message, requestId);
        callback?.({ success: false, error: error.message });
        return;
      }

      if (error instanceof EncounterAuthorizationError) {
        emitEncounterError(socket, EncounterErrorCode.NOT_AUTHORIZED, error.message, requestId);
        callback?.({ success: false, error: error.message });
        return;
      }

      const errorMessage = error instanceof Error ? error.message : "Failed to process request";
      emitEncounterError(
        socket,
        EncounterErrorCode.REQUEST_FAILED,
        errorMessage,
        requestId
      );
      callback?.({ success: false, error: errorMessage });
    }
  });
};
