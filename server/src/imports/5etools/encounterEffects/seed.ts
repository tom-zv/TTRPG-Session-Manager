import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SourceBinding } from "../../../api/compendium/effects/effectModel.js";
import { loadPacks } from "./audit.js";
import type { compilePacks } from "./compile.js";
import { scanInventory } from "./inventory.js";
import { families } from "./packTypes.js";

export async function installPacks(compiled: ReturnType<typeof compilePacks>) {
  const { report, entries, keys } = compiled;
  if (report.errors.length) throw new Error(`Effect audit failed: ${report.errors.join("\n")}`);

  const { dnd5ePool, withTransaction } = await import("../../../db.js");
  const { findCatalogSource, removeCatalogEffects } = await import("../../../api/compendium/effects/effectModel.js");
  const { upsertCatalogEffect } = await import("../../../api/compendium/effects/effectService.js");
  return withTransaction(dnd5ePool, async db => {
    const installed = [];
    const unavailable = new Set(report.missingSources);
    const resolved = new Map<string, number | null>();
    for (const entry of entries) {
      const sourceBindings: SourceBinding[] = [];
      for (const { candidateId, disambiguator } of entry.preset.sources ?? []) {
        const key = keys.get(candidateId);
        if (!key) throw new Error(`Unverified source: ${candidateId}`);
        const { kind, importKey } = key;
        const identity = kind + ":" + importKey;
        let id = resolved.get(identity);
        if (id === undefined) {
          id = await findCatalogSource(db, kind, importKey);
          resolved.set(identity, id);
        }
        if (id === null) {
          unavailable.add(candidateId);
          continue;
        }
        sourceBindings.push({ candidateId, ...(disambiguator ? { disambiguator } : {}), kind, id });
      }
      // Always replace the complete array, even on an installation with no local sources.
      const id = await upsertCatalogEffect(db, { ...entry, metadata: { sourceBindings } });
      installed.push({ importKey: entry.importKey, id });
    }
    // What no pack writes any more goes. A family that this install leaves out keeps its rows.
    const left = families.filter(family => !report.families.some(row => row.family === family));
    const removed = await removeCatalogEffects(db, installed.map(row => row.id), left.map(family => `core/${family}/`));
    return { installed, removed, unavailable: [...unavailable].sort() };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [confirm, ...args] = process.argv.slice(2);
    const { DB_HOST, DB_PORT } = process.env;
    if (confirm !== "--install" || !DB_HOST || !DB_PORT || !/^[1-9]\d{0,4}$/.test(DB_PORT) || Number(DB_PORT) > 65535) {
      throw new Error("Set DB_HOST and DB_PORT and pass --install followed by --family <name> or --strict");
    }
    const compiled = await loadPacks(args, await scanInventory());
    if (compiled.report.errors.length) {
      console.error(JSON.stringify(compiled.report, null, 2));
      process.exitCode = 1;
    } else {
      const { dnd5ePool } = await import("../../../db.js");
      try {
        console.log(JSON.stringify(await installPacks(compiled), null, 2));
      } finally {
        await dnd5ePool.end();
      }
    }
  } catch (error) {
    console.error(String(error));
    process.exitCode = 1;
  }
}
