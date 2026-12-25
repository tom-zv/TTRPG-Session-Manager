import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AiChangesResultDTO, AiChangeTextsDTO } from "shared/DTO/ai/chats.js";
import type { AiChat, AiNoteChange } from "shared/domain/ai/chat.js";
import { agentTimings } from "src/ai/providers.js";
import { corePool } from "src/db.js";
import { changeStructure } from "src/api/notes/vaultQueue.js";
import {
  closeAiSockets, isOver, lastAnswer, newChat, openAiBrowser, readChat, send, setUpAiDesk, waitForChat, watch, type AiBrowser, type AiDesk,
} from "../../support/aiChat.js";
import { createAiGm } from "../../support/aiLock.js";
import { createPlayer, factoryPassword } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { startSocketServer } from "../../support/socket.js";

const SALTMERE = "Towns/Saltmere.md";
let desk: AiDesk;
let browser: AiBrowser;
const timings = { ...agentTimings };

const at = (note: string) => path.join(desk.vault, ...note.split("/"));
const put = async (note: string, text: string | Buffer) => {
  await fs.mkdir(path.dirname(at(note)), { recursive: true });
  await fs.writeFile(at(note), text);
};
const read = (note: string) => fs.readFile(at(note), "utf8");
const isThere = (note: string) => fs.access(at(note)).then(() => true, () => false);

/** Asks, waits for the end, and answers what the chat lists. */
async function ask(chat: string, orders: string): Promise<AiNoteChange[]> {
  await send(browser, chat, orders).expect(204);
  return changesOf(await waitForChat(browser, chat, isOver));
}
const changesOf = (chat: AiChat): AiNoteChange[] => lastAnswer(chat).changes ?? [];
const listed = (changes: readonly AiNoteChange[]) => changes.map(({ path: note, kind, state }) => `${kind} ${note} ${state}`).sort();
const texts = async (chat: string, { id }: AiNoteChange, by = browser): Promise<AiChangeTextsDTO> => (await by.get(`/api/ai/chats/${chat}/changes/${id}`).expect(200)).body;
const remove = (chat: string, by = browser) => asToken(createHttpAgent().delete(`/api/ai/chats/${chat}`), by.gm.token).set(by.headers);
const decide = async (what: "undo" | "keep", chat: string, changes: readonly AiNoteChange[], by = browser): Promise<AiChangesResultDTO["changes"]> =>
  ((await by.post(`/api/ai/chats/${chat}/changes/${what}`, { changes: changes.map(({ id }) => id) }).expect(200)).body as AiChangesResultDTO).changes;

/** The GM saves a note as the page does. */
async function save(note: string, change: (text: string) => string): Promise<void> {
  const url = `/api/notes/note?path=${encodeURIComponent(note)}`;
  const { body } = await browser.get(url).expect(200);
  const agent = createHttpAgent();
  await asToken(agent.put(url), browser.gm.token).set({ "Content-Type": "text/markdown", "If-Match": body.hash }).send(change(body.content)).expect(200);
}

async function useBackups(): Promise<void> {
  const folder = path.join(desk.vault, "..", "backups");
  await fs.mkdir(folder);
  vi.stubEnv("NOTES_BACKUP_DIR", folder);
}

beforeEach(async () => {
  desk = await setUpAiDesk();
  browser = await openAiBrowser();
});
afterEach(async () => {
  closeAiSockets();
  await desk.clear();
  Object.assign(agentTimings, timings);
});

