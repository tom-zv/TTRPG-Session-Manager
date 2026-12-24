import { isDeepStrictEqual } from "node:util";
import type { PoolConnection } from "mysql2/promise";
import { registerOfficialSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { linkImportedSpellLists } from "src/api/compendium/spells/spellModel.js";
import { isAtOrBelow, lockIncomingLinks } from "src/api/compendium/pcCatalog/pcCatalogModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import {
  carryPcPrerequisiteRules, insertPcCatalogOption, isPendingLink, lockStoredPcCatalogOption, pcCatalogParentId, resolvePcCatalogOfficial,
  updatePcCatalogOption, type PcCatalogOfficial, type PcCatalogStoredOption,
} from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import type { PcCatalogImportPlan, PcCatalogImportRow } from "src/imports/5etools/convert/pc-catalog-converter.js";
import type { FiveEToolsImportMode } from "./5eToolsEntityImportService.js";
import {
  linkPendingPcCatalogRelations, lockDeletedPcCatalogOption, lockImportedPcCatalogOption, updatePcCatalogImport, type ImportedRow,
} from "./5eToolsPcCatalogImportModel.js";

interface ImportOptions {
  revision: string;
  mode: FiveEToolsImportMode;
  continueOnError: boolean;
  /** Also overwrite options edited or deleted in the app. Deleted ones stay deleted. */
  force?: boolean;
}

/** `edited`: skipped because the GM edited the option. Other skips are rows the mode leaves alone or the GM deleted. */
type WriteStatus = "inserted" | "updated" | "unchanged" | "skipped" | "edited";

function isRetryable(error: unknown, retryDuplicate: boolean): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error.code === "ER_LOCK_DEADLOCK" || retryDuplicate && error.code === "ER_DUP_ENTRY");
}

async function retryWrite<T>(write: () => Promise<T>, retryDuplicate = false): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (attempt === 3 || !isRetryable(error, retryDuplicate)) throw error;
    }
  }
}

/** A new option below a deleted one starts deleted, so a wider import does not bring back part of a deleted class. */
async function hasDeletedParent(connection: PoolConnection, option: PcCatalogStoredOption): Promise<boolean> {
  const parentId = pcCatalogParentId(option);
  if (parentId === undefined) return false;
  return lockDeletedPcCatalogOption(connection, parentId);
}

/** As the JSON columns hold it, without undefined fields. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** Other options' links do not fit the official version. Their own forced import may still resolve it. */
class LinkConflict extends Error {}

/** Replaces the live option. Only an option edited in the app can conflict with links made to it since. */
async function overwriteOption(connection: PoolConnection, { id, locally_edited }: ImportedRow, official: PcCatalogOfficial): Promise<boolean> {
  const stored = await lockStoredPcCatalogOption(connection, id);
  const incoming = locally_edited ? await lockIncomingLinks(connection, id) : [];
  const option = await resolvePcCatalogOfficial(connection, official, { lock: true });
  if (locally_edited) {
    if (stored.kind !== option.kind && incoming.length) throw new LinkConflict("A referenced option cannot change kind.");
    const parentId = pcCatalogParentId(option);
    if (parentId !== undefined && await isAtOrBelow(connection, parentId, id)) throw new LinkConflict("The parent would create a cycle.");
  } else if (isDeepStrictEqual(plain(stored), plain(option))) return false;
  await updatePcCatalogOption(connection, id, option, { edited: false });
  return true;
}

const withoutRules = ({ content: { prerequisiteRules: _rules, ...content }, ...option }: PcCatalogOfficial | PcCatalogStoredOption) =>
  plain({ ...option, content });

/**
 * Whether the official version changed only in its server-only prerequisite rules, as on the first
 * import after rules were added. The live option may hold repairs that did not mark it edited (a
 * renamed spell suggestion), which a full overwrite would undo.
 */
const rulesOnlyChange = (prior: PcCatalogOfficial | null, official: PcCatalogOfficial) =>
  prior !== null && isDeepStrictEqual(withoutRules(prior), withoutRules(official));

/**
 * The live option with each pending link resolved to the row the official version resolves its key
 * and kind to, as linkPendingPcCatalogRelations would after the import. A target written earlier in
 * this run is then the same target on both sides. A key with no single row of that kind stays pending.
 */
