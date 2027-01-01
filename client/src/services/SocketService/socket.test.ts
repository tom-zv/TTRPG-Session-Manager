import { afterEach, expect, test, vi } from "vitest";

type Listener = (value: unknown) => void;
type FakeIo = { auth: unknown; options: object; disconnected: boolean; connected: boolean; active: boolean; connect: () => void; disconnect: () => void; listeners: Map<string, Listener>; on: (event: string, listener: Listener) => void };
const created: FakeIo[] = [];
const refused = vi.hoisted(() => vi.fn());
vi.mock("src/api/sessionRefused.js", () => ({ reportSessionRefused: refused }));
vi.mock("socket.io-client", () => ({
  io: (_url: string, options: { auth: unknown }) => {
    const socket: FakeIo = {
      auth: options.auth, options, disconnected: false, disconnect: () => { socket.disconnected = true; },
      connected: false, active: true, connect: vi.fn(() => { socket.active = true; }),
      listeners: new Map(), on: (event, listener) => { socket.listeners.set(event, listener); },
    };
    created.push(socket);
    return socket;
  },
}));

const { disconnectSocket, getSocket } = await import("./socket.js");

afterEach(() => {
  disconnectSocket();
  created.length = 0;
  vi.useRealTimers();
  refused.mockClear();
});

test("a cached socket is reused for its own session and replaced, disconnected, when another account signs in", () => {
  localStorage.setItem("sessionToken", "gm-token");
  const gmSocket = getSocket("/encounter");
  expect(getSocket("/encounter")).toBe(gmSocket);
  expect(created.map((socket) => socket.auth)).toEqual([{ token: "gm-token" }]);

  localStorage.setItem("sessionToken", "player-token");
  const playerSocket = getSocket("/encounter");

  expect(playerSocket).not.toBe(gmSocket);
  expect(created.map((socket) => socket.auth)).toEqual([{ token: "gm-token" }, { token: "player-token" }]);
  expect(created[0].disconnected).toBe(true);
  expect(created[1].disconnected).toBe(false);
});

test("a socket the server closed has its session checked again, but not the AI's, which is closed for other reasons too", () => {
  getSocket("/encounter");
  getSocket("/ai");
  const [encounter, ai] = created;
  ai!.listeners.get("disconnect")!("io server disconnect");
  expect(refused).not.toHaveBeenCalled();
  encounter!.listeners.get("disconnect")!("io server disconnect");
  expect(refused).toHaveBeenCalledOnce();
  expect(ai!.options).toMatchObject({ forceNew: true, reconnectionAttempts: Infinity, randomizationFactor: 0 });
  expect(encounter!.options).toMatchObject({ forceNew: false, reconnectionAttempts: Infinity, randomizationFactor: 0 });
});

test("a refused connection is tried again, but not one whose session has ended", () => {
  vi.useFakeTimers();
  getSocket("/encounter");
  getSocket("/download");
  const [passing, ended] = created;
  for (const socket of created) socket.active = false;
  passing!.listeners.get("connect_error")!(new Error("Auth error"));
  ended!.listeners.get("connect_error")!(new Error("Auth error: invalid token"));
  vi.advanceTimersByTime(3000);
  expect(passing!.connect).toHaveBeenCalledOnce();
  expect(ended!.connect).not.toHaveBeenCalled();
  expect(refused).toHaveBeenCalledOnce();
});

test("a phone that comes back online or into view opens the sockets nothing is retrying", () => {
  getSocket("/encounter");
  getSocket("/download");
  getSocket("/ai");
  const [closed, retrying, ai] = created;
  closed!.active = false;
  ai!.active = false;
  window.dispatchEvent(new Event("online"));
  expect(closed!.connect).toHaveBeenCalledOnce();
  closed!.active = false;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(closed!.connect).toHaveBeenCalledTimes(2);
  expect(retrying!.connect).not.toHaveBeenCalled();
  expect(ai!.connect).not.toHaveBeenCalled();
});

test("a socket whose token was refused is not tried again, and the next sign-in gets one that is", () => {
  vi.useFakeTimers();
  localStorage.setItem("sessionToken", "revoked");
  getSocket("/encounter");
  const [revoked] = created;
  revoked!.active = false;
  // A refusal that could pass was already waiting for its retry.
  revoked!.listeners.get("connect_error")!(new Error("Auth error"));
  revoked!.listeners.get("connect_error")!(new Error("Auth error: invalid token"));
  vi.advanceTimersByTime(3000);
  window.dispatchEvent(new Event("online"));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(revoked!.connect).not.toHaveBeenCalled();

  localStorage.setItem("sessionToken", "new");
  getSocket("/encounter");
  const signedIn = created[1]!;
  expect(signedIn.auth).toEqual({ token: "new" });
  signedIn.active = false;
  window.dispatchEvent(new Event("online"));
  expect(signedIn.connect).toHaveBeenCalledOnce();
});
