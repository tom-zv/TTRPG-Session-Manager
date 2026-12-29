import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AiChangesResultDTO, AiPromptDTO } from "shared/DTO/ai/chats.js";
import type { AiContextRequestDTO, AiExpandResultDTO, AiLibraryDTO } from "shared/DTO/ai/library.js";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import type { AiChat, AiChatUpdate, AiNoteChange } from "shared/domain/ai/chat.js";
import { applyAiUpdate } from "shared/domain/ai/chatUpdates.js";
import { AiSocketEvents } from "shared/sockets/ai/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import "src/test/noteText.js";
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
  id, title: null, providerId: "claude", updatedAt: "2026-12-25T10:00:00.000Z", state: "idle", messages: [], approvals: [], model: null, choice: null, usage: null,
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
/** What the vault offers, and what the server makes of a message that starts with `/`. */
let library: AiLibraryDTO;
let expanded: () => Response;
const area: AiChatArea = {
  id: "notes", activeNote: { path: "Towns/Saltmere.md" }, notePaths: ["Towns/Saltmere.md"], assetPaths: [],
  openNote: vi.fn(), settle: vi.fn(async () => null), look: vi.fn(),
  readNote: vi.fn(async () => null), saveNote: vi.fn(async () => true),
};

const statusOf = ({ id, title, providerId, state }: AiChat) => ({ id, title, providerId, state });

