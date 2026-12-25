import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AiPromptDTO } from "shared/DTO/ai/chats.js";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import type { AiChat, AiChatUpdate } from "shared/domain/ai/chat.js";
import { applyAiUpdate } from "shared/domain/ai/chatUpdates.js";
import { AiSocketEvents } from "shared/sockets/ai/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import type { AiChatArea } from "./area.js";
import { ChatDock } from "./ChatDock.js";

// Without a layout every press is on the divider, which takes it.
vi.mock("react-resizable-panels", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Panel: Box, Separator: Box, useDefaultLayout: () => ({}) };
});
vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const open: AiLockDTO = { step: null, knownDevice: true, unlockedUntil: "2999-01-01T20:00:00.000Z", closedUntil: null };
const locked: AiLockDTO = { ...open, step: "locked", unlockedUntil: null };
const empty = (id: string): AiChat => ({
  id, title: null, providerId: "claude", updatedAt: "2026-12-25T10:00:00.000Z", state: "idle", messages: [], approvals: [], model: null, usage: null,
});
const old: AiChat = {
  ...empty("old"), title: "The guild",
  messages: [{ id: "u1", role: "user", text: "Who leads the guild?" }, { id: "a1", role: "answer", state: "done", parts: [{ type: "text", text: "Mirela leads it." }] }],
};

/** The server's side. */
let lock: AiLockDTO;
let chats: Map<string, AiChat>;
let prompts: AiPromptDTO[];
let number: number;
let refusePrompt: (() => Response) | null;
const calls: string[] = [];
const area: AiChatArea = {
  id: "notes", activeNote: { path: "Towns/Saltmere.md" }, notePaths: ["Towns/Saltmere.md"], assetPaths: [],
  openNote: vi.fn(), settle: vi.fn(async () => null), look: vi.fn(),
};

/** The server tells the chat's watchers something. */
function tell(id: string, update: AiChatUpdate) {
  number += 1;
  chats.set(id, applyAiUpdate(chats.get(id)!, update));
  act(() => fakeSocket("/ai").serverEmit(AiSocketEvents.UPDATE, { chatId: id, run: "one", number, update }));
}

beforeEach(() => {
  resetFakeSockets();
  installLayoutApis();
  installMatchMedia(1920);
  Element.prototype.scrollTo = vi.fn();
  localStorage.clear();
  localStorage.setItem("ttrpg:ai:chatShown", "true");
  lock = open;
  chats = new Map([["old", old]]);
  prompts = [];
  number = 0;
  refusePrompt = null;
  calls.length = 0;
  vi.mocked(area.settle).mockResolvedValue(null);
  fakeSocket("/ai").autoAck(AiSocketEvents.WATCH, request => {
    const chat = chats.get((request as { chatId: string }).chatId);
    return chat ? { success: true, snapshot: { run: "one", number, chat } } : { success: false, error: "Chat not found", isGone: true };
  });
  server.use(
    http.get("/api/ai/lock", () => json(lock)),
    http.post("/api/ai/unlock", () => { lock = open; return json(lock); }),
    http.get("/api/ai/providers", () => json({ providers: [{ id: "claude", name: "Claude", isRunning: false, problem: null }] })),
    http.get("/api/ai/chats", () => json({ chats: [...chats.values()].filter(({ title }) => title !== null) })),
    http.post("/api/ai/chats", () => {
      chats.set("new", empty("new"));
      return json({ run: "one", number, chat: chats.get("new") });
    }),
    http.post("/api/ai/chats/:id/prompts", async ({ request, params }) => {
      const prompt = await request.json() as AiPromptDTO;
      prompts.push(prompt);
      const refused = refusePrompt?.();
      if (refused) return refused;
      const { id, text, activeNote } = prompt;
      tell(String(params.id), { type: "prompt", message: { id, role: "user", text, activeNote }, answerId: "answer", title: text, at: "2026-12-25T10:01:00.000Z" });
      tell(String(params.id), { type: "working" });
      return new Response(null, { status: 204 });
    }),
    http.post("/api/ai/chats/:id/stop", ({ params }) => { calls.push("stop"); tell(String(params.id), { type: "end", outcome: "stopped" }); return new Response(null, { status: 204 }); }),
    http.post("/api/ai/chats/:id/approvals/:approval", async ({ params, request }) => {
      calls.push(`${String(params.approval)} ${(await request.json() as { choiceId: string }).choiceId}`);
      tell(String(params.id), { type: "answered", approvalId: String(params.approval) });
      return new Response(null, { status: 204 });
    }),
  );
});

function show() {
  renderWithProviders(<ChatDock userId={1} area={area} />, { user: testUser() });
  return userEvent.setup();
}
const input = () => screen.findByRole("textbox", { name: "Message Claude" });

