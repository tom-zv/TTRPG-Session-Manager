import { isDeepStrictEqual } from "node:util";
import type { PoolConnection } from "mysql2/promise";
import { HOMEBREW_SPELL_SOURCE, spellKey } from "shared/domain/dnd5e/spell.js";
import { registerOfficialSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { dnd5ePool, isDuplicateEntryError, withTransaction } from "src/db.js";
import {
  findImportedSpellId,
  insertSpell,
  linkEntitySpells,
  linkImportedSpellLists,
  lockSpell,
  readSpellForWrite,
  replaceSpellListImports,
  replaceSpellTags,
  setSpellOfficial,
  updateSpell,
} from "src/api/compendium/spells/spellModel.js";
import type { SpellLockDB } from "src/api/compendium/spells/types.js";
import { planSpellRename, prepareSpellRename, retryRename, StaleRename } from "src/api/compendium/references/renameReferences.js";
import {
  spellOwnLists,
  transform5eToolsSpell,
  type FiveEToolsSpell,
  type SpellClassLookup,
  type SpellListLookup,
} from "src/imports/5etools/convert/spell-converter.js";
import type { Replacements } from "./convert/replacements.js";
import { spellDbToInput } from "src/api/compendium/spells/spellTransformer.js";
import type { FiveEToolsImportMode } from "./5eToolsEntityImportService.js";

export interface FiveEToolsSpellImportOptions {
  mode?: FiveEToolsImportMode;
  continueOnError?: boolean;
  // Overwrite spells edited or deleted in the app too. Deleted ones stay deleted.
  force?: boolean;
  classLookup?: SpellClassLookup;
  /** Without it, only spells that name their own classes get spell lists. */
  listLookup?: SpellListLookup;
  /** Moves references to records the import leaves out. */
  replacements?: Replacements;
  /** The upstream commit, or a hash of the input. */
  revision?: string;
}

type WriteStatus = "inserted" | "updated" | "unchanged" | "skipped";

interface FiveEToolsSpellImportItemResult {
  name: string;
  source?: string;
  spellId?: number;
  status: WriteStatus | "failed";
  reason?: string;
  warnings: string[];
  error?: string;
}

export interface FiveEToolsSpellImportResult extends Record<WriteStatus | "failed", number> {
  total: number;
  /** Set when a failure stopped the run (no --continue-on-error); later records were not attempted. */
  stoppedAt?: string;
  results: FiveEToolsSpellImportItemResult[];
}

/** Live spells are unique by name and source, so one in the app can hold an upstream spell's. */
async function reportClash<T>(spell: { name: string; source: string }, write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (!isDuplicateEntryError(error)) throw error;
    throw new Error(`Another spell in the app is already called "${spell.name}" (${spell.source}). Rename it, then import again.`, { cause: error });
  }
}

type Written = Pick<FiveEToolsSpellImportItemResult, "spellId" | "reason"> & { status: WriteStatus };

/**
 * Refreshes the spell's official version and the lists upstream puts it on. The live spell follows a
 * changed official version, except where the GM edited or deleted the spell (unless forced).
 * Deletion, campaigns and visibility always stay.
 */
