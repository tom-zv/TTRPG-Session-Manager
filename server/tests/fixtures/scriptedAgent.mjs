/*
 * Stands in for an agent's program. It speaks the same protocol and does what the message says, one
 * order a line:
 *
 *   say: text            think: text          wait: milliseconds
 *   plan: a, b           edit: path | text    (adds the text to the file)
 *   run: command         ask: command         (asks first; both only pretend)
 *   shell: path | text   remove: path         (as `edit` and as a deletion, by a command that names no note)
 *   crash                hang                 (until it is stopped)
 *   ignore               (goes on after a stop)
 *   late: milliseconds   (goes on after a stop for so long, and then answers)
 *
 * A message without any order gets a long answer, word by word. It is started with a folder, where
 * `behaviour.json` says how it starts, `sessions.json` what it remembers, and logs what it was given.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import * as acp from "@agentclientprotocol/sdk";

const folder = process.argv[2];
const readJson = (name, fallback) => {
  try { return JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")); } catch { return fallback; }
};
const log = entry => fs.appendFileSync(path.join(folder, "log.jsonl"), `${JSON.stringify(entry)}\n`);
const behaviour = () => readJson("behaviour.json", {});
const writeSessions = sessions => fs.writeFileSync(path.join(folder, "sessions.json"), JSON.stringify(sessions));

log({ what: "start", pid: process.pid, env: process.env });
if (behaviour().start === "crash") {
  console.error("scripted agent: cannot start\nno such luck");
  process.exit(3);
}

// Only a kill ends it then.
const isStubborn = behaviour().stubborn === true;
if (isStubborn) {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
}

const stops = new Map();
const configOptions = mode => [
  { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: mode, options: [{ value: "default", name: "Ask" }, { value: "auto", name: "Auto" }] },
  { id: "model", name: "Model", category: "model", type: "select", currentValue: "large", options: [{ value: "large", name: "Scripted Large" }] },
  { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high", name: "High" }] },
];

const LONG_ANSWER = `## What I found

The harbour of **Saltmere** has three factions. They meet in [[Saltmere]] every new moon.

| Faction | Leader | Wants |
| --- | --- | --- |
| Tide Guild | Mirela | The docks |
| Lantern Watch | Osric | Peace |

- The guild pays in salt.
- The watch pays in favours.

\`\`\`text
Dock 1: guild
Dock 2: watch
\`\`\`

Nothing else is written down about them yet.`;

async function follow(line, { sessionId, cwd, signal, client }) {
  const update = content => client.notify("session/update", { sessionId, update: content });
  const call = (id, fields, isNew = false) => update({ sessionUpdate: isNew ? "tool_call" : "tool_call_update", toolCallId: id, ...fields });
  const [, order, rest = ""] = /^(\w+)(?::\s*(.*))?$/.exec(line) ?? [];
  const id = randomUUID();
  switch (order) {
    case "say": return update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${rest} ` } });
    case "think": return update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: rest } });
    case "wait": return wait(Number(rest), undefined, { signal });
    case "plan": return update({ sessionUpdate: "plan", entries: rest.split(",").map((content, index) => ({ content: content.trim(), priority: "medium", status: index === 0 ? "in_progress" : "pending" })) });
    case "edit": {
      const [name, text] = rest.split("|").map(part => part.trim());
      const file = path.join(cwd, name);
      const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
      const after = `${before ?? ""}${text}\n`;
      await call(id, { title: `Edit ${file}`, kind: "edit", status: "in_progress", locations: [{ path: file }] }, true);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, after);
      return call(id, { status: "completed", content: [{ type: "diff", path: file, oldText: before, newText: after }] });
    }
    case "shell":
    case "remove": {
      const [name, text] = rest.split("|").map(part => part.trim());
      const file = path.join(cwd, name);
      await call(id, { title: "Run a script", kind: "execute", status: "in_progress", rawInput: { command: "./tidy.sh" } }, true);
      if (order === "remove") fs.rmSync(file);
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, `${text}\n`);
      }
      return call(id, { status: "completed" });
    }
    case "run":
      await call(id, { title: rest, kind: "execute", status: "in_progress", rawInput: { command: rest } }, true);
      await wait(behaviour().runMs ?? 20, undefined, { signal });
      return call(id, { status: "completed", content: [{ type: "content", content: { type: "text", text: `\`\`\`console\nran ${rest}\n\`\`\`` } }] });
    case "ask": {
      const { outcome } = await client.request("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: id, title: rest, kind: "execute", status: "pending", rawInput: { command: rest } },
        options: [
          { optionId: "always", name: "Always allow", kind: "allow_always" },
          { optionId: "once", name: "Allow", kind: "allow_once" },
          { optionId: "no", name: "Deny", kind: "reject_once" },
        ],
      });
      log({ what: "answered", outcome });
      if (outcome.outcome === "cancelled") return;
      const isAllowed = outcome.optionId !== "no";
      await call(id, { status: isAllowed ? "completed" : "failed", rawOutput: isAllowed ? `ran ${rest}` : "The user said no" });
      return update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: isAllowed ? "It ran. " : "Then not. " } });
    }
    case "crash":
      console.error("scripted agent: fell over");
      return process.exit(7);
    case "hang": return wait(2 ** 30, undefined, { signal });
    case "ignore": return new Promise(() => {});
    case "late": return wait(Number(rest));
    default: throw new Error(`unknown order: ${line}`);
  }
}

const ORDER = /^(?:(?:say|think|wait|plan|edit|shell|remove|run|ask|late):|(?:crash|hang|ignore)$)/;

/** What the user wrote, without what the app puts around it. */
const userText = prompt => prompt.map(({ text }) => text).filter(text => !text.startsWith("<")).at(-1) ?? "";

