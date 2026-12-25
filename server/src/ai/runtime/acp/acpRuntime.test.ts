import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installScriptedAgent, isAlive, type ScriptedAgent } from "../../../../tests/support/scriptedAgent.js";
import type { AgentRuntime, AgentUpdate } from "../agentRuntime.js";
import { agentEnvironment } from "../programs.js";
import { createAcpRuntime } from "./acpRuntime.js";

let folder: string;
let agent: ScriptedAgent;
let runtime: AgentRuntime;

const makeRuntime = (timings = {}) => createAcpRuntime(
  () => ({ path: agent.command, args: [], env: agentEnvironment({}), mode: "auto", askMode: "default" }),
  { startMs: 10_000, stopMs: 5000, idleMs: 60_000, ...timings },
);
const request = () => ({ folder, instructions: ["Write wikilinks."] });

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), "scripted-agent-"));
  agent = await installScriptedAgent(folder);
  runtime = makeRuntime();
});
afterEach(async () => {
  await runtime.close();
  await fs.rm(folder, { recursive: true, force: true });
});

/** Runs a turn and gives what it told, up to now. */
function start(sessionId: string, text: string) {
  const updates: AgentUpdate[] = [];
  return { updates, end: runtime.prompt(sessionId, [text], update => { updates.push(update); }) };
}
const said = (updates: AgentUpdate[]) => updates.map(update => (update.type === "text" ? update.text : "")).join("").trim();
const question = async (updates: AgentUpdate[]) => vi.waitFor(() => {
  const asks = updates.find(update => update.type === "asks");
  if (asks?.type !== "asks") throw new Error("no question yet");
  return asks.approval;
}, 5000);

describe("a session", () => {
  it("starts in the wanted mode, with its instructions, and answers", async () => {
    const session = await runtime.open(request());
    expect(session.model).toEqual({ name: "Scripted Large", effort: "High" });
    const { updates, end } = start(session.id, "think: hm\nsay: Hello\nrun: ls");
    expect(await end).toBe("done");
    expect(said(updates)).toBe("Hello");
    expect(updates.map(({ type }) => type)).toEqual(["thinking", "text", "tool", "tool", "usage"]);
    expect(await agent.log("option")).toMatchObject([{ params: { configId: "mode", value: "auto" } }]);
    expect((await agent.log("new"))[0]?.params.systemPrompt).toMatchObject({ mode: "append", content: [{ text: "Write wikilinks." }] });
  });

  it("tells its instructions with the first message to an agent that takes no system prompt", async () => {
    await agent.behave({ takesSystemPrompt: false });
    const { id } = await runtime.open(request());
    await start(id, "say: one").end;
    await start(id, "say: two").end;
    expect((await agent.log("prompt")).map(({ texts }) => texts)).toEqual([["Write wikilinks.", "say: one"], ["say: two"]]);
  });

  it("goes on after a restart, in the same mode, unless the agent forgot it", async () => {
    const { id } = await runtime.open(request());
    await runtime.close();
    expect(runtime.hasOpen(id)).toBe(false);
    await runtime.resume(id, request());
    expect(await start(id, "say: back").end).toBe("done");
    expect((await agent.log("option")).length).toBe(2);
    await runtime.close();
    await agent.forget();
    await expect(runtime.resume(id, request())).rejects.toMatchObject({ failure: "sessionGone" });
  });
});

