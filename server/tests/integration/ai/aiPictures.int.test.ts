import { randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { RowDataPacket } from "mysql2";
import type { AiPicture } from "shared/domain/ai/chat.js";
import { closeRuntimes } from "src/ai/providers.js";
import { settled } from "src/api/ai/catalog/catalogStore.js";
import pictureModel from "src/api/ai/pictures/pictureModel.js";
import { corePool } from "src/db.js";
import {
  isOver, lastAnswer, newChat, openAiBrowser, readChat, setUpAiDesk, waitForChat, type AiBrowser, type AiDesk,
} from "../../support/aiChat.js";
import { createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

let agent: ReturnType<typeof createHttpAgent>;
let desk: AiDesk;
beforeEach(async () => {
  agent = createHttpAgent();
  desk = await setUpAiDesk();
});
afterEach(async () => {
  await desk.clear();
  await settled("claude");
});

const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  const check = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
};
/** One grey pixel. */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])), chunk("IDAT", deflateSync(Buffer.from([0, 128]))), chunk("IEND", Buffer.alloc(0)),
]);
const GIF = Buffer.from("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
const WEBP = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");

const add = (browser: AiBrowser, chatId: string, bytes: Buffer, name = "map.png", type = "image/png") =>
  asToken(agent.post(`/api/ai/chats/${chatId}/pictures?name=${name}`), browser.gm.token).set(browser.headers).set("Content-Type", type).send(bytes);
const added = async (browser: AiBrowser, chatId: string, bytes = PNG): Promise<string> => ((await add(browser, chatId, bytes).expect(201)).body as AiPicture).id;
const post = (browser: AiBrowser, chatId: string, pictures: string[], text = "say: one", id = randomUUID()) =>
  browser.post(`/api/ai/chats/${chatId}/prompts`, { id, text, pictures });
const over = (browser: AiBrowser, chatId: string) => waitForChat(browser, chatId, isOver);
const countPictures = async (): Promise<number> => {
  const [rows] = await corePool.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM core.agent_images");
  return Number(rows[0]!.n);
};

describe("the pictures of a message", () => {
  test("a chat deleted while a picture is on its way answers as one that is not there", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const insert = pictureModel.insertPicture;
    const spy = vi.spyOn(pictureModel, "insertPicture").mockImplementation(async (...args) => {
      await asToken(agent.delete(`/api/ai/chats/${chat}`), browser.gm.token).set(browser.headers).expect(204);
      return insert(...args);
    });
    try {
      expect((await add(browser, chat, PNG)).status).toBe(404);
    } finally {
      spy.mockRestore();
    }
  });

  test("reach the agent once, though the message is sent twice, and are read back behind the lock only", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const pictures = [await added(browser, chat), await added(browser, chat, GIF), await added(browser, chat, WEBP)];
    const id = randomUUID();
    await post(browser, chat, pictures, "say: one", id).expect(204);
    await post(browser, chat, pictures, "say: one", id).expect(204);
    const after = await over(browser, chat);
    await post(browser, chat, pictures, "say: one", id).expect(204);
    const prompts = await desk.scripted.log("prompt");
    expect(prompts.map(prompt => prompt.pictures)).toEqual([[
      { mimeType: "image/png", bytes: PNG.length }, { mimeType: "image/gif", bytes: GIF.length }, { mimeType: "image/webp", bytes: WEBP.length },
    ]]);
    expect(after.messages[0]).toMatchObject({ pictures: pictures.map(picture => ({ id: picture, name: "map.png" })) });
    expect(JSON.stringify(after)).not.toContain(PNG.toString("base64"));

    const route = `/api/ai/chats/${chat}/pictures/${pictures[0]}`;
    const read = await browser.get(route).expect(200);
    expect(read.headers).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": "private, no-store" });
    expect(Buffer.from(read.body as Buffer)).toEqual(PNG);
    const player = await createPlayer();
    await asToken(agent.get(route), player.token).set(browser.headers).expect(403);
    await asToken(agent.get(route), browser.gm.token).set("Origin", browser.headers.Origin).expect(403);
    await asToken(agent.post(`/api/ai/chats/${chat}/pictures`), browser.gm.token).set("Origin", browser.headers.Origin).set("Content-Type", "image/png").send(PNG).expect(403);
  });

  test("a picture alone is a message", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    await post(browser, chat, [await added(browser, chat)], "").expect(204);
    const after = await over(browser, chat);
    expect(after.title).toBe("Picture");
    expect(lastAnswer(after).state).toBe("done");
  });

  test("are judged by their bytes and their size, not by their name", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    for (const bytes of ["<html><script>alert(1)</script>", "<svg xmlns='http://www.w3.org/2000/svg'/>", "%PDF-1.7", "GIF89a"]) {
      const { status } = await add(browser, chat, Buffer.from(bytes));
      expect({ bytes, status }).toEqual({ bytes, status: 400 });
    }
    await add(browser, chat, PNG.subarray(0, 20)).expect(400);
    await add(browser, chat, PNG, "x.svg", "text/plain").expect(400);
    await add(browser, chat, Buffer.alloc(5 * 1024 * 1024 + 1, 1)).expect(413);
    expect(await countPictures()).toBe(0);
    // A true picture under a wrong type is kept as what it is.
    const id = await added(browser, chat, GIF);
    expect((await browser.get(`/api/ai/chats/${chat}/pictures/${id}`).expect(200)).headers["content-type"]).toBe("image/gif");
  });

  test("an eleventh, one of another chat and one of another GM are refused", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const other = await newChat(browser);
    const stranger = await openAiBrowser();
    const strangers = await newChat(stranger);
    const eleven = [];
    for (let index = 0; index < 11; index += 1) eleven.push(await added(browser, chat));
    await post(browser, chat, eleven).expect(400);
    await post(browser, other, [eleven[0]!]).expect(400);
    await post(stranger, strangers, [eleven[0]!]).expect(400);
    await post(stranger, chat, [eleven[0]!]).expect(404);
    await stranger.get(`/api/ai/chats/${chat}/pictures/${eleven[0]}`).expect(404);
    await stranger.get(`/api/ai/chats/${strangers}/pictures/${eleven[0]}`).expect(404);
    await browser.get(`/api/ai/chats/${other}/pictures/${eleven[0]}`).expect(404);
    await add(stranger, chat, PNG).expect(404);
    expect((await readChat(browser, chat)).messages).toEqual([]);
    expect(await desk.scripted.log("prompt")).toEqual([]);
  });

  test("go with their chat, and one that was never sent goes after a day", async () => {
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const sent = await added(browser, chat);
    await post(browser, chat, [sent]).expect(204);
    await over(browser, chat);
    const unsent = await added(browser, chat);
    await corePool.execute("UPDATE core.agent_images SET created_at = created_at - INTERVAL 25 HOUR");
    await newChat(browser);
    await browser.get(`/api/ai/chats/${chat}/pictures/${sent}`).expect(200);
    await browser.get(`/api/ai/chats/${chat}/pictures/${unsent}`).expect(404);

    await asToken(agent.delete(`/api/ai/chats/${chat}`), browser.gm.token).set(browser.headers).expect(204);
    expect(await countPictures()).toBe(0);
    await add(browser, chat, PNG).expect(404);
  });

  test("cannot be added for an agent that takes none, which says why", async () => {
    await desk.scripted.behave({ takesPictures: false });
    const browser = await openAiBrowser();
    const chat = await newChat(browser);
    const early = await added(browser, chat);
    // Its program has not run yet: the answer says it.
    await post(browser, chat, [early]).expect(204);
    expect(lastAnswer(await over(browser, chat)).notice?.message).toBe("Claude takes no pictures.");
    expect(await desk.scripted.log("prompt")).toEqual([]);
    await closeRuntimes();
    const refused = await post(browser, chat, [early], "say: two").expect(400);
    expect(refused.body).toMatchObject({ message: "Claude takes no pictures." });
    expect((await add(browser, chat, PNG).expect(400)).body).toMatchObject({ message: "Claude takes no pictures." });
  });
});