const refuse = () => {
  if (behaviour().signedOut) throw acp.RequestError.authRequired();
};
const newSession = (sessionId, cwd) => {
  writeSessions({ ...readJson("sessions.json", {}), [sessionId]: { cwd } });
  return { configOptions: configOptions("default") };
};

acp.agent({ name: "scripted" })
  .onRequest("initialize", async () => {
    if (behaviour().start === "hang") await new Promise(() => {});
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { sessionCapabilities: { resume: {}, ...(behaviour().takesSystemPrompt !== false && { systemPrompt: {} }) } },
    };
  })
  .onRequest("session/new", ({ params }) => {
    refuse();
    const sessionId = randomUUID();
    log({ what: "new", sessionId, params });
    return { sessionId, ...newSession(sessionId, params.cwd) };
  })
  .onRequest("session/resume", ({ params }) => {
    refuse();
    log({ what: "resume", params });
    if (!readJson("sessions.json", {})[params.sessionId]) throw acp.RequestError.resourceNotFound(params.sessionId);
    return newSession(params.sessionId, params.cwd);
  })
  .onRequest("session/set_config_option", ({ params }) => {
    log({ what: "option", params });
    return { configOptions: configOptions(params.configId === "mode" ? params.value : "auto") };
  })
  .onNotification("session/cancel", ({ params }) => {
    log({ what: "cancel", params });
    stops.get(params.sessionId)?.abort();
  })
  .onRequest("session/prompt", async ({ params, client }) => {
    refuse();
    const { sessionId, prompt } = params;
    log({ what: "prompt", sessionId, texts: prompt.map(({ text }) => text) });
    const stop = new AbortController();
    stops.set(sessionId, stop);
    const turn = { sessionId, cwd: readJson("sessions.json", {})[sessionId].cwd, signal: stop.signal, client };
    const text = userText(prompt);
    const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
    try {
      if (lines.some(line => ORDER.test(line))) {
        for (const line of lines) {
          stop.signal.throwIfAborted();
          await follow(line, turn);
        }
      } else {
        for (const word of LONG_ANSWER.match(/\S+\s*/g)) {
          await client.notify("session/update", { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: word } } });
          await wait(behaviour().wordMs ?? 2, undefined, { signal: stop.signal });
        }
      }
      await client.notify("session/update", { sessionId, update: { sessionUpdate: "usage_update", used: 24_000, size: 200_000 } });
      return { stopReason: stop.signal.aborted ? "cancelled" : "end_turn" };
    } catch (error) {
      if (stop.signal.aborted) return { stopReason: "cancelled" };
      throw error;
    } finally {
      stops.delete(sessionId);
    }
  })
  .connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
  .closed.finally(() => { if (!isStubborn) process.exit(0); });
