/*
 * Stands in for an agent's program. It speaks the same protocol and does what the message says, one
 * order a line:
 *
 *   say: text            think: text          wait: milliseconds
 *   plan: a, b           edit: path | text    (adds the text to the file)
 *   run: command         ask: command         (asks first; both only pretend)
 *   change: path | text  (as `edit`; in the asking mode it asks first, and leaves out the call's kind)
 *   shell: path | text   remove: path         (as `edit` and as a deletion, by a command that names no note)
 *   crash                hang                 (until it is stopped)
 *   ignore               (goes on after a stop)
 *   late: milliseconds   (goes on after a stop for so long, and then answers)
 *
 * It offers three models: `large` (effort and a fast switch), `small` (fewer efforts, no switch) and `locked`,
 * which it refuses to be set to. What was set is gone after a resume. It tells two commands after a session.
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
const EFFORTS = { large: ["low", "medium", "high"], small: ["low", "high"], locked: ["low", "high"] };
const DEFAULT_EFFORT = { large: "high", small: "low", locked: "low" };
const MODEL_NAMES = { large: "Scripted Large", small: "Scripted Small", locked: "Scripted Locked" };
const EFFORT_NAMES = { low: "Low", medium: "Medium", high: "High" };
/** By session, only as long as the program runs: a resumed session has the defaults again. */
const chosen = new Map();
const stateOf = sessionId => chosen.get(sessionId) ?? { mode: "default", model: "large", effort: "high", fast: false };
const configOptions = sessionId => {
  const { mode, model, effort, fast } = stateOf(sessionId);
  const select = (id, name, category, currentValue, values, names) =>
    ({ id, name, category, type: "select", currentValue, options: values.map(value => ({ value, name: names[value] })) });
  return [
    select("mode", "Mode", "mode", mode, behaviour().modes ?? ["default", "auto"], { default: "Ask", auto: "Auto", "read-only": "Read-only", agent: "Auto review" }),
    select("model", "Model", "model", model, behaviour().models ?? ["large", "small", "locked"], MODEL_NAMES),
    select("effort", "Effort", "thought_level", effort, EFFORTS[model], EFFORT_NAMES),
    ...(model === "large" ? [{ id: "fast", name: "Fast mode", type: "boolean", currentValue: fast }] : []),
  ];
};
const COMMANDS = [
  { name: "compact", description: "Make the conversation shorter" },
  { name: "review", description: "Look over a note", input: { hint: "the note to look over" } },
];

/** Ends the turn as Codex does after a refusal: as cancelled, though nobody stopped it. */
class Quit extends Error {}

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
    case "change": {
      const [name, text] = rest.split("|").map(part => part.trim());
      const file = path.join(cwd, name);
      const { isVague } = behaviour();
      await call(id, { title: `Edit ${file}`, ...(!isVague && { kind: "edit" }), status: "pending", locations: [{ path: file }] }, true);
      const before = fs.readFileSync(file, "utf8");
      if (["default", "read-only"].includes(stateOf(sessionId).mode)) {
        const { outcome } = await client.request("session/request_permission", {
          sessionId, toolCall: { toolCallId: id, ...(isVague && { content: [{ type: "diff", path: file, oldText: before, newText: `${before}${text}\n` }] }) },
          options: [{ optionId: "once", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Deny", kind: "reject_once" }],
        });
        log({ what: "answered", outcome });
        if (outcome.outcome !== "selected" || outcome.optionId === "no") {
          if (behaviour().quitsWhenRefused) throw new Quit();
          return call(id, { status: "failed" });
        }
      }
      fs.appendFileSync(file, `${text}\n`);
      return call(id, { status: "completed" });
    }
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
      if (!isAllowed && behaviour().quitsWhenRefused) throw new Quit();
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

const ORDER = /^(?:(?:say|think|wait|plan|edit|change|shell|remove|run|ask|late):|(?:crash|hang|ignore)$)/;

/** What the user wrote, without what the app puts around it. */
const userText = prompt => prompt.flatMap(({ type, text }) => (type === "text" && !text.startsWith("<") && !text.startsWith("For this message, do not create") ? [text] : [])).at(-1) ?? "";

const refuse = () => {
  if (behaviour().signedOut) throw acp.RequestError.authRequired();
};
const newSession = (sessionId, cwd, client) => {
  writeSessions({ ...readJson("sessions.json", {}), [sessionId]: { cwd } });
  chosen.delete(sessionId);
  // In their own time, after the session.
  setTimeout(() => void client.notify("session/update", { sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: COMMANDS } }), 10);
  return { configOptions: configOptions(sessionId) };
};

acp.agent({ name: "scripted" })
  .onRequest("initialize", async () => {
    if (behaviour().start === "hang") await new Promise(() => {});
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: {
        sessionCapabilities: { resume: {}, ...(behaviour().takesSystemPrompt !== false && { systemPrompt: {} }) },
        promptCapabilities: { image: behaviour().takesPictures !== false },
      },
    };
  })
  .onRequest("session/new", ({ params, client }) => {
    refuse();
    const sessionId = randomUUID();
    log({ what: "new", sessionId, params });
    return { sessionId, ...newSession(sessionId, params.cwd, client) };
  })
  .onRequest("session/resume", ({ params, client }) => {
    refuse();
    log({ what: "resume", params });
    if (!readJson("sessions.json", {})[params.sessionId]) throw acp.RequestError.resourceNotFound(params.sessionId);
    return newSession(params.sessionId, params.cwd, client);
  })
  .onRequest("session/set_config_option", async ({ params }) => {
    log({ what: "option", params });
    await wait(behaviour().optionMs ?? 0);
    const { sessionId, configId, value } = params;
    const state = stateOf(sessionId);
    if (configId === "model" && value === "locked") throw acp.RequestError.invalidParams("This model is not for you");
    // Another model starts with its own effort.
    const next = configId === "model" ? { ...state, model: value, effort: DEFAULT_EFFORT[value] } : { ...state, [configId]: value };
    chosen.set(sessionId, next);
    return { configOptions: configOptions(sessionId) };
  })
  .onNotification("session/cancel", ({ params }) => {
    log({ what: "cancel", params });
    stops.get(params.sessionId)?.abort();
  })
  .onRequest("session/prompt", async ({ params, client }) => {
    refuse();
    const { sessionId, prompt } = params;
    const { mode, model, effort, fast } = stateOf(sessionId);
    const pictures = prompt.filter(({ type }) => type === "image").map(({ mimeType, data }) => ({ mimeType, bytes: Buffer.from(data, "base64").length }));
    log({ what: "prompt", sessionId, texts: prompt.flatMap(({ type, text }) => (type === "text" ? [text] : [])), mode, model, effort, fast, pictures });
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
      if (stop.signal.aborted || error instanceof Quit) return { stopReason: "cancelled" };
      throw error;
    } finally {
      stops.delete(sessionId);
    }
  })
  .connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
  .closed.finally(() => { if (!isStubborn) process.exit(0); });
