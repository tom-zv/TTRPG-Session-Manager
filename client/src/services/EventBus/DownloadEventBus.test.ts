import { afterEach, expect, test, vi } from "vitest";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { downloadEventBus } from "./DownloadEventBus.js";

vi.mock("src/services/SocketService/socket.js", async () =>
  (await import("src/test/fakes/socket.js")).socketModule);

afterEach(() => {
  downloadEventBus.stop();
  resetFakeSockets();
  vi.useRealTimers();
});

test("the slow retry leaves a socket that is already trying alone", () => {
  vi.useFakeTimers();
  downloadEventBus.onReconnect(() => {});
  const socket = fakeSocket("/download");
  const connect = vi.spyOn(socket, "connect");
  socket.serverDisconnect();
  vi.advanceTimersByTime(10_000);
  expect(connect).not.toHaveBeenCalled();

  socket.serverRefuse();
  vi.advanceTimersByTime(10_000);
  expect(connect).toHaveBeenCalledOnce();
});
