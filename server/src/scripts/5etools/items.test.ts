import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FiveEToolsMirror } from "src/imports/5etools/5eToolsMirror.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { itemCommand, type ItemOptions } from "./items.js";

const options: ItemOptions = {
  dryRun: true, mode: "upsert", continueOnError: false, force: false, verbose: false, help: false,
  offline: true, exclude: [], include: [], includeReprinted: false,
};
const texts = [
  ' \r\n{"item":[{"name":"Café 🪄","source":"HB"}]}\n',
  '{"baseitem":[],"itemProperty":[{"abbreviation":"T","source":"HB"}],"itemMastery":[{"name":"Test","source":"HB"}]}',
  '{"magicvariant":[]} ',
];
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
let root: string;
let paths: string[];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "item-inputs-"));
  paths = ["items.json", "items-base.json", "magicvariants.json"].map(file => path.join(root, file));
  await Promise.all(paths.map((file, index) => fs.writeFile(file, texts[index])));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

test.each(["data-dir", "explicit"])("%s plans and reports the original bytes even if the files change after reading", async mode => {
  const [file, base, variants] = paths;
  if (mode === "data-dir") {
    const rules = Object.fromEntries(["condition", "status", "action", "skill", "sense", "hazard", "variantrule"]
      .map(name => [name, [{ name, source: "HB" }]]));
    for (const name of ["conditionsdiseases", "actions", "skills", "senses", "trapshazards", "variantrules"]) {
      await fs.writeFile(path.join(root, name + ".json"), JSON.stringify(rules));
    }
    for (const dir of ["spells", "bestiary", "class"]) {
      await fs.mkdir(path.join(root, dir));
      await fs.writeFile(path.join(root, dir, "index.json"), "{}");
    }
    for (const name of ["races", "backgrounds", "feats", "optionalfeatures", "psionics"]) {
      await fs.writeFile(path.join(root, name + ".json"), "{}");
    }
  }
  const read = fs.readFile;
  vi.spyOn(fs, "readFile").mockImplementation(async (target, encoding) => {
    const content = await read(target, encoding);
    if (typeof target === "string" && paths.includes(target)) await fs.writeFile(target, "{}");
    return content;
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const ok = await itemCommand.run(mode === "explicit" ? { ...options, file, base, variants } : options, {
    filter: createSourceFilter(),
    mirror: () => FiveEToolsMirror.open({ dataDir: root }),
    usesDatabase: () => { throw new Error("unexpected write"); },
  });
  expect(ok).toBe(true);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("Planned rows: 1 "));
  expect(log).toHaveBeenCalledWith(expect.stringContaining(sha(texts.map(sha).join("\n"))));
  paths.forEach((name, index) => expect(log).toHaveBeenCalledWith(`  ${name}  sha256 ${sha(texts[index])}`));
});
