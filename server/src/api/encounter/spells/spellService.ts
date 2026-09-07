import { isDeepStrictEqual } from "node:util";
import type { PoolConnection } from "mysql2/promise";
import { dnd5ePool } from "src/db.js";
import { HttpError, NotFoundError, ValidationError } from "../../HttpErrors.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { UserDB } from "src/api/users/types.js";
import { findTerm, listTerms } from "src/api/dnd5eLibrary/dnd5eLibraryModel.js";
import { registerSource } from "src/api/dnd5eLibrary/dnd5eLibraryService.js";
import { SOURCE_CODE_LIMIT, validateLibraryCode } from "shared/DTO/dnd5eLibrary/validation.js";
import { defaultPlacement, type CompendiumPlacement } from "shared/domain/compendiumScope.js";
import {
  SPELL_LIMITS, spellKey, type SpellCampaignsInput, type SpellDuplicateInput, type SpellInput, type SpellListQuery, type SpellLists,
  type SpellUsage, type SpellUsageScope, type SpellVisibilityInput,
} from "shared/domain/dnd5e/spell.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { planSpellRename, prepareSpellRename, retryRename, StaleRename } from "src/services/references/renameReferences.js";
import { spellInputToDb } from "src/utils/format-transformers/encounter-transformers/dnd5e/spell-transformer.js";
import { notifyPcSheetChanged } from "../entities/dnd5e/pcSheetService.js";
import { findCampaigns } from "../items/itemModel.js";
import {
  changeSpellLists,
  fetchAllSpells,
  fetchListOptionIds,
  fetchSpellById,
  fetchSpellUsage,
  findSpellIdByNameSource,
  insertSpell,
  isDuplicateEntryError,
  lockSpell,
  lockSpellCampaigns,
  readSpellForWrite,
  replaceSpellCampaigns,
  replaceSpellTags,
  setCampaignSpellHidden,
  setSpellHidden,
  softDeleteSpell,
  updateSpell as updateSpellRow,
  type SpellWithTags,
  type SpellSummaryWithTags,
} from "./spellModel.js";
import type { SpellLockDB, SpellTagDB, SpellViewer, SpellWriteDB } from "./types.js";

// The same answer for a hidden spell (to a player), one not in the read's campaign and one that
// never existed.
const notFound = () => new NotFoundError("Spell not found");
const noOfficial = () => new HttpError(409, "This spell has no official version.");

/**
 * The viewer for a request in `campaignId`. Players must name a campaign they belong to; a GM may
 * name any campaign, or none for the library. An inaccessible campaign is a 404.
 */
async function viewerFor(user: Pick<UserDB, "id" | "is_gm">, campaignId: number | null): Promise<SpellViewer> {
  if (campaignId === null) {
    if (!user.is_gm) throw new ValidationError("campaignId is required.");
    return { isGm: true, campaignId: null };
  }
  await campaignService.assertCampaignAccess(user, campaignId);
  return { isGm: user.is_gm, campaignId };
}

async function getAllSpells(viewer: SpellViewer, filter: SpellListQuery = {}): Promise<SpellSummaryWithTags[]> {
  return inTransaction(connection => fetchAllSpells(connection, viewer, filter), "readSnapshot");
}

/** The codes a spell's school may have. */
async function getSchools(): Promise<string[]> {
  return (await listTerms()).filter(term => term.kind === "spellSchool").map(term => term.code);
}

async function requireSpell(connection: PoolConnection, id: number, viewer: SpellViewer): Promise<SpellWithTags> {
  const spell = await fetchSpellById(connection, id, viewer);
  if (!spell) throw notFound();
  return spell;
}

async function getSpellById(id: number, viewer: SpellViewer): Promise<SpellWithTags> {
  return inTransaction(connection => requireSpell(connection, id, viewer), "readSnapshot");
}

// The spell must be available to the GM making the read, even when checking all affected campaigns.
async function getSpellUsage(id: number, viewer: SpellViewer, scope: SpellUsageScope): Promise<SpellUsage> {
  return inTransaction(async connection => {
    const { spell, tags } = await requireSpell(connection, id, viewer);
    const aliases = tags.filter(tag => tag.tag_type === "alias").map(tag => tag.tag);
    return fetchSpellUsage(connection, spell, [spell.name, ...aliases],
      scope === "affected" ? { spellId: id } : { campaignId: viewer.campaignId });
  }, "readSnapshot");
}

