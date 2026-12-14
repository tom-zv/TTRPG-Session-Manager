import type { Socket } from "socket.io-client";
import { expect, vi } from "vitest";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterJoinAck, EncounterOperation, EncounterRequest } from "shared/sockets/encounters/types.js";
import { LiveOperationQueue } from "../../../client/src/pages/EncounterManager/services/LiveOperationQueue.js";
import { encounterRequest } from "../fixtures/encounters.js";
import { emitWithAck, waitForEvent } from "./socket.js";

export async function joinEncounter(socket: Socket, encounterId: number) {
  const ack = await emitWithAck(socket, "encounter:join", { encounterId }) as EncounterJoinAck;
  if (!ack.success) throw new Error(ack.error);
  return ack.encounterState;
}

/** One board. Only a join snapshot or an operation delivered by the queue can change its cache. */
export async function scriptedEncounterClient(socket: Socket, encounterId: number, name: string) {
  let state: DnD5eEncounterState;
  let ready = false;
  let error: unknown;
  let dropVersion: number | undefined;
  const applied: number[] = [];
  const joins: number[] = [];

  async function join() {
    state = await joinEncounter(socket, encounterId);
    joins.push(state.version);
    queue.takeThrough(state.version);
    ready = true;
    queue.flush();
  }

  function createQueue() {
    return new LiveOperationQueue<DnD5eEncounterEvent>({
      getVersion: () => state?.version,
      isReady: () => ready,
      apply(operation) {
        applied.push(operation.version);
        const draft = structuredClone(state);
        for (const event of operation.appliedEvents) DnD5eEventProcessor.applyEvent(draft, event);
        draft.version = operation.version;
        state = draft;
      },
      resync: join,
      onError: cause => { error = cause; },
    });
  }

  let queue = createQueue();
  socket.on("encounter:operation", (operation: EncounterOperation) => {
    if (operation.encounterId !== encounterId || operation.version === dropVersion) return;
    try {
      queue.receive(operation);
    } catch (cause) {
      error = cause;
    }
  });
  socket.on("disconnect", () => {
    ready = false;
    queue.dispose();
  });
  await join();

  return {
    name, socket, applied, joins,
    get state() { return state; },
    drop(version: number) { dropVersion = version; },
    async reconnect() {
      queue = createQueue();
      const connected = waitForEvent(socket, "connect");
      socket.connect();
      await connected;
      await join();
    },
    async send(events: DnD5eEncounterEvent | DnD5eEncounterEvent[], options: Partial<Pick<EncounterRequest, "baseVersion" | "requestId">> = {}) {
      const request = encounterRequest(Array.isArray(events) ? events : [events], {
        encounterId, baseVersion: state.version, ...options,
      });
      const ack = await emitWithAck(socket, "encounter:request", request);
      expect(ack, `${name} sent ${JSON.stringify(request)}`).toEqual({ success: true });
    },
    async waitForVersion(version: number) {
      await vi.waitFor(() => {
        if (error) throw error;
        expect(state.version, `${name} after joins at ${joins.join(", ")}`).toBe(version);
      }, { timeout: 3000 });
    },
  };
}