describe("what an answer changed", () => {
  test("is listed once with its old text, whoever wrote it: the edit tool, a command that names no note, a new and a deleted note", async () => {
    await put("Towns/Brinehaven.md", "# Brinehaven\n");
    await put("Towns/Old mill.md", "# Old mill\n");
    const chat = await newChat(browser);
    const changes = await ask(chat, [
      `edit: ${SALTMERE} | One.`, "say: and", `edit: ${SALTMERE} | Two.`, "shell: Towns/Brinehaven.md | By a script.", "edit: Crew/Vex.md | # Vex", "remove: Towns/Old mill.md",
    ].join("\n"));
    expect(listed(changes)).toEqual(["changed Towns/Brinehaven.md open", `changed ${SALTMERE} open`, "deleted Towns/Old mill.md open", "new Crew/Vex.md open"]);
    const of = (note: string) => changes.find(change => change.path === note)!;
    expect(of(SALTMERE)).toMatchObject({ added: 2, removed: 0 });
    expect(await texts(chat, of(SALTMERE))).toEqual({ before: "# Saltmere\n", after: "# Saltmere\nOne.\nTwo.\n" });
    expect(await texts(chat, of("Towns/Brinehaven.md"))).toEqual({ before: "# Brinehaven\n", after: "# Brinehaven\nBy a script.\n" });
    expect(await texts(chat, of("Towns/Old mill.md"))).toEqual({ before: "# Old mill\n", after: null });
    expect(await texts(chat, of("Crew/Vex.md"))).toEqual({ before: null, after: "# Vex\n" });

    expect(await ask(chat, "say: nothing this time")).toEqual([]);
    const [rows] = await corePool.query("SELECT id FROM core.agent_changes");
    expect(rows).toHaveLength(4);
  });

  test("leaves out what the GM saved meanwhile, also in the note the agent had changed", async () => {
    await put("Towns/Brinehaven.md", "# Brinehaven\n");
    const chat = await newChat(browser);
    await send(browser, chat, `shell: ${SALTMERE} | By the agent.\nsay: written\nwait: 700\nsay: over`).expect(204);
    await vi.waitFor(async () => expect(await read(SALTMERE)).toContain("By the agent."), 5000);
    await save("Towns/Brinehaven.md", text => `${text}By the GM.\n`);
    await save(SALTMERE, text => `${text}By the GM.\n`);
    const changes = changesOf(await waitForChat(browser, chat, isOver));
    expect(listed(changes)).toEqual([`changed ${SALTMERE} open`]);
    expect(await texts(chat, changes[0]!)).toEqual({ before: "# Saltmere\n", after: "# Saltmere\nBy the agent.\n" });
    // The GM's line is in the note, so taking the change back would lose it.
    expect(await decide("undo", chat, changes)).toEqual([{ id: changes[0]!.id, state: "edited" }]);
    expect(await read(SALTMERE)).toBe("# Saltmere\nBy the agent.\nBy the GM.\n");
  });

  test("is not known without its text: a note that became too large", async () => {
    const chat = await newChat(browser);
    await send(browser, chat, "say: working\nwait: 400\nsay: over").expect(204);
    await waitForChat(browser, chat, now => lastAnswer(now).parts.length > 0);
    await put(SALTMERE, "x".repeat(1_100_000));
    const changes = changesOf(await waitForChat(browser, chat, isOver));
    expect(listed(changes)).toEqual([`changed ${SALTMERE} lost`]);
    expect(await decide("undo", chat, changes)).toEqual([{ id: changes[0]!.id, state: "lost" }]);
    expect((await fs.stat(at(SALTMERE))).size).toBe(1_100_000);
  });

  test("of two chats is listed in one of them, each note where it was named", async () => {
    await put("Towns/Brinehaven.md", "# Brinehaven\n");
    const [one, two] = [await newChat(browser), await newChat(browser)];
    await send(browser, one, `edit: ${SALTMERE} | One.\nwait: 900\nshell: Late.md | One.`).expect(204);
    await vi.waitFor(async () => expect(await read(SALTMERE)).toContain("One."), 5000);
    await send(browser, two, "edit: Towns/Brinehaven.md | Two.\nshell: Early.md | Two.").expect(204);
    expect(listed(changesOf(await waitForChat(browser, two, isOver)))).toEqual(["changed Towns/Brinehaven.md open", "new Early.md open"]);
    expect(listed(changesOf(await waitForChat(browser, one, isOver)))).toEqual([`changed ${SALTMERE} open`, "new Late.md open"]);
  });

  test("goes on to be listed when an agent writes after it ignored its stop", async () => {
    agentTimings.stopMs = 150;
    const [deaf, other] = [await newChat(browser), await newChat(browser)];
    await send(browser, other, "wait: 1600\nsay: done").expect(204);
    await send(browser, deaf, "say: x\nlate: 700").expect(204);
    await waitForChat(browser, deaf, now => lastAnswer(now).parts.length > 0);
    await browser.post(`/api/ai/chats/${deaf}/stop`, { answerId: lastAnswer(await readChat(browser, deaf)).id }).expect(204);
    expect(changesOf(await waitForChat(browser, deaf, isOver))).toEqual([]);
    await put("Late.md", "after the stop\n");
    const late = await waitForChat(browser, deaf, now => changesOf(now).length > 0);
    expect(listed(changesOf(late))).toEqual(["new Late.md open"]);
    expect(changesOf(await waitForChat(browser, other, isOver))).toEqual([]);
  });

  test("a stopped chat cannot be deleted while its agent ignores the stop, keeps its late change for Undo, and deletes afterwards", async () => {
    agentTimings.stopMs = 150;
    const { url } = await startSocketServer();
    const [deaf, other] = [await newChat(browser), await newChat(browser)];
    const shown = await watch(url, browser, deaf);
    await send(browser, other, "ask: hold\nsay: done").expect(204);
    const { approvals: [approval] } = await waitForChat(browser, other, ({ approvals }) => approvals.length > 0);
    await send(browser, deaf, `edit: ${SALTMERE} | First.\nignore`).expect(204);
    await vi.waitFor(async () => {
      expect(await read(SALTMERE)).toContain("First.");
      expect(shown.chat.messages).toHaveLength(2);
    }, 5000);

    await browser.post(`/api/ai/chats/${deaf}/stop`, { answerId: lastAnswer(shown.chat).id }).expect(204);
    await vi.waitFor(() => expect(lastAnswer(shown.chat).state).toBe("stopped"), 5000);

    const refused = await remove(deaf).expect(409);
    expect(refused.body.message).toBe("The stopped agent can still change notes. Stop its other answers or wait for them, then delete this chat.");
    expect(await readChat(browser, deaf)).toMatchObject({ id: deaf });
    const [chatsBefore] = await corePool.query("SELECT id FROM core.agent_chats");
    expect(chatsBefore).toHaveLength(2);

    // Late write after Stopped, before the agent quietens down.
    await put(SALTMERE, "# Saltmere\nFirst.\nAfter the stop.\n");
    await browser.post(`/api/ai/chats/${other}/approvals/${approval!.id}`, { choiceId: "once" }).expect(204);
    const otherDone = await waitForChat(browser, other, isOver);
    expect(lastAnswer(otherDone)).toMatchObject({ state: "done" });
    expect(changesOf(otherDone)).toEqual([]);

    await vi.waitFor(() => expect(changesOf(shown.chat)).toMatchObject([{ path: SALTMERE, kind: "changed", state: "open", added: 2 }]), 5000);
    expect(changesOf(shown.chat)).toHaveLength(1);
    expect(await texts(deaf, changesOf(shown.chat)[0]!)).toEqual({ before: "# Saltmere\n", after: "# Saltmere\nFirst.\nAfter the stop.\n" });

    expect(await decide("undo", deaf, changesOf(shown.chat))).toEqual([{ id: changesOf(shown.chat)[0]!.id, state: "undone" }]);
    expect(await read(SALTMERE)).toBe("# Saltmere\n");

    await remove(deaf).expect(204);
    await browser.get(`/api/ai/chats/${deaf}`).expect(404);
    const [remainingChats] = await corePool.query("SELECT id FROM core.agent_chats");
    const [remainingMessages] = await corePool.query("SELECT chat_id FROM core.agent_messages");
    const [remainingChanges] = await corePool.query("SELECT id FROM core.agent_changes");
    expect(remainingChats).toEqual([{ id: other }]);
    expect((remainingMessages as { chat_id: string }[]).every(({ chat_id }) => chat_id === other)).toBe(true);
    expect(remainingChanges).toEqual([]);
  });

  test("a failed last comparison after an ignored stop marks missing changes, frees the notes, and lets the chat be deleted", async () => {
    await useBackups();
    vi.stubEnv("NOTES_MOVE_WITH", "app");
    agentTimings.stopMs = 150;
    await put("Locked/Secret.md", "# Secret\n");
    const { body: tree } = await browser.get("/api/notes/operations").expect(200);
    const blockers = async (): Promise<string> => JSON.stringify((await browser.post("/api/notes/operations/preview", {
      vaultId: tree.vaultId, kind: "move", source: SALTMERE, destination: "Towns/Brinehaven.md",
    }).expect(200)).body.blockers);

    const { url } = await startSocketServer();
    const [deaf, other] = [await newChat(browser), await newChat(browser)];
    const shown = await watch(url, browser, deaf);
    await send(browser, other, "ask: hold\nsay: done").expect(204);
    const { approvals: [approval] } = await waitForChat(browser, other, ({ approvals }) => approvals.length > 0);
    await send(browser, deaf, "say: x\nignore").expect(204);
    await vi.waitFor(() => expect(lastAnswer(shown.chat).parts.length).toBeGreaterThan(0), 5000);

    await browser.post(`/api/ai/chats/${deaf}/stop`, { answerId: lastAnswer(shown.chat).id }).expect(204);
    await vi.waitFor(() => expect(lastAnswer(shown.chat).state).toBe("stopped"), 5000);

    await fs.chmod(at("Locked"), 0o000);
    try {
      await browser.post(`/api/ai/chats/${other}/approvals/${approval!.id}`, { choiceId: "once" }).expect(204);
      await waitForChat(browser, other, isOver);
      await vi.waitFor(() => expect(lastAnswer(shown.chat).isMissingChanges).toBe(true), 5000);
    } finally {
      await fs.chmod(at("Locked"), 0o755);
    }

    await vi.waitFor(async () => expect(await blockers()).toBe("[]"), 5000);
    await remove(deaf).expect(204);
    await browser.get(`/api/ai/chats/${deaf}`).expect(404);
  });
});