function resolvePendingLinks(stored: PcCatalogStoredOption, option: PcCatalogStoredOption): PcCatalogStoredOption {
  const ids = new Map<string, Set<number>>();
  for (const { target } of option.links) {
    if (target.id === null || target.key === null) continue;
    const ref = `${target.kind}:${target.key}`;
    ids.set(ref, (ids.get(ref) ?? new Set()).add(target.id));
  }
  return {
    ...stored,
    links: stored.links.map(link => {
      if (!isPendingLink(link)) return link;
      const found = ids.get(`${link.target.kind}:${link.target.key}`);
      return found?.size === 1 ? { ...link, target: { ...link.target, id: [...found][0] } } : link;
    }),
  };
}

/**
 * Keeps the live option and gives it the official rules. When it differs from the official one, the
 * rules move to the positions their guards' targets hold in its links, or it gets none when those
 * do not match (carryPcPrerequisiteRules). Its pending links count as the targets the official
 * version resolves them to, so a target imported since does not withhold the rules.
 */
async function attachPrerequisiteRules(connection: PoolConnection, id: number, official: PcCatalogOfficial): Promise<boolean> {
  const stored = await lockStoredPcCatalogOption(connection, id);
  const option = await resolvePcCatalogOfficial(connection, official, { lock: true });
  const live = resolvePendingLinks(stored, option);
  const next = isDeepStrictEqual(withoutRules(live), withoutRules(option)) ? option : carryPcPrerequisiteRules(option, live);
  if (isDeepStrictEqual(plain(stored), plain(next))) return false;
  await updatePcCatalogOption(connection, id, next, { edited: false });
  return true;
}

/**
 * Refreshes the option's official version. The live option follows it when it changed, except where
 * the GM edited or deleted the option (unless forced). Deletion, campaigns and visibility always stay.
 */
async function writeRow({ key, upstream, ...row }: PcCatalogImportRow, { revision, mode, force }: ImportOptions): Promise<WriteStatus> {
  const official = plain(row) as PcCatalogOfficial;
  return retryWrite(() => withTransaction(dnd5ePool, async connection => {
    const prior = await lockImportedPcCatalogOption(connection, key);
    if (prior && mode === "skip") return "skipped";
    if (prior && mode === "insert") throw new Error("already imported");

    await registerOfficialSource(connection, official.source, official.edition ?? null);

    const kept = Boolean(prior && (prior.locally_edited || prior.deleted));
    let id: number;
    let deleted = false;
    let changed = false;
    if (!prior) {
      const option = await resolvePcCatalogOfficial(connection, official, { lock: true });
      id = await insertPcCatalogOption(connection, option, { importKey: key });
      deleted = await hasDeletedParent(connection, option);
    } else {
      id = prior.id;
      if (kept ? force : !isDeepStrictEqual(prior.official, official)) {
        changed = !kept && rulesOnlyChange(prior.official, official)
          ? await attachPrerequisiteRules(connection, id, official)
          : await overwriteOption(connection, prior, official);
      }
    }
    await updatePcCatalogImport(connection, id, official, upstream, revision, deleted);
    if (!prior) return "inserted";
    if (kept && !force) return prior.locally_edited && !prior.deleted ? "edited" : "skipped";
    return changed ? "updated" : "unchanged";
  }), mode !== "insert");
}

export async function import5eToolsPcCatalog(plan: PcCatalogImportPlan, options: ImportOptions) {
  const result = { inserted: 0, updated: 0, unchanged: 0, skipped: 0, edited: [] as Array<{ name: string; source: string }>, failed: [] as Array<{ key: string; message: string }> };
  if (plan.invalid.length && !options.continueOnError) return result;

  // A conflicting row waits until the rest of the plan is written, then gets one more try.
  const deferred: PcCatalogImportRow[] = [];
  passes: for (const rows of [plan.rows, deferred]) {
    for (const row of rows) {
      try {
        const status = await writeRow(row, options);
        result[status === "edited" ? "skipped" : status] += 1;
        if (status === "edited") result.edited.push({ name: row.name, source: row.source });
      } catch (error) {
        if (error instanceof LinkConflict && rows !== deferred) {
          deferred.push(row);
          continue;
        }
        result.failed.push({ key: row.key, message: error instanceof Error ? error.message : String(error) });
        if (!options.continueOnError) break passes;
      }
    }
  }
  // Restrict reconciliation to pending imported references so skip mode and partial imports
  // leave authored content and resolved links alone.
  if (result.inserted > 0 || result.updated > 0 || result.unchanged > 0 || result.skipped > 0) {
    await retryWrite(() => linkPendingPcCatalogRelations(dnd5ePool));
    // Spells imported before their classes existed get their class lists now.
    await retryWrite(() => withTransaction(dnd5ePool, linkImportedSpellLists, "READ COMMITTED"));
  }
  return result;
}
