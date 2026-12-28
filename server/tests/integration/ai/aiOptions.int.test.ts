import type { RowDataPacket } from "mysql2";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AiProvidersDTO } from "shared/DTO/ai/chats.js";
import type { AiChatSnapshot, AiModelChoice } from "shared/domain/ai/chat.js";
import { closeRuntimes } from "src/ai/providers.js";
import { settled } from "src/api/ai/catalog/catalogStore.js";
import { corePool, withTransaction } from "src/db.js";
import {
  closeAiSockets, isOver, lastAnswer, newChat, openAiBrowser, readChat, send, setUpAiDesk, textOf, waitForChat,
  type AiBrowser, type AiDesk,
} from "../../support/aiChat.js";
import { asToken, createHttpAgent } from "../../support/http.js";

let agent: ReturnType<typeof createHttpAgent>;
let desk: AiDesk;
beforeEach(async () => {
  agent = createHttpAgent();
  desk = await setUpAiDesk();
});
afterEach(async () => {
  closeAiSockets();
  await desk.clear();
  await Promise.all([settled("claude"), settled("antigravity")]);
});

const providers = async (browser: AiBrowser): Promise<AiProvidersDTO> => (await browser.get("/api/ai/providers").expect(200)).body as AiProvidersDTO;
const refresh = (browser: AiBrowser) => browser.post("/api/ai/providers/claude/refresh", { area: "notes" });
const choose = (browser: AiBrowser, chatId: string, modelId: string, options: Record<string, string | boolean>) =>
  browser.post(`/api/ai/chats/${chatId}/choice`, { modelId, options });
const answered = async (browser: AiBrowser, chatId: string, text: string) => {
  const before = (await readChat(browser, chatId)).messages.length;
  await send(browser, chatId, text).expect(204);
  return waitForChat(browser, chatId, chat => chat.messages.length > before && isOver(chat));
};
const toldBeforePrompt = async (text: string) => {
  const prompt = (await desk.scripted.log("prompt")).find(entry => entry.texts.includes(text));
  return prompt && { model: prompt.model, effort: prompt.effort, fast: prompt.fast };
};

describe("what the agent offers", () => {
  test("is empty before its program ran; refreshing learns the options of every model and the commands, without the mode", async () => {
    const browser = await openAiBrowser();
    expect((await providers(browser)).providers[0]).toMatchObject({ models: [], commands: [], choice: null });
    expect((await desk.scripted.log("start"))).toEqual([]);
    const { body } = await refresh(browser).expect(200);
    const [claude] = (body as AiProvidersDTO).providers;
    expect(claude!.models.map(model => [model.id, model.options.map(option => option.id)])).toEqual([
      ["large", ["effort", "fast"]], ["small", ["effort"]], ["locked", []],
    ]);
    expect(claude!.models[1]!.options[0]).toMatchObject({ kind: "effort", defaultId: "low" });
    expect(claude!.commands).toEqual([
      { name: "compact", description: "Make the conversation shorter" },
      { name: "review", description: "Look over a note", hint: "the note to look over" },
    ]);
    // Kept at the server: nothing is started to show it again.
    await closeRuntimes();
    const started = (await desk.scripted.log("start")).length;
    expect((await providers(browser)).providers[0]!.models).toHaveLength(3);
    expect(await desk.scripted.log("start")).toHaveLength(started);
  });
});