test("nothing is asked of the agent when the vault cannot be read, or before all of it is remembered", async () => {
  const chat = await newChat(browser);
  await fs.chmod(at("Towns"), 0o000);
  try {
    await send(browser, chat, `edit: New.md | One.`).expect(204);
    expect(lastAnswer(await waitForChat(browser, chat, isOver))).toMatchObject({ state: "failed", notice: { message: expect.stringContaining("Towns in the vault cannot be read") } });
  } finally {
    await fs.chmod(at("Towns"), 0o755);
  }
  expect(await desk.scripted.log("prompt")).toEqual([]);
  // Many notes take a while, and the one the agent changes at once is read last.
  await Promise.all(Array.from({ length: 1500 }, (_, index) => put(`Aaa/${index}.md`, `# ${index}\n`)));
  await put("Zzz.md", "# Last\n");
  const changes = await ask(chat, "shell: Zzz.md | Changed at once.");
  expect(listed(changes)).toEqual(["changed Zzz.md open"]);
  expect((await texts(chat, changes[0]!)).before).toBe("# Last\n");
});

describe("Undo", () => {
  test("gives back the exact bytes, and a lost reply or a second Undo does no harm", async () => {
    const old = Buffer.from("\uFEFF# Saltmere\r\nOne.\r\nNo end of line", "utf8");
    await put(SALTMERE, old);
    await put("Gone.md", old);
    const chat = await newChat(browser);
    const changes = await ask(chat, `shell: ${SALTMERE} | More.\nremove: Gone.md`);
    expect((await decide("undo", chat, changes)).map(({ state }) => state)).toEqual(["undone", "undone"]);
    expect(await fs.readFile(at(SALTMERE))).toEqual(old);
    expect(await fs.readFile(at("Gone.md"))).toEqual(old);
    // Nobody heard of it, and the server ended before it was stored.
    await corePool.query("UPDATE core.agent_changes SET state = 'open'");
    expect((await decide("undo", chat, changes)).map(({ state }) => state)).toEqual(["undone", "undone"]);
    await save(SALTMERE, text => `${text}\r\nBy the GM.`);
    const both = await Promise.all([decide("undo", chat, changes), decide("undo", chat, changes)]);
    expect(both.flat().map(({ state }) => state)).toEqual(["undone", "undone", "undone", "undone"]);
    expect(await read(SALTMERE)).toContain("By the GM.");
  });

  test("of all leaves the note that was edited since, and names it", async () => {
    await put("Towns/Brinehaven.md", "# Brinehaven\n");
    await put("Gone.md", "# Gone\n");
    const chat = await newChat(browser);
    const first = await ask(chat, `edit: ${SALTMERE} | One.\nedit: Towns/Brinehaven.md | One.\nremove: Gone.md`);
    const second = await ask(chat, `edit: ${SALTMERE} | Two.`);
    // By another program, and in the place of the deleted note too.
    await put("Towns/Brinehaven.md", "# Brinehaven\nOne.\nBy hand.\n");
    await put("Gone.md", "# Another\n");
    const results = await decide("undo", chat, [...first, ...second]);
    const states = new Map(results.map(({ id, state }) => [id, state]));
    expect(first.map(({ id, path: note }) => `${note} ${states.get(id)}`).sort()).toEqual(["Gone.md edited", "Towns/Brinehaven.md edited", `${SALTMERE} undone`]);
    expect(states.get(second[0]!.id)).toBe("undone");
    expect(await read(SALTMERE)).toBe("# Saltmere\n");
    expect(await read("Towns/Brinehaven.md")).toBe("# Brinehaven\nOne.\nBy hand.\n");
    expect(await read("Gone.md")).toBe("# Another\n");
  });

  test("moves new notes to the trash, where they can be restored; one edited since stays", async () => {
    await useBackups();
    const chat = await newChat(browser);
    const changes = await ask(chat, "edit: Crew/Vex.md | # Vex\nshell: Crew/Mira.md | # Mira\nshell: Crew/Osric.md | # Osric");
    await save("Crew/Osric.md", text => `${text}By the GM.\n`);
    const results = await decide("undo", chat, changes);
    expect(results.map(({ state, problem }) => [state, problem]).sort()).toEqual([["edited", undefined], ["undone", undefined], ["undone", undefined]]);
    expect([await isThere("Crew/Vex.md"), await isThere("Crew/Mira.md"), await isThere("Crew/Osric.md")]).toEqual([false, false, true]);
    const { body } = await browser.get("/api/notes/trash").expect(200);
    expect(JSON.stringify(body)).toContain("Crew/Vex.md");
  });

  test("works without a backup folder, except that a new note says why it cannot go to the trash", async () => {
    const chat = await newChat(browser);
    const changes = await ask(chat, `edit: ${SALTMERE} | One.\nedit: Crew/Vex.md | # Vex`);
    const results = await decide("undo", chat, changes);
    expect(results.find(({ id }) => id === changes.find(({ kind }) => kind === "changed")!.id)).toMatchObject({ state: "undone" });
    expect(results.find(({ id }) => id === changes.find(({ kind }) => kind === "new")!.id)).toMatchObject({ state: "open", problem: expect.stringContaining("trash") });
    expect(await read(SALTMERE)).toBe("# Saltmere\n");
    expect(await isThere("Crew/Vex.md")).toBe(true);
  });

  test("is refused in the vault's own words while files move, and works afterwards", async () => {
    const chat = await newChat(browser);
    const changes = await ask(chat, `edit: ${SALTMERE} | One.`);
    await changeStructure(async () => {
      expect(await decide("undo", chat, changes)).toEqual([{ id: changes[0]!.id, state: "open", problem: expect.stringContaining("being reorganised") }]);
    });
    expect(await decide("undo", chat, changes)).toEqual([{ id: changes[0]!.id, state: "undone" }]);
  });
});

