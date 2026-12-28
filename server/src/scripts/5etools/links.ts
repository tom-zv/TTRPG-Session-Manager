import type { FiveEToolsMirror } from "src/imports/5etools/5eToolsMirror.js";
import { parse5eToolsMonsters } from "src/imports/5etools/convert/monster-converter.js";
import { readPcOptionPrintings, type PcCatalogInputs } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { buildCreatureLookup, buildOptionLookup } from "src/imports/5etools/convert/replacements.js";
import type { CreatureLookup, TextLinks } from "src/imports/5etools/convert/text-renderer.js";
import type { SourceFilter } from "src/imports/5etools/convert/source-filter.js";
import type { FiveEToolsMonster } from "src/imports/5etools/convert/types.js";
import { indexedFiles, readIndexed } from "./cli.js";
import { readRuleLookup } from "./rules.js";

/** Every book's creatures as printed, including those the selection leaves out. */
async function readAllMonsters(mirror: FiveEToolsMirror): Promise<FiveEToolsMonster[]> {
  const files = await indexedFiles(mirror, "bestiary", () => true);
  return (await readIndexed(mirror, files)).flatMap(parse5eToolsMonsters);
}

export const readCreatureLookup = async (
  mirror: FiveEToolsMirror, filter: SourceFilter, monsters?: readonly FiveEToolsMonster[],
): Promise<CreatureLookup> => buildCreatureLookup(monsters ?? await readAllMonsters(mirror), filter);

/** Every file that prints a class, feature, feat, species or background. */
async function readOptionInputs(mirror: FiveEToolsMirror): Promise<PcCatalogInputs> {
  const entries = await indexedFiles(mirror, "class", () => true);
  const classFiles = [...new Set(entries.map(entry => entry.file))];
  const [races, backgrounds, feats, optionalFeatures, psionics, ...classes] = await readIndexed(mirror, entries,
    ["races.json", "backgrounds.json", "feats.json", "optionalfeatures.json", "psionics.json", ...classFiles]);
  return { races, backgrounds, feats, optionalFeatures, psionics, classFiles: classFiles.map((file, index) => ({ file, data: classes[index] })) };
}

/**
 * What the rule, condition, creature and option mentions of spell, item and creature text open. Reads the
 * rules and option files, and the whole bestiary unless the run already holds it.
 */
export async function readTextLinks(mirror: FiveEToolsMirror, filter: SourceFilter, monsters?: readonly FiveEToolsMonster[]): Promise<TextLinks> {
  return {
    rule: await readRuleLookup(mirror, filter),
    creature: await readCreatureLookup(mirror, filter, monsters),
    option: buildOptionLookup(readPcOptionPrintings(await readOptionInputs(mirror), filter)),
  };
}
