import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { stdin } from "node:process";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import type { WriteValidation } from "shared/domain/writeValidation.js";

interface CompendiumImport<T> {
  kind: "entity" | "spell" | "item";
  usage: string;
  example: T;
  /** `dryRun` never connects to MySQL, so a command that checks stored terms uses built-in ones then. */
  validate(input: unknown, dryRun: boolean): WriteValidation<T> | Promise<WriteValidation<T>>;
  insert(input: T): Promise<number>;
}

async function readInput(file: string | undefined, kind: string): Promise<unknown> {
  if ((!file || file === "-") && stdin.isTTY) {
    throw new Error("Pass a JSON file or pipe JSON to stdin. Use --help for usage.");
  }
  const input = file && file !== "-"
    ? await readFile(resolve(process.env.INIT_CWD ?? process.cwd(), file), "utf8")
    : await text(stdin);

  try {
    return JSON.parse(input.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Expected one JSON ${kind} object. ${error instanceof Error ? error.message : error}`);
  }
}

function describeIssues(issues: { path: string; message: string }[], kind: string): string {
  return issues.map(issue => `${issue.path || kind}: ${issue.message}`).join("\n");
}

async function run<T extends { name: string }>(command: CompendiumImport<T>): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      example: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(command.usage);
    return;
  }
  if (values.example) {
    console.log(JSON.stringify(command.example, null, 2));
    return;
  }
  if (positionals.length > 1) throw new Error("Pass a single JSON file. Use --help for usage.");

  const input = await readInput(positionals[0], command.kind);
  const dryRun = values["dry-run"] === true;
  if (dryRun) {
    const result = await command.validate(input, true);
    if (!result.ok) throw new Error(describeIssues(result.issues, command.kind));
    console.log(JSON.stringify(result.value, null, 2));
    return;
  }

  // The app loads dotenv when the pools are imported. Keep the receipt alone on stdout.
  process.env.DOTENV_CONFIG_QUIET = "true";
  const { audioPool, corePool, dnd5ePool } = await import("src/db.js");
  let value: T;
  let insertId: number;
  try {
    const result = await command.validate(input, false);
    if (!result.ok) throw new Error(describeIssues(result.issues, command.kind));
    value = result.value;
    insertId = await command.insert(value);
  } finally {
    await Promise.all([audioPool.end(), corePool.end(), dnd5ePool.end()]);
  }
  console.log(JSON.stringify({ insertId, name: value.name }));
}


export async function runCompendiumImport<T extends { name: string }>(command: CompendiumImport<T>): Promise<void> {
  try {
    await run(command);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