test("the old text is in the note's history too, as replaced by an agent, before the GM's own save", async () => {
  await useBackups();
  const chat = await newChat(browser);
  await send(browser, chat, `shell: ${SALTMERE} | By the agent.\nwait: 600`).expect(204);
  await vi.waitFor(async () => expect(await read(SALTMERE)).toContain("By the agent."), 5000);
  await save(SALTMERE, text => `${text}By the GM.\n`);
  await waitForChat(browser, chat, isOver);
  const url = `path=${encodeURIComponent(SALTMERE)}`;
  const { body } = await browser.get(`/api/notes/versions?${url}`).expect(200);
  expect(body.versions.map(({ reason }: { reason: string }) => reason)).toEqual(["save", "agent"]);
});

test("a kept and an undone change are told to a second browser and are still so when the chat is read anew", async () => {
  await put("Towns/Brinehaven.md", "# Brinehaven\n");
  const { url } = await startSocketServer();
  const chat = await newChat(browser);
  const changes = await ask(chat, `edit: ${SALTMERE} | One.\nedit: Towns/Brinehaven.md | One.`);
  const { body: signedIn } = await createHttpAgent().post("/api/auth/login").send({ username: browser.gm.user.username, password: factoryPassword }).expect(200);
  const second = await watch(url, await openAiBrowser(browser.gm, signedIn.session.token as string), chat);
  await decide("keep", chat, [changes[0]!]);
  await decide("undo", chat, [changes[1]!]);
  await vi.waitFor(() => expect(changesOf(second.chat).map(({ state }) => state)).toEqual(["kept", "undone"]), 3000);
  // Kept is kept, and undone cannot be kept.
  expect((await decide("undo", chat, [changes[0]!]))[0]!.state).toBe("kept");
  expect((await decide("keep", chat, [changes[1]!]))[0]!.state).toBe("undone");
  // More chats than stay in memory.
  for (let count = 0; count < 25; count += 1) await newChat(browser);
  expect(changesOf(await readChat(browser, chat)).map(({ state }) => state)).toEqual(["kept", "undone"]);
});

