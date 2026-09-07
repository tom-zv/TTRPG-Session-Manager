import type { PoolConnection } from "mysql2/promise";
import { dnd5ePool } from "src/db.js";
import { HttpError, NotFoundError, ValidationError } from "../../HttpErrors.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { UserDB } from "src/api/users/types.js";
import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import {
  ITEM_CATEGORIES,
  ITEM_KINDS,
  ITEM_LIMITS,
  ITEM_RARITIES,
  itemAliasKey,
  validateItemInput,
  type ItemDetails,
  type ItemDuplicateInput,
  type ItemEffect,
  type ItemFacets,
  type ItemInput,
  type ItemKind,
  type ItemMemberRelation,
  type ItemOrigin,
  type ItemRef,
  type ItemCampaignsInput,
  type ItemVisibilityInput,
  type ItemVocabulary,
} from "shared/domain/dnd5e/item.js";
import { buildSpellLookup, resolveSpell } from "shared/domain/dnd5e/spell.js";
import { fetchSpellById, fetchSpellRefIndex } from "src/api/encounter/spells/spellModel.js";
import { registerSource, vocabularyCodes } from "src/api/dnd5eLibrary/dnd5eLibraryService.js";
import type { RecordUsage, RenameResult } from "shared/domain/dnd5e/references.js";
import { prepareRename, retryRename, sameRecord, StaleRename, type RecordName, type RenameRepair } from "src/services/references/renameReferences.js";
import { replaceItemRelations } from "src/services/5etools/5eToolsItemImportRepository.js";
import { itemDbToInput, itemInputToDb } from "src/utils/format-transformers/encounter-transformers/dnd5e/item-transformer.js";
import {
  fetchFamilySpecifics,
  fetchItemById,
  fetchItemFacetRows,
  fetchItemPage,
  fetchItemUsage,
  fetchGroupMemberIds,
  fetchItemsByNameOrAlias,
  fetchRelationMembers,
  findBaseCandidate,
  findLiveSpellIds,
  insertHomebrewItem,
  isDuplicateEntryError,
  lockItem,
  lockMemberCandidates,
  markItemLocallyEdited,
  readItemNames,
  replaceFamilyMembers,
  replaceGroupMembers,
  replaceItemAliases,
  findCampaigns,
  lockItemCampaigns,
  replaceItemCampaigns,
  setCampaignItemHidden,
  setItemHidden,
  softDeleteItem,
  updateItem as updateItemRow,
  type ItemListFilter,
  type ItemPage,
} from "./itemModel.js";
import type { ItemDB, ItemLockDB, ItemSummaryDB, ItemViewer } from "./types.js";

// The same answer for a hidden item (to a player), a deleted one, one not in the read's campaign
// and one that never existed.
const notFound = () => new NotFoundError("Item not found");

/**
 * The viewer for a request in `campaignId`. Players must name a campaign they belong to; a GM may
 * name any campaign, or none for the library. An inaccessible campaign is a 404.
 */
async function viewerFor(user: Pick<UserDB, "id" | "is_gm">, campaignId: number | null): Promise<ItemViewer> {
  if (campaignId === null) {
    if (!user.is_gm) throw new ValidationError("campaignId is required.");
    return { isGm: true, campaignId: null };
  }
  await campaignService.assertCampaignAccess(user, campaignId);
  return { isGm: user.is_gm, campaignId };
}

/**
 * A GM write reaches only items available in its campaign: every-campaign items and those listed
 * for it. Returns the item's campaign rows, locked, for a write that needs them.
 */
async function lockInScope(
  connection: PoolConnection,
  id: number,
  viewer: ItemViewer,
): Promise<{ locked: ItemLockDB; rows: Map<number, boolean> }> {
  const locked = await lockItem(connection, id);
  if (!locked || locked.deleted) throw notFound();
  const rows = await lockItemCampaigns(connection, id);
  if (locked.availability === "listed" && (viewer.campaignId === null || !rows.has(viewer.campaignId))) throw notFound();
  return { locked, rows };
}

// Every listed campaign must exist.
async function checkCampaigns(connection: PoolConnection, campaignIds: number[]): Promise<void> {
  const found = new Set(await findCampaigns(connection, campaignIds));
  const missing = campaignIds.filter(id => !found.has(id));
  if (missing.length > 0) throw new ValidationError(`Campaign ${missing.join(", ")} does not exist.`);
}