async function writeSpell(
  connection: PoolConnection, raw: FiveEToolsSpell, payload: ReturnType<typeof transform5eToolsSpell>, options: FiveEToolsSpellImportOptions,
): Promise<Written> {
  const { spell, tags } = payload;
  const key = spellKey(spell.name, spell.source);
  // As the JSON column holds it, without undefined fields.
  const official = JSON.parse(JSON.stringify(spellDbToInput(spell, tags))) as ReturnType<typeof spellDbToInput>;

  let deleted = false;
  // Otherwise a later edit in the app would register an unseeded book as homebrew.
  const registerBook = async () => {
    if (spell.source.toLowerCase() !== HOMEBREW_SPELL_SOURCE) await registerOfficialSource(connection, spell.source, null);
  };

  const follow = async (id: number): Promise<Written> => {
    const overwrites = (stored: SpellLockDB) =>
      stored.locally_edited || stored.deleted ? options.force === true : !isDeepStrictEqual(stored.official, official);
    // A forced import can undo a rename. Its references are locked before the spell, as in the app.
    const before = await readSpellForWrite(connection, id);
    const rename = before && !before.deleted && overwrites(before) ? await planSpellRename(connection, id, before.spell, spell) : null;
    const repair = rename && await prepareSpellRename(connection, id, rename);
    const stored = await lockSpell(connection, id);
    if (!before || !stored || stored.deleted !== before.deleted || overwrites(stored) !== overwrites(before)
      || spellKey(stored.spell.name, stored.spell.source) !== spellKey(before.spell.name, before.spell.source)) {
      throw new StaleRename("The spell changed during the import.");
    }
    deleted = stored.deleted;
    if (overwrites(stored)) {
      await reportClash(spell, updateSpell(connection, id, spell, false));
      await replaceSpellTags(connection, id, tags);
      await repair?.();
      return { spellId: id, status: "updated" };
    }
    if (!stored.locally_edited && !stored.deleted) return { spellId: id, status: "unchanged" };
    return { spellId: id, status: "skipped", reason: `${stored.deleted ? "deleted" : "edited"} in the app (use --force to overwrite)` };
  };

  const existing = await findImportedSpellId(connection, key, spell.name, spell.source);
  if (existing !== undefined && options.mode === "insert") throw new Error("already imported");
  if (existing !== undefined && options.mode === "skip") return { spellId: existing, status: "skipped", reason: "already imported" };

  // The source is locked where the app locks it: before a new spell, after an existing one.
  let id: number;
  let written: Written;
  if (existing === undefined) {
    await registerBook();
    id = await reportClash(spell, insertSpell(connection, spell));
    await replaceSpellTags(connection, id, tags);
    written = { spellId: id, status: "inserted" };
  } else {
    id = existing;
    written = await follow(id);
    await registerBook();
  }
  await setSpellOfficial(connection, id, key, official, options.revision ?? null);
  const lists = [...options.listLookup?.(spell.name, spell.source) ?? [], ...spellOwnLists(raw) ?? []];
  if (!deleted && (options.listLookup || lists.length > 0)) await replaceSpellListImports(connection, id, lists);
  return written;
}

// One transaction per spell. Existing rows keep their id, so references stay valid. A run that stops
// at a failure leaves the links to the next complete run.
export async function import5eToolsSpells(
  spells: FiveEToolsSpell[],
  options: FiveEToolsSpellImportOptions = {}
): Promise<FiveEToolsSpellImportResult> {
  const summary: FiveEToolsSpellImportResult = {
    total: spells.length, inserted: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, results: [],
  };

  for (const raw of spells) {
    const label = { name: typeof raw.name === "string" ? raw.name : "(unnamed)", source: typeof raw.source === "string" ? raw.source : undefined };
    try {
      const payload = transform5eToolsSpell(raw, options.classLookup, options.replacements);
      const written = await retryRename(() =>
        withTransaction(dnd5ePool, connection => writeSpell(connection, raw, payload, options), "READ COMMITTED"));
      summary[written.status] += 1;
      summary.results.push({ ...label, ...written, warnings: payload.warnings });
    } catch (error) {
      summary.failed += 1;
      summary.results.push({
        ...label,
        status: "failed",
        warnings: [],
        error: error instanceof Error ? error.message : String(error),
      });
      if (!options.continueOnError) {
        summary.stoppedAt = `${label.name}|${label.source ?? ""}`;
        return summary;
      }
    }
  }

  await retryRename(() => withTransaction(dnd5ePool, linkImportedSpellLists, "READ COMMITTED"));
  await retryRename(() => withTransaction(dnd5ePool, linkEntitySpells, "READ COMMITTED"));
  return summary;
}
