import { createHash } from "node:crypto";
import type { FiveEToolsMirror } from "src/imports/5etools/5eToolsMirror.js";
import { buildRuleLookup } from "src/imports/5etools/convert/replacements.js";
import { buildRulesImportPlan, readRuleRecords, RULE_FILES } from "src/imports/5etools/convert/rules-converter.js";
import type { RuleLookup } from "src/imports/5etools/convert/text-renderer.js";
import type { SourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { COMMON_USAGE, printList, type CommonOptions, type ImportCommand, type RunContext } from "./cli.js";

export const rulesCommand: ImportCommand<CommonOptions> = {
  usage: `npm run import:5etools -- --only rules [options]\n${COMMON_USAGE}`,
  defaults: () => ({}),
  run: runRulesImport,
};

/** The printed core rules (conditions, actions, skills, …) that rule links open. --mode does not apply: nobody edits them. */
async function runRulesImport(options: CommonOptions, context: RunContext): Promise<boolean> {
  const mirror = await context.mirror();
  const files = await readRuleFiles(mirror);
  const { rows, excluded, warnings } = buildRulesImportPlan(readRuleRecords(files), context.filter);
  const revision = mirror.revision ?? createHash("sha256").update(JSON.stringify([...files])).digest("hex");

  const count = (value: (row: typeof rows[number]) => string) => {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(value(row), (counts.get(value(row)) ?? 0) + 1);
    return [...counts].map(([name, total]) => `${name} ${total}`).join(", ");
  };
  console.log(`Core rules: ${rows.length}${rows.length ? ` (${count(row => row.kind)}; by book: ${count(row => row.source)})` : ""}.`);
  for (const [reason, total] of excluded) console.log(`  excluded: ${total} × ${reason}`);
  printList(warnings.map(warning => `warning: ${warning}`), options.verbose, "warning(s)");
  if (options.dryRun) {
    console.log("Dry run: nothing was written.");
    return true;
  }
  if (rows.length === 0) {
    console.log("The selected books hold none of the core rules. Stored rules stay.");
    return true;
  }

  context.usesDatabase();
  const { import5eToolsRules } = await import("src/imports/5etools/5eToolsRulesImportService.js");
  const result = await import5eToolsRules(rows, revision);
  console.log(`Inserted: ${result.inserted}; updated: ${result.updated}; unchanged: ${result.unchanged}; removed: ${result.removed}.`);
  return true;
}

/** Stops the run, naming the file, when one is missing: without it stored rules or links would be lost. */
async function readRuleFiles(mirror: FiveEToolsMirror): Promise<Map<string, unknown>> {
  const contents = await mirror.readAll([...RULE_FILES]);
  return new Map(RULE_FILES.map((file, index) => [file, contents[index]]));
}

/** What the rule and condition mentions of spell, item and creature text open. */
export async function readRuleLookup(mirror: FiveEToolsMirror, filter: SourceFilter): Promise<RuleLookup> {
  return buildRuleLookup(readRuleRecords(await readRuleFiles(mirror)), filter);
}