const ORIGINS: ItemOrigin[] = ["imported", "edited", "homebrew"];
const inOrder = <T>(order: readonly T[], values: Set<T>) => order.filter(value => values.has(value));
// The built-in terms in their order, then the GM's own alphabetically.
const termsInOrder = (order: readonly string[], values: Set<string>) => [
  ...order.filter(value => values.has(value)),
  ...[...values].filter(value => !order.includes(value)).sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })),
];

/** The stored terms a write is checked against. */
async function itemVocabulary(): Promise<ItemVocabulary> {
  const { itemCategory, itemRarity, itemProperty, damageType, condition } = await vocabularyCodes();
  return { itemCategory, itemRarity, itemProperty, damageType, condition };
}

export interface ItemListPage {
  rows: ItemSummaryDB[];
  total: number;
  offset: number;
  limit: number | null;
  facets: ItemFacets;
}

async function listItems(filter: ItemListFilter, viewer: ItemViewer): Promise<ItemListPage> {
  const [{ rows, total }, facetRows] = await inTransaction(async connection => {
    const page = await fetchItemPage(connection, filter, viewer);
    const facets = await fetchItemFacetRows(connection, { q: filter.q, includeSpecifics: filter.includeSpecifics }, viewer);
    return [page, facets] as const;
  }, "readSnapshot");
  const collect = <K extends keyof (typeof facetRows)[number]>(key: K) =>
    new Set(facetRows.map(row => row[key]).filter(value => value !== null));
  return {
    rows,
    total,
    offset: filter.offset,
    limit: filter.limit ?? null,
    facets: {
      kinds: inOrder(ITEM_KINDS, collect("kind")),
      categories: termsInOrder(ITEM_CATEGORIES, collect("category") as Set<string>),
      origins: inOrder(ORIGINS, collect("origin")),
      rarities: termsInOrder(ITEM_RARITIES, collect("rarity")),
      sources: [...collect("source")].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })),
    },
  };
}

async function getItem(id: number, viewer: ItemViewer): Promise<ItemDB> {
  return inTransaction(connection => requireItem(connection, id, viewer), "readSnapshot");
}

async function requireItem(connection: PoolConnection, id: number, viewer: ItemViewer): Promise<ItemDB> {
  const item = await fetchItemById(connection, id, viewer);
  if (!item) throw notFound();
  return item;
}

async function getItemUsage(id: number, viewer: ItemViewer): Promise<RecordUsage> {
  return inTransaction(async connection => fetchItemUsage(connection, await requireItem(connection, id, viewer), viewer), "readSnapshot");
}

export interface ItemMembersPage {
  relation: ItemMemberRelation | null;
  rows: Array<ItemSummaryDB & { quantity?: number | null }>;
  total: number;
  offset: number;
  limit: number;
}

async function getItemMembers(id: number, viewer: ItemViewer, page: ItemPage): Promise<ItemMembersPage> {
  return inTransaction(async connection => {
    const item = await requireItem(connection, id, viewer);
    if (item.kind === "family") {
      return { relation: "specific", ...(await fetchFamilySpecifics(connection, id, viewer, page)), ...page };
    }
    if (item.kind === "group") {
      return { relation: "group_member", ...(await fetchRelationMembers(connection, id, "group_member", viewer, page)), ...page };
    }
    const contents = await fetchRelationMembers(connection, id, "pack_content", viewer, page);
    // A pack whose contents are all hidden reads like an item without contents.
    return { relation: contents.total > 0 ? "pack_content" : null, ...contents, ...page };
  }, "readSnapshot");
}

/**
 * Each ref resolves to the one visible item it names: by name, else by alias, within its source
 * when it gives one. Several candidates are ambiguous, which reads the same as missing. Only the
 * viewer's own items are candidates, so a player's answer never depends on a hidden item.
 */
