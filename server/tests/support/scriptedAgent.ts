import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** Under the server, so that it finds the protocol's package there. */
const program = fileURLToPath(new URL("../fixtures/scriptedAgent.mjs", import.meta.url));

export interface AgentBehaviour {
  start?: "crash" | "hang";
  signedOut?: boolean;
  takesSystemPrompt?: boolean;
  /** Does not end when it is told to, only when it is killed. */
  stubborn?: boolean;
  /** Which of `large`, `small` and `locked` it offers. */
  models?: string[];
  takesPictures?: boolean;
  /** The modes it offers, `default` and `auto` when left out. It asks in `default` and in `read-only`. */
  modes?: string[];
  /** Ends its turn as cancelled when its `change` or `ask` is refused, as Codex does, and leaves the call as it was. */
  quitsWhenRefused?: boolean;
  /** Its `change` tells no kind, and asks with the whole text before and after. */
  isVague?: boolean;
  /** How long setting an option takes. */
  optionMs?: number;
  /** How long a word of the long answer, and a pretended command, take. */
  wordMs?: number;
  runMs?: number;
}

export type AgentLogEntry =
  | { what: "start"; pid: number; env: Record<string, string> }
  | { what: "new"; sessionId: string; params: { cwd: string; systemPrompt?: { mode: string; content: { text: string }[] } } }
  | { what: "resume"; params: { sessionId: string; systemPrompt?: { mode: string; content: { text: string }[] } } }
  | { what: "option"; params: { sessionId: string; configId: string; value: string | boolean } }
  | { what: "cancel"; params: { sessionId: string } }
  | { what: "answered"; outcome: { outcome: string; optionId?: string } }
  | {
    what: "prompt"; sessionId: string; texts: string[]; mode: string; model: string; effort: string; fast: boolean;
    pictures: { mimeType: string; bytes: number }[];
  };

export interface ScriptedAgent {
  /** For `AI_CLAUDE_COMMAND` or its like. */
  command: string;
  behave: (behaviour: AgentBehaviour) => Promise<void>;
  /** Makes it lose every conversation it had. */
  forget: () => Promise<void>;
  log: <What extends AgentLogEntry["what"]>(what: What) => Promise<Extract<AgentLogEntry, { what: What }>[]>;
}

/** Puts a stand-in for an agent's program in `folder`; `fixtures/scriptedAgent.mjs` says what it understands. */
export async function installScriptedAgent(folder: string): Promise<ScriptedAgent> {
  const command = path.join(folder, "agent");
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(command, `#!/bin/sh\nexec "${process.execPath}" "${program}" "${folder}"\n`, { mode: 0o755 });
  return {
    command,
    behave: behaviour => fs.writeFile(path.join(folder, "behaviour.json"), JSON.stringify(behaviour)),
    forget: () => fs.rm(path.join(folder, "sessions.json"), { force: true }),
    log: async what => {
      const read = () => fs.readFile(path.join(folder, "log.jsonl"), "utf8").catch(() => "");
      let text = await read();
      // A read beside a write can end inside the last line. Wait for its newline, at most a second.
      for (let tries = 0; tries < 100 && text && !text.endsWith("\n"); tries += 1) {
        await setTimeout(10);
        text = await read();
      }
      const entries = text.split("\n").filter(Boolean).map(line => JSON.parse(line) as AgentLogEntry);
      return entries.filter((entry): entry is Extract<AgentLogEntry, { what: typeof what }> => entry.what === what);
    },
  };
}

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
