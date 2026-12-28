import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  buildSpellClassLookup,
  buildSpellListLookup,
  parse5eToolsSpells,
  transform5eToolsSpell,
  type FiveEToolsSpell,
  type SpellClassLookup,
  type SpellListLookup,
} from "src/imports/5etools/convert/spell-converter.js";
import {
  buildReplacementLookup,
  itemReplacementRecords,
  type Replacements,
} from "src/imports/5etools/convert/replacements.js";
import type { FiveEToolsMirror } from "src/imports/5etools/5eToolsMirror.js";
import {
  COMMON_USAGE,
  indexedFiles,
  readIndexed,
  parseForce,
  printExclusions,
  printList,
  readArgValue,
  type CommonOptions,
  type ImportCommand,
  type RunContext,
} from "./cli.js";
import { readTextLinks } from "./links.js";

export interface SpellOptions extends CommonOptions {
  file?: string;
  classes?: string;
}

const CLASS_LOOKUP_FILE = "generated/gendata-spell-source-lookup.json";

export const spellCommand: ImportCommand<SpellOptions> = {
  usage: `
Usage:
  npm run import:5etools:spells -- [options]
  npm run import:5etools:spells -- --file <spells-xphb.json> [--classes <lookup.json>] [options]

Without --file, imports every kept book in data/spells/index.json, with class lists from
data/${CLASS_LOOKUP_FILE}. Also reads the item, rules, bestiary, class, feat, species
and background files its texts mention.

Spells:
  --file <file>            Import one spell file.
  --classes <file>         The class lookup for --file (without it, spells have no class lists).
  --force                  Also overwrite spells edited or deleted in the app (deleted ones stay deleted).
${COMMON_USAGE}
`,
  defaults: () => ({}),
  parseArg(args, index, options) {
    switch (args[index]) {
      case "--file":
      case "-f": options.file = readArgValue(args, index + 1, args[index]); return index + 1;
      case "--classes": options.classes = readArgValue(args, index + 1, args[index]); return index + 1;
      default: return parseForce(args, index, options);
    }
  },
  run: runSpellImport,
};

async function runSpellImport(options: SpellOptions, context: RunContext): Promise<boolean> {
  const { spells: all, classLookup, listLookup, replacements, revision, origin } = await loadSpells(options, context);
  if (!classLookup) console.log("No class lookup: spells are imported without class lists.");

  const reasons: string[] = [];
  const labels: string[] = [];
  const spells = all.filter(spell => {
    const reason = context.filter.reject(spell);
    if (reason) {
      reasons.push(reason);
      labels.push(`${String(spell.name)}|${String(spell.source)}`);
    }
    return !reason;
  });
  console.log(`Spells read: ${all.length} from ${origin}.`);
  printExclusions("spells", reasons, options.verbose, labels);

  if (options.dryRun) return dryRun(spells, options.verbose, classLookup, replacements);

  context.usesDatabase();
  const { import5eToolsSpells } = await import("src/imports/5etools/5eToolsSpellImportService.js");
  const result = await import5eToolsSpells(spells, {
    mode: options.mode,
    continueOnError: options.continueOnError,
    force: options.force,
    classLookup,
    listLookup,
    replacements,
    revision,
  });

  // A stopped run did not get to every record, so only the counts below and the stop line speak for it.
  if (!result.stoppedAt) console.log(`Imported ${result.total} spell(s).`);
  console.log(`Inserted: ${result.inserted}; updated: ${result.updated}; unchanged: ${result.unchanged}; skipped: ${result.skipped}; failed: ${result.failed}.`);
  printList(result.results.flatMap(item => item.warnings.map(warning => `warning: ${item.name}: ${warning}`)), options.verbose, "warning(s)");
  const skippedEdits = result.results.filter(item => item.status === "skipped" && options.mode !== "skip");
  for (const item of skippedEdits) console.log(`skipped: ${item.name}: ${item.reason ?? ""}`);
  for (const failure of result.results.filter(item => item.status === "failed")) {
    console.error(`failed: ${failure.name}|${failure.source ?? ""}: ${failure.error ?? "Unknown error"}`);
  }
  if (result.stoppedAt) console.error(`Stopped at ${result.stoppedAt}; pass --continue-on-error to keep going after a failure.`);
  return result.failed === 0;
}