describe("the program", () => {
  it("gets nothing of the server's environment but the listed names", async () => {
    vi.stubEnv("DB_PASSWORD", "secret");
    vi.stubEnv("AI_CLAUDE_COMMAND", "x");
    try {
      await runtime.open(request());
    } finally {
      vi.unstubAllEnvs();
    }
    const allowed = new Set(["HOME", "PATH", "USER", "LANG", "SHELL", "TMPDIR",
      // The shell of the stand-in adds these.
      "PWD", "OLDPWD", "SHLVL", "_"]);
    expect(Object.keys((await agent.log("start"))[0]!.env).filter(name => !allowed.has(name))).toEqual([]);
  });

  it("serves all sessions as one, and ends when it was idle for long enough", async () => {
    runtime = makeRuntime({ idleMs: 150 });
    const [one, two] = await Promise.all([runtime.open(request()), runtime.open(request())]);
    await Promise.all([start(one.id, "wait: 400").end, start(two.id, "say: x").end]);
    const starts = await agent.log("start");
    expect(starts).toHaveLength(1);
    await vi.waitFor(() => expect(isAlive(starts[0]!.pid)).toBe(false), 5000);
    expect(runtime.isRunning()).toBe(false);
  });

  it("says what it wrote last when it crashes, and starts again for the next session", async () => {
    const { id } = await runtime.open(request());
    const { updates, end } = start(id, "say: so far\ncrash");
    await expect(end).rejects.toMatchObject({ failure: "crashed", detail: "scripted agent: fell over" });
    expect(said(updates)).toBe("so far");
    await runtime.resume(id, request());
    expect(await start(id, "say: again").end).toBe("done");
  });

  it("fails by kind when it is missing, cannot start, stays silent or is signed out", async () => {
    await agent.behave({ start: "crash" });
    await expect(runtime.open(request())).rejects.toMatchObject({ failure: "crashed", detail: expect.stringContaining("no such luck") });
    await agent.behave({ signedOut: true });
    await expect(runtime.open(request())).rejects.toMatchObject({ failure: "signedOut" });
    await runtime.close();

    runtime = makeRuntime({ startMs: 700 });
    await agent.behave({ start: "hang" });
    await expect(runtime.open(request())).rejects.toMatchObject({ failure: "silent" });
    const { pid } = (await agent.log("start")).at(-1)!;
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 5000);

    await fs.rm(agent.command);
    await expect(runtime.open(request())).rejects.toMatchObject({ failure: "missing" });
  });
});

describe("questions and stopping", () => {
  it("passes an answer on once", async () => {
    const { id } = await runtime.open(request());
    const { updates, end } = start(id, "ask: rm -r x");
    const { id: approval } = await question(updates);
    expect(runtime.answer(id, approval, "other")).toBe(false);
    expect(runtime.answer(id, approval, "once")).toBe(true);
    expect(runtime.answer(id, approval, "once")).toBe(false);
    expect(await end).toBe("done");
    expect(await agent.log("answered")).toMatchObject([{ outcome: { outcome: "selected", optionId: "once" } }]);
  });

  it("withdraws a question when it stops", async () => {
    const { id } = await runtime.open(request());
    const { updates, end } = start(id, "ask: ls");
    const { id: approval } = await question(updates);
    runtime.cancel(id);
    expect(await end).toBe("stopped");
    expect(runtime.answer(id, approval, "once")).toBe(false);
    await vi.waitFor(async () => expect(await agent.log("answered")).toMatchObject([{ outcome: { outcome: "cancelled" } }]));
  });

  it("ends a program that ignores a stop, without the turns of others", async () => {
    runtime = makeRuntime({ stopMs: 200 });
    const [deaf, other] = await Promise.all([runtime.open(request()), runtime.open(request())]);
    const { end } = start(deaf.id, "ignore");
    const { updates, end: otherEnd } = start(other.id, "wait: 900\nsay: finished");
    runtime.cancel(deaf.id);
    expect(await end).toBe("stopped");
    expect(await otherEnd).toBe("done");
    expect(said(updates)).toBe("finished");
    const { pid } = (await agent.log("start"))[0]!;
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 5000);
    await runtime.resume(deaf.id, request());
    expect(await agent.log("start")).toHaveLength(2);
  });

  it("keeps the turns of others when a stopped one is answered late, and tells when that one is really over", async () => {
    runtime = makeRuntime({ stopMs: 200 });
    const [late, other] = await Promise.all([runtime.open(request()), runtime.open(request())]);
    const { end } = start(late.id, "late: 700");
    const { updates, end: otherEnd } = start(other.id, "wait: 1400\nsay: finished");
    runtime.cancel(late.id);
    expect(await end).toBe("stopped");
    let isQuiet = false;
    const quiet = runtime.whenQuiet(late.id).then(() => { isQuiet = true; });
    await new Promise(resolve => { setTimeout(resolve, 100); });
    expect(isQuiet).toBe(false);
    await quiet;
    expect(said(updates)).toBe("");
    expect(await otherEnd).toBe("done");
    expect(said(updates)).toBe("finished");
    const { pid } = (await agent.log("start"))[0]!;
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), 5000);
  });
});