describe("the choice of a chat", () => {
  test("is what the agent was told before the prompt, also after a resume, a restart and a lost session", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await choose(browser, chat, "small", { effort: "high" }).expect(204);
    await answered(browser, chat, "say: one");
    expect(await toldBeforePrompt("say: one")).toEqual({ model: "small", effort: "high", fast: false });
    expect((await readChat(browser, chat)).model).toEqual({ name: "Scripted Small", effort: "High" });

    // The program ends, as with a server restart or after it idled: the session is resumed and has its defaults.
    await closeRuntimes();
    await answered(browser, chat, "say: two");
    expect((await desk.scripted.log("resume"))).toHaveLength(1);
    expect(await toldBeforePrompt("say: two")).toEqual({ model: "small", effort: "high", fast: false });

    await closeRuntimes();
    await desk.scripted.forget();
    await answered(browser, chat, "say: three");
    expect(await toldBeforePrompt("say: three")).toEqual({ model: "small", effort: "high", fast: false });
  });

  test("is stored with the chat and read again from the database", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await choose(browser, chat, "large", { effort: "low", fast: true }).expect(204);
    const [[row]] = await corePool.query<never[]>("SELECT details FROM core.agent_chats WHERE id = ?", [chat]) as unknown as [[{ details: unknown }]];
    expect(typeof row!.details === "string" ? JSON.parse(row!.details as string) : row!.details).toMatchObject({ choice: { modelId: "large", options: { effort: "low", fast: true } } });
    await answered(browser, chat, "say: one");
    expect(await toldBeforePrompt("say: one")).toEqual({ model: "large", effort: "low", fast: true });
  });

  test("drops an option the model does not have, and a refused model is told while the message is answered", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await choose(browser, chat, "small", { effort: "medium", fast: true }).expect(204);
    await answered(browser, chat, "say: one");
    expect(await toldBeforePrompt("say: one")).toEqual({ model: "small", effort: "low", fast: false });
    expect((await readChat(browser, chat)).choice).toEqual({ modelId: "small", options: { effort: "low" } });

    await choose(browser, chat, "locked", {}).expect(204);
    const after = await answered(browser, chat, "say: two");
    expect(textOf(lastAnswer(after))).toBe("two");
    expect(lastAnswer(after).notice).toMatchObject({ title: "Not set as chosen", message: "The agent did not take Scripted Locked. It answered with Scripted Small." });
    expect(after.choice?.modelId).toBe("small");
    expect(after.model?.name).toBe("Scripted Small");
  });

  test("a stop does not wait for an option the agent is slow to take, and nothing more is set after it", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await desk.scripted.behave({ optionMs: 1500 });
    await choose(browser, chat, "small", { effort: "high" }).expect(204);
    await send(browser, chat, "say: one").expect(204);
    const ofModel = async () => (await desk.scripted.log("option")).filter(({ params }) => params.configId !== "mode").map(({ params }) => params.configId);
    await vi.waitFor(async () => expect(await ofModel()).toEqual(["model"]), 6000);
    const asked = Date.now();
    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    expect(lastAnswer(await waitForChat(browser, chat, isOver)).state).toBe("stopped");
    expect(Date.now() - asked).toBeLessThan(1000);
    await new Promise(resolve => { setTimeout(resolve, 1800); });
    expect(await ofModel()).toEqual(["model"]);
    expect(await desk.scripted.log("prompt")).toEqual([]);
  });

  test("a message after such a stop waits for what is still being set, and is answered as chosen by then", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    // From its first answer on the chat goes back to the same session.
    await answered(browser, chat, "say: zero");
    await desk.scripted.behave({ optionMs: 1000 });
    await choose(browser, chat, "small", {}).expect(204);
    await send(browser, chat, "say: one").expect(204);
    await vi.waitFor(async () => expect((await desk.scripted.log("option")).some(({ params }) => params.configId === "model")).toBe(true), 6000);
    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
    await waitForChat(browser, chat, isOver);
    await choose(browser, chat, "large", {}).expect(204);
    await send(browser, chat, "say: two\nwait: 1500").expect(204);
    const after = await waitForChat(browser, chat, ({ messages }) => messages.length > 4 && isOver({ messages } as never));
    expect((await toldBeforePrompt("say: two\nwait: 1500"))?.model).toBe("large");
    expect(after.model?.name).toBe("Scripted Large");
    expect((await desk.scripted.log("option")).filter(({ params }) => params.configId === "model").map(({ params }) => params.value)).toEqual(["small", "large"]);
    // Its waits alone take more than four seconds.
  }, 10_000);

  test("cannot change during an answer", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await send(browser, chat, "hang").expect(204);
    expect((await choose(browser, chat, "small", {})).status).toBe(409);
    await browser.post(`/api/ai/chats/${chat}/stop`, { answerId: lastAnswer(await readChat(browser, chat)).id }).expect(204);
  });

  test("chosen last is what a new chat starts with, and the favourites are the GM's", async () => {
    const browser = await openAiBrowser();
    const first = await newChat(browser);
    await choose(browser, first, "small", { effort: "high" }).expect(204);
    await expect(readChat(browser, await newChat(browser))).resolves.toMatchObject({ choice: { modelId: "small", options: { effort: "high" } } });
    await asToken(agent.put("/api/ai/choice"), browser.gm.token).set(browser.headers).send({ providerId: "claude", modelId: "large", options: {} }).expect(204);
    await expect(readChat(browser, await newChat(browser))).resolves.toMatchObject({ choice: { modelId: "large", options: {} } });
    const favorites = [{ providerId: "claude", modelId: "large" }];
    await asToken(agent.put("/api/ai/favorites"), browser.gm.token).set(browser.headers).send({ favorites }).expect(204);
    expect((await providers(browser)).favorites).toEqual(favorites);
    await asToken(agent.put("/api/ai/favorites"), browser.gm.token).set(browser.headers).send({ favorites: [{ providerId: "claude" }] }).expect(400);
    // Not through the preferences.
    await asToken(agent.patch("/api/users/me/preferences"), browser.gm.token).send({ ai: { favorites: [] } }).expect(400);
  });

  test("a player and a locked GM get nothing of it", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    for (const [method, route, body] of [
      ["get", "/api/ai/providers", {}], ["post", "/api/ai/providers/claude/refresh", { area: "notes" }], ["put", "/api/ai/choice", { providerId: "claude", modelId: "small", options: {} }],
      ["put", "/api/ai/favorites", { favorites: [] }], ["post", `/api/ai/chats/${chat}/choice`, { modelId: "small", options: {} }],
    ] as const) {
      const { body: refusal } = await asToken(agent[method](route), browser.gm.token).set("Origin", browser.headers.Origin).send(body).expect(403);
      expect(JSON.stringify(refusal)).toContain("locked");
    }
    await vi.waitFor(async () => expect(await desk.scripted.log("start")).toEqual([]));
  });
});