async function resolveItems(refs: ItemRef[], viewer: ItemViewer): Promise<Array<{ ref: ItemRef; row: ItemSummaryDB | null }>> {
  const keys = [...new Set(refs.map(ref => itemAliasKey(ref.name)))];
  const { byName, byAlias } = await inTransaction(
    connection => fetchItemsByNameOrAlias(connection, keys, viewer),
    "readSnapshot",
  );
  const only = (rows: ItemSummaryDB[]) => {
    const unique = [...new Map(rows.map(row => [row.id, row])).values()];
    return unique.length === 1 ? unique[0] : null;
  };
  return refs.map(ref => {
    const key = itemAliasKey(ref.name);
    const source = ref.source?.toLowerCase();
    const inSource = (row: ItemSummaryDB) => !source || row.source.toLowerCase() === source;
    const named = byName.filter(row => itemAliasKey(row.name) === key && inSource(row));
    if (named.length > 0) return { ref, row: only(named) };
    return { ref, row: only(byAlias.filter(match => match.key === key && inSource(match.row)).map(match => match.row)) };
  });
}

async function inTransaction<T>(
  work: (connection: PoolConnection) => Promise<T>,
  mode: "write" | "readCommitted" | "readSnapshot" = "write",
): Promise<T> {
  const connection = await dnd5ePool.getConnection();
  try {
    if (mode === "readSnapshot") {
      // Pin every query in the response to one InnoDB read view, including alias lookups.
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

// ─── GM writes ────────────────────────────────────────────────────────────────

const identityConflict = (message: string) => new HttpError(409, message);

/** See ItemDetails.effects: left out keeps the stored effects, an empty list removes them. */
function withStoredEffects(details: ItemDetails, stored: ItemEffect[] | undefined): ItemDetails {
  const { effects = stored, ...rest } = details;
  return effects?.length ? { ...rest, effects } : rest;
}

/**
 * Ties spell effects to the spell they name, among those players see in each of the item's campaigns
 * (by the library default for an item in every campaign). One with no such spell keeps only its name.
 * An id the request sends is kept while that spell exists.
 */
async function withSpellIds(connection: PoolConnection, input: ItemInput, campaignIds: number[] | null): Promise<ItemInput> {
  const spells = input.details.effects?.filter(effect => effect.kind === "spell") ?? [];
  if (spells.length === 0) return input;
  const live = new Set(await findLiveSpellIds(connection, spells.flatMap(spell => spell.spellId ?? [])));
  let candidates = await fetchSpellRefIndex(connection, [...new Set(spells.map(spell => spell.name))]);
  for (const campaignId of campaignIds ?? [null]) {
    const visible = await Promise.all(candidates.map(({ id }) => fetchSpellById(connection, id, { isGm: false, campaignId })));
    candidates = candidates.filter((_, index) => visible[index] !== null);
  }
  const lookup = buildSpellLookup(candidates);
  const effects = input.details.effects?.map((effect): ItemEffect => {
    if (effect.kind !== "spell" || (effect.spellId !== undefined && live.has(effect.spellId))) return effect;
    const named = { ...effect };
    delete named.spellId;
    const spell = resolveSpell(lookup, named);
    return spell ? { ...named, spellId: spell.id } : named;
  });
  return { ...input, details: { ...input.details, effects } };
}

async function withConflicts<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isDuplicateEntryError(error)) throw identityConflict("The item conflicts with an existing catalog identity.");
    throw error;
  }
}

// A base item is a concrete item that is not itself generated from a family. Its campaigns need
// not match the item's: where the base is not available, the item reads as having none.
async function checkBaseItem(connection: PoolConnection, baseItemId: number, itemId?: number): Promise<void> {
  if (baseItemId === itemId) throw new ValidationError("An item cannot be its own base item.");
  const base = await findBaseCandidate(connection, baseItemId);
  if (!base || base.deleted) throw new ValidationError("The base item does not exist.");
  if (base.kind !== "concrete" || base.hasFamily) {
    throw new ValidationError("A base item must be a concrete item that is not generated from a family.");
  }
}

