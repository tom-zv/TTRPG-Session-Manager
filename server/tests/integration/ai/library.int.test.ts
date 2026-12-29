import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { AiExpandResultDTO, AiLibraryDTO, AiStartersDTO } from "shared/DTO/ai/library.js";
import type { AiPromptDTO } from "shared/DTO/ai/chats.js";
import { AI_READ_ONLY_INSTRUCTION } from "shared/domain/ai/library.js";
import { closeRuntimes } from "src/ai/providers.js";
import { settled } from "src/api/ai/catalog/catalogStore.js";
import userModel from "src/api/users/userModel.js";
import { createAiGm } from "../../support/aiLock.js";
import {
  closeAiSockets, isOver, lastAnswer, newChat, openAiBrowser, ORIGIN, readChat, send, setUpAiDesk, textOf, waitForChat,
  type AiBrowser, type AiDesk,
} from "../../support/aiChat.js";
import { createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

let desk: AiDesk;
let browser: AiBrowser;
beforeEach(async () => {
  desk = await setUpAiDesk();
  browser = await openAiBrowser();
});
afterEach(async () => {
  closeAiSockets();
  await desk.clear();
  await settled("claude");
});

const note = async (notePath: string, content: string) => {
  const file = path.join(desk.vault, notePath);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
};
const promptNote = (name: string, content: string) => note(`Agent Client/Prompts/${name}.md`, content);
const profileNote = (name: string, content: string) => note(`Agent Client/Profiles/${name}.md`, content);

/** Sends and waits for the answer. */
async function ask(chatId: string, text: string, rest: Partial<Omit<AiPromptDTO, "text">> = {}) {
  const before = (await readChat(browser, chatId)).messages.length;
  await send(browser, chatId, text, rest).expect(204);
  return waitForChat(browser, chatId, chat => chat.messages.length > before && isOver(chat));
}
const prompts = () => desk.scripted.log("prompt");
const lastPrompt = async () => (await prompts()).at(-1)!;
/** The standing instructions the newest session was opened or resumed with. */
const instructionsOf = async (what: "new" | "resume") => (await desk.scripted.log(what)).at(-1)?.params.systemPrompt?.content.map(({ text }) => text);
const library = async (besides?: string) =>
  (await browser.get(`/api/ai/library${besides ? `?note=${encodeURIComponent(besides)}` : ""}`).expect(200)).body as AiLibraryDTO;

test("preview selects the prompt’s profile and standing notes without starting a turn or exposing their text", async () => {
  await note("Towns/Rules.md", "Hidden rules");
  await profileNote("Town", "---\nfolders: [Towns]\n---\nLocal instructions");
  await profileNote("Guide", "---\ncontextNotes: [Towns/Rules, Towns/Gone]\n---\nSecret instructions");
  await promptNote("Inspect", "---\nprofile: Guide\n---\nsay: private template");
  const beside = "Towns/Saltmere.md";
  const request = { providerId: "claude", fixed: false, beside, command: "inspect" };
  const url = "/api/ai/library/context";
  const chatId = await newChat(browser);
  const before = await readChat(browser, chatId);
  const { body } = await browser.post(url, request).expect(200);
  expect(body).toEqual({
    profile: "Agent Client/Profiles/Guide.md", prompt: "Agent Client/Prompts/Inspect.md",
    paths: ["Towns/Rules.md"], missing: ["Towns/Gone"],
  });
  expect((await browser.post(url, { ...request, profile: null }).expect(200)).body).toMatchObject({ profile: null, paths: [] });
  expect((await browser.post(url, { ...request, fixed: true, profile: "Agent Client/Profiles/Town.md" }).expect(200)).body)
    .toMatchObject({ profile: "Agent Client/Profiles/Town.md", paths: [] });
  await browser.post(url, { ...request, beside: "../outside.md" }).expect(400);
  expect(await desk.scripted.log("start")).toEqual([]);
  expect(await prompts()).toEqual([]);
  expect(await readChat(browser, chatId)).toEqual(before);

  const chat = await ask(chatId, "/inspect", { beside });
  expect(chat.profile?.path).toBe(body.profile);
  expect((await lastPrompt()).texts).toEqual(["say: private template"]);
  expect((await instructionsOf("new"))!.slice(1)).toEqual([
    "Secret instructions", "Read these notes before you answer. They are standing context for this chat:\n- Towns/Rules.md",
  ]);
});

describe("a prompt of the vault", () => {
  const saltmere = { path: "Towns/Saltmere.md", lines: { from: 1, to: 1 }, text: "# Saltmere" };

  test("is filled in at the server, and the chat keeps the words as typed", async () => {
    await promptNote("Check it", "---\ndescription: d\n---\nsay: {{activeNoteName}} in {{folder}} at {{activeNote}}\n{{selection}}\n{{input}}");
    const chat = await ask(await newChat(browser), "/check-it the duke", { activeNote: saltmere });
    expect((await lastPrompt()).texts).toEqual([
      "say: Saltmere in Towns at Towns/Saltmere.md\n# Saltmere\nthe duke",
      "<open_note>\nThe reader has this note open: Towns/Saltmere.md\nThey marked lines 1 to 1:\n<marked_text>\n# Saltmere\n</marked_text>\nRead the file when the message is about it.\n</open_note>",
    ]);
    expect(chat.messages[0]).toMatchObject({ text: "/check-it the duke", prompt: { name: "Check it", path: "Agent Client/Prompts/Check it.md" } });
  });

  test("sent twice it runs once, and a note edited in between counts at once", async () => {
    await promptNote("Hello", "say: first");
    const chatId = await newChat(browser);
    const id = randomUUID();
    await ask(chatId, "/hello", { id });
    await promptNote("Hello", "say: second");
    await send(browser, chatId, "/hello", { id }).expect(204);
    expect(await prompts()).toHaveLength(1);
    expect(textOf(lastAnswer(await ask(chatId, "/hello")))).toBe("second");
  });

  test("that needs a note or words and gets none is not sent, and says why", async () => {
    await promptNote("Recap", "say: {{activeNote}}");
    await promptNote("About", "say: {{input}}");
    const chatId = await newChat(browser);
    expect((await send(browser, chatId, "/recap").expect(400)).body.message).toMatch(/about a note/);
    expect((await send(browser, chatId, "/about").expect(400)).body.message).toMatch(/words after its command/);
    expect((await readChat(browser, chatId)).messages).toEqual([]);
    expect(await desk.scripted.log("start")).toEqual([]);
  });

  test("gives way to a command of the agent with its name", async () => {
    await promptNote("Review", "say: mine");
    await browser.post("/api/ai/providers/claude/refresh", { area: "notes" }).expect(200);
    await ask(await newChat(browser), "/review Saltmere");
    expect((await lastPrompt()).texts).toEqual(["/review Saltmere"]);
    expect((await browser.post("/api/ai/library/expand", { providerId: "claude", text: "/review x" }).expect(200)).body).toEqual({ prompt: null });
  });

  test("that is too long when filled in is not sent", async () => {
    await promptNote("Long", "{{input}}".repeat(1000));
    const chatId = await newChat(browser);
    expect((await send(browser, chatId, `/long ${"x".repeat(60)}`).expect(400)).body.message).toMatch(/longer than 50,000/);
    expect((await readChat(browser, chatId)).messages).toEqual([]);
  });

  test("with autoSend off is handed back to be looked over, and then sent as it is, still read-only", async () => {
    await promptNote("Draft it", "---\nautoSend: false\nreadOnly: true\n---\nsay: about {{input}}");
    const expanded = (await browser.post("/api/ai/library/expand", { providerId: "claude", text: "/draft-it the duke" }).expect(200)).body as AiExpandResultDTO;
    expect(expanded.prompt).toMatchObject({ readOnly: true, text: "say: about the duke" });
    const chat = await ask(await newChat(browser), "say: about the old duke {{date}}", { prompt: expanded.prompt!.path });
    expect((await lastPrompt()).texts).toEqual(["say: about the old duke {{date}}", AI_READ_ONLY_INSTRUCTION]);
    expect((await lastPrompt()).mode).toBe("default");
    expect(chat.messages[0]).toMatchObject({ readOnly: true, prompt: { name: "Draft it", reviewed: true } });
  });

  test("is listed with its flags, without its text, and an unreadable or broken one breaks nothing", async () => {
    await promptNote("A/Same", "one");
    await promptNote("B/Same", "two");
    await promptNote("Odd", "---\nreadOnly: [\n---\nplain");
    await promptNote("Out", "---\nprompt: false\n---\nno");
    await promptNote("Huge", "x".repeat(1_100_000));
    expect((await library()).prompts.map(({ path: notePath, readOnly }) => [notePath, readOnly])).toEqual([
      ["Agent Client/Prompts/A/Same.md", undefined], ["Agent Client/Prompts/Odd.md", undefined],
    ]);
  });
});

describe("a read-only message", () => {
  test("is told in the asking mode: an edit is refused without a question, a command is asked, and the next one is as usual, also after a restart", async () => {
    await promptNote("Look", "---\nreadOnly: true\n---\nchange: Towns/Saltmere.md | more\nask: rm -rf");
    const chatId = await newChat(browser);
    await send(browser, chatId, "/look").expect(204);
    const asking = await waitForChat(browser, chatId, chat => chat.approvals.length > 0);
    expect(asking.approvals.map(({ kind, choices }) => [kind, choices.map(choice => choice.kind)])).toEqual([["run", ["once", "no"]]]);
    await browser.post(`/api/ai/chats/${chatId}/approvals/${asking.approvals[0]!.id}`, { choiceId: "no" }).expect(204);
    await waitForChat(browser, chatId, isOver);
    expect(await fs.readFile(path.join(desk.vault, "Towns/Saltmere.md"), "utf8")).toBe("# Saltmere\n");
    expect((await desk.scripted.log("answered"))[0]!.outcome).toEqual({ outcome: "selected", optionId: "no" });

    await ask(chatId, "change: Towns/Saltmere.md | usual");
    expect((await prompts()).map(({ mode }) => mode)).toEqual(["default", "auto"]);
    expect(await fs.readFile(path.join(desk.vault, "Towns/Saltmere.md"), "utf8")).toContain("usual");

    await closeRuntimes();
    await ask(chatId, "say: three", { readOnly: true });
    await ask(chatId, "say: four");
    expect((await prompts()).slice(2).map(({ mode }) => mode)).toEqual(["default", "auto"]);
  // Two programs are started, and four answers run.
  }, 20_000);

  test("refuses an edit that shows itself only by a diff, also one too long to be shown", async () => {
    await desk.scripted.behave({ isVague: true });
    const long = `${"# Saltmere\n".repeat(12_000)}`;
    await note("Towns/Saltmere.md", long);
    const chat = await ask(await newChat(browser), "change: Towns/Saltmere.md | more", { readOnly: true });
    expect(lastAnswer(chat).state).toBe("done");
    expect((await desk.scripted.log("answered"))[0]!.outcome).toEqual({ outcome: "selected", optionId: "no" });
    expect(await fs.readFile(path.join(desk.vault, "Towns/Saltmere.md"), "utf8")).toBe(long);
  });

  test("is not sent to an agent that has no such mode", async () => {
    await desk.scripted.behave({ modes: ["auto"] });
    const chatId = await newChat(browser);
    const chat = await ask(chatId, "say: hello", { readOnly: true });
    expect(lastAnswer(chat)).toMatchObject({ state: "failed", notice: { message: expect.stringMatching(/not sent as read-only/) } });
    expect(await prompts()).toEqual([]);
    expect(textOf(lastAnswer(await ask(chatId, "say: hello")))).toBe("hello");
  });
});

describe("a profile", () => {
  test("is matched by the note's property, then the longest folder; World does not cover Worldbook", async () => {
    await profileNote("World", "---\nfolders: [World]\n---\nw");
    await profileNote("Deep", "---\nfolders: [World/NPCs]\nreadOnly: yes please\ncontextNotes: nonsense\n---\nd");
    await profileNote("Named", "n");
    await note("World/NPCs/Duke.md", "# Duke");
    await note("World/Map.md", "# Map");
    await note("Worldbook/Page.md", "# Page");
    await note("World/NPCs/Ann.md", "---\nagent-profile: named\n---\n");
    const matched = async (notePath: string) => (await library(notePath)).matched?.split("/").at(-1) ?? null;
    expect([await matched("World/Map.md"), await matched("World/NPCs/Duke.md"), await matched("Worldbook/Page.md"), await matched("World/NPCs/Ann.md")])
      .toEqual(["World.md", "Deep.md", null, "Named.md"]);
    expect((await library()).profiles.map(({ name, readOnly }) => [name, readOnly])).toEqual([["Deep", false], ["Named", false], ["World", false]]);
  });

  test("reaches a new, a resumed and a replaced session, and no other chat of the program", async () => {
    await note("Towns/Rules.md", "# Rules");
    await note("../outside.md", "secret");
    await profileNote("Towns", "---\nfolders: [Towns]\ncontextNotes: ['[[Towns/Rules]]', '../outside', Towns/Gone]\n---\nSpeak briefly.");
    const chatId = await newChat(browser);
    const chat = await ask(chatId, "say: one", { beside: "Towns/Saltmere.md" });
    const told = ["Speak briefly.", "Read these notes before you answer. They are standing context for this chat:\n- Towns/Rules.md"];
    expect((await instructionsOf("new"))!.slice(1)).toEqual(told);
    expect(chat.profile).toEqual({ path: "Agent Client/Profiles/Towns.md", name: "Towns", readOnly: false });
    expect(lastAnswer(chat).notice?.message).toContain("../outside, Towns/Gone");

    await ask(await newChat(browser), "say: other");
    expect((await instructionsOf("new"))!.slice(1)).toEqual([]);

    await closeRuntimes();
    // The open note says nothing about it any more.
    await ask(chatId, "say: two", { beside: "World/Map.md" });
    expect((await instructionsOf("resume"))!.slice(1)).toEqual(told);

    await closeRuntimes();
    await desk.scripted.forget();
    await ask(chatId, "say: three");
    expect((await instructionsOf("new"))!.slice(1)).toEqual(told);
  });

  test("chosen by hand goes first, none can be taken, and one that is gone is said once", async () => {
    await profileNote("Towns", "---\nfolders: [Towns]\n---\ntowns");
    await profileNote("Other", "other");
    const chosen = await newChat(browser);
    expect((await ask(chosen, "say: a", { beside: "Towns/Saltmere.md", profile: "Agent Client/Profiles/Other.md" })).profile?.name).toBe("Other");
    expect((await ask(await newChat(browser), "say: b", { beside: "Towns/Saltmere.md", profile: null })).profile).toBeUndefined();

    await fs.rm(path.join(desk.vault, "Agent Client/Profiles/Other.md"));
    await ask(chosen, "say: c");
    const chat = await ask(chosen, "say: d");
    expect(chat.profile).toBeUndefined();
    expect(chat.messages.flatMap(message => (message.role === "switch" ? [message.label] : [])))
      .toEqual(["The profile “Other” is not in the vault any more. The chat goes on without it."]);
    expect(chat.messages.map(({ role }) => role)).toEqual(["user", "answer", "switch", "user", "answer", "user", "answer"]);
  });

  test("chooses the model of the first message, unless one was picked by hand, and never as the GM's last choice", async () => {
    await profileNote("Small", "---\nmodel: SMALL\nfolders: [Towns]\nreadOnly: true\n---\nx");
    const first = await newChat(browser);
    // Nothing is known of the program's models yet.
    await ask(first, "say: one", { beside: "Towns/Saltmere.md" });
    expect(await lastPrompt()).toMatchObject({ model: "small", mode: "default" });
    expect((await readChat(browser, first)).choice?.modelId).toBe("small");

    await settled("claude");
    await ask(await newChat(browser), "say: two", { beside: "Towns/Saltmere.md" });
    expect((await lastPrompt()).model).toBe("small");
    await ask(await newChat(browser), "say: three", { beside: "Towns/Saltmere.md", modelByHand: true });
    expect((await lastPrompt()).model).toBe("large");
    expect((await userModel.getPreferences(browser.gm.user.id)).ai?.choices).toBeUndefined();

    await profileNote("Small", "---\nmodel: opus\nfolders: [Towns]\n---\nx");
    const unknown = await ask(await newChat(browser), "say: four", { beside: "Towns/Saltmere.md" });
    expect(lastAnswer(unknown).notice?.message).toBe("The model “opus” that the profile “Small” names is not known, so the usual one answered.");
    expect((await lastPrompt()).model).toBe("large");
  });

  test("keeps the model it wants when the first message fails before the agent told its models", async () => {
    await profileNote("Small", "---\nmodel: small\nfolders: [Towns]\n---\nx");
    await desk.scripted.behave({ start: "crash" });
    const chatId = await newChat(browser);
    expect(lastAnswer(await ask(chatId, "say: one", { beside: "Towns/Saltmere.md" })).state).toBe("failed");
    await desk.scripted.behave({});
    expect(textOf(lastAnswer(await ask(chatId, "say: two")))).toBe("two");
    expect((await lastPrompt()).model).toBe("small");
    const picked = await newChat(browser);
    await browser.post(`/api/ai/chats/${picked}/choice`, { modelId: "large", options: {} }).expect(204);
    await ask(picked, "say: three", { beside: "Towns/Saltmere.md", modelByHand: true });
    expect((await lastPrompt()).model).toBe("large");
  });

  test("with broken properties is read-only and says so", async () => {
    await profileNote("Broken", "---\nfolders: &a [*a]\nreadOnly: true\n---\ntext");
    expect((await library()).profiles[0]).toMatchObject({ readOnly: true, problems: [expect.stringMatching(/could not be read.*read-only/)] });
  });
});

describe("the starting notes", () => {
  test("are written where nothing is, leave a note that is there as it is, and are no changes of an agent", async () => {
    await promptNote("Canon check", "mine");
    const chatId = await newChat(browser);
    const { body } = await browser.post("/api/ai/library/starters").expect(201);
    expect(body as AiStartersDTO).toMatchObject({ kept: ["Agent Client/Prompts/Canon check.md"] });
    expect((body as AiStartersDTO).added).toHaveLength(4);
    expect(await fs.readFile(path.join(desk.vault, "Agent Client/Prompts/Canon check.md"), "utf8")).toBe("mine");
    const offered = await library();
    expect(offered.prompts.map(({ command }) => command)).toEqual(["canon-check", "prep-npcs-in-play", "prep-open-threads", "session-recap"]);
    expect(offered.profiles).toEqual([{ name: "At the table", path: "Agent Client/Profiles/At the table.md", model: "sonnet", readOnly: true, problems: [] }]);
    expect(lastAnswer(await ask(chatId, "say: hi")).changes).toBeUndefined();
    expect((await browser.post("/api/ai/library/starters").expect(201)).body.added).toEqual([]);
  });

  test("are refused while an answer runs", async () => {
    const chatId = await newChat(browser);
    await send(browser, chatId, "hang").expect(204);
    await waitForChat(browser, chatId, chat => chat.state === "working");
    expect((await browser.post("/api/ai/library/starters").expect(409)).body.message).toMatch(/Stop the answer first/);
  });
});

describe("the lock", () => {
  test("keeps a player, a locked GM and another GM without a lock out of the library", async () => {
    const http = createHttpAgent();
    const locked = await createAiGm();
    const refused: number[] = [];
    for (const token of [(await createPlayer()).token, locked.token, (await createGm()).token]) {
      const as = (method: "get" | "post", url: string) => asToken(http[method](url), token).set("Origin", ORIGIN);
      refused.push((await as("get", "/api/ai/library")).status);
      refused.push((await as("post", "/api/ai/library/expand").send({ providerId: "claude", text: "/x" })).status);
      refused.push((await as("post", "/api/ai/library/context").send({ providerId: "claude", fixed: false })).status);
      refused.push((await as("post", "/api/ai/library/starters")).status);
    }
    // Another GM's device does not open it for this one.
    refused.push((await asToken(http.get("/api/ai/library"), locked.token).set(browser.headers)).status);
    expect(refused).toEqual(Array.from({ length: 13 }, () => 403));
  });

  test("keeps a locked browser from writing a profile, or moving one into place", async () => {
    await profileNote("Table", "x");
    const http = createHttpAgent();
    const ask = (method: "get" | "post", url: string) => asToken(http[method](url), browser.gm.token).set("Origin", ORIGIN);
    const { vaultId } = (await ask("get", "/api/notes/tree").expect(200)).body as { vaultId: string };
    const statuses = [
      await ask("post", "/api/notes/note").send({ vaultId, path: "Agent Client/Profiles/New.md" }),
      await ask("post", "/api/notes/operations/preview").send({ vaultId, kind: "move", source: "Towns/Saltmere.md", destination: "Agent Client/Profiles/Saltmere.md" }),
      await ask("post", "/api/notes/operations/preview").send({ vaultId, kind: "trash", sources: ["Agent Client/Profiles/Table.md"] }),
      await asToken(http.put("/api/notes/note?path=Agent%20Client%2FProfiles%2FTable.md"), browser.gm.token)
        .set({ "Content-Type": "text/markdown", "If-Match": `"${"0".repeat(64)}"` }).send("y"),
    ].map(({ status }) => status);
    expect(statuses).toEqual([403, 403, 403, 403]);
  });
});