describe("the chat beside a page", () => {
  test("asks with the note being read, shows the answer as it comes, and looks at the files after a tool and at the end", async () => {
    const user = show();
    await user.type(await input(), "Who rules the harbour?{Enter}");
    await screen.findByText("Who rules the harbour?", { selector: "p" });
    expect(prompts).toMatchObject([{ text: "Who rules the harbour?", activeNote: { path: "Towns/Saltmere.md" } }]);
    expect(await input()).toHaveValue("");
    expect(await input()).toHaveFocus();
    vi.mocked(area.look).mockClear();
    tell("new", { type: "text", text: "The **Tide" });
    tell("new", { type: "text", text: " Guild** does." });
    expect(await screen.findByText("Tide Guild")).toBeInTheDocument();
    tell("new", { type: "tool", call: { id: "t", kind: "edit", title: "Edit Saltmere.md", state: "running" } });
    expect(area.look).not.toHaveBeenCalled();
    tell("new", { type: "tool", call: { id: "t", state: "done" } });
    tell("new", { type: "end", outcome: "done" });
    expect(area.look).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Answer finished")).toBeInTheDocument();
  });

  test("sends nothing while a change in a note is not saved, and says so", async () => {
    vi.mocked(area.settle).mockResolvedValue("The changes in Saltmere are not saved.");
    const user = show();
    await user.type(await input(), "Hi{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("The changes in Saltmere are not saved.");
    expect(prompts).toEqual([]);
    expect(await input()).toHaveValue("Hi");
  });

  test("a message whose reply was lost keeps its id when it is sent again", async () => {
    refusePrompt = () => apiError(500, "Something broke");
    const user = show();
    await user.type(await input(), "Hi{Enter}");
    await screen.findByText("Something broke");
    refusePrompt = null;
    await user.type(await input(), "{Enter}");
    await screen.findByText("Hi", { selector: "p" });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.id).toBe(prompts[0]!.id);
  });

  test("a chat of before opens from the empty chat, comes back after a reload, and New chat leaves it", async () => {
    const user = show();
    await user.click(await screen.findByRole("button", { name: /The guild/ }));
    expect(await screen.findByText("Mirela leads it.")).toBeInTheDocument();
    expect(Object.values(localStorage)).toContain("old");
    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(await screen.findByText("Recent chats")).toBeInTheDocument();
    expect(await input()).toHaveFocus();
  });

  test("during an answer typing goes on and Enter waits; Stop gives the message back only to an empty input", async () => {
    const user = show();
    await user.type(await input(), "First{Enter}");
    const stop = await screen.findByRole("button", { name: "Stop the answer" });
    await user.type(await input(), "Second{Enter}");
    expect(prompts).toHaveLength(1);
    expect(await input()).toHaveValue("Second");
    await user.clear(await input());
    await user.click(stop);
    await waitFor(async () => expect(await input()).toHaveValue("First"));
    expect(screen.getByText("Stopped")).toBeInTheDocument();
  });

  test("a question lies over the input until it is answered", async () => {
    const user = show();
    await user.type(await input(), "Clean up{Enter}");
    await screen.findByRole("button", { name: "Stop the answer" });
    tell("new", { type: "asks", approval: { id: "q", title: "rm old.md", kind: "run", command: "rm old.md", choices: [{ id: "once", label: "Allow", kind: "once" }, { id: "no", label: "Deny", kind: "no" }] } });
    const card = await screen.findByRole("region", { name: "rm old.md" });
    await user.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(calls).toEqual(["q once"]);
  });

  test("a failed answer says what to run, and asks again on request; an interrupted one goes on", async () => {
    chats.set("old", { ...old, state: "failed", messages: [old.messages[0]!, {
      id: "a1", role: "answer", state: "failed", parts: [],
      notice: { tone: "error", title: "Claude is not signed in", message: "Run this:", command: "claude auth login", canRetry: true },
    }] });
    localStorage.setItem("ttrpg:ai:chat:1:notes", "old");
    const user = show();
    expect(await screen.findByText("claude auth login")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(prompts).toMatchObject([{ text: "Who leads the guild?" }]));
    tell("old", { type: "end", outcome: "interrupted" });
    await user.click(await screen.findByRole("button", { name: "Go on" }));
    await waitFor(() => expect(prompts[1]).toMatchObject({ text: "Go on where you stopped." }));
  });

  test("locking takes the chat away and keeps what was typed; unlocking brings both back", async () => {
    const user = show();
    await user.type(await input(), "Half a tho");
    lock = locked;
    act(() => fakeSocket("/ai").serverEmit(AiSocketEvents.LOCK, locked));
    await user.type(await screen.findByLabelText("AI password"), "a long secret{Enter}");
    expect(await input()).toHaveValue("Half a tho");
    expect(await input()).toHaveFocus();
  });

  test("hidden, a strip shows it again and tells that something waits", async () => {
    const user = show();
    await user.type(await input(), "Clean up{Enter}");
    await screen.findByRole("button", { name: "Stop the answer" });
    await user.click(screen.getByRole("button", { name: "Hide chat" }));
    expect(screen.getByRole("img", { name: "Answering" })).toBeInTheDocument();
    tell("new", { type: "end", outcome: "done" });
    expect(await screen.findByRole("img", { name: "Finished, not seen yet" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show chat" }));
    await user.click(screen.getByRole("button", { name: "Hide chat" }));
    expect(screen.queryByRole("img", { name: /Finished/ })).not.toBeInTheDocument();
  });
});
