import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AiChatSnapshot } from "shared/domain/ai/chat.js";
import { corePool } from "src/db.js";
import { isOver, lastAnswer, openAiBrowser, readChat, send, setUpAiDesk, textOf, waitForChat, type AiDesk } from "../../support/aiChat.js";
import { isAlive } from "../../support/scriptedAgent.js";

const childFile = fileURLToPath(new URL("../../fixtures/aiServerChild.ts", import.meta.url));
let desk: AiDesk;
let child: ChildProcess | null = null;
beforeEach(async () => { desk = await setUpAiDesk(); });
afterEach(async () => {
  child?.kill("SIGKILL");
  await desk.clear();
});

test.each(["SIGKILL", "SIGTERM"] as const)("an answer cut off by the server's end (%s) is kept so far, leaves no program, and the chat goes on", async signal => {
  child = fork(childFile, { cwd: path.resolve(childFile, "../../.."), execArgv: ["--import", "tsx"], env: process.env });
  const [port] = await once(child, "message") as [number];
  const browser = await openAiBrowser();
  const headers = { ...browser.headers, Authorization: `Bearer ${browser.gm.token}`, "Content-Type": "application/json" };
  // Through the other server: this one would keep what it made in memory.
  const post = (route: string, body: object) => fetch(`http://127.0.0.1:${port}/api/ai/${route}`, { method: "POST", headers, body: JSON.stringify(body) });
  const { chat: { id: chat } } = await (await post("chats", { area: "notes" })).json() as AiChatSnapshot;
  const sent = await post(`chats/${chat}/prompts`, { id: randomUUID(), text: "say: The guild\nwait: 1500\nsay: owns\nhang" });
  expect(sent.status).toBe(204);
  await vi.waitFor(async () => {
    const [rows] = await corePool.query("SELECT content FROM core.agent_messages WHERE role = 'answer'");
    // A clean end stores the rest itself. After a kill only what was stored once a second is there.
    expect(JSON.stringify(rows)).toContain(signal === "SIGKILL" ? "owns" : "The guild");
  }, 8000);
  const { pid } = (await desk.scripted.log("start"))[0]!;
  child.kill(signal);
  await once(child, "exit");
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 5000);

  // The next server is this process.
  const { chat: found } = (await browser.get(`/api/ai/chats/${chat}`).expect(200)).body as AiChatSnapshot;
  expect(found.state).toBe("idle");
  expect(lastAnswer(found).state).toBe("interrupted");
  expect(textOf(lastAnswer(found))).toMatch(/^The guild/);
  await send(browser, chat, "say: Go on").expect(204);
  await waitForChat(browser, chat, isOver);
  expect(textOf(lastAnswer(await readChat(browser, chat)))).toBe("Go on");
  // The provider's own conversation goes on: nothing is told again.
  expect(await desk.scripted.log("resume")).toHaveLength(1);
  expect((await desk.scripted.log("prompt")).at(-1)?.texts).toEqual(["say: Go on"]);
});
