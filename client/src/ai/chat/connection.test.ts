import type { Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FakeSocket } from "src/test/fakes/socket.js";
import { keepConnected } from "./connection.js";

let socket: FakeSocket;
let onRefused: ReturnType<typeof vi.fn<() => void>>;
let connection: ReturnType<typeof keepConnected>;

beforeEach(() => {
  vi.useFakeTimers();
  socket = new FakeSocket("/ai");
  onRefused = vi.fn();
  connection = keepConnected(socket as unknown as Socket, onRefused);
});

afterEach(() => {
  connection.end();
  vi.useRealTimers();
});

describe("AI socket reconnection", () => {
  test("retries after server disconnect and inactive connect_error, and reschedules a refused retry", async () => {
    const connect = vi.spyOn(socket, "connect").mockImplementationOnce(() => {
      socket.active = true;
      socket.serverRefuse();
      return socket;
    });

    socket.serverDisconnect("io server disconnect");
    expect(onRefused).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2999);
    expect(connect).not.toHaveBeenCalled();

    // First retry is refused: asks the lock again and arms another 3 s timer.
    await vi.advanceTimersByTimeAsync(1);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(onRefused).toHaveBeenCalledTimes(2);
    expect(socket.connected).toBe(false);

    // Second retry succeeds and stops retrying.
    await vi.advanceTimersByTimeAsync(3000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(socket.connected).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  test("ignores transport loss, active connect_error and io client disconnect", async () => {
    const connect = vi.spyOn(socket, "connect");

    socket.serverDisconnect("transport close");
    expect(socket.active).toBe(true);
    socket.serverEmit("connect_error", new Error("network"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onRefused).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();

    socket.serverConnect();
    socket.disconnect();
    expect(socket.active).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onRefused).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  test("keeps one timer across repeated refusals, cancels on connect, and removes only its own listeners on end", async () => {
    const connect = vi.spyOn(socket, "connect");
    const other = vi.fn();
    socket.on("connect", other);
    socket.on("disconnect", other);
    socket.on("connect_error", other);

    socket.serverDisconnect("io server disconnect");
    await vi.advanceTimersByTimeAsync(2000);
    socket.serverRefuse();
    expect(onRefused).toHaveBeenCalledTimes(2);

    // First timer was replaced, not left running alongside the second.
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(connect).toHaveBeenCalledTimes(1);

    // Connecting before the timer cancels the pending retry.
    socket.serverRefuse();
    await vi.advanceTimersByTimeAsync(1000);
    socket.serverConnect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(connect).toHaveBeenCalledTimes(1);

    // Ending clears a pending retry and removes only keepConnected's listeners.
    socket.serverRefuse();
    connection.end();
    await vi.advanceTimersByTimeAsync(5000);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(socket.listenerCount("connect")).toBe(1);
    expect(socket.listenerCount("disconnect")).toBe(1);
    expect(socket.listenerCount("connect_error")).toBe(1);
  });
});
