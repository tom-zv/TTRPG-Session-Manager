import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";

/** All an agent's program gets of the server's environment. Never add to it from `server/.env`: that holds the database password. */
const PASSED_ON = ["HOME", "PATH", "USER", "LANG", "SHELL", "TMPDIR"];

export const agentEnvironment = (own: Record<string, string>): Record<string, string> => ({
  ...Object.fromEntries(PASSED_ON.flatMap(name => (process.env[name] ? [[name, process.env[name]]] : []))),
  ...own,
});

/** The absolute path of a program, given by its path or looked for in PATH; null when it is not there. Starts nothing. */
export function findProgram(name: string): string | null {
  const candidates = name.includes("/") ? [name] : (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map(folder => path.join(folder, name));
  return candidates.find(candidate => {
    try {
      accessSync(candidate, constants.X_OK);
      return path.isAbsolute(candidate) && statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}