test("nobody else reads or undoes a change: no stranger, player, locked GM or other GM, and no other chat has it", async () => {
  const chat = await newChat(browser);
  const changes = await ask(chat, `edit: ${SALTMERE} | One.`);
  const paths = [["get", `${changes[0]!.id}`], ["post", "undo"], ["post", "keep"]] as const;
  const status = async (token: string | null, headers: Record<string, string> = {}, inChat = chat) => {
    const agent = createHttpAgent();
    return Promise.all(paths.map(async ([method, end]) => {
      const request = agent[method](`/api/ai/chats/${inChat}/changes/${end}`).set(headers);
      return (await (token ? asToken(request, token) : request).send(method === "post" ? { changes: [changes[0]!.id] } : undefined)).status;
    }));
  };
  expect(await status(null)).toEqual([401, 401, 401]);
  expect(await status((await createPlayer()).token)).toEqual([403, 403, 403]);
  expect(await status((await createAiGm()).token)).toEqual([403, 403, 403]);
  const other = await openAiBrowser(await createAiGm());
  expect(await status(other.gm.token, other.headers)).toEqual([404, 404, 404]);
  expect(await status(browser.gm.token, browser.headers, await newChat(browser))).toEqual([404, 404, 404]);
  await browser.post("/api/ai/lock").expect(200);
  expect(await status(browser.gm.token, browser.headers)).toEqual([403, 403, 403]);
  expect(await read(SALTMERE)).toContain("One.");
});