/** The server tells the chat's watchers something. */
function tell(id: string, update: AiChatUpdate) {
  number += 1;
  const before = chats.get(id)!;
  chats.set(id, applyAiUpdate(before, update));
  act(() => {
    fakeSocket("/ai").serverEmit(AiSocketEvents.UPDATE, { chatId: id, run: "one", number, update });
    const after = chats.get(id)!;
    if (after.state !== before.state || after.title !== before.title) fakeSocket("/ai").serverEmit(AiSocketEvents.CHAT_STATE, statusOf(after));
  });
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
  library = { prompts: [], profiles: [], matched: null };
  expanded = () => json({ prompt: null } satisfies AiExpandResultDTO);
  vi.mocked(area.settle).mockResolvedValue(null);
  fakeSocket("/ai").autoAck(AiSocketEvents.WATCH, request => {
    const chat = chats.get((request as { chatId: string }).chatId);
    return chat ? { success: true, snapshot: { run: "one", number, chat } } : { success: false, error: "Chat not found", isGone: true };
  });
  fakeSocket("/ai").autoAck(AiSocketEvents.WATCH_CHATS, () => ({ success: true, chats: [...chats.values()].map(statusOf) }));
  server.use(
    http.get("/api/ai/lock", () => json(lock)),
    http.get("/api/ai/library", () => json(library)),
    http.post("/api/ai/library/expand", () => expanded()),
    http.post("/api/ai/unlock", () => { lock = open; return json(lock); }),
    http.get("/api/ai/providers", () => json({ providers: [{ id: "claude", name: "Claude", isRunning: false, problem: null, models: [], commands: [], takesPictures: true, choice: null }], favorites: [] })),
    http.get("/api/ai/chats", () => json({ chats: [...chats.values()].filter(({ title }) => title !== null) })),
    http.get("/api/ai/chats/:id", ({ params }) => {
      const chat = chats.get(String(params.id));
      return chat ? json({ run: "one", number, chat }) : apiError(404, "Chat not found");
    }),
    http.post("/api/ai/chats", () => {
      const id = chats.has("new") ? `new${chats.size}` : "new";
      chats.set(id, empty(id));
      return json({ run: "one", number, chat: chats.get(id) });
    }),
    http.post("/api/ai/chats/:id/prompts", async ({ request, params }) => {
      const prompt = await request.json() as AiPromptDTO;
      prompts.push(prompt);
      const refused = refusePrompt?.();
      if (refused) return refused;
      const { id, text, activeNote, pinned } = prompt;
      tell(String(params.id), { type: "prompt", message: { id, role: "user", text, activeNote, pinned }, answerId: "answer", title: text, at: "2026-12-25T10:01:00.000Z" });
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

function show(shownArea: AiChatArea = area) {
  renderWithProviders(<ChatDock userId={1} area={shownArea} />, { user: testUser() });
  return userEvent.setup();
}
const input = () => screen.findByRole("combobox", { name: "Message Claude" });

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
    expect(JSON.parse(localStorage.getItem("ttrpg:ai:tabs:1:notes")!)).toMatchObject({ tabs: ["old"], shown: "old" });
    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.getByRole("tab", { name: "New chat" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "The guild" })).toHaveAttribute("aria-selected", "false");
    expect(await input()).toHaveFocus();
  });

  test("after the first message of a new chat, the next new chat can send too", async () => {
    const user = show();
    await user.type(await input(), "First{Enter}");
    await screen.findByRole("button", { name: "Stop the answer" });
    await user.click(screen.getByRole("button", { name: "New chat", description: "New chat" }));
    await user.type(await input(), "Second");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  test("a chat made while the list of all chats was read keeps its tab and words; one that is really gone loses its tab", async () => {
    localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["+new", "old", "gone"], shown: "+new", unseen: [], busy: [] }));
    fakeSocket("/ai").holdAcks(AiSocketEvents.WATCH_CHATS);
    refusePrompt = () => apiError(500, "Something broke");
    const user = show();
    await user.type(await input(), "Hello{Enter}");
    await screen.findByText("Something broke");
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    // Read before the chat was made.
    act(() => fakeSocket("/ai").ack(AiSocketEvents.WATCH_CHATS, { success: true, chats: [statusOf(old)] }));
    await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem("ttrpg:ai:tabs:1:notes")!)).toMatchObject({ tabs: ["new", "old"], shown: "new" });
    });
    expect(await input()).toHaveValue("Hello");
  });

  test("a first message sent from a tab the GM has left stays in the background", async () => {
    localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["+new", "old"], shown: "+new", unseen: [], busy: [] }));
    let settle = (_: null) => {};
    vi.mocked(area.settle).mockReturnValue(new Promise(resolve => { settle = resolve; }));
    const user = show();
    await user.type(await input(), "Hello{Enter}");
    await user.click(screen.getByRole("tab", { name: "The guild" }));
    settle(null);
    await waitFor(() => expect(prompts).toHaveLength(1));
    await screen.findByRole("tab", { name: /^Hello/ });
    expect(screen.getByRole("tab", { name: "The guild" })).toHaveAttribute("aria-selected", "true");
  });

  test("a tab closed while its first message is on the way comes back when that fails", async () => {
    localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["+new", "old"], shown: "+new", unseen: [], busy: [] }));
    let settle = (_: null) => {};
    vi.mocked(area.settle).mockReturnValue(new Promise(resolve => { settle = resolve; }));
    refusePrompt = () => apiError(500, "Something broke");
    const user = show();
    await user.type(await input(), "Hello{Enter}");
    await user.click(screen.getByRole("button", { name: "Close New chat" }));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    settle(null);
    await user.click(await screen.findByRole("tab", { name: "New chat" }));
    expect(await screen.findByText("Something broke")).toBeInTheDocument();
    expect(await input()).toHaveValue("Hello");
  });

  test("typing goes on when the browser's storage is full", async () => {
    const user = show();
    await input();
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    try {
      await user.type(await input(), "Hello");
      expect(await input()).toHaveValue("Hello");
    } finally {
      full.mockRestore();
    }
    await user.type(await input(), "!");
    expect(JSON.parse(localStorage.getItem("ttrpg:ai:drafts:1:notes")!)).toMatchObject({ "+new": { text: "Hello!" } });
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

describe("what goes with a message", () => {
  const notes: AiChatArea = { ...area, notePaths: ["Towns/Saltmere.md", "Towns/Brack.md", "People/Orla.md", "Ships/Orla.md", "People/Old Bracken.md"] };
  const claude = {
    id: "claude", name: "Claude", isRunning: true, problem: null, takesPictures: true, choice: null,
    commands: [{ name: "compact", description: "Shorten the conversation" }, { name: "review", description: "Look over a note", hint: "the note to look over" }],
    models: [
      { id: "large", name: "Large", options: [{ id: "effort", label: "Effort", kind: "effort", defaultId: "high", choices: [{ id: "low", label: "Low" }, { id: "high", label: "High" }] }] },
      { id: "small", name: "Small", options: [] },
    ],
  };
  const offer = () => server.use(http.get("/api/ai/providers", () => json({ providers: [claude], favorites: [] })));
  const sentAlong = () => within(screen.getByRole("group", { name: "Sent with your message" }));

  test("preview follows the draft and only sends available pins and the marked range on Send", async () => {
    const requests: AiContextRequestDTO[] = [];
    server.use(http.post("/api/ai/library/context", async ({ request }) => {
      const body = await request.json() as AiContextRequestDTO;
      requests.push(body);
      return json({ profile: body.profile === null ? null : "Guide.md", paths: body.profile === null ? [] : ["Rules.md"], missing: [], prompt: null });
    }));
    library.profiles = [{ name: "Guide", path: "Guide.md", readOnly: false, problems: [] }];
    library.matched = "Guide.md";
    localStorage.setItem("ttrpg:ai:drafts:1:notes", JSON.stringify({ "+new": { text: "", pinned: ["Gone.md", "Towns/Brack.md"] } }));
    const marked = { path: "Towns/Saltmere.md", lines: { from: 7, to: 9 }, text: "Private passage" };
    const settle = vi.fn(async () => null);
    const user = show({ ...notes, activeNote: marked, settle });
    const select = await screen.findByRole("combobox", { name: "Profile" });
    await user.type(await input(), "Private draft");
    expect(requests).toEqual([]);
    await user.click(screen.getByText("Preview context"));
    const preview = await screen.findByRole("region", { name: "Message context" });
    await within(preview).findByText(/Rules.md/);
    expect(preview).toHaveTextContent("Pinned · Whole note · Towns/Brack.md");
    expect(preview).toHaveTextContent("Open · Lines 7–9 · Towns/Saltmere.md");
    expect(preview).toHaveTextContent("Omitted · Missing pin · Gone.md");
    expect(JSON.stringify(requests)).not.toContain("Private");
    await user.selectOptions(select, "None");
    await within(preview).findByText("Profile · None");
    expect(preview).not.toHaveTextContent("Rules.md");
    await user.click(screen.getByRole("button", { name: "Unpin Brack" }));
    expect(preview).not.toHaveTextContent("Brack.md");
    expect(settle).not.toHaveBeenCalled();
    expect(chats.has("new")).toBe(false);
    expect(prompts).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(prompts).toMatchObject([{ text: "Private draft", activeNote: marked, profile: null }]));
    expect(prompts[0]?.pinned).toBeUndefined();
  });

  test("@ names a note and pins it, two of one name by path, and the marked lines go along", async () => {
    const marked = { path: "Towns/Saltmere.md", lines: { from: 7, to: 9 }, text: "The chain." };
    const user = show({ ...notes, activeNote: marked });
    await user.type(await input(), "Ask @bra");
    const list = screen.getByRole("listbox", { name: "Notes" });
    // Found by name; the one asked for next comes with the arrows.
    expect(within(list).getAllByRole("option").map(option => option.textContent)).toEqual(["BrackTowns/Brack.md", "Old BrackenPeople/Old Bracken.md"]);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await input()).toHaveValue("Ask @[[Old Bracken]] ");
    expect(prompts).toEqual([]);
    await user.type(await input(), "and @orla");
    await user.keyboard("{Tab}");
    expect(await input()).toHaveValue("Ask @[[Old Bracken]] and @[[People/Orla]] ");
    expect(sentAlong().getByRole("button", { name: "Unpin Old Bracken" })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(prompts).toMatchObject([{ activeNote: marked, pinned: ["People/Old Bracken.md", "People/Orla.md"] }]));
    // The pins stay for the next message, the words do not.
    await waitFor(async () => expect(await input()).toHaveValue(""));
    expect(sentAlong().getByRole("button", { name: "Unpin Orla" })).toBeInTheDocument();
  });

  test("/ lists the commands at the start of a message only, and Escape closes the list", async () => {
    offer();
    const user = show(notes);
    await screen.findByRole("button", { name: /^Model: / });
    await user.type(await input(), "see /");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await user.clear(await input());
    await user.type(await input(), "/");
    expect(within(screen.getByRole("listbox", { name: "Commands" })).getAllByRole("option")).toHaveLength(2);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await user.type(await input(), "rev");
    await user.keyboard("{Enter}");
    expect(await input()).toHaveValue("/review ");
    expect(screen.getByText("the note to look over")).toBeInTheDocument();
  });

  test("a pinned note that is gone is shown as missing and not sent", async () => {
    localStorage.setItem("ttrpg:ai:drafts:1:notes", JSON.stringify({ "+new": { text: "", activeNoteOff: true, pinned: ["Gone.md", "Towns/Brack.md"] } }));
    const user = show(notes);
    await user.type(await input(), "Hi{Enter}");
    await waitFor(() => expect(prompts).toMatchObject([{ text: "Hi", pinned: ["Towns/Brack.md"] }]));
    expect(prompts[0]).not.toHaveProperty("activeNote");
    expect(sentAlong().getByRole("button", { name: "Gone (missing)" })).toBeDisabled();
  });

  /** The next message waits until the notes are saved, so its chat is not made yet. */
  function holdSending() {
    let settle = (_: string | null) => {};
    vi.mocked(area.settle).mockReturnValueOnce(new Promise<string | null>(resolve => { settle = resolve; }));
    return (problem: string | null = null) => act(async () => { settle(problem); });
  }
  const clickNewChat = (user: UserEvent) => user.click(screen.getByRole("button", { name: "New chat", description: "New chat" }));

  async function clearAfterNewChat() {
    const user = show(notes);
    await user.type(await input(), "First{Enter}");
    await clickNewChat(user);
    await user.clear(await input());
    return user;
  }

  test("a cleared first message comes back with its reviewed prompt after New chat and a failed send", async () => {
    localStorage.setItem("ttrpg:ai:drafts:1:notes", JSON.stringify({ "+new": { text: "First", prompt: { name: "Draft", path: "d", readOnly: true } } }));
    const goOn = holdSending();
    refusePrompt = () => apiError(500, "Something broke");
    const user = show(notes);
    await user.type(await input(), "{Enter}");
    await clickNewChat(user);
    await user.clear(await input());
    await goOn();
    await waitFor(() => expect(prompts).toHaveLength(1));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(await input()).toHaveValue("");
    expect(await input()).toHaveFocus();
    await user.click(screen.getByRole("tab", { selected: false }));
    await screen.findByText("Something broke");
    expect(await input()).toHaveValue("First");
    expect(screen.getByText("Prompt: Draft · read-only")).toBeInTheDocument();
    refusePrompt = null;
    await user.type(await input(), "{Enter}");
    await screen.findByText("First", { selector: "p" });
    expect(prompts[0]).toMatchObject({ text: "First", prompt: "d", readOnly: true });
    expect(prompts[1]).toEqual(prompts[0]);
    expect(chats.get("new")!.messages.filter(message => message.role === "user")).toHaveLength(1);
    expect(await input()).toHaveValue("");
  });

  test("a removed picture stays with the first message and the next chat gets its own pictures and pins", async ({ onTestFinished }) => {
    const { createObjectURL, revokeObjectURL } = URL;
    onTestFinished(() => {
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
    });
    const live = new Set<string>();
    URL.createObjectURL = () => {
      const url = `blob:${crypto.randomUUID()}`;
      live.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { live.delete(url); };
    const uploads: string[] = [];
    server.use(http.post("/api/ai/chats/:id/pictures", ({ params }) => {
      uploads.push(String(params.id));
      return json({ id: String(params.id), name: "map.png" });
    }));
    const goOn = holdSending();
    refusePrompt = () => apiError(500, "Something broke");
    const user = show(notes);
    const paste = (name: string) => user.paste({ files: [new File(["x"], name, { type: "image/png" })], types: ["Files"], getData: () => "" } as unknown as DataTransfer);
    await user.type(await input(), "First");
    await paste("map.png");
    await user.keyboard("{Enter}");
    await clickNewChat(user);
    await user.click(screen.getByRole("button", { name: "Remove map.png" }));
    await user.clear(await input());
    await user.type(await input(), "Second @brack.md{Enter}");
    await paste("boat.png");
    await goOn();
    await waitFor(() => expect(prompts).toHaveLength(1));
    expect(await input()).toHaveValue("Second @[[Brack]] ");
    expect(screen.getByRole("button", { name: "Remove boat.png" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unpin Brack" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { selected: false }));
    await screen.findByText("Something broke");
    expect(await input()).toHaveValue("First");
    expect(screen.queryByRole("button", { name: "Remove boat.png" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unpin Brack" })).not.toBeInTheDocument();
    const map = screen.getByRole("button", { name: "Show map.png" });
    expect(live.has(map.querySelector("img")!.src)).toBe(true);
    refusePrompt = null;
    await user.type(await input(), "{Enter}");
    await screen.findByText("First", { selector: "p" });
    expect(prompts[1]).toEqual(prompts[0]);
    await user.click(screen.getByRole("tab", { selected: false }));
    await user.type(await input(), "{Enter}");
    await waitFor(() => expect(prompts[2]).toMatchObject({ pictures: ["new2"], pinned: ["Towns/Brack.md"] }));
    expect(uploads).toEqual(["new", "new2"]);
  });

  test("closing the cleared placeholder cancels New chat but keeps the failed message", async () => {
    localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["+new", "old"], shown: "+new", unseen: [], busy: [] }));
    const goOn = holdSending();
    refusePrompt = () => apiError(500, "Something broke");
    const user = await clearAfterNewChat();
    await user.click(screen.getByRole("button", { name: "Close New chat" }));
    await goOn();
    await user.click(await screen.findByRole("tab", { name: "New chat", selected: false }));
    await screen.findByText("Something broke");
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(await input()).toHaveValue("First");
  });

  test.each(["", "Second"])("when creation fails after New chat the first message returns only to an empty input (%s)", async newer => {
    server.use(http.post("/api/ai/chats", () => apiError(500, "Creation failed")));
    const goOn = holdSending();
    const user = await clearAfterNewChat();
    if (newer) await user.type(await input(), newer);
    await goOn();
    await screen.findByText("Creation failed");
    expect(await input()).toHaveValue(newer || "First");
    expect(prompts).toEqual([]);
  });

  test("a prompt to be looked over comes into an input that was cleared after New chat", async () => {
    expanded = () => json({ prompt: { name: "Draft", path: "d", readOnly: true, text: "The whole prompt" } } satisfies AiExpandResultDTO);
    server.use(http.get("/api/ai/providers", () => json({ providers: [claude], favorites: [] })));
    const goOn = holdSending();
    const user = show(notes);
    await screen.findByRole("button", { name: /^Model: / });
    await user.type(await input(), "/draft it{Enter}");
    await clickNewChat(user);
    await user.clear(await input());
    await goOn();
    await waitFor(async () => expect(await input()).toHaveValue("The whole prompt"));
    expect(screen.getByText("Prompt: Draft · read-only")).toBeInTheDocument();
    expect(prompts).toEqual([]);
  });

  test("New chat gives a cleared message back when the note could not be saved", async () => {
    const goOn = holdSending();
    await clearAfterNewChat();
    await goOn("Not saved");
    await screen.findByText("Not saved");
    expect(await input()).toHaveValue("First");
  });

  test.each(["", "Second"])("a late acknowledgement clears only the message that arrived (%s)", async newer => {
    const goOn = holdSending();
    refusePrompt = () => apiError(500, "Something broke");
    const user = await clearAfterNewChat();
    await goOn();
    await user.click(await screen.findByRole("tab", { selected: false }));
    await screen.findByText("Something broke");
    expect(await input()).toHaveValue("First");
    if (newer) await user.type(await input(), newer);
    const { id, text } = prompts[0]!;
    tell("new", { type: "prompt", message: { id, role: "user", text }, answerId: "answer", title: text, at: "2026-12-25T10:01:00.000Z" });
    await screen.findByText("First", { selector: "p" });
    await waitFor(() => expect(screen.queryByText("Something broke")).not.toBeInTheDocument());
    expect(await input()).toHaveValue(newer ? "FirstSecond" : "");
  });

  test("clearing without asking for New chat leaves the input empty after failure", async () => {
    const goOn = holdSending();
    refusePrompt = () => apiError(500, "Something broke");
    const user = show(notes);
    await user.type(await input(), "First{Enter}");
    await user.clear(await input());
    await goOn();
    await screen.findByText("Something broke");
    expect(await input()).toHaveValue("");
  });

  test("New chat right after the first message opens an empty one once that message has its chat", async () => {
    const goOn = holdSending();
    const user = show(notes);
    await user.type(await input(), "Who leads the guild?{Enter}");
    await clickNewChat(user);
    expect(prompts).toEqual([]);
    await goOn();
    await waitFor(() => { expect(prompts.map(({ text }) => text)).toEqual(["Who leads the guild?"]); });
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: "New chat", selected: true })).toBeInTheDocument();
    expect(await input()).toHaveValue("");
    await user.type(await input(), "And the watch?{Enter}");
    await waitFor(() => { expect(prompts.map(({ text }) => text)).toEqual(["Who leads the guild?", "And the watch?"]); });
    // It was asked for once, so the second message stays where it is.
    expect(await screen.findByRole("tab", { name: /^And the watch\?/, selected: true })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });

  test("a second new chat that is sent while the first message is still on its way opens no third one", async () => {
    const goOn = holdSending();
    let arrive = () => {};
    const user = show(notes);
    server.use(http.post("/api/ai/chats/:id/prompts", () => new Promise<Response>(resolve => { arrive = () => resolve(new Response(null, { status: 204 })); }), { once: true }));
    await user.type(await input(), "First{Enter}");
    await clickNewChat(user);
    await goOn();
    await waitFor(() => { expect(screen.getAllByRole("tab")).toHaveLength(2); });
    await user.type(await input(), "Second{Enter}");
    expect(await screen.findByRole("tab", { name: /^Second/, selected: true })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    await act(async () => { arrive(); });
  });

  test("a new chat that was asked for is not opened over the tab the GM went to meanwhile", async () => {
    localStorage.setItem("ttrpg:ai:chat:1:notes", "old");
    const user = show(notes);
    await screen.findByText("Mirela leads it.");
    await clickNewChat(user);
    const goOn = holdSending();
    await user.type(await input(), "First{Enter}");
    await clickNewChat(user);
    await user.click(screen.getByRole("tab", { name: "The guild" }));
    await goOn();
    await waitFor(() => { expect(prompts).toHaveLength(1); });
    expect(screen.getByRole("tab", { name: "The guild" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "New chat" })).not.toBeInTheDocument();
  });

  test("what is typed and pasted before the new chat opens is there when it does, and is not sent", async () => {
    const goOn = holdSending();
    const user = show(notes);
    await user.type(await input(), "First{Enter}");
    await clickNewChat(user);
    await user.type(await input(), " and more");
    await user.paste({ files: [new File(["x"], "map.png", { type: "image/png" })], types: ["Files"], getData: () => "" } as unknown as DataTransfer);
    await goOn();
    await waitFor(() => { expect(prompts).toMatchObject([{ text: "First" }]); });
    expect(prompts[0]!.pictures).toBeUndefined();
    expect(await input()).toHaveValue(" and more");
    expect(screen.getByRole("button", { name: "Remove map.png" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /^First/ }));
    expect(await input()).toHaveValue("");
  });

  test("what was typed and pinned is kept by chat, over a change of tab, a reload and a failed send", async () => {
    localStorage.setItem("ttrpg:ai:chat:1:notes", "old");
    const user = show(notes);
    await screen.findByText("Mirela leads it.");
    await user.type(await input(), "Half for the guild @brack.md");
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(await input()).toHaveValue("");
    await user.type(await input(), "Another");
    await user.click(screen.getByRole("tab", { name: "The guild" }));
    expect(await input()).toHaveValue("Half for the guild @[[Brack]] ");
    cleanup();
    resetFakeSockets();
    fakeSocket("/ai").autoAck(AiSocketEvents.WATCH, () => ({ success: true, snapshot: { run: "one", number, chat: old } }));
    fakeSocket("/ai").autoAck(AiSocketEvents.WATCH_CHATS, () => ({ success: true, chats: [statusOf(old)] }));
    refusePrompt = () => apiError(500, "Something broke");
    const again = show(notes);
    await screen.findByText("Mirela leads it.");
    expect(await input()).toHaveValue("Half for the guild @[[Brack]] ");
    await again.type(await input(), "{Enter}");
    await screen.findByText("Something broke");
    expect(await input()).toHaveValue("Half for the guild @[[Brack]] ");
    expect(sentAlong().getByRole("button", { name: "Unpin Brack" })).toBeInTheDocument();
  });

  test("a pasted picture is kept over a failed send and added to the chat once", async () => {
    URL.createObjectURL = vi.fn(() => "blob:picture");
    URL.revokeObjectURL = vi.fn();
    const uploads: string[] = [];
    server.use(http.post("/api/ai/chats/:id/pictures", ({ params, request }) => {
      uploads.push(`${String(params.id)} ${request.headers.get("content-type")}`);
      return json({ id: "stored", name: "map.png" });
    }));
    refusePrompt = () => apiError(500, "Something broke");
    const user = show(notes);
    await user.click(await input());
    await user.paste({ files: [new File(["x"], "map.png", { type: "image/png" })], types: ["Files"], getData: () => "" } as unknown as DataTransfer);
    expect(screen.getByRole("button", { name: "Remove map.png" })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await screen.findByText("Something broke");
    expect(screen.getByRole("button", { name: "Remove map.png" })).toBeInTheDocument();
    refusePrompt = null;
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove map.png" })).not.toBeInTheDocument());
    expect(uploads).toEqual(["new image/png"]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toEqual(prompts[0]);
    expect(prompts[0]).toMatchObject({ text: "", pictures: ["stored"] });
  });

  test("an agent that takes no pictures says so instead of adding one", async () => {
    server.use(http.get("/api/ai/providers", () => json({ providers: [{ ...claude, takesPictures: false }], favorites: [] })));
    const user = show(notes);
    await screen.findByRole("button", { name: /^Model: / });
    await user.click(await input());
    await user.paste({ files: [new File(["x"], "map.png", { type: "image/png" })], types: ["Files"], getData: () => "" } as unknown as DataTransfer);
    expect(await screen.findByRole("alert")).toHaveTextContent("Claude takes no pictures.");
    expect(screen.queryByRole("button", { name: "Remove map.png" })).not.toBeInTheDocument();
  });

  test("an effort without a strength shows its name once", async () => {
    const effort = { id: "effort", label: "Effort", kind: "effort", defaultId: "low", choices: ["Default", "Low", "High", "Max"].map(label => ({ id: label.toLowerCase(), label })) };
    server.use(http.get("/api/ai/providers", () => json({ providers: [{ ...claude, models: [{ id: "large", name: "Large", options: [effort] }], choice: { modelId: "large", options: {} } }], favorites: [] })));
    const user = show(notes);
    await user.click(await screen.findByRole("button", { name: /^Model: Claude · Large/ }));
    const efforts = await screen.findByRole("radiogroup", { name: "Effort" });
    expect(within(efforts).getAllByRole("radio").map(({ textContent }) => textContent)).toEqual(["Default", "Lowdefault", "High", "Max"]);
  });

  test("the model and its effort are chosen with keys", async () => {
    const chosen: { providerId: string; modelId: string; options: Record<string, string> }[] = [];
    server.use(http.get("/api/ai/providers", () => json({ providers: [{ ...claude, choice: chosen.at(-1) ?? null }], favorites: [] })));
    server.use(http.put("/api/ai/choice", async ({ request }) => {
      chosen.push(await request.json() as (typeof chosen)[number]);
      return new Response(null, { status: 204 });
    }));
    const user = show(notes);
    await user.click(await screen.findByRole("button", { name: /^Model: / }));
    const search = await screen.findByRole("combobox", { name: "Search models" });
    expect(search).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(chosen).toEqual([{ providerId: "claude", modelId: "large", options: { effort: "high" } }]));
    await waitFor(() => expect(screen.getByRole("radio", { name: /High/ })).toHaveFocus());
    await user.keyboard("{ArrowUp} ");
    await waitFor(() => expect(chosen.at(-1)).toMatchObject({ modelId: "large", options: { effort: "low" } }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Model" })).not.toBeInTheDocument();
  });
});

describe("the notes an answer changed", () => {
  const change = (id: number, name: string, more: Partial<AiNoteChange> = {}): AiNoteChange =>
    ({ id, path: `Towns/${name}.md`, kind: "changed", state: "open", added: 1, removed: 1, ...more });
  const disk = { path: "Towns/Saltmere.md", content: "# Saltmere\nMine\n", hash: "now", modifiedAt: "2026-12-25T10:00:00.000Z" };
  /** What the server answers for a change; undone unless said otherwise. */
  let results: Map<number, AiChangesResultDTO["changes"][number]>;
  let asked: string[];

  /** Opens a chat whose answer changed these notes. */
  async function showChanged(...changes: AiNoteChange[]) {
    results = new Map();
    asked = [];
    chats.set("old", { ...old, messages: [old.messages[0]!, { id: "a1", role: "answer", state: "done", parts: [{ type: "text", text: "Done." }], changes }] });
    localStorage.setItem("ttrpg:ai:chat:1:notes", "old");
    server.use(
      http.get("/api/ai/chats/:id/changes/:change", () => json({ before: "# Saltmere\nA quiet harbour\n", after: "# Saltmere\nA loud harbour\n" })),
      http.post("/api/ai/chats/:id/changes/:what", async ({ params, request }) => {
        const { changes: ids } = await request.json() as { changes: number[] };
        asked.push(`${String(params.what)} ${ids.join(" ")}`);
        const answers = ids.map(id => results.get(id) ?? { id, state: params.what === "keep" ? "kept" as const : "undone" as const });
        const answer = chats.get("old")!.messages[1]!;
        if (answer.role === "answer") {
          tell("old", { type: "changes", answerId: "a1", changes: answer.changes!.map(note => ({ ...note, state: answers.find(({ id }) => id === note.id)?.state ?? note.state })) });
        }
        return json({ changes: answers });
      }),
    );
    const user = show();
    return { user, list: await screen.findByRole("region", { name: "Notes changed by this answer" }) };
  }

  test("a change is read as a diff, and one Undo asks nothing and saves what is typed first", async () => {
    const { user, list } = await showChanged(change(1, "Saltmere"));
    await user.click(within(list).getByRole("button", { name: /1 note changed/ }));
    await user.click(within(list).getByRole("button", { name: /^Saltmere/ }));
    expect(await within(list).findByText("quiet", { exact: false, selector: "mark" })).toBeInTheDocument();
    vi.mocked(area.settle).mockClear();
    await user.click(within(list).getByRole("button", { name: "Undo Saltmere" }));
    expect(await within(list).findByText("Undone")).toBeInTheDocument();
    expect(area.settle).toHaveBeenCalledOnce();
    expect(asked).toEqual(["undo 1"]);
    expect(screen.queryByRole("button", { name: /Review/ })).not.toBeInTheDocument();
  });

  test("more than one note is asked about first, and why one could not go back is shown", async () => {
    const { user, list } = await showChanged(change(1, "Saltmere"), change(2, "Brack"), change(3, "Orla", { state: "kept" }));
    await user.click(within(list).getByRole("button", { name: "Undo all" }));
    const question = await screen.findByRole("dialog", { name: "Undo 2 notes?" });
    expect(asked).toEqual([]);
    results.set(2, { id: 2, state: "open", problem: "The vault is being moved" });
    await user.click(within(question).getByRole("button", { name: "Undo all" }));
    expect(await screen.findByText("The vault is being moved")).toBeInTheDocument();
    expect(asked).toEqual(["undo 1 2"]);
  });

  test("a note edited since is compared at once, and what the GM saves there settles it", async () => {
    vi.mocked(area.readNote).mockResolvedValue(disk);
    const { user, list } = await showChanged(change(1, "Saltmere"));
    results.set(1, { id: 1, state: "edited" });
    await user.click(within(list).getByRole("button", { name: "Undo" }));
    const compare = await screen.findByRole("dialog", { name: "Undo in Saltmere" });
    await within(compare).findByText("1 change");
    // The one at the change; the other needs a caret.
    await user.click(within(compare).getAllByRole("button", { name: "Take the text from before" }).at(-1)!);
    await user.click(within(compare).getByRole("button", { name: "Save the note" }));
    await waitFor(() => expect(area.saveNote).toHaveBeenCalledWith("Towns/Saltmere.md", "# Saltmere\nA quiet harbour\n", "now"));
    await waitFor(() => expect(compare).not.toBeInTheDocument());
    await waitFor(() => expect(asked).toEqual(["undo 1", "undo 1"]));
  });

  test("an Undo that is answered after the GM left its chat opens no comparison, also when they come back", async () => {
    vi.mocked(area.readNote).mockResolvedValue(disk);
    const { user, list } = await showChanged(change(1, "Saltmere"));
    let answer = () => {};
    const held = new Promise<void>(resolve => { answer = resolve; });
    const isAnswered = vi.fn();
    server.use(http.post("/api/ai/chats/:id/changes/undo", async () => {
      await held;
      setTimeout(isAnswered, 50);
      return json({ changes: [{ id: 1, state: "edited" }] });
    }));
    await user.click(within(list).getByRole("button", { name: "Undo" }));
    await user.click(screen.getByRole("button", { name: "New chat" }));
    await screen.findByRole("tab", { name: "New chat", selected: true });
    answer();
    await waitFor(() => expect(isAnswered).toHaveBeenCalled());
    await user.click(screen.getByRole("tab", { name: "The guild" }));
    await screen.findByRole("region", { name: "Notes changed by this answer" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("a note that changed again while it was compared is not written, and the comparison stays", async () => {
    vi.mocked(area.readNote).mockResolvedValue(disk);
    vi.mocked(area.saveNote).mockResolvedValue(false);
    const { user, list } = await showChanged(change(1, "Saltmere", { state: "edited" }));
    await user.click(within(list).getByRole("button", { name: /1 note changed/ }));
    await user.click(within(list).getByRole("button", { name: "Compare Saltmere" }));
    const compare = await screen.findByRole("dialog", { name: "Undo in Saltmere" });
    await within(compare).findByText("1 change");
    // The one at the change; the other needs a caret.
    await user.click(within(compare).getAllByRole("button", { name: "Take the text from before" }).at(-1)!);
    await user.click(within(compare).getByRole("button", { name: "Save the note" }));
    expect(await within(compare).findByText(/The note changed again/)).toBeInTheDocument();
    expect(asked).toEqual([]);
  });

  test("Review keeps a note off the strip, and says when the server did not answer", async () => {
    const { user } = await showChanged(change(1, "Saltmere"), change(2, "Brack"));
    await user.click(await screen.findByRole("button", { name: "2 notes changed in this chat · Review" }));
    const review = await screen.findByRole("dialog", { name: "Notes changed in this chat" });
    await user.click(within(review).getByRole("button", { name: "Keep Brack" }));
    expect(await within(review).findByText("Kept")).toBeInTheDocument();
    server.use(http.post("/api/ai/chats/:id/changes/undo", () => Response.error()));
    await user.click(within(review).getByRole("button", { name: "Undo Saltmere" }));
    expect(await within(review).findByRole("alert")).toHaveTextContent("The server did not answer. Try again.");
    await user.click(within(review).getByRole("button", { name: "Close" }));
    expect(await screen.findByRole("button", { name: "1 note changed in this chat · Review" })).toBeInTheDocument();
  });

  test("an interrupted answer says that its list may be incomplete", async () => {
    chats.set("old", { ...old, messages: [old.messages[0]!, { id: "a1", role: "answer", state: "interrupted", parts: [], isMissingChanges: true }] });
    localStorage.setItem("ttrpg:ai:chat:1:notes", "old");
    show();
    expect(await screen.findByText(/may be missing from this list/)).toBeInTheDocument();
  });
});

describe("the prompts and profiles of the vault", () => {
  const profile = (name: string, path: string, rest: Partial<AiLibraryDTO["profiles"][number]> = {}) =>
    ({ name, path, readOnly: false, problems: [], ...rest });
  const models = [{ id: "large", name: "Large", options: [] }, { id: "small", name: "Small", options: [] }];
  const offer = () => server.use(http.get("/api/ai/providers", () => json({
    providers: [{ id: "claude", name: "Claude", isRunning: false, problem: null, models, commands: [{ name: "review", description: "Look over a note" }], takesPictures: true, choice: null }],
    favorites: [],
  })));

  test("shows nothing of them where the vault has none", async () => {
    show();
    await input();
    expect(screen.queryByRole("combobox", { name: "Profile" })).not.toBeInTheDocument();
  });

  test("a new chat shows the profile of the note, its model and that it is read-only, and another or none can be taken", async () => {
    offer();
    library = {
      prompts: [], matched: "P/World/Table.md",
      profiles: [profile("Table", "Agent Client/Profiles/Other/Table.md"), profile("Table", "P/World/Table.md", { model: "small", readOnly: true, problems: ["Its text was cut."] })],
    };
    library.profiles[1]!.path = "Agent Client/Profiles/World/Table.md";
    library.matched = library.profiles[1]!.path;
    const user = show();
    const select = await screen.findByRole("combobox", { name: "Profile" });
    await waitFor(() => expect(select).toHaveValue("Agent Client/Profiles/World/Table.md"));
    // Two notes of one name are told apart.
    expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual(["None", "Table (Other)", "Table (World)"]);
    expect(screen.getByText("Read-only")).toBeInTheDocument();
    expect(screen.getByText("Its text was cut.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Model: Claude · Small/ })).toBeInTheDocument();
    await user.selectOptions(select, "None");
    expect(screen.queryByText("Read-only")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Model:/ })).not.toHaveAccessibleName(/Small/);
    await user.type(await input(), "Hi{Enter}");
    await waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toMatchObject({ profile: null, beside: "Towns/Saltmere.md" });
  });

  test("the list has the prompts beside the agent's commands, and the agent's own command wins over one of its name", async () => {
    offer();
    library.prompts = [
      { name: "Canon check", command: "canon-check", path: "a", description: "Check it" },
      { name: "Review", command: "review", path: "b", description: "Mine" },
    ];
    const user = show();
    await user.type(await input(), "/");
    const list = await screen.findByRole("listbox", { name: "Commands" });
    await waitFor(() => expect(within(list).getAllByRole("option").map(option => option.textContent))
      .toEqual(["/canon-checkPromptCheck it", "/reviewLook over a note"]));
  });

  test("a prompt that needs a note and gets none is not sent: the words stay, and the reason is said", async () => {
    library.prompts = [{ name: "Recap", command: "recap", path: "r", description: "" }];
    expanded = () => apiError(400, "This prompt is about a note. Open one, and send it along.");
    const user = show();
    await user.type(await input(), "/recap the duke{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("This prompt is about a note.");
    expect(await input()).toHaveValue("/recap the duke");
    expect(prompts).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("a prompt to be looked over comes into the input, and is sent with its name and read-only", async () => {
    library.prompts = [{ name: "Draft", command: "draft", path: "d", description: "", autoSend: false, readOnly: true }];
    expanded = () => json({ prompt: { name: "Draft", path: "d", readOnly: true, text: "The full text." } } satisfies AiExpandResultDTO);
    const user = show();
    await user.type(await input(), "/draft {Enter}");
    await waitFor(async () => expect(await input()).toHaveValue("The full text."));
    expect(screen.getByText("Prompt: Draft · read-only")).toBeInTheDocument();
    expect(prompts).toEqual([]);
    await user.type(await input(), "{Enter}");
    await waitFor(() => expect(prompts).toMatchObject([{ text: "The full text.", prompt: "d", readOnly: true }]));
  });
});

describe("two agents", () => {
  const agent = (id: string, name: string, models: { id: string; name: string; options: never[] }[], rest: object = {}) => ({
    id, name, aliases: [`${id}-cli`], isRunning: false, problem: null, models, commands: [], takesPictures: true, choice: null, ...rest,
  });
  const claude = agent("claude", "Claude", [{ id: "large", name: "Large", options: [] }]);
  const antigravity = agent("antigravity", "Antigravity", [{ id: "neon", name: "Neon", options: [] }]);
  let chosen: { path: string; body: { providerId: string; modelId: string } }[];
  let last: string;
  let made: unknown[];
  /** The server's side of a choice. */
  const serve = (providers = [claude, antigravity]) => {
    chosen = [];
    last = "claude";
    made = [];
    server.use(
      http.get("/api/ai/providers", () => json({
        providers: providers.map(entry => {
          const pick = chosen.findLast(({ body }) => body.providerId === entry.id)?.body;
          return { ...entry, choice: pick ? { modelId: pick.modelId, options: {} } : null };
        }),
        favorites: [], newChatProviderId: last,
      })),
      http.post("/api/ai/chats", async ({ request }) => {
        made.push(await request.json());
        chats.set("new", empty("new"));
        return json({ run: "one", number, chat: chats.get("new") });
      }),
      http.put("/api/ai/choice", async ({ request }) => {
        const body = await request.json() as { providerId: string; modelId: string };
        chosen.push({ path: "new", body });
        last = body.providerId;
        return new Response(null, { status: 204 });
      }),
      http.post("/api/ai/chats/:id/choice", async ({ request, params }) => {
        const body = await request.json() as { providerId: string; modelId: string };
        const { providerId, modelId } = body;
        chosen.push({ path: String(params.id), body });
        const id = String(params.id);
        const choice = { modelId, options: {} };
        if (providerId !== chats.get(id)!.providerId) tell(id, { type: "next", next: { providerId, choice } });
        else {
          tell(id, { type: "next", next: null });
          tell(id, { type: "choice", choice });
        }
        return new Response(null, { status: 204 });
      }),
    );
  };
  const trigger = () => screen.findByRole("button", { name: /^Model: / });
  async function pick(user: ReturnType<typeof show>, provider: string, model: string) {
    await user.click(await trigger());
    await user.click(await screen.findByRole("button", { name: provider }));
    await user.click(await screen.findByRole("option", { name: model }));
    await user.keyboard("{Escape}");
  }
  const openOld = () => localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["old"], shown: "old", unseen: [] }));

  test("another agent's model waits for the next message, the button and the picker say so, and it is taken back", async () => {
    serve();
    openOld();
    const user = show();
    await screen.findByText("Who leads the guild?");
    await pick(user, "Antigravity", "Neon");
    await waitFor(async () => expect(await trigger()).toHaveAccessibleName("Model: Antigravity · Neon"));
    expect(await trigger()).toHaveAttribute("data-switch", "true");
    expect(await trigger()).toHaveAttribute("title", "Antigravity · Neon. Starts with your next message");
    expect(chosen).toMatchObject([{ path: "old", body: { providerId: "antigravity", modelId: "neon" } }]);
    expect(await screen.findByRole("combobox", { name: "Message Antigravity" })).toBeInTheDocument();
    await user.click(await trigger());
    expect(await screen.findByText("Your next message goes to Antigravity. It gets this chat so far as text.")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await pick(user, "Claude", "Large");
    await waitFor(async () => expect(await trigger()).toHaveAccessibleName("Model: Claude · Large"));
    expect(await trigger()).not.toHaveAttribute("data-switch");
    await user.click(await trigger());
    expect(screen.queryByText(/Your next message goes to/)).not.toBeInTheDocument();
  });

  test("the line where the agent changed says that the conversation went along", async () => {
    serve();
    openOld();
    chats.set("old", { ...old, providerId: "antigravity", messages: [...old.messages, { id: "s", role: "switch", label: "Large → Neon (Antigravity)", carried: true }] });
    show();
    expect(await screen.findByRole("separator", { name: "Large → Neon (Antigravity)" })).toHaveTextContent("Large → Neon (Antigravity)Context carried");
  });

  test("an agent without its program is dimmed, says why and what to run, and its models are not listed", async () => {
    serve([claude, { ...antigravity, problem: { tone: "error", title: "Antigravity was not found", message: "The server cannot find agy.", command: "curl agy" } } as never]);
    const user = show();
    await user.click(await trigger());
    const rail = await screen.findByRole("button", { name: "Antigravity: Antigravity was not found" });
    expect(rail).toHaveAttribute("data-off", "true");
    await user.click(rail);
    expect(screen.getByText("The server cannot find agy. On the PC, run:")).toBeInTheDocument();
    expect(screen.getByText("curl agy")).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Neon" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("combobox", { name: "Search models" }), "n");
    expect(screen.queryByRole("option", { name: "Neon" })).not.toBeInTheDocument();
  });

  test("a new chat starts with the agent used last, and a pick for it is made with it", async () => {
    serve();
    last = "antigravity";
    const user = show();
    expect(await screen.findByRole("combobox", { name: "Message Antigravity" })).toBeInTheDocument();
    await pick(user, "Claude", "Large");
    await waitFor(async () => expect(await trigger()).toHaveAccessibleName("Model: Claude · Large"));
    expect(chosen).toMatchObject([{ path: "new", body: { providerId: "claude" } }]);
    await user.type(await input(), "Hi{Enter}");
    await waitFor(() => expect(prompts).toHaveLength(1));
    expect(made).toEqual([{ area: "notes", providerId: "claude" }]);
  });

  test("a profile that names an agent shows it for a new chat, until a model is picked by hand; an unknown one is said", async () => {
    serve();
    library = {
      prompts: [], matched: "P/Table.md",
      profiles: [{ name: "Table", path: "P/Table.md", agent: "Antigravity-CLI", model: "neon", readOnly: false, problems: [] }],
    };
    const user = show();
    await waitFor(async () => expect(await trigger()).toHaveAccessibleName("Model: Antigravity · Neon"));
    expect(screen.getByRole("combobox", { name: "Message Antigravity" })).toBeInTheDocument();
    await pick(user, "Claude", "Large");
    await waitFor(async () => expect(await trigger()).toHaveAccessibleName("Model: Claude · Large"));
    await user.type(await input(), "Hi{Enter}");
    await waitFor(() => expect(prompts).toMatchObject([{ modelByHand: true }]));

    cleanup();
    localStorage.clear();
    localStorage.setItem("ttrpg:ai:chatShown", "true");
    chats = new Map();
    library.profiles[0]!.agent = "codex";
    show();
    expect(await screen.findByText("The agent “codex” is not known: Claude answers.")).toBeInTheDocument();
    expect(await trigger()).not.toHaveAccessibleName(/Neon/);
  });

  test("the agent a profile names has its commands in the list, and judges a prompt of a command's name", async () => {
    const command = (name: string) => ({ commands: [{ name, description: "Its own" }] });
    serve([{ ...claude, ...command("review") }, { ...antigravity, ...command("plan") }] as never);
    library = {
      prompts: ["plan", "review"].map(name => ({ name, command: name, path: name, description: "Mine" })), matched: "P/Table.md",
      profiles: [{ name: "Table", path: "P/Table.md", agent: "antigravity", readOnly: false, problems: [] }],
    };
    let judge: unknown;
    server.use(http.post("/api/ai/library/expand", async ({ request }) => {
      judge = await request.json();
      return json({ prompt: { name: "review", path: "review", readOnly: false, text: "The full text." } } satisfies AiExpandResultDTO);
    }));
    const user = show();
    await waitFor(async () => expect(await trigger()).toHaveAccessibleName(/Antigravity/));
    await user.type(await screen.findByRole("combobox", { name: "Message Antigravity" }), "/");
    const list = await screen.findByRole("listbox", { name: "Commands" });
    await waitFor(() => expect(within(list).getAllByRole("option").map(option => option.textContent)).toEqual(["/reviewPromptMine", "/planIts own"]));
    await user.type(await screen.findByRole("combobox", { name: "Message Antigravity" }), "review {Enter}");
    await waitFor(async () => expect(await screen.findByRole("combobox", { name: "Message Antigravity" })).toHaveValue("The full text."));
    expect(judge).toMatchObject({ providerId: "antigravity", text: "/review " });
  });

  test("a pick for a new chat that is not accepted goes back, also where the list cannot be read again", async () => {
    serve();
    library = {
      prompts: [], matched: "P/Table.md",
      profiles: [{ name: "Table", path: "P/Table.md", agent: "claude", readOnly: false, problems: [] }],
    };
    const user = show();
    await waitFor(async () => expect(await trigger()).toHaveAccessibleName(/^Model: Claude/));
    await user.click(await trigger());
    server.use(http.put("/api/ai/choice", () => Response.error()), http.get("/api/ai/providers", () => Response.error()));
    await user.click(await screen.findByRole("button", { name: "Antigravity" }));
    await user.click(await screen.findByRole("option", { name: "Neon" }));
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Not chosen")).toBeInTheDocument();
    expect(await trigger()).toHaveAccessibleName(/^Model: Claude/);
    await user.type(await input(), "Hi{Enter}");
    await waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).not.toHaveProperty("modelByHand");
    expect(made).toEqual([{ area: "notes", providerId: "claude" }]);
  });
});

describe("reconnecting the AI socket", () => {
  const other: AiChat = {
    ...empty("other"), title: "The harbour", state: "working",
    messages: [{ id: "u2", role: "user", text: "What lies in the harbour?" }, { id: "a2", role: "answer", state: "running", parts: [{ type: "text", text: "Old harbour text." }] }],
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  test.each([
    ["the server disconnects", () => fakeSocket("/ai").serverDisconnect("io server disconnect")],
    ["a connection attempt is refused", () => fakeSocket("/ai").serverRefuse()],
  ])("switching tabs before the retry reconnects the visible chat and refreshes tab statuses after %s", async (_why, drop) => {
    chats.set("other", other);
    localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["old", "other"], shown: "old", unseen: [], busy: [] }));
    renderWithProviders(<ChatDock userId={1} area={area} />, { user: testUser() });
    await screen.findByText("Mirela leads it.");

    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    act(drop);
    await advance(1000);
    await user.click(screen.getByRole("tab", { name: /^The harbour/ }));
    expect(fakeSocket("/ai").connected).toBe(false);

    // While disconnected the other chat changed state and the newly shown chat moved ahead.
    chats.set("old", { ...old, state: "asking" });
    chats.set("other", {
      ...other,
      messages: [other.messages[0]!, { id: "a2", role: "answer", state: "running", parts: [{ type: "text", text: "Fresh snapshot" }] }],
    });

    await advance(2000);
    await advance(0);
    expect(screen.getByText("Fresh snapshot")).toBeInTheDocument();

    tell("other", { type: "text", text: " and" });
    tell("other", { type: "text", text: " live words." });
    await advance(40);
    expect(screen.getByText("Fresh snapshot and live words.")).toBeInTheDocument();

    const guildTab = screen.getByRole("tab", { name: /The guild/ });
    expect(within(guildTab).getByRole("img", { name: "Waiting for your answer" })).toBeInTheDocument();
  });

  test("switching tabs several times and to an empty chat during an outage leaves one retry and steady listener counts", async () => {
    chats.set("other", other);
    localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["old", "other"], shown: "old", unseen: [], busy: [] }));
    renderWithProviders(<ChatDock userId={1} area={area} />, { user: testUser() });
    await screen.findByText("Mirela leads it.");

    const socket = fakeSocket("/ai");
    const events = ["connect", "disconnect", "connect_error", AiSocketEvents.UPDATE, AiSocketEvents.CHAT_STATE, AiSocketEvents.CHAT_GONE, AiSocketEvents.LOCK];
    const counts = () => events.map(event => socket.listenerCount(event));
    const baseline = counts();

    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const connect = vi.spyOn(socket, "connect");

    act(() => socket.serverDisconnect("io server disconnect"));
    await advance(500);
    await user.click(screen.getByRole("tab", { name: /^The harbour/ }));
    await advance(500);
    await user.click(screen.getByRole("tab", { name: /^The guild/ }));
    await advance(500);
    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.getByRole("tab", { name: "New chat" })).toHaveAttribute("aria-selected", "true");
    expect(counts()).toEqual(baseline);

    chats.set("old", { ...old, state: "asking" });
    await advance(1500);
    await advance(0);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(socket.connected).toBe(true);
    expect(within(screen.getByRole("tab", { name: /The guild/ })).getByRole("img", { name: "Waiting for your answer" })).toBeInTheDocument();

    await advance(10_000);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(counts()).toEqual(baseline);
  });

  test.each([
    "lock closes",
    "AI switches off",
    "dock unmounts",
  ] as const)("when %s before the retry, no connect runs and no listeners remain; a refusal rereads the lock", async mode => {
    let lockReads = 0;
    server.use(http.get("/api/ai/lock", () => {
      lockReads += 1;
      return json(lock);
    }));
    localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["old"], shown: "old", unseen: [], busy: [] }));
    const { unmount } = renderWithProviders(<ChatDock userId={1} area={area} />, { user: testUser() });
    await screen.findByText("Mirela leads it.");

    const socket = fakeSocket("/ai");
    const connect = vi.spyOn(socket, "connect");
    const readsBefore = lockReads;

    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    if (mode === "lock closes") lock = locked;
    act(() => socket.serverDisconnect("io server disconnect"));

    await waitFor(() => expect(lockReads).toBe(readsBefore + 1));

    if (mode === "AI switches off") {
      const off: AiLockDTO = { ...locked, step: "off" };
      lock = off;
      act(() => socket.serverEmit(AiSocketEvents.LOCK, off));
    } else if (mode === "dock unmounts") {
      unmount();
    }
    await waitFor(() => expect(screen.queryByRole("tablist")).not.toBeInTheDocument());

    await advance(10_000);
    expect(connect).not.toHaveBeenCalled();
    for (const event of ["connect", "disconnect", "connect_error", AiSocketEvents.UPDATE, AiSocketEvents.CHAT_STATE, AiSocketEvents.CHAT_GONE, AiSocketEvents.LOCK]) {
      expect(socket.listenerCount(event)).toBe(0);
    }
  });

  test("an update or WATCH answer for the old chat arriving after a tab switch neither shows nor alters the new one", async () => {
    chats.set("other", other);
    localStorage.setItem("ttrpg:ai:tabs:1:notes", JSON.stringify({ tabs: ["old", "other"], shown: "old", unseen: [], busy: [] }));
    const user = show();
    await screen.findByText("Mirela leads it.");

    const socket = fakeSocket("/ai");
    socket.holdAcks(AiSocketEvents.WATCH);
    // Force a fresh WATCH on "old" via a version gap, leaving it unanswered across the tab switch.
    act(() => socket.serverEmit(AiSocketEvents.UPDATE, { chatId: "old", run: "one", number: 99, update: { type: "text", text: "gap" } }));

    await user.click(screen.getByRole("tab", { name: /^The harbour/ }));

    // Deliver the stale WATCH answer and a late UPDATE for "old" while "other" is shown.
    const staleOld: AiChat = {
      ...old,
      messages: [old.messages[0]!, { id: "a1", role: "answer", state: "done", parts: [{ type: "text", text: "Stale guild snapshot." }] }],
    };
    act(() => {
      socket.ack(AiSocketEvents.WATCH, { success: true, snapshot: { run: "one", number: 1, chat: staleOld } });
      socket.serverEmit(AiSocketEvents.UPDATE, { chatId: "old", run: "one", number: 2, update: { type: "text", text: "Late guild words." } });
    });
    expect(screen.queryByText("Stale guild snapshot.")).not.toBeInTheDocument();
    expect(screen.queryByText("Late guild words.")).not.toBeInTheDocument();

    // Now deliver "other"'s WATCH answer and verify the new chat displays cleanly.
    const freshOther: AiChat = {
      ...other,
      messages: [other.messages[0]!, { id: "a2", role: "answer", state: "running", parts: [{ type: "text", text: "Current harbour text." }] }],
    };
    act(() => socket.ack(AiSocketEvents.WATCH, { success: true, snapshot: { run: "one", number: 1, chat: freshOther } }));
    expect(await screen.findByText("Current harbour text.")).toBeInTheDocument();
    act(() => socket.serverEmit(AiSocketEvents.UPDATE, { chatId: "old", run: "one", number: 3, update: { type: "text", text: "Another late guild word." } }));
    expect(screen.getByText("Current harbour text.")).toBeInTheDocument();
    expect(screen.queryByText("Stale guild snapshot.")).not.toBeInTheDocument();
    expect(screen.queryByText("Late guild words.")).not.toBeInTheDocument();
    expect(screen.queryByText("Another late guild word.")).not.toBeInTheDocument();
  });
});
