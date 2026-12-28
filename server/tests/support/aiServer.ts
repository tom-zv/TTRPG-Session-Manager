import { fork } from "node:child_process";

/** The restart cases kill a real server. Give it the desk's vault, scripted programs and database. */
export function forkAiServer(extraEnv: Record<string, string> = {}) {
  return fork(new URL("../fixtures/aiServerChild.ts", import.meta.url), {
    cwd: new URL("../../", import.meta.url), execArgv: [], env: { ...process.env, ...extraEnv },
  });
}
