import type { PoolConnection } from "mysql2/promise";
import { dnd5ePool } from "src/db.js";
import { HttpError, NotFoundError, ValidationError } from "../../HttpErrors.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { UserDB } from "src/api/users/types.js";
import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { SpellCampaignsInput, SpellCasterScope, SpellInput, SpellVisibilityInput } from "shared/domain/dnd5e/spell.js";
import { spellInputToDb } from "src/utils/format-transformers/encounter-transformers/dnd5e/spell-transformer.js";
import { findCampaigns } from "../items/itemModel.js";
import {
  deleteSpell as deleteSpellRow,
  fetchAllSpells,
  fetchSpellById,
  fetchSpellCasters,
  findSpellIdByNameSource,
  insertSpell,
  isDuplicateEntryError,
  lockSpell,
  lockSpellCampaigns,
  replaceSpellCampaigns,
  replaceSpellTags,
  setCampaignSpellHidden,
  setSpellHidden,
  updateSpell as updateSpellRow,
  type SpellCasterDB,
  type SpellWithTags,
  type SpellSummaryWithTags,
} from "./spellModel.js";
import type { SpellLockDB, SpellViewer } from "./types.js";

// The same answer for a hidden spell (to a player), one not in the read's campaign and one that
// never existed.
const notFound = () => new NotFoundError("Spell not found");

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

async function getAllSpells(viewer: SpellViewer): Promise<SpellSummaryWithTags[]> {
  return inTransaction(connection => fetchAllSpells(connection, viewer), "readSnapshot");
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
async function getSpellCasters(id: number, viewer: SpellViewer, scope: SpellCasterScope): Promise<SpellCasterDB[]> {
  return inTransaction(async connection => {
    const { spell, tags } = await requireSpell(connection, id, viewer);
    const aliases = tags.filter(tag => tag.tag_type === "alias").map(tag => tag.tag);
    const casterScope = scope === "affected" ? { spellId: id } : { campaignId: viewer.campaignId };
    return fetchSpellCasters(connection, [spell.name, ...aliases], spell.source, casterScope);
  }, "readSnapshot");
}

const duplicateError = (input: SpellInput) =>
  new HttpError(409, `A spell named "${input.name.trim()}" already exists in ${input.source.trim()}.`);

async function inTransaction<T>(
  work: (connection: PoolConnection) => Promise<T>,
  mode: "write" | "readSnapshot" = "write",
): Promise<T> {
  const connection = await dnd5ePool.getConnection();
  try {
    if (mode === "readSnapshot") {
      // The index and its tags come from one read view.
      await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    } else {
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
  if (!locked) throw notFound();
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

// Spells made in the app are marked as edited, so a later import never overwrites them. A new spell
// is in every campaign or in the listed ones, which include the campaign it is created in, and the
// answer reads it there.
async function createSpell(input: SpellInput, placement: CompendiumPlacement, viewer: SpellViewer): Promise<SpellWithTags> {
  if (placement.campaignIds !== null && (viewer.campaignId === null || !placement.campaignIds.includes(viewer.campaignId))) {
    throw new ValidationError("A new spell's campaigns must include the campaign it is created in.");
  }
  const { spell, tags } = spellInputToDb(input);
  try {
    return await inTransaction(async connection => {
      if (placement.campaignIds !== null) await checkCampaigns(connection, placement.campaignIds);
      const spellId = await insertSpell(connection, spell, true, placement);
      await replaceSpellTags(connection, spellId, tags);
      return requireSpell(connection, spellId, viewer);
    });
  } catch (error) {
    if (isDuplicateEntryError(error)) throw duplicateError(input);
    throw error;
  }
}

// Campaigns and visibility are kept.
async function updateSpell(id: number, input: SpellInput, viewer: SpellViewer): Promise<SpellWithTags> {
  const { spell, tags } = spellInputToDb(input);
  try {
    return await inTransaction(async connection => {
      await lockInScope(connection, id, viewer);
      const clash = await findSpellIdByNameSource(connection, spell.name, spell.source);
      if (clash && clash.id !== id) throw duplicateError(input);
      await updateSpellRow(connection, id, spell, true);
      await replaceSpellTags(connection, id, tags);
      return requireSpell(connection, id, viewer);
    });
  } catch (error) {
    if (isDuplicateEntryError(error)) throw duplicateError(input);
    throw error;
  }
}

/**
 * See CompendiumVisibilityInput. A listed spell has its flag in each of its campaigns, changed
 * through the campaign scope; an every-campaign spell has its library default and one override per campaign.
 */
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

/**
 * See CompendiumCampaignsInput. A newly listed campaign keeps the visibility the spell had there; an
 * every-campaign spell keeps a listed spell's rows as its campaign overrides. Null: the read's
 * campaign no longer has the spell.
 */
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

// Monsters keep their references by name, which then show as plain text.
async function deleteSpell(id: number, viewer: SpellViewer): Promise<void> {
  await inTransaction(async connection => {
    await lockInScope(connection, id, viewer);
    await deleteSpellRow(connection, id);
  });
}

export default {
  viewerFor,
  getAllSpells,
  getSpellById,
  getSpellCasters,
  createSpell,
  updateSpell,
  setSpellVisibility,
  setSpellCampaigns,
  deleteSpell,
};
