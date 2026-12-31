import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// Relative, since a client test reads this too and `src/` is its own folder there.
import { createSourceFilter } from "../../src/imports/5etools/convert/source-filter.js";

/** The importer's cache at the pinned commit: CATALOG_CACHE, or server/.cache/5etools. */
const folder = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data", "spells");

export type SpellRecord = { name: string; source: string; page: number; level: number; duration: { type: string; concentration?: true }[] } & Record<string, unknown>;

/** Every spell that the import keeps, straight from the pinned records. Nothing without the cache, so skip the tests then. */
export function importedSpells(): SpellRecord[] {
  if (!existsSync(join(folder, "index.json"))) return [];
  const read = (file: string) => JSON.parse(readFileSync(join(folder, file), "utf8")) as unknown;
  const filter = createSourceFilter();
  return Object.entries(read("index.json") as Record<string, string>).filter(([source]) => filter.keepsSource(source))
    .flatMap(([, file]) => (read(file) as { spell: SpellRecord[] }).spell).filter(spell => !filter.reject(spell));
}
