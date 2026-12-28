import type { PoolConnection } from "mysql2/promise";
import { prepareRename, retryRename, sameRecord, StaleRename, type RecordName } from "src/api/compendium/references/renameReferences.js";
import { registerOfficialSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { replaceItemAliases } from "src/api/compendium/items/itemModel.js";
import { itemUid, type ItemKind } from "shared/domain/dnd5e/item.js";
import { refUid, type ItemImportPlan, type ItemImportRecord, type UpstreamItemKind } from "src/imports/5etools/convert/item-converter.js";
import {
  findImportedItem,
  findImportedItems,
  insertImportedItem,
  isStoredItemCurrent,
  listImportedItemReferences,
  readStoredItem,
  refreshImportedFamilyCategory,
  refreshItemOfficial,
  replaceItemRelations,
  setItemRevision,
  updateImportedItem,
  type ImportedItemRow,
  type StoredImportedItem,
} from "./5eToolsItemImportModel.js";
import type { FiveEToolsImportMode } from "./5eToolsEntityImportService.js";

export interface FiveEToolsItemImportOptions {
  mode?: FiveEToolsImportMode;
  continueOnError?: boolean;
  // Overwrite items edited in the app (locally_edited = 1) too. Never un-hides or restores a row.
  force?: boolean;
  /** Upstream commit SHA or input hash, stored in import_revision. */
  revision: string;
}

interface FiveEToolsItemImportItemResult {
  importKey: string;
  name: string;
  source: string;
  upstreamKind: UpstreamItemKind;
  kind: ItemKind;
  itemId?: number;
  status: "inserted" | "updated" | "unchanged" | "skipped" | "failed";
  reason?: string;
  warnings: string[];
  error?: string;
}

export interface FiveEToolsItemImportResult {
  total: number;
  inserted: number;
  updated: number;
  /** Already held what this import would write: the row, its aliases and its relations were left alone. */
  unchanged: number;
  skipped: number;
  failed: number;
  /** Set when a failure stopped the run (no --continue-on-error); later records were not attempted. */
  stoppedAt?: string;
  results: FiveEToolsItemImportItemResult[];
}

const SKIP_REASONS = {
  deleted: "deleted in the app",
  familyDeleted: "its family was deleted in the app",
  exists: "already imported",
  edited: "edited in the app (use --force to overwrite)",
} as const;

class RecordSkipped extends Error {}

type Written = Pick<FiveEToolsItemImportItemResult, "itemId" | "reason"> & { status: "inserted" | "updated" | "unchanged" | "skipped" };

// Without the item's own `kind`, which references do not carry.
type ItemName = Pick<RecordName, "name" | "source">;
const nameOf = ({ name, source }: ItemName): ItemName => ({ name, source });
const sameName = (a: ItemName, b: ItemName) => sameRecord(nameOf(a), nameOf(b));

/**
 * Writes a plan from buildItemImportPlan in its dependency order, one transaction per catalog row
 * with its aliases and relations. Rows keep their ids across imports (matched by import_key). Rows
 * missing from the plan are left alone: a partial input never deletes anything. A row that already
 * holds the planned content is `unchanged` and keeps its live columns, aliases and relations. An
 * overwrite that changes the name repairs the references to the item, as a rename in the app does.
 * Those repaired rows are not counted. The book of each record it writes or refreshes becomes an
 * official source with it.
 */
export async function import5eToolsItems(
  plan: ItemImportPlan,
  options: FiveEToolsItemImportOptions
): Promise<FiveEToolsItemImportResult> {
  const mode = options.mode ?? "upsert";
  const summary: FiveEToolsItemImportResult = { total: plan.records.length, inserted: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, results: [] };
  // Cache stable IDs only. Deletion and edit flags are read under locks when needed.
  const known = new Map<string, ImportedItemRow>();
  const lookup = async (connection: Parameters<typeof findImportedItems>[0], keys: string[]) => {
    const missing = keys.filter(key => !known.has(key));
    for (const [key, row] of await findImportedItems(connection, missing)) known.set(key, row);
    return (key: string) => known.get(key);
  };

  const referenceKeys = new Map<string, Set<string>>();
  const indexReference = (uid: string, key: string) => {
    const keys = referenceKeys.get(uid) ?? new Set<string>();
    keys.add(key);
    referenceKeys.set(uid, keys);
  };
  if (plan.records.some(record => record.relations.length)) {
    for (const row of await listImportedItemReferences(dnd5ePool)) {
      const uid = row.importKey.startsWith("specific:")
        ? row.upstreamUid ?? itemUid(row.name, row.source)
        : row.importKey.slice(row.importKey.indexOf(":") + 1);
      indexReference(uid, row.importKey);
      if (row.legacyRef) indexReference(refUid(row.legacyRef), row.importKey);
    }
    for (const record of plan.records) {
      const uid = record.upstreamKind === "specific"
        ? itemUid(record.name, record.source)
        : record.importKey.slice(record.importKey.indexOf(":") + 1);
      indexReference(uid, record.importKey);
    }
  }
  // Families whose shared category this run may correct: those it inserted, updated or found unchanged.
  // An interrupted run or a changed specific leaves an old category on an unchanged family.
  const families = new Set<string>();

  /** What this run does with the record, given its stored row and its family. Starts `warnings` afresh. */
  const decide = async (
    connection: PoolConnection, record: ItemImportRecord, existing: StoredImportedItem | undefined, family: ImportedItemRow | undefined,
    warnings: string[],
  ) => {
    warnings.splice(0, warnings.length, ...record.warnings);
    // A row the import leaves alone still gets the latest upstream version and revision (`official`),
    // except under `--mode skip`, which touches nothing.
    let skipReason: string | undefined;
    if (existing?.deleted) skipReason = SKIP_REASONS.deleted;
    else if (family?.deleted) skipReason = SKIP_REASONS.familyDeleted;
    else {
      if (existing && mode === "insert") throw new Error(`${SKIP_REASONS.exists} (use --mode upsert or skip)`);
      if (existing && mode === "skip") throw Object.assign(new RecordSkipped(SKIP_REASONS.exists), { itemId: existing.id });
      if (existing?.locallyEdited && !options.force) skipReason = SKIP_REASONS.edited;
    }

    const familyId = skipReason || !record.familyKey ? null : requireParent(record.familyKey, family, "family", "Family");
    const base = record.baseKey ? (await lookup(connection, [record.baseKey]))(record.baseKey) : undefined;
    const baseItemId = skipReason ? (base?.kind === "concrete" && base.importKey.startsWith("base:") ? base.id : null) : resolveBase(record, base, warnings);

    const relationTargets = record.relations.map(relation => {
      const candidates = referenceKeys.get(refUid(relation.memberRef));
      if (candidates?.size === 1) return [...candidates][0];
      warnings.push(candidates?.size
        ? `${relation.memberRef} matches more than one record; kept unlinked.`
        : `${relation.memberRef} is not in the catalog; kept unlinked.`);
      return undefined;
    });
    const members = await lookup(connection, relationTargets.filter((key): key is string => key !== undefined));
    const relations = record.relations.map((relation, index) => {
      const key = relationTargets[index];
      const member = key ? members(key) : undefined;
      if (key && !member) warnings.push(`${relation.memberRef} is not in the catalog; kept unlinked.`);
      return {
        relation: relation.relation,
        position: relation.position,
        memberRef: relation.memberRef,
        memberItemId: member?.id ?? null,
        quantity: relation.quantity ?? null,
      };
    });
    const write = { record, familyId, baseItemId, revision: options.revision, relations };
    // An edited row that is not skipped is forced, and is then overwritten whatever it holds.
    const current = existing !== undefined && !skipReason && !existing.locallyEdited && isStoredItemCurrent(existing, write);
    return { skipReason, current, write };
  };

  /** One attempt at a record, in its transaction. Counts nothing: a stale or deadlocked attempt runs again. */
  const writeRecord = async (connection: PoolConnection, record: ItemImportRecord, warnings: string[]): Promise<Written> => {
    // Records that refer to a renamed item are locked before it, as in the app, so an overwrite that
    // changes the name (a forced import undoing a rename) is planned from an unlocked read.
    const before = await readStoredItem(connection, record.importKey, { lock: false });
    let repair: Awaited<ReturnType<typeof prepareRename>> = null;
    if (before && !sameName(before, record)) {
      const family = record.familyKey ? await findImportedItem(connection, record.familyKey) : undefined;
      const { skipReason, current } = await decide(connection, record, before, family, warnings);
      if (!skipReason && !current) repair = await prepareRename(connection, "item", before.id, nameOf(before), nameOf(record));
    }

    const existing = await readStoredItem(connection, record.importKey, { lock: true });
    if (existing) known.set(record.importKey, existing);
    const family = record.familyKey ? await findImportedItem(connection, record.familyKey, { lock: "share" }) : undefined;
    const { skipReason, current, write } = await decide(connection, record, existing, family, warnings);
    const renames = existing !== undefined && !skipReason && !current && !sameName(existing, record);
    if (renames !== (repair !== null) || renames && before && !sameName(existing, before)) {
      throw new StaleRename("The item was renamed during the import.");
    }

    if (skipReason) {
      if (!existing) throw new RecordSkipped(skipReason);
      await refreshItemOfficial(connection, existing.id, write);
      return { itemId: existing.id, status: "skipped", reason: skipReason };
    }
    if (existing && current) {
      if (existing.revision !== options.revision) await setItemRevision(connection, existing.id, options.revision);
      return { itemId: existing.id, status: "unchanged" };
    }

    let itemId: number;
    if (existing) {
      itemId = existing.id;
      await updateImportedItem(connection, itemId, write);
      await repair?.();
    } else {
      itemId = await insertImportedItem(connection, write);
    }
    await replaceItemAliases(connection, itemId, record.aliases);
    await replaceItemRelations(connection, itemId, write.relations);
    return { itemId, status: existing ? "updated" : "inserted" };
  };

  for (const record of plan.records) {
    const label = { importKey: record.importKey, name: record.name, source: record.source, upstreamKind: record.upstreamKind, kind: record.kind };
    const warnings = [...record.warnings];
    try {
      const written = await retryRename(() =>
        withTransaction(dnd5ePool, async connection => {
          const result = await writeRecord(connection, record, warnings);
          // Last, since the app also locks an item and what it links to before its source.
          if (mode === "upsert" || result.status !== "skipped") await registerOfficialSource(connection, record.source);
          return result;
        }, "READ COMMITTED"));
      summary[written.status] += 1;
      summary.results.push({ ...label, ...written, warnings });
      if (written.status === "skipped") continue;
      if (written.itemId !== undefined) {
        known.set(record.importKey, { id: written.itemId, importKey: record.importKey, kind: record.kind, locallyEdited: false, deleted: false });
      }
      if (record.kind === "family") families.add(record.importKey);
    } catch (error) {
      if (error instanceof RecordSkipped) {
        summary.skipped += 1;
        const itemId = (error as RecordSkipped & { itemId?: number }).itemId;
        summary.results.push({ ...label, ...(itemId !== undefined ? { itemId } : {}), status: "skipped", reason: error.message, warnings });
        continue;
      }
      summary.failed += 1;
      summary.results.push({ ...label, status: "failed", warnings, error: error instanceof Error ? error.message : String(error) });
      if (!options.continueOnError) {
        summary.stoppedAt = `${record.name}|${record.source}`;
        break;
      }
    }
  }
  for (const key of families) {
    const connection = await dnd5ePool.getConnection();
    try {
      await connection.beginTransaction();
      const changed = await refreshImportedFamilyCategory(connection, key);
      await connection.commit();
      const result = changed && summary.results.find(item => item.importKey === key);
      if (result && result.status === "unchanged") {
        result.status = "updated";
        summary.unchanged -= 1;
        summary.updated += 1;
      }
    } catch (error) {
      await connection.rollback();
      throw new Error(`Unable to refresh the category for ${key}.`, { cause: error });
    } finally {
      connection.release();
    }
  }
  return summary;
}

function requireParent(key: string, row: ImportedItemRow | undefined, kind: "family", label: string): number {
  if (!row) throw new Error(`${label} ${key} is not in the catalog.`);
  if (row.kind !== kind) throw new Error(`${label} ${key} is a ${row.kind} row, not a ${kind}.`);
  return row.id;
}

// A specific's base must be an imported base item (concrete); a named item's base link is optional.
function resolveBase(record: ItemImportRecord, row: ImportedItemRow | undefined, warnings: string[]): number | null {
  if (!record.baseKey) return null;
  const eligible = row && row.kind === "concrete" && row.importKey.startsWith("base:");
  if (eligible) return row.id;
  const problem = row ? `${record.baseKey} is not a base item` : `${record.baseKey} is not in the catalog`;
  if (record.upstreamKind === "specific") throw new Error(`Base item ${problem}.`);
  warnings.push(`Base item ${problem}; imported without the link.`);
  return null;
}
