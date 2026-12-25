import { afterEach, expect, test, vi } from "vitest";

type Listener = (value: unknown) => void;
type FakeIo = { auth: unknown; options: object; disconnected: boolean; disconnect: () => void; listeners: Map<string, Listener>; on: (event: string, listener: Listener) => void };
const created: FakeIo[] = [];
const refused = vi.hoisted(() => vi.fn());
vi.mock("src/api/sessionRefused.js", () => ({ reportSessionRefused: refused }));
vi.mock("socket.io-client", () => ({
  io: (_url: string, options: { auth: unknown }) => {
    const socket: FakeIo = {
      auth: options.auth, options, disconnected: false, disconnect: () => { socket.disconnected = true; },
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

test("a socket the server closed has its session checked again, but not the AI's, which is closed for other reasons too and never gives up", () => {
  getSocket("/encounter");
  getSocket("/ai");
  const [encounter, ai] = created;
  ai!.listeners.get("disconnect")!("io server disconnect");
  expect(refused).not.toHaveBeenCalled();
  encounter!.listeners.get("disconnect")!("io server disconnect");
  expect(refused).toHaveBeenCalledOnce();
  expect(ai!.options).toMatchObject({ forceNew: true, reconnectionAttempts: Infinity });
  expect(encounter!.options).toMatchObject({ forceNew: false, reconnectionAttempts: 5 });
});
