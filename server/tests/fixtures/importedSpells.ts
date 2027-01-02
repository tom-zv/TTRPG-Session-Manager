import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
// Relative, since a client test reads this too and `src/` is its own folder there.
import { createSourceFilter, defaultExclusions } from "../../src/imports/5etools/convert/source-filter.js";

/** The importer's cache at the pinned commit: CATALOG_CACHE, or server/.cache/5etools. No `new URL`: a client test gets a web address from it. */
const folder = join(process.env.CATALOG_CACHE || join(import.meta.dirname, "../../.cache/5etools"),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data", "spells");

export type SpellRecord = { name: string; source: string; page: number; level: number; duration: { type: string; concentration?: true }[] } & Record<string, unknown>;

/** Every spell that the import keeps, straight from the pinned records. `legacy`: when asked to keep the 2014 core book too. Nothing without the cache, so skip the tests then. */
export function importedSpells({ legacy = false } = {}): SpellRecord[] {
  if (!existsSync(join(folder, "index.json"))) return [];
  const read = (file: string) => JSON.parse(readFileSync(join(folder, file), "utf8")) as unknown;
  const filter = createSourceFilter(legacy ? { exclude: defaultExclusions(["legacy"]), includeReprinted: true } : {});
  return Object.entries(read("index.json") as Record<string, string>).filter(([source]) => filter.keepsSource(source))
    .flatMap(([, file]) => (read(file) as { spell: SpellRecord[] }).spell).filter(spell => !filter.reject(spell));
}