interface LoadedSpells {
  spells: FiveEToolsSpell[];
  classLookup?: SpellClassLookup;
  listLookup?: SpellListLookup;
  /** Absent for --file, which has no other files to follow references through. */
  replacements?: Replacements;
  revision: string;
  origin: string;
}

const hashOf = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");

async function loadSpells(options: SpellOptions, context: RunContext): Promise<LoadedSpells> {
  if (options.file) {
    const filePath = path.resolve(process.cwd(), options.file);
    const content = await readJson(filePath);
    const lookup = options.classes ? await readJson(path.resolve(process.cwd(), options.classes)) : undefined;
    return {
      spells: parse5eToolsSpells(content),
      ...(lookup === undefined ? {} : { classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup) }),
      revision: hashOf([content, lookup]),
      origin: filePath,
    };
  }
  const mirror = await context.mirror();
  // Spells do not copy each other, so only kept books are imported.
  const files = await indexedFiles(mirror, "spells", source => context.filter.keepsSource(source));
  const [lookup, ...contents] = await readIndexed(mirror, files, [CLASS_LOOKUP_FILE, ...files.map(entry => entry.file)]);
  // Left-out records name their replacement, so these are read whole.
  const [items, base, variants] = await mirror.readAll(["items.json", "items-base.json", "magicvariants.json"]);
  const replacements: Replacements = {
    spell: buildReplacementLookup("spell", await readAllSpells(mirror), context.filter),
    item: buildReplacementLookup("item", itemReplacementRecords(items, base, variants), context.filter),
    ...await readTextLinks(mirror, context.filter),
  };
  return {
    replacements,
    spells: contents.flatMap(parse5eToolsSpells),
    classLookup: buildSpellClassLookup(lookup),
    listLookup: buildSpellListLookup(lookup),
    revision: mirror.revision ?? hashOf([lookup, ...contents]),
    origin: `${files.length} spell file(s)`,
  };
}

/** Every book's spells, including those the selection leaves out. */
export async function readAllSpells(mirror: FiveEToolsMirror): Promise<FiveEToolsSpell[]> {
  const files = await indexedFiles(mirror, "spells", () => true);
  return (await readIndexed(mirror, files)).flatMap(parse5eToolsSpells);
}

function dryRun(
  spells: FiveEToolsSpell[], verbose: boolean, classLookup?: SpellClassLookup, replacements?: Replacements,
): boolean {
  const transformed: Array<ReturnType<typeof transform5eToolsSpell>> = [];
  const failures: string[] = [];
  for (const spell of spells) {
    try {
      transformed.push(transform5eToolsSpell(spell, classLookup, replacements));
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }

  const warnings = transformed.flatMap(item => item.warnings.map(warning => `warning: ${item.spell.name}: ${warning}`));
  console.log(`Dry run: ${transformed.length} spell(s) would be imported. Warnings: ${warnings.length}; invalid: ${failures.length}.`);
  printList(warnings, verbose, "warning(s)");
  for (const failure of failures) console.log(`invalid: ${failure}`);
  printList(transformed.map(({ spell, tags }) => {
    const classes = tags.filter(tag => tag.tag_type === "class").map(tag => tag.tag).join(", ") || "no classes";
    return `- ${spell.name} [${spell.source}]: level ${spell.level} ${spell.school}, ${spell.casting_time}, ${spell.range_text}, ${spell.duration} (${classes})`;
  }), verbose, "spell(s)");
  return failures.length === 0;
}

async function readJson(filePath: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
}
