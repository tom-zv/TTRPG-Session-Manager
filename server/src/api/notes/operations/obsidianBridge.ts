/**
 * The one door to Obsidian: its command line, which moves a file and repairs the links to it. Only
 * **Check connection**, a preview and a commit may come here, because a command starts the desktop app
 * when it does not run.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import type { LinkFormat } from "./plan.js";

/** How long Obsidian may take. Tests with a program that hangs make these shorter. */
export const bridgeTiming = { connectMs: 10_000, moveMs: 30_000 };
/** A desktop app that has to start first answers with nothing useful for a while. */
const CONNECT_ATTEMPTS = 6;
const CONNECT_PAUSE_MS = 1000;
const MAX_OUTPUT_BYTES = 64 * 1024;

const setting = (name: string): string | null => process.env[name]?.trim() || null;

interface Selection {
  cli: string;
  vault: string;
}

type Selected = { selection: Selection } | { problem: string };

const NOT_SET = "Moving and renaming needs Obsidian, which repairs the links. Set NOTES_OBSIDIAN_CLI and NOTES_OBSIDIAN_VAULT in server/.env, then restart the server";

/** What `server/.env` says, checked without starting anything. */
async function readSelection(): Promise<Selected> {
  const cli = setting("NOTES_OBSIDIAN_CLI");
  const vault = setting("NOTES_OBSIDIAN_VAULT");
  if (cli === null || vault === null) return { problem: NOT_SET };
  if (!path.isAbsolute(cli)) return { problem: "NOTES_OBSIDIAN_CLI must be an absolute path" };
  if (!(await fs.stat(cli).then(stats => stats.isFile(), () => false))) {
    return { problem: "The Obsidian command line program set in NOTES_OBSIDIAN_CLI cannot be found" };
  }
  return { selection: { cli, vault } };
}

/** The vault's own settings, which decide whether and how links are repaired. */
async function readLinkFormat(root: string): Promise<{ format: LinkFormat } | { problem: string }> {
  let settings: unknown;
  try {
    settings = JSON.parse(await fs.readFile(path.join(root, ".obsidian", "app.json"), "utf8"));
  } catch {
    settings = null;
  }
  const read = (key: string): unknown =>
    (typeof settings === "object" && settings !== null ? Reflect.get(settings, key) : undefined);
  if (read("alwaysUpdateLinks") !== true) {
    return { problem: "Turn on “Automatically update internal links” in Obsidian, under Settings, Files and links. Without it Obsidian asks on the desktop each time" };
  }
  const format = read("newLinkFormat") ?? "shortest";
  if (format === "shortest" || format === "absolute") return { format };
  return { problem: "Obsidian writes links as relative paths, which Notes cannot follow. Choose another “New link format” under Settings, Files and links" };
}

/** Why Obsidian cannot be used here, as far as that is known without asking it; null when it may work. */
export async function bridgeProblem(root: string): Promise<string | null> {
  const selected = await readSelection();
  if ("problem" in selected) return selected.problem;
  const format = await readLinkFormat(root);
  return "problem" in format ? format.problem : null;
}

type Answer = { text: string } | { failure: "timeout" | "broken" };