describe("preferences saved at the same moment", () => {
  const SMALL_HIGH: AiModelChoice = { modelId: "small", options: { effort: "high" } };
  const SMALL_LOW: AiModelChoice = { modelId: "small", options: { effort: "low" } };
  const LARGE_FAST: AiModelChoice = { modelId: "large", options: { effort: "low", fast: true } };

  const chatWith = async (browser: AiBrowser, providerId: string): Promise<string> =>
    ((await browser.post("/api/ai/chats", { area: "notes", providerId }).expect(201)).body as AiChatSnapshot).chat.id;
  const chooseIn = (browser: AiBrowser, chatId: string, choice: AiModelChoice) => () => browser.post(`/api/ai/chats/${chatId}/choice`, choice);
  const put = (browser: AiBrowser, url: string, body: object) => asToken(agent.put(url), browser.gm.token).set(browser.headers).send(body);
  const patchPreferences = (browser: AiBrowser, body: object) => asToken(agent.patch("/api/users/me/preferences"), browser.gm.token).send(body);
  const storedPreferences = async (browser: AiBrowser): Promise<unknown> =>
    (await asToken(agent.get("/api/users/me/preferences"), browser.gm.token).expect(200)).body.preferences;
  const choicesOf = async (browser: AiBrowser) => Object.fromEntries((await providers(browser)).providers.map(({ id, choice }) => [id, choice]));

  /** Sends each request once the one before it waits for the GM's row, then lets them write in that order. */
  async function saveTogether(browser: AiBrowser, requests: (() => ReturnType<typeof asToken>)[]): Promise<number[]> {
    const sent: Promise<number>[] = [];
    try {
      await withTransaction(corePool, async blocker => {
        await blocker.execute("SELECT id FROM core.users WHERE id = ? FOR UPDATE", [browser.gm.user.id]);
        for (const request of requests) {
          sent.push(request().then(({ status }) => status));
          await vi.waitFor(async () => {
            const [waiting] = await blocker.query<RowDataPacket[]>(
              `SELECT DISTINCT w.REQUESTING_ENGINE_TRANSACTION_ID FROM performance_schema.data_lock_waits w
               JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
               WHERE l.OBJECT_SCHEMA = 'core' AND l.OBJECT_NAME = 'users'`,
            );
            expect(waiting).toHaveLength(sent.length);
          }, { timeout: 3000 });
        }
      });
    } finally {
      await Promise.allSettled(sent);
    }
    return Promise.all(sent);
  }

  test.each(["claude", "antigravity"])("two chats with different agents each keep their own choice for new chats, %s written first", async first => {
    const browser = await openAiBrowser();
    await put(browser, "/api/ai/choice", { providerId: "claude", ...SMALL_HIGH }).expect(204);
    const picks = [
      { providerId: "claude", chatId: await chatWith(browser, "claude"), choice: LARGE_FAST },
      { providerId: "antigravity", chatId: await chatWith(browser, "antigravity"), choice: SMALL_LOW },
    ].sort((a, b) => Number(b.providerId === first) - Number(a.providerId === first));

    expect(await saveTogether(browser, picks.map(({ chatId, choice }) => chooseIn(browser, chatId, choice)))).toEqual([204, 204]);

    expect(await choicesOf(browser)).toMatchObject({ claude: LARGE_FAST, antigravity: SMALL_LOW });
    for (const { providerId, choice } of picks) {
      expect(await readChat(browser, await chatWith(browser, providerId))).toMatchObject({ providerId, choice });
    }
  });

  test("of two chats with one agent the later choice counts whole for new chats, and each chat keeps its own", async () => {
    const browser = await openAiBrowser();
    await put(browser, "/api/ai/choice", { providerId: "antigravity", ...SMALL_LOW }).expect(204);
    const [earlier, later] = [await chatWith(browser, "claude"), await chatWith(browser, "claude")];
    const cleared: AiModelChoice = { modelId: "large", options: {} };

    expect(await saveTogether(browser, [chooseIn(browser, earlier, LARGE_FAST), chooseIn(browser, later, cleared)])).toEqual([204, 204]);

    expect(await choicesOf(browser)).toMatchObject({ antigravity: SMALL_LOW });
    // Exact: an option of the earlier choice must not come back.
    expect((await choicesOf(browser)).claude).toEqual(cleared);
    expect((await readChat(browser, await chatWith(browser, "claude"))).choice).toEqual(cleared);
    expect((await readChat(browser, earlier)).choice).toEqual(LARGE_FAST);
    expect((await readChat(browser, later)).choice).toEqual(cleared);
  });

  test("a choice, the favourites, switching AI off and another setting all last, and the choices stay closed to a preferences patch", async () => {
    const browser = await openAiBrowser();
    await put(browser, "/api/ai/choice", { providerId: "antigravity", ...SMALL_LOW }).expect(204);
    const chatId = await chatWith(browser, "claude");
    const favorites = [{ providerId: "claude", modelId: "large" }];
    await patchPreferences(browser, { ai: { choices: { claude: SMALL_HIGH } } }).expect(400);

    expect(await saveTogether(browser, [
      chooseIn(browser, chatId, LARGE_FAST),
      () => put(browser, "/api/ai/favorites", { favorites }),
      () => patchPreferences(browser, { feedback: { sound: true } }),
      () => patchPreferences(browser, { ai: { enabled: false } }),
    ])).toEqual([204, 204, 200, 200]);

    expect(await storedPreferences(browser)).toMatchObject({
      ai: { enabled: false, favorites, choices: { claude: LARGE_FAST, antigravity: SMALL_LOW } },
      feedback: { sound: true },
    });
  });
});
