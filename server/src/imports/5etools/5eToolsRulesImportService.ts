import { isDeepStrictEqual } from "node:util";
import { registerOfficialSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { deleteRule, insertRule, lockRules, setRulesRevision } from "./5eToolsRulesImportModel.js";
import type { RuleRow } from "./convert/rules-converter.js";

export type RulesImportResult = Record<"inserted" | "updated" | "unchanged" | "removed", number>;

const keyOf = ({ kind, name, source }: RuleRow) => `${kind}|${name}|${source}`.toLowerCase();

/**
 * Makes the glossary hold exactly these rows for the books they come from, in one transaction. The rules
 * of other books stay, and an identical import writes nothing. Nobody edits these rows in the app, so
 * there is no local change to keep.
 */
export async function import5eToolsRules(rows: readonly RuleRow[], revision: string): Promise<RulesImportResult> {
  const result: RulesImportResult = { inserted: 0, updated: 0, unchanged: 0, removed: 0 };
  const sources = [...new Set(rows.map(row => row.source))].sort();
  if (sources.length === 0) return result;
  await withTransaction(dnd5ePool, async connection => {
    const stored = new Map((await lockRules(connection, sources)).map(rule => [keyOf(rule), rule]));
    const otherRevision = [...stored.values()].some(rule => rule.importRevision !== revision);
    const known = new Set([...stored.values()].map(rule => rule.source.toLowerCase()));
    for (const source of sources) if (!known.has(source.toLowerCase())) await registerOfficialSource(connection, source);
    for (const row of rows) {
      const current = stored.get(keyOf(row));
      stored.delete(keyOf(row));
      if (current) {
        if (isDeepStrictEqual(current, { ...row, importRevision: current.importRevision })) {
          result.unchanged += 1;
          continue;
        }
        await deleteRule(connection, current);
      }
      await insertRule(connection, row, revision);
      result[current ? "updated" : "inserted"] += 1;
    }
    for (const rule of stored.values()) await deleteRule(connection, rule);
    result.removed = stored.size;
    if (otherRevision) await setRulesRevision(connection, sources, revision);
  });
  return result;
}