// Created items are homebrew: no import identity, and no family unless a relations write adds one.
// Concrete by default; a family or group is in every campaign and has no base item. It is in every
// campaign or in the listed ones, which include the campaign it is created in, and the answer reads
// it there. `derivedFromId` (a duplicate's full input, see ItemDuplicateRequest) must be an item the
// viewer can write, as for a short duplicate; it is recorded and nothing else is read from it.
async function createItem(
  input: ItemInput,
  placement: CompendiumPlacement,
  viewer: ItemViewer,
  kind: ItemKind = "concrete",
  derivedFromId?: number,
): Promise<ItemDB> {
  if (placement.campaignIds !== null && (viewer.campaignId === null || !placement.campaignIds.includes(viewer.campaignId))) {
    throw new ValidationError("A new item's campaigns must include the campaign it is created in.");
  }
  if (kind !== "concrete") {
    if (placement.campaignIds !== null) throw new ValidationError("A family or group is in every campaign.");
    if (input.baseItemId !== undefined) throw new ValidationError("Only concrete items can name a base item.");
  }
  return withConflicts(() => inTransaction(async connection => {
    if (derivedFromId !== undefined) await lockInScope(connection, derivedFromId, viewer);
    if (placement.campaignIds !== null) await checkCampaigns(connection, placement.campaignIds);
    if (input.baseItemId !== undefined) await checkBaseItem(connection, input.baseItemId);
    await registerSource(connection, input.source);
    const linked = await withSpellIds(connection, { ...input, details: withStoredEffects(input.details, undefined) }, placement.campaignIds);
    const itemId = await insertHomebrewItem(connection, itemInputToDb(linked), placement, { kind, derivedFromId });
    await replaceItemAliases(connection, itemId, input.aliases);
    return requireItem(connection, itemId, viewer);
  }));
}

// Compares two form snapshots after the shared validator has normalized both.
function sameInput(a: ItemInput, b: ItemInput, vocabulary: ItemVocabulary): boolean {
  const canonical = (input: ItemInput) => {
    const validated = validateItemInput(input, vocabulary);
    return validated.ok ? JSON.stringify({ ...validated.value, aliases: [...validated.value.aliases].sort() }) : null;
  };
  const left = canonical(a);
  return left !== null && left === canonical(b);
}

type RenamedItem = ItemDB & { renamed?: RenameResult };

/**
 * A write that may rename the item. The records that refer to it are locked before the item (see
 * prepareRename), so the rename is planned from an unlocked read. `write` runs `repair` after its save.
 */
async function writeItemNames(
  id: number,
  nameAfter: (official: RecordName | null) => RecordName | null,
  write: (connection: PoolConnection, repair: () => Promise<RenameResult | undefined>) => Promise<RenamedItem>,
): Promise<RenamedItem> {
  return withConflicts(() => retryRename(() => inTransaction(async connection => {
    const before = await readItemNames(connection, id);
    const next = before && nameAfter(before.official);
    const repair: (() => Promise<RenameRepair>) | null = next ? await prepareRename(connection, "item", id, before.current, next) : null;
    const locked = await lockItem(connection, id);
    const after = locked && nameAfter(locked.official?.input ?? null);
    if (before && locked && !sameRecord(before.current, { name: locked.name, source: locked.source }) || next && after && !sameRecord(next, after)) {
      throw new StaleRename("The item was renamed at the same time. Try again.");
    }
    return write(connection, async () => (await repair?.())?.counts);
  }, "readCommitted")));
}

/**
 * Replaces an item's editable fields in place. Its role, import identity, family link and stored
 * source record are kept. A change to an imported item marks it edited, so imports skip it until it
 * is reset or forced. A new name or source also repairs the references to the item.
 */
