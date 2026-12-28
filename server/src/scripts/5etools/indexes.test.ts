import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FiveEToolsMirror } from "src/imports/5etools/5eToolsMirror.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { pcCatalogCommand } from "./pcCatalog.js";
import { spellCommand } from "./spells.js";
import type { CommonOptions } from "./cli.js";

const ref = "a".repeat(40);
const options: CommonOptions = {
  dryRun: true, mode: "upsert", continueOnError: true, force: false, verbose: false, help: false,
  offline: true, exclude: [], include: [], includeReprinted: false,
};
let cacheDir: string;
let root: string;

async function write(file: string, value: unknown) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), JSON.stringify(value));
}

beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), "indexed-books-"));
  root = path.join(cacheDir, ref, "data");
  const rules = Object.fromEntries(["condition", "status", "action", "skill", "sense", "hazard", "variantrule", "itemMastery", "itemProperty"]
    .map(name => [name, [{ name, source: "XPHB", abbreviation: "F", entries: ["Rule."] }]]));
  for (const name of ["conditionsdiseases", "actions", "skills", "senses", "trapshazards", "variantrules", "items-base"]) {
    await write(name + ".json", rules);
  }
  for (const name of ["generated/gendata-spell-source-lookup", "bestiary/index", "items", "magicvariants"]) await write(name + ".json", {});
  for (const field of ["race", "background", "feat", "optionalfeature", "psionic"]) await write(field + "s.json", { [field]: [] });
  await write("class/fighter.json", { class: [], subclass: [], classFeature: [], subclassFeature: [] });
  await write("class/index.json", { fighter: "fighter.json" });
  await write("spells/index.json", { XPHB: "good.json" });
  await write("spells/good.json", { spell: [{
    name: "Ward", source: "XPHB", level: 1, school: "V", time: [{ number: 1, unit: "action" }],
    range: { type: "point", distance: { type: "self" } }, components: { v: true }, duration: [{ type: "instant" }], entries: ["Ward."],
  }] });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(cacheDir, { recursive: true, force: true });
});

function context(only?: string[], cached = false) {
  return {
    filter: createSourceFilter({ only }),
    mirror: () => FiveEToolsMirror.open(cached ? { cacheDir, ref, offline: true } : { dataDir: root }),
    usesDatabase: () => { throw new Error("unexpected write"); },
  };
}

test.each([null, "", "  ", "missing.json"])("a selected broken spell mapping (%j) stops before planning the good book", async value => {
  await write("spells/index.json", { XPHB: "good.json", XGE: value });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const diagnostic = value === "missing.json" ? /spells\/index.json.*XGE.*missing.json.*not available/ : /spells\/index.json.*XGE.*filename/;
  await expect(spellCommand.run(options, context())).rejects.toThrow(diagnostic);
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining("Spells read"));
});

test("a blank source in a required bestiary lookup stops the write path before the database opens", async () => {
  await write("bestiary/index.json", { XMM: "good.json", " ": "unnamed.json" });
  await write("bestiary/good.json", { monster: [] });
  await expect(spellCommand.run({ ...options, dryRun: false }, context(["XPHB"]))).rejects.toThrow(/bestiary\/index.json.*blank source.*unnamed.json/);
});

test("a combined dry run keeps the rules report and stops at a broken excluded replacement book", async () => {
  await write("spells/index.json", { XPHB: "good.json", PHB: false });
  const cwd = fileURLToPath(new URL("../../../", import.meta.url));
  await expect(promisify(execFile)(path.join(cwd, "node_modules/.bin/tsx"), [
    "src/scripts/import-5etools.ts", "--offline", "--data-dir", root, "--dry-run", "--continue-on-error", "--only", "rules,spells,items",
  ], { cwd })).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringMatching(/Core rules: [1-9][\s\S]*== spells ==\s*$/),
    stderr: expect.stringMatching(/spells step failed[\s\S]*spells\/index.json.*PHB.*filename/i),
  });
});

test("local, cached and single-file dry runs keep the same spell, and a selection matching no books stays empty", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  for (const [run, count] of [[context(), 1], [context(undefined, true), 1], [context(["XGE"]), 0]] as const) {
    log.mockClear();
    expect(await spellCommand.run(options, run)).toBe(true);
    expect(log.mock.calls.filter(([line]) => String(line).includes("Ward [XPHB]"))).toHaveLength(count);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`Dry run: ${count} spell(s)`));
  }
  await write("spells/index.json", { XPHB: null });
  log.mockClear();
  expect(await spellCommand.run({ ...options, file: path.join(root, "spells/good.json") }, context())).toBe(true);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("Ward [XPHB]"));
  expect(log).toHaveBeenCalledWith(expect.stringContaining("Dry run: 1 spell(s)"));
});

test("a missing local spell lookup stays optional for the catalog, but a missing class is fatal", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await write("spells/index.json", { XPHB: "missing.json" });
  expect(await pcCatalogCommand.run(options, context())).toBe(true);
  await expect(pcCatalogCommand.run(options, context(undefined, true))).rejects.toThrow(/spells\/index.json.*XPHB.*missing.json.*offline/);
  await write("spells/index.json", { XPHB: null });
  await expect(pcCatalogCommand.run(options, context())).rejects.toThrow(/spells\/index.json.*XPHB.*filename/);
  await write("class/index.json", { fighter: "fighter.json", wizard: "wizard.json" });
  await expect(pcCatalogCommand.run(options, context())).rejects.toThrow(/class\/index.json.*wizard.*wizard.json/);
});