const duplicateError = (spell: Pick<SpellWriteDB, "name" | "source">) =>
  new HttpError(409, `A spell named "${spell.name}" already exists in ${spell.source}.`);

async function inTransaction<T>(
  work: (connection: PoolConnection) => Promise<T>,
  mode: "write" | "readCommitted" | "readSnapshot" = "write",
): Promise<T> {
  const connection = await dnd5ePool.getConnection();
  try {
    if (mode === "readSnapshot") {
      // The index and its tags come from one read view.
      await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    } else {
      if (mode === "readCommitted") await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
      await connection.beginTransaction();
    }
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * A GM write reaches only spells available in its campaign: every-campaign spells and those listed
 * for it. Returns the spell's campaign rows, locked, for a write that needs them.
 */
async function lockInScope(
  connection: PoolConnection,
  id: number,
  viewer: SpellViewer,
): Promise<{ locked: SpellLockDB; rows: Map<number, boolean> }> {
  const locked = await lockSpell(connection, id);
  if (!locked || locked.deleted) throw notFound();
  const rows = await lockSpellCampaigns(connection, id);
  if (locked.availability === "listed" && (viewer.campaignId === null || !rows.has(viewer.campaignId))) throw notFound();
  return { locked, rows };
}

// Every listed campaign must exist.
async function checkCampaigns(connection: PoolConnection, campaignIds: number[]): Promise<void> {
  const found = new Set(await findCampaigns(connection, campaignIds));
  const missing = campaignIds.filter(id => !found.has(id));
  if (missing.length > 0) throw new ValidationError(`Campaign ${missing.join(", ")} does not exist.`);
}

/** Locks the school's term, so it is not deleted before the write commits. */
async function lockSchool(connection: PoolConnection, spell: SpellWriteDB): Promise<void> {
  if (!await findTerm(connection, "spellSchool", spell.school, true)) {
    throw new ValidationError("Invalid spell data.", [{ path: "school", message: "Choose a school of magic." }]);
  }
}

async function registerSpellSource(connection: PoolConnection, spell: SpellWriteDB): Promise<void> {
  const source = validateLibraryCode(spell.source, SOURCE_CODE_LIMIT);
  if (!source.ok) throw new ValidationError("Invalid spell data.", source.issues.map(issue => ({ ...issue, path: "source" })));
  await registerSource(connection, source.value);
}

// Spells made in the app are marked as edited, so an import never adopts them (findImportedSpellId).
async function insertHomebrew(
  connection: PoolConnection, { spell, tags }: StoredSpell, placement: CompendiumPlacement, derivedFromId?: number,
): Promise<number> {
  await lockSchool(connection, spell);
  await registerSpellSource(connection, spell);
  if (await findSpellIdByNameSource(connection, spell.name, spell.source) !== undefined) throw duplicateError(spell);
  try {
    const id = await insertSpell(connection, spell, true, placement, derivedFromId);
    await replaceSpellTags(connection, id, tags);
    return id;
  } catch (error) {
    if (isDuplicateEntryError(error)) throw duplicateError(spell);
    throw error;
  }
}

// A new spell is in every campaign or in the listed ones, which include the campaign it is created
// in, and the answer reads it there. `derivedFromId` (a duplicate's full input, see
// SpellDuplicateRequest) must be a spell the viewer can write, as for a short duplicate; it is
// recorded and nothing else is read from it.
async function createSpell(
  input: SpellInput, placement: CompendiumPlacement, viewer: SpellViewer, derivedFromId?: number,
): Promise<SpellWithTags> {
  if (placement.campaignIds !== null && (viewer.campaignId === null || !placement.campaignIds.includes(viewer.campaignId))) {
    throw new ValidationError("A new spell's campaigns must include the campaign it is created in.");
  }
  return inTransaction(async connection => {
    if (derivedFromId !== undefined) await lockInScope(connection, derivedFromId, viewer);
    if (placement.campaignIds !== null) await checkCampaigns(connection, placement.campaignIds);
    return requireSpell(connection, await insertHomebrew(connection, spellInputToDb(input), placement, derivedFromId), viewer);
  });
}

/** A homebrew copy on the same spell lists of the read's campaign, placed like a new spell. */
async function duplicateSpell(id: number, { name, source = "homebrew" }: SpellDuplicateInput, viewer: SpellViewer): Promise<SpellWithTags> {
  return inTransaction(async connection => {
    const { locked } = await lockInScope(connection, id, viewer);
    const copyName = async () => {
      for (let copy = 1; ; copy += 1) {
        const suffix = copy === 1 ? " (copy)" : ` (copy ${copy})`;
        const candidate = locked.spell.name.slice(0, SPELL_LIMITS.name - suffix.length) + suffix;
        if (await findSpellIdByNameSource(connection, candidate, source.trim()) === undefined) return candidate;
      }
    };
    const spell = { ...locked.spell, name: name?.trim() ?? await copyName(), source: source.trim(), page: null };
    const copyId = await insertHomebrew(connection, { spell, tags: locked.tags }, defaultPlacement(viewer.campaignId), id);
    // Only the lists this read shows: the copy starts in this campaign, not in those of the others.
    await changeSpellLists(connection, copyId, [], await fetchListOptionIds(connection, viewer, { spellId: id }));
    return requireSpell(connection, copyId, viewer);
  });
}

interface StoredSpell {
  spell: SpellWriteDB;
  tags: SpellTagDB[];
}

const sortedTags = (tags: SpellTagDB[]) => tags.map(({ tag_type, tag }) => `${tag_type}|${tag}`).sort();
const sameSpell = (a: StoredSpell, b: StoredSpell) => isDeepStrictEqual(a.spell, b.spell) && isDeepStrictEqual(sortedTags(a.tags), sortedTags(b.tags));

/**
 * Replaces a spell's content, keeping its campaigns and visibility; null or unchanged content writes
 * nothing. A new name or source also repairs the references to the spell. Those records are locked
 * before the spell (see prepareSpellRename), so the rename is planned from an unlocked read.
 */
async function writeSpell(
  id: number, viewer: SpellViewer, edited: boolean, contentOf: (locked: SpellLockDB) => StoredSpell | null,
): Promise<SpellWithTags & { renamed?: RenameResult }> {
  const { saved, characterIds } = await retryRename(() => inTransaction(async connection => {
    await requireSpell(connection, id, viewer);
    const before = await readSpellForWrite(connection, id);
    const planned = before && contentOf(before);
    const rename = planned && await planSpellRename(connection, id, before.spell, planned.spell);
    const repair = rename && await prepareSpellRename(connection, id, rename);

    const { locked } = await lockInScope(connection, id, viewer);
    const next = contentOf(locked);
    const keys = [before, planned, locked, next].map(entry => entry && spellKey(entry.spell.name, entry.spell.source));
    if (keys[0] !== keys[2] || keys[1] !== keys[3]) {
      throw new StaleRename("The spell was renamed at the same time. Try again.");
    }
    if (!next || edited && sameSpell(next, locked)) return { saved: await requireSpell(connection, id, viewer), characterIds: [] };

    await lockSchool(connection, next.spell);
    // A reset restores an upstream code, which would register as homebrew here.
    if (edited) await registerSpellSource(connection, next.spell);
    const clash = await findSpellIdByNameSource(connection, next.spell.name, next.spell.source);
    if (clash !== undefined && clash !== id) throw duplicateError(next.spell);
    try {
      await updateSpellRow(connection, id, next.spell, edited);
    } catch (error) {
      if (isDuplicateEntryError(error)) throw duplicateError(next.spell);
      throw error;
    }
    await replaceSpellTags(connection, id, next.tags);
    const repaired = repair ? await repair() : undefined;
    return {
      saved: { ...await requireSpell(connection, id, viewer), renamed: repaired?.counts },
      characterIds: repaired?.characterIds ?? [],
    };
  }, "readCommitted"));
  for (const characterId of characterIds) notifyPcSheetChanged(characterId);
  return saved;
}

/** Marks an imported spell as edited. An unchanged snapshot writes nothing. */
const updateSpell = (id: number, input: SpellInput, viewer: SpellViewer) => writeSpell(id, viewer, true, () => spellInputToDb(input));

async function getOfficial(id: number, viewer: SpellViewer): Promise<SpellInput> {
  return inTransaction(async connection => {
    await requireSpell(connection, id, viewer);
    const official = (await readSpellForWrite(connection, id))?.official;
    if (!official) throw noOfficial();
    return official;
  }, "readSnapshot");
}

/** Restores the official version. Spell lists, campaigns and visibility stay. */
const resetSpell = (id: number, viewer: SpellViewer) => writeSpell(id, viewer, false, ({ official, locally_edited }) => {
  if (!official) throw noOfficial();
  return locally_edited ? spellInputToDb(official) : null;
});

/** See CompendiumVisibilityInput. */
async function setSpellVisibility(id: number, change: SpellVisibilityInput, viewer: SpellViewer): Promise<SpellWithTags> {
  if (change.scope === "campaign" && viewer.campaignId === null) {
    throw new ValidationError("A campaign visibility change needs a campaignId.");
  }
  return inTransaction(async connection => {
    const { locked } = await lockInScope(connection, id, viewer);
    if (locked.availability === "listed") {
      if (change.scope !== "campaign" || change.hidden === null) {
        throw new ValidationError("A spell listed for some campaigns has no library default.");
      }
      await setCampaignSpellHidden(connection, id, viewer.campaignId!, change.hidden);
    } else if (change.scope === "campaign") {
      await setCampaignSpellHidden(connection, id, viewer.campaignId!, change.hidden);
    } else {
      await setSpellHidden(connection, id, change.hidden);
    }
    return requireSpell(connection, id, viewer);
  });
}

/** See CompendiumCampaignsInput. Null: the read's campaign no longer has the spell. */
async function setSpellCampaigns(id: number, change: SpellCampaignsInput, viewer: SpellViewer): Promise<SpellWithTags | null> {
  return inTransaction(async connection => {
    const { locked, rows } = await lockInScope(connection, id, viewer);
    if (change.campaignIds === null) {
      if (locked.availability === "listed") {
        await replaceSpellCampaigns(connection, id, "all", [...rows].map(([campaignId, hidden]) => ({ campaignId, hidden })));
      }
    } else {
      await checkCampaigns(connection, change.campaignIds);
      const listed = change.campaignIds.map(campaignId => ({ campaignId, hidden: rows.get(campaignId) ?? locked.library_hidden }));
      await replaceSpellCampaigns(connection, id, "listed", listed);
    }
    return fetchSpellById(connection, id, viewer);
  });
}

/** Soft deletion. Monsters and sheets keep the stored name, which then shows as plain text. */
async function deleteSpell(id: number, viewer: SpellViewer): Promise<void> {
  await inTransaction(async connection => {
    await lockInScope(connection, id, viewer);
    await softDeleteSpell(connection, id);
  });
}

async function getLists(id: number, viewer: SpellViewer): Promise<SpellLists> {
  return inTransaction(async connection => {
    await requireSpell(connection, id, viewer);
    return { optionIds: await fetchListOptionIds(connection, viewer, { spellId: id }) };
  }, "readSnapshot");
}

/**
 * Replaces the spell's lists among the classes and subclasses in the read's campaign; its lists
 * elsewhere stay. A list is not part of the spell's text, so this does not mark the spell as edited.
 */
async function setLists(id: number, { optionIds }: SpellLists, viewer: SpellViewer): Promise<SpellLists> {
  return retryRename(() => inTransaction(async connection => {
    await lockInScope(connection, id, viewer);
    const available = new Set(await fetchListOptionIds(connection, viewer, optionIds));
    if (optionIds.some(optionId => !available.has(optionId))) {
      throw new ValidationError("Invalid spell lists.", [{ path: "optionIds", message: "Choose classes or subclasses available here." }]);
    }
    const current = await fetchListOptionIds(connection, viewer, { spellId: id });
    await changeSpellLists(connection, id, current.filter(optionId => !optionIds.includes(optionId)), optionIds);
    return { optionIds: await fetchListOptionIds(connection, viewer, { spellId: id }) };
  }));
}

export default {
  viewerFor,
  getAllSpells,
  getSpellById,
  getSchools,
  getSpellUsage,
  createSpell,
  duplicateSpell,
  updateSpell,
  getOfficial,
  resetSpell,
  setSpellVisibility,
  setSpellCampaigns,
  deleteSpell,
  getLists,
  setLists,
};