async function updateItem(id: number, input: ItemInput, viewer: ItemViewer): Promise<RenamedItem> {
  return writeItemNames(id, () => ({ name: input.name, source: input.source }), async (connection, repair) => {
    const { locked, rows } = await lockInScope(connection, id, viewer);
    const current = await requireItem(connection, id, viewer);

    let baseItemId: number | null;
    if (locked.kind !== "concrete") {
      if (input.baseItemId !== undefined) throw new ValidationError("Only concrete items can name a base item.");
      baseItemId = null;
    } else if (locked.family_id !== null && locked.import_key !== null) {
      // A generated specific is its family applied to one base printing; that pair is its identity.
      // A homebrew item a GM attached to a family is free to change its base.
      if (input.baseItemId !== undefined && input.baseItemId !== locked.base_item_id) {
        throw identityConflict("A generated item's base printing cannot change. Duplicate it as homebrew instead.");
      }
      baseItemId = locked.base_item_id;
    } else if (input.baseItemId === undefined) {
      // A deleted base never reaches the form, so leaving it out keeps the stored link.
      baseItemId = locked.base_item_id !== null && current.base_name === null ? locked.base_item_id : null;
    } else {
      if (input.baseItemId !== locked.base_item_id) await checkBaseItem(connection, input.baseItemId, id);
      baseItemId = input.baseItemId;
    }

    const next: ItemInput = {
      ...input, details: withStoredEffects(input.details, current.details.effects), ...(baseItemId !== null ? { baseItemId } : {}),
    };
    if (baseItemId === null) delete next.baseItemId;
    const stored: ItemInput = { ...itemDbToInput(current) };
    if (locked.base_item_id !== null) stored.baseItemId = locked.base_item_id;
    if (sameInput(next, stored, await itemVocabulary())) return current;

    const locallyEdited = locked.locally_edited || locked.import_key !== null;
    await registerSource(connection, next.source);
    const linked = await withSpellIds(connection, next, locked.availability === "listed" ? [...rows.keys()] : null);
    await updateItemRow(connection, id, itemInputToDb(linked, locked.details.upstream), locallyEdited);
    await replaceItemAliases(connection, id, next.aliases);
    const renamed = await repair();
    return { ...await requireItem(connection, id, viewer), renamed };
  });
}

/** The upstream version of an imported item, as the PUT body takes it. 409 for homebrew. */
async function getOfficialItem(id: number, viewer: ItemViewer): Promise<ItemInput> {
  return inTransaction(async connection => {
    const { locked } = await lockInScope(connection, id, viewer);
    if (!locked.official) throw new HttpError(409, "This item has no official version.");
    return locked.official.input;
  });
}

/**
 * Restores the official version through the update path, its aliases and (for a group or pack) its
 * member rows, and clears `locally_edited`. Visibility, campaigns, deletion and family membership
 * are the GM's and stay.
 */
async function resetItem(id: number, viewer: ItemViewer): Promise<RenamedItem> {
  return writeItemNames(id, official => official, async (connection, repair) => {
    const { locked } = await lockInScope(connection, id, viewer);
    if (!locked.official) throw new HttpError(409, "This item has no official version.");
    const { input, relations } = locked.official;
    await updateItemRow(connection, id, itemInputToDb(input), false);
    await replaceItemAliases(connection, id, input.aliases);
    await replaceItemRelations(connection, id, relations);
    const renamed = await repair();
    return { ...await requireItem(connection, id, viewer), renamed };
  });
}

/**
 * A homebrew copy of any item, family and group included. See ItemDuplicateInput. The copy is hidden
 * and listed for the read's campaign (every campaign for a library read, a family or a group).
 */
async function duplicateItem(id: number, copy: ItemDuplicateInput, viewer: ItemViewer): Promise<ItemDB> {
  return withConflicts(() => inTransaction(async connection => {
    const { locked } = await lockInScope(connection, id, viewer);
    const current = await requireItem(connection, id, viewer);
    const source = copy.source ?? "homebrew";
    const name = copy.name ?? `${[...current.name].slice(0, ITEM_LIMITS.name - " (copy)".length).join("")} (copy)`;
    const input: ItemInput = { ...itemDbToInput(current), name, source, aliases: [] };
    if (locked.kind !== "concrete") delete input.baseItemId;
    else if (input.baseItemId !== undefined) {
      const base = await findBaseCandidate(connection, input.baseItemId);
      if (!base || base.deleted || base.kind !== "concrete" || base.hasFamily) delete input.baseItemId;
    }
    await registerSource(connection, source);
    const campaignIds = locked.kind === "concrete" && viewer.campaignId !== null ? [viewer.campaignId] : null;
    const copyId = await insertHomebrewItem(
      connection, itemInputToDb(input), { campaignIds, hidden: true }, { kind: locked.kind, derivedFromId: id },
    );
    if (locked.kind === "group") {
      const memberIds = await fetchGroupMemberIds(connection, id);
      const byId = new Map((await lockMemberCandidates(connection, memberIds)).map(member => [member.id, member]));
      const members = memberIds.flatMap(memberId => byId.get(memberId) ?? []).filter(member => !member.deleted);
      await replaceGroupMembers(connection, copyId, members);
    }
    return requireItem(connection, copyId, viewer);
  }));
}

/**
 * Sets the members of a family or group (see ItemRelationsInput). A family keeps its generated
 * specifics; an imported group becomes edited, so a re-import leaves its members alone.
 */
