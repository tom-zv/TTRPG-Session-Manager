import type { FiveEToolsMirror } from "src/imports/5etools/5eToolsMirror.js";
import { parse5eToolsMonsters } from "src/imports/5etools/convert/monster-converter.js";
import { buildCreatureLookup } from "src/imports/5etools/convert/replacements.js";
import type { TextLinks } from "src/imports/5etools/convert/text-renderer.js";
import type { SourceFilter } from "src/imports/5etools/convert/source-filter.js";
import type { FiveEToolsMonster } from "src/imports/5etools/convert/types.js";
import { indexedFiles } from "./cli.js";
import { readRuleLookup } from "./rules.js";

/** Every book's creatures as printed, including those the selection leaves out. */
async function readAllMonsters(mirror: FiveEToolsMirror): Promise<FiveEToolsMonster[]> {
  const files = await indexedFiles(mirror, "bestiary", () => true);
  return (await mirror.readAll(files.map(entry => entry.file))).flatMap(parse5eToolsMonsters);
}

/**
 * What the rule, condition and creature mentions of spell, item and creature text open. Reads the rules
 * files, and the whole bestiary unless the run already holds it.
 */
export async function readTextLinks(mirror: FiveEToolsMirror, filter: SourceFilter, monsters?: readonly FiveEToolsMonster[]): Promise<TextLinks> {
  return {
    rule: await readRuleLookup(mirror, filter),
    creature: buildCreatureLookup(monsters ?? await readAllMonsters(mirror), filter),
  };
}
