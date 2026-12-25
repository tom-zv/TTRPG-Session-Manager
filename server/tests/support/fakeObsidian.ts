import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const program = fileURLToPath(new URL("../fixtures/fakeObsidian.mjs", import.meta.url));

export interface Behaviour {
  /** The only answer to every command, or no answer at all. */
  connection?: "hang" | (string & {});
  /** A vault path other than the real one. */
  reportedPath?: string;
  format?: "absolute";
  /** What happens at the nth move, counted over the life of the program. */
  trouble?:
    /** Nothing moves: an error, no answer, a dead program, or a confirmation all the same. */
    | { move: number; what: "refuse" | "hang" | "die" | "lie" }
    /** The file moves: without link repair, with the repair after the answer, or without an answer. */
    | { move: number; what: "stop-half-way" | "late" | "hang-after" }
    /** The move works, and these files get another content. */
    | { move: number; what: "write"; files: Record<string, string> };
}

export interface FakeObsidian {
  /** For `NOTES_OBSIDIAN_CLI` and `NOTES_OBSIDIAN_VAULT`. */
  env: { NOTES_OBSIDIAN_CLI: string; NOTES_OBSIDIAN_VAULT: string };
  behave: (behaviour: Behaviour) => Promise<void>;
  /** The moves it was asked for. */
  moves: () => Promise<[from: string, to: string][]>;
}

/** Puts a stand-in for Obsidian in `folder`, paired with `vault`, whose settings let it repair links. */
export async function installFakeObsidian(folder: string, vault: string): Promise<FakeObsidian> {
  const cli = path.join(folder, "obsidian.mjs");
  const name = "Test vault";
  await fs.mkdir(folder, { recursive: true });
  await fs.copyFile(program, cli);
  await fs.chmod(cli, 0o755);
  await fs.mkdir(path.join(vault, ".obsidian"), { recursive: true });
  await fs.writeFile(path.join(vault, ".obsidian/app.json"), JSON.stringify({ alwaysUpdateLinks: true }));
  const behave = (behaviour: Behaviour) =>
    fs.writeFile(path.join(folder, "behaviour.json"), JSON.stringify({ vault, name, ...behaviour }));
  await behave({});
  return {
    env: { NOTES_OBSIDIAN_CLI: cli, NOTES_OBSIDIAN_VAULT: name },
    behave,
    moves: async () => {
      const log = await fs.readFile(path.join(folder, "moves.log"), "utf8").catch(() => "");
      return log.split("\n").filter(Boolean).map(line => JSON.parse(line) as [string, string]);
    },
  };
}