function run({ cli, vault }: Selection, args: string[], timeout: number): Promise<Answer> {
  return new Promise(resolve => {
    const child = execFile(cli, [`vault=${vault}`, ...args], {
      // Obsidian reads its last argument as a file to open when that exists from where the app was
      // started. A folder of WSL counts as existing whatever the name, so it must not start there.
      cwd: path.dirname(cli),
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    }, (err, stdout) => {
      if (err?.killed) resolve({ failure: "timeout" });
      // Obsidian.com ends with 0 whatever happened. Anything else never reached Obsidian.
      else if (err) resolve({ failure: "broken" });
      else resolve({ text: stdout.replace(/\r/g, "").trim() });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end();
  });
}

/** A path as Obsidian on Windows gives it, as this server sees the same place. */
async function toServerPath(answer: string): Promise<string | null> {
  if (process.platform === "win32" || answer.startsWith("/")) return answer;
  if (!/^[A-Za-z]:\\/.test(answer) && !answer.startsWith("\\\\")) return null;
  return new Promise(resolve => {
    execFile("wslpath", ["-u", answer], { timeout: bridgeTiming.connectMs }, (err, stdout) => resolve(err ? null : stdout.trim()));
  });
}

async function isSameFolder(a: string, b: string): Promise<boolean> {
  try {
    const [one, other] = await Promise.all([fs.stat(a, { bigint: true }), fs.stat(b, { bigint: true })]);
    return one.isDirectory() && one.dev === other.dev && one.ino === other.ino && one.ino !== 0n
      || await fs.realpath(a) === await fs.realpath(b);
  } catch {
    return false;
  }
}

export interface Bridge {
  format: LinkFormat;
  /** Moves one file. Null when Obsidian confirmed exactly this move, else why not. */
  move: (from: string, to: string) => Promise<MoveFailure | null>;
}

export interface MoveFailure {
  message: string;
  /** Obsidian refused, so nothing more will come. Otherwise it may still act. */
  refused: boolean;
}

function connectFailure(answer: Answer): string {
  if ("failure" in answer) {
    return answer.failure === "timeout" ? "Obsidian does not answer. Look whether it shows a question on the desktop" : "The Obsidian command line program could not be run";
  }
  if (answer.text.startsWith("Vault not found")) return "Obsidian does not know the vault set in NOTES_OBSIDIAN_VAULT";
  if (/command line interface is not enabled/i.test(answer.text)) return "Turn on the command line interface in Obsidian, under Settings, General, Advanced";
  if (/unable to find Obsidian/i.test(answer.text)) return "Obsidian does not run and could not be started";
  return "Obsidian gave an answer that Notes does not understand. Restart Obsidian from Windows and try again";
}

/** Asks Obsidian for its vault and uses it only when that is the folder at `root`. */
export async function connect(root: string): Promise<Bridge | { problem: string }> {
  const selected = await readSelection();
  if ("problem" in selected) return selected;
  const format = await readLinkFormat(root);
  if ("problem" in format) return format;
  const { selection } = selected;

  let answer: Answer = { failure: "broken" };
  let place: string | null = null;
  for (let attempt = 1; attempt <= CONNECT_ATTEMPTS && place === null; attempt++) {
    if (attempt > 1) await new Promise(resolve => setTimeout(resolve, CONNECT_PAUSE_MS));
    answer = await run(selection, ["vault", "info=path"], bridgeTiming.connectMs);
    if ("failure" in answer) break;
    place = await toServerPath(answer.text);
    if (answer.text !== "" && !/unable to find Obsidian/i.test(answer.text)) break;
  }
  if (place === null) return { problem: connectFailure(answer) };
  if (!(await isSameFolder(place, root))) {
    return { problem: "Obsidian has another vault under the name set in NOTES_OBSIDIAN_VAULT than the one Notes shows" };
  }

  return {
    format: format.format,
    move: async (from, to) => {
      const moved = await run(selection, ["move", `path=${from}`, `to=${to}`], bridgeTiming.moveMs);
      if ("failure" in moved) {
        return moved.failure === "timeout"
          ? { message: "Obsidian did not answer in time", refused: false }
          : { message: "The Obsidian command line program stopped", refused: false };
      }
      if (moved.text === `Moved: ${from} -> ${to}`) return null;
      if (moved.text.startsWith("Vault not found")) return { message: "Obsidian closed the vault", refused: true };
      if (/^Error: Destination file already exists/i.test(moved.text)) return { message: `Obsidian found something at ${to}`, refused: true };
      if (moved.text.startsWith("Error:")) {
        console.error("Notes: Obsidian refused a move.", moved.text);
        return { message: `Obsidian refused to move ${from}`, refused: true };
      }
      return { message: `Obsidian did not confirm the move of ${from}`, refused: false };
    },
  };
}
