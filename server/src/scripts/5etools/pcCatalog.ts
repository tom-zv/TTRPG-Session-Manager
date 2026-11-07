import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { buildPcCatalogImportPlan, type PcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { COMMON_USAGE, printExclusions, printList, type CommonOptions, type ImportCommand, type RunContext } from "./cli.js";
import { isRecord } from "src/imports/5etools/convert/primitives.js";

const INDEX = "class/index.json";
const OPTION_FILES = ["races.json", "backgrounds.json", "feats.json", "optionalfeatures.json"];
/** The items an `any…` tool key picks from: instruments and artisan's tools are in the first, gaming sets and kits in the second.
 * A local data directory may lack either; the keys that need a missing file then stay typed text. */
const ITEM_FILES = ["items-base.json", "items.json"];

export const pcCatalogCommand: ImportCommand<CommonOptions> = {
  usage: `npm run import:5etools -- --only pc-catalog [options]\n${COMMON_USAGE}`,
  defaults: () => ({}),
  run: runPcCatalogImport,
};

async function runPcCatalogImport(options: CommonOptions, context: RunContext): Promise<boolean> {
  const mirror = await context.mirror();
  const hashes = new Map<string, string>();
  const readLocal = async (file: string): Promise<unknown> => {
    const bytes = await readFile(mirror.pathOf(file));
    hashes.set(file, createHash("sha256").update(bytes).digest("hex"));
    return JSON.parse(bytes.toString("utf8")) as unknown;
  };
  const index = mirror.revision ? await mirror.readJson(INDEX) : await readLocal(INDEX);
  if (!isRecord(index) || !Object.keys(index).length || !Object.values(index).every(file => typeof file === "string" && /^[\w-]+\.json$/.test(file))) {
    throw new Error(`${INDEX} must map class names to JSON filenames.`);
  }
  const classFiles = [...new Set(Object.values(index).map(file => `class/${String(file)}`))].sort();
  const files = [...OPTION_FILES, ...classFiles];
  const [races, backgrounds, feats, optionalFeatures, ...classes] = mirror.revision
    ? await mirror.readAll(files)
    : await Promise.all(files.map(readLocal));
  const [itemsBase, items] = await Promise.all(ITEM_FILES.map(async file => mirror.revision
    ? mirror.readJson(file)
    : readLocal(file).catch((error: unknown) => {
      if (isRecord(error) && error.code === "ENOENT") return undefined;
      throw error;
    })));
  const revision = mirror.revision ?? createHash("sha256").update(
    [INDEX, ...files, ...ITEM_FILES.filter(file => hashes.has(file))].map(file => `${file}\0${hashes.get(file)}\n`).join(""),
  ).digest("hex");
  console.log(`Source revision: ${mirror.revision ? "commit" : "input hash"} ${revision}`);

  const plan = buildPcCatalogImportPlan({
    races, backgrounds, feats, optionalFeatures, itemsBase, items,
    classFiles: classFiles.map((file, index) => ({ file, data: classes[index] })),
  }, context.filter);
  printPlan(plan, options.verbose);
  if (options.dryRun) {
    console.log("Dry run: nothing was written.");
    return plan.invalid.length === 0;
  }
  if (plan.invalid.length && !options.continueOnError) {
    console.error(`${plan.invalid.length} invalid issue(s); fix them or pass --continue-on-error. Nothing was written.`);
    return false;
  }

  context.usesDatabase();
  const { import5eToolsPcCatalog } = await import("src/imports/5etools/5eToolsPcCatalogImportService.js");
  const result = await import5eToolsPcCatalog(plan, { ...options, revision });
  console.log(`Inserted: ${result.inserted}; updated: ${result.updated}; unchanged: ${result.unchanged}; skipped: ${result.skipped}; failed: ${result.failed.length}.`);
  printList(result.failed.map(({ key, message }) => `  ${key}: ${message}`), options.verbose, "write failures");
  return !result.failed.length && !plan.invalid.length;
}

function printPlan(plan: PcCatalogImportPlan, verbose: boolean): void {
  printExclusions("records", plan.excluded.map(issue => issue.message), verbose, plan.excluded.map(issue => issue.label));
  console.log(`Planned rows: ${plan.rows.length} (${Object.entries(plan.counts).map(([kind, count]) => `${kind}: ${count}`).join(", ")}).`);
  for (const type of ["invalid", "unresolved", "cyclic", "unsupported"] as const) {
    const issues = plan[type];
    console.log(`${type}: ${issues.length}`);
    printList(issues.map(({ label, message }) => `  ${label}: ${message}`), verbose, type);
  }
}