async function setItemRelations(id: number, memberIds: number[], viewer: ItemViewer): Promise<ItemDB> {
  return inTransaction(async connection => {
    const { locked } = await lockInScope(connection, id, viewer);
    if (locked.kind === "concrete") throw new ValidationError("Only a family or a group has members.");
    const candidates = await lockMemberCandidates(connection, memberIds);
    const byId = new Map(candidates.map(candidate => [candidate.id, candidate]));
    for (const memberId of memberIds) {
      const member = byId.get(memberId);
      if (!member || member.deleted) throw new ValidationError(`Item ${memberId} does not exist.`);
      if (member.kind !== "concrete") throw new ValidationError(`${member.name} is not a single item, so it cannot be a member.`);
      if (locked.kind === "family") {
        if (member.import_key !== null) throw new ValidationError(`${member.name} is imported; duplicate it to add it to a family.`);
        if (member.availability !== "all") throw new ValidationError(`${member.name} is limited to some campaigns; a family member is in every campaign.`);
        if (member.family_id !== null && member.family_id !== id) throw new ValidationError(`${member.name} already belongs to another family.`);
      }
    }
    if (locked.kind === "family") {
      await replaceFamilyMembers(connection, id, memberIds);
    } else {
      await replaceGroupMembers(connection, id, memberIds.map(memberId => byId.get(memberId)!));
      await markItemLocallyEdited(connection, id);
    }
    return requireItem(connection, id, viewer);
  });
}

/** See CompendiumVisibilityInput. */
async function setItemVisibility(id: number, change: ItemVisibilityInput, viewer: ItemViewer): Promise<ItemDB> {
  if (change.scope === "campaign" && viewer.campaignId === null) {
    throw new ValidationError("A campaign visibility change needs a campaignId.");
  }
  return inTransaction(async connection => {
    const { locked } = await lockInScope(connection, id, viewer);
    if (locked.availability === "listed") {
      if (change.scope !== "campaign" || change.hidden === null) {
        throw new ValidationError("An item listed for some campaigns has no library default.");
      }
      await setCampaignItemHidden(connection, id, viewer.campaignId!, change.hidden);
    } else if (change.scope === "campaign") {
      await setCampaignItemHidden(connection, id, viewer.campaignId!, change.hidden);
    } else {
      await setItemHidden(connection, id, change.hidden);
    }
    return requireItem(connection, id, viewer);
  });
}

/**
 * See CompendiumCampaignsInput. Only a concrete item that is not a generated specific may be listed.
 * Null: the read's campaign no longer has the item.
 */
async function setItemCampaigns(id: number, change: ItemCampaignsInput, viewer: ItemViewer): Promise<ItemDB | null> {
  return inTransaction(async connection => {
    const { locked, rows } = await lockInScope(connection, id, viewer);
    if (change.campaignIds === null) {
      // Each listed campaign's flag becomes its override; other campaigns follow the library default.
      if (locked.availability === "listed") await replaceItemCampaigns(connection, id, "all", [...rows].map(([campaignId, hidden]) => ({ campaignId, hidden })));
    } else {
      if (locked.kind !== "concrete" || locked.family_id !== null) {
        throw new ValidationError("Only a concrete item that is not generated from a family can be limited to some campaigns.");
      }
      await checkCampaigns(connection, change.campaignIds);
      const listed = change.campaignIds.map(campaignId => ({ campaignId, hidden: rows.get(campaignId) ?? locked.library_hidden }));
      await replaceItemCampaigns(connection, id, "listed", listed);
    }
    return fetchItemById(connection, id, viewer);
  });
}

// Soft deletion. Deleting a family also takes its generated specifics out of every read.
async function deleteItem(id: number, viewer: ItemViewer): Promise<void> {
  await inTransaction(async connection => {
    await lockInScope(connection, id, viewer);
    await softDeleteItem(connection, id);
  });
}

export default {
  viewerFor,
  itemVocabulary,
  listItems,
  getItem,
  getItemUsage,
  getItemMembers,
  resolveItems,
  createItem,
  updateItem,
  getOfficialItem,
  resetItem,
  duplicateItem,
  setItemRelations,
  setItemVisibility,
  setItemCampaigns,
  deleteItem,
};
