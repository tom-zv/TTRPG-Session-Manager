import { afterEach, expect, test, vi } from "vitest";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { subscribePcSheetUpdates } from "./pcSheetUpdates.js";

vi.mock("src/services/SocketService/socket.js", async () =>
  (await import("src/test/fakes/socket.js")).socketModule);

afterEach(resetFakeSockets);

const scope = { campaignId: 3, entityId: 7 };
const callbacks = () => ({
  refresh: vi.fn(async () => {}),
  onReadyChange: vi.fn(),
  onUnavailable: vi.fn(),
  onError: vi.fn(),
});

test("authorized acknowledgement and refresh gate controls on connect and reconnect", async () => {
  const events = callbacks();
  const socket = fakeSocket("/encounter");
  let finishRead!: () => void;
  events.refresh.mockReturnValueOnce(new Promise<void>(resolve => { finishRead = resolve; }));
  const dispose = subscribePcSheetUpdates(scope, events);
  const watch = socket.emitsOf(PcSheetSocketEvents.WATCH)[0]?.[0];
  expect(watch).toMatchObject({ ...scope, watchId: expect.any(String) });
  expect(events.onReadyChange.mock.calls).toEqual([[false]]);
  socket.ack(PcSheetSocketEvents.WATCH, { success: true });
  expect(events.refresh).toHaveBeenCalledWith("watch");
  expect(events.onReadyChange).not.toHaveBeenCalledWith(true);
  socket.serverEmit(PcSheetSocketEvents.CHANGED, { reason: "live-vitals" });
  socket.serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" });
  finishRead();
  await vi.waitFor(() => expect(events.onReadyChange).toHaveBeenLastCalledWith(true));
  expect(events.refresh.mock.calls).toEqual([["watch"], ["sheet"]]);

  socket.serverDisconnect();
  expect(events.onReadyChange).toHaveBeenLastCalledWith(false);
  events.refresh.mockRejectedValueOnce(new Error("read failed"));
  socket.serverConnect();
  expect(socket.emitsOf(PcSheetSocketEvents.WATCH)).toEqual([[watch], [watch]]);
  socket.ack(PcSheetSocketEvents.WATCH, { success: true });
  await vi.waitFor(() => expect(events.onError).toHaveBeenCalledWith(new Error("read failed")));
  expect(events.onReadyChange).toHaveBeenLastCalledWith(false);
  socket.serverEmit(PcSheetSocketEvents.CHANGED, { reason: "live-vitals" });
  await vi.waitFor(() => expect(events.onReadyChange).toHaveBeenLastCalledWith(true));
  dispose();
});

test("an old scope's pending acknowledgement and listeners cannot refresh after cleanup", () => {
  const previous = callbacks();
  const current = callbacks();
  const socket = fakeSocket("/encounter");
  const closePrevious = subscribePcSheetUpdates(scope, previous);
  const previousPayload = socket.emitsOf(PcSheetSocketEvents.WATCH)[0]?.[0] as { watchId: string };
  const previousId = previousPayload.watchId;
  closePrevious();
  const closeCurrent = subscribePcSheetUpdates({ campaignId: 4, entityId: 9 }, current);
  expect(socket.emitsOf(PcSheetSocketEvents.UNWATCH)).toEqual([[previousId]]);
  expect(socket.listenerCount(PcSheetSocketEvents.CHANGED)).toBe(1);

  socket.ack(PcSheetSocketEvents.WATCH, { success: true });
  socket.ack(PcSheetSocketEvents.WATCH, { success: false, error: "Character not found", unavailable: true });
  socket.serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" });
  expect(previous.refresh).not.toHaveBeenCalled();
  expect(current.refresh).not.toHaveBeenCalled();
  expect(current.onUnavailable).toHaveBeenCalledTimes(1);
  closeCurrent();
  expect(socket.listenerCount(PcSheetSocketEvents.CHANGED)).toBe(0);
  expect(socket.connected).toBe(true);
});

test("reconnect refreshes even while the previous connection's read is unresolved", async () => {
  const events = callbacks();
  const socket = fakeSocket("/encounter");
  let failOldRead!: (error: Error) => void;
  events.refresh.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { failOldRead = reject; }));
  const dispose = subscribePcSheetUpdates(scope, events);
  socket.ack(PcSheetSocketEvents.WATCH, { success: true });
  socket.serverDisconnect();
  socket.serverConnect();
  socket.ack(PcSheetSocketEvents.WATCH, { success: true });
  await vi.waitFor(() => expect(events.onReadyChange).toHaveBeenLastCalledWith(true));
  expect(events.refresh.mock.calls).toEqual([["watch"], ["watch"]]);
  failOldRead(new Error("superseded read"));
  await Promise.resolve();
  expect(events.onError).not.toHaveBeenCalled();
  dispose();
});
