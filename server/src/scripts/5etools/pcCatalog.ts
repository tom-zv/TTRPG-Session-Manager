import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { buildPcCatalogImportPlan, readPcOptionPrintings, type PcCatalogImportPlan, type PcCatalogInputs } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { COMMON_USAGE, indexEntries, printExclusions, printList, readIndexed, type CommonOptions, type ImportCommand, type RunContext } from "./cli.js";
import { isRecord } from "src/imports/5etools/convert/primitives.js";
import { buildOptionLookup, buildReplacementLookup, itemReplacementRecords, replaceOptionReferences, type Replacements } from "src/imports/5etools/convert/replacements.js";
import type { SourceFilter } from "src/imports/5etools/convert/source-filter.js";
import type { TextLinks } from "src/imports/5etools/convert/text-renderer.js";
import type { FiveEToolsMirror } from "src/imports/5etools/5eToolsMirror.js";
import { readCreatureLookup } from "./links.js";
import { readRuleLookup } from "./rules.js";
import { readAllSpells } from "./spells.js";

const INDEX = "class/index.json";
const OPTION_FILES = ["races.json", "backgrounds.json", "feats.json", "optionalfeatures.json"];
/** The items an `any…` tool key picks from: instruments and artisan's tools are in the first, gaming sets and kits in the second.
 * A local data directory may lack either; the keys that need a missing file then stay typed text. */
const ITEM_FILES = ["items-base.json", "items.json"];
/** The Mystic's talents and disciplines. A local data directory may lack the file; the Mystic then asks for none. */
const PSIONICS_FILE = "psionics.json";
/** With the item files, what an item reference in an option's text can name. */
const VARIANT_FILE = "magicvariants.json";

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
  const entries = indexEntries(index, "class", () => true);
  if (!entries.length) throw new Error(`${INDEX} must map class names to JSON filenames.`);
  for (const { source, file } of entries) {
    if (!/^class\/[\w-]+\.json$/.test(file)) throw new Error(`${INDEX} source ${source} has an invalid class filename: ${file}.`);
  }
  const classFiles = [...new Set(entries.map(entry => entry.file))].sort();
  const files = [...OPTION_FILES, ...classFiles];
  const [races, backgrounds, feats, optionalFeatures, ...classes] = await readIndexed(mirror, entries, files, mirror.revision ? undefined : readLocal);
  const [itemsBase, items, psionics] = await Promise.all([...ITEM_FILES, PSIONICS_FILE].map(async file => mirror.revision
    ? mirror.readJson(file)
    : readLocal(file).catch(absent)));
  const revision = mirror.revision ?? createHash("sha256").update(
    [INDEX, ...files, ...[...ITEM_FILES, PSIONICS_FILE].filter(file => hashes.has(file))].map(file => `${file}\0${hashes.get(file)}\n`).join(""),
  ).digest("hex");
  console.log(`Source revision: ${mirror.revision ? "commit" : "input hash"} ${revision}`);

  const inputs: PcCatalogInputs = {
    races, backgrounds, feats, optionalFeatures, psionics, itemsBase, items,
    classFiles: classFiles.map((file, index) => ({ file, data: classes[index] })),
  };
  // Like the reference lookups below: a local folder that lacks a file leaves that kind's mentions as words.
  const optional = <T>(read: Promise<T>) => mirror.revision ? read : read.catch(absent);
  const [rule, creature] = await Promise.all([
    optional(readRuleLookup(mirror, context.filter)), optional(readCreatureLookup(mirror, context.filter)),
  ]);
  const links: TextLinks = { rule, creature, option: buildOptionLookup(readPcOptionPrintings(inputs, context.filter)) };
  const plan = replaceOptionReferences(buildPcCatalogImportPlan(inputs, context.filter, links),
    await readReplacements(mirror, context.filter, itemsBase, items));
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
  printList(result.edited.map(({ name, source }) => `  ${name} (${source}): skipped, a GM edited it`), options.verbose, "skipped edits");
  printList(result.failed.map(({ key, message }) => `  ${key}: ${message}`), options.verbose, "write failures");
  await noteMissingFamilies(plan);
  return !result.failed.length && !plan.invalid.length;
}

/**
 * Says which imported option families the database's vocabulary has no term for, as after an update whose new terms
 * were not added yet. The options are imported and their picks work; only the lists of families lack them.
 */
async function noteMissingFamilies(plan: PcCatalogImportPlan): Promise<void> {
  const { vocabularyCodes } = await import("src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js");
  const known = new Set((await vocabularyCodes()).featureFamily.map(code => code.toLowerCase()));
  const missing = [...new Set(plan.rows.flatMap(row => row.families))].filter(family => !known.has(family.toLowerCase())).sort();
  if (!missing.length) return;
  console.log(`Option families without a vocabulary term: ${missing.join(", ")}. Their options were imported and can be chosen, `
    + "but the Compendium's family filter and the option editor do not list these families until the terms are added (server/db/dnd5e/10_vocabulary.sql).");
}

/** A file a local data folder does not have reads as undefined. A mirror run never comes here. */
function absent(error: unknown): undefined {
  let cause = error;
  while (cause instanceof Error && cause.cause !== undefined) cause = cause.cause;
  if (isRecord(cause) && cause.code === "ENOENT") return undefined;
  throw error;
}

/**
 * The lookups for references to left-out records. Like the item files of a local folder, they are not
 * part of the printed revision. A local folder that lacks a file leaves that kind's references.
 */
async function readReplacements(
  mirror: FiveEToolsMirror, filter: SourceFilter, itemsBase: unknown, items: unknown,
): Promise<Replacements> {
  const optional = <T>(read: Promise<T>) => mirror.revision ? read : read.catch(absent);
  const [variants, spells] = await Promise.all([optional(mirror.readJson(VARIANT_FILE)), optional(readAllSpells(mirror))]);
  return {
    spell: spells && buildReplacementLookup("spell", spells, filter),
    item: items && itemsBase && variants
      ? buildReplacementLookup("item", itemReplacementRecords(items, itemsBase, variants), filter)
      : undefined,
  };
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
