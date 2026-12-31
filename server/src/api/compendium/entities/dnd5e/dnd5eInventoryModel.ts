import { wizardBookFromKey } from "shared/domain/encounters/dnd5e/pcWizard/volumeCatalog.js";
import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { type SqlExecutor, dnd5ePool, withReadSnapshot, withTransaction } from "src/db.js";
import { type ItemPayment, reverseItemPayments } from "src/api/pcSheets/itemPayments.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { monkGear } from "shared/domain/encounters/dnd5e/pcMonk/gear.js";
import type { ItemCategory, ItemDamage, ItemEffect, ItemRarity } from "shared/domain/dnd5e/item.js";
import type { ItemUse } from "shared/domain/dnd5e/itemUse.js";
import { isDevoutAmulet } from "shared/domain/encounters/dnd5e/pcPaladin/devout.js";
import { baseVisibleTo } from "src/api/compendium/items/itemModel.js";
import { pcCastingItem } from "shared/domain/encounters/dnd5e/pcCastingItems.js";
import { guardianRank } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import {
  INVENTORY_LIMITS,
  resolveInventoryRowIds,
  validateStoredInventory,
  type DnD5eIdentifiedInventory,
  type DnD5eIdentifiedInventoryEntry,
  type DnD5eIdentifiedInventoryItem,
  type DnD5eInventoryAppend,
  type DnD5eInventoryItem,
  type DnD5eInventoryItemRules,
  type DnD5eInventoryRowId,
  type DnD5eStoredInventoryItem,
} from "shared/domain/encounters/dnd5e/inventory.js";
import type {
  InventoryAppendResult as EntityInventoryAppendResult,
  InventoryReplaceResult as EntityInventoryReplaceResult,
  InventoryViewer,
} from "../entityModel.js";
import { PARTY_CHARACTER_WHERE, HAS_INVENTORY_SQL, isPartyCharacter } from "./dnd5eEntityModel.js";
import { syncPcStatBlock, type SettledVitals } from "src/api/pcSheets/pcStatBlock.js";

// ─── Inventory ────────────────────────────────────────────────────────────────
// The JSON column dnd5e.entities.inventory and its counter inventory_revision. They are kept out of
// ENTITY_SELECT and extractDnD5eTableFields: only these functions read or write them, so template
// reads carry no gear and a full template save never replaces it.
//
// Rows may link a dnd5e.items catalog item. Every read adds what the viewer may know of it:
// - a player gets `itemId` and `item` only while the item is visible in the campaign of the read
//   (not deleted, in every campaign or listed for that one, not hidden there, and its family neither; see
//   itemModel.ts), and otherwise just the saved name, quantity and notes;
// - a GM always gets `itemId`. Out-of-campaign and deleted links read as the saved name and stay
//   editable. Links available in this scope show its effective hidden flag;
// - both get the item's `rules` (what it does on a character sheet) only while the players of that
//   campaign see the item, so GM and player calculate the same sheet.
// Every write of a player character's list also refreshes the stat-block totals items change, and settles maximum HP when
// Constitution from items changed (syncPcStatBlock). A GM's write with no campaign selected calculates them with the items
// the character's own campaigns show its players (sheetLinks), and answers as any library read does.
//
// Row identity (see DnD5eInventoryRowId): every read gives each row a `rowId`, derived for rows stored
// before IDs existed. Every write persists the IDs of all rows it keeps and mints `r-` IDs for new
// ones. Only sheet commands using lockInventoryForWrite/storeLockedInventory set server-owned
// `copy` state.
//
// Lock order: a caller that also locks core.entities (template saves) locks it first; then the
// dnd5e.entities row FOR UPDATE (lockInventoryForWrite), then any per-PC rows keyed by it
// (dnd5e.pc_sheets), then the catalog rows FOR SHARE (done here). Item writers lock catalog rows
// after any entities whose text they repair, so the order cannot deadlock, and appends, replacements
// and sheet commands on one entity serialize on the entity row. An inventory write that settles
// maximum HP locks its pc_sheets row after the catalog rows. That is safe: a writer of that row holds
// the entity row first, so none can hold it while this transaction does.
// Several entities: lock them in ascending ID order.
//
// GMs write any eligible inventory. A player writes only their characters in the campaign's party,
// and may link only items they can see there. A player's read leaves out links they cannot see, so
// their save keeps those: a row that names its stored rowId keeps its unseen link, and an unlinked
// row without an ID named like a stored row with such a link gets it back (before any other match).


type CatalogLink = {
  id: number;
  name: string;
  source: string;
  category: string | null;
  rarity: ItemRarity;
  concrete: boolean;
  hidden: boolean;
  deleted: boolean;
  inScope: boolean;
  rules: DnD5eInventoryItemRules | undefined;
};

/** A base weapon that the campaign's players do not see gives nobody its name, so that GM and player read the same sheet. */
const PLAYERS = { isGm: false };

/** The catalog columns behind DnD5eInventoryItemRules. JSON_OBJECT gives null for a missing detail. */
const RULES_SQL = `i.requires_attunement, i.revision, f.id AS family_id, f.revision AS family_revision, b.name AS base_name, i.import_key, i.locally_edited, JSON_OBJECT(
              'effects', JSON_EXTRACT(i.details, '$.effects'), 'damage', JSON_EXTRACT(i.details, '$.damage'),
              'strength', JSON_EXTRACT(i.details, '$.strength'), 'weaponCategory', JSON_EXTRACT(i.details, '$.weaponCategory'), 'range', JSON_EXTRACT(i.details, '$.range'),
              'properties', JSON_EXTRACT(i.details, '$.properties'), 'mastery', JSON_EXTRACT(i.details, '$.mastery'),
              'uses', JSON_EXTRACT(i.details, '$.uses'), 'familyUses', JSON_EXTRACT(f.details, '$.uses')) AS rules`;

type StoredRules = {
  effects: ItemEffect[] | null; strength: number | null; damage: ItemDamage | null; weaponCategory: string | null; range: string | null;
  properties: string[] | null; mastery: string[] | null; uses: ItemUse[] | null; familyUses: ItemUse[] | null;
};

function readRules(row: RowDataPacket): DnD5eInventoryItemRules | undefined {
  const gear = row.import_key && !row.locally_edited ? monkGear(row.name, row.source) : undefined;
  const devout = !row.locally_edited && isDevoutAmulet(row.import_key);
  const castingItem = row.locally_edited ? undefined : pcCastingItem(row.import_key);
  const feralGuardian = row.locally_edited ? undefined : guardianRank(row.import_key);
  const { effects, strength, damage, weaponCategory, range, properties, mastery, uses: own, familyUses } =
    (typeof row.rules === "string" ? JSON.parse(row.rules) : row.rules) as StoredRules;
  const key = row.locally_edited ? "" : String(row.import_key);
  const wizardBook = wizardBookFromKey(key);
  const directMagic = /^named:driftglobe\|x?dmg$/.test(key) ? "driftglobe"
    : /^(?:specific:plate armor of etherealness \(\*\)\|xdmg>(?:half )?plate armor\|xphb|named:plate armor of etherealness\|dmg)$/.test(key) ? "etherealArmor" : undefined;
  const armorTraining = /^(?:specific:elven chain\|xdmg>chain (?:mail|shirt)\|xphb|named:elven chain\|dmg)$/.test(key);
  // An item without uses of its own has those of its family. A weapon's mastery is a use too, of the weapon itself.
  const uses = own ?? familyUses ?? [];
  const record = { id: row.id as number, revision: row.revision as number,
    ...(!own && uses.length ? { family: { id: row.family_id as number, revision: row.family_revision as number } } : {}) };
  const used = { ...(uses.length ? { uses } : {}), ...(uses.length || (damage && mastery?.length) || effects?.some(({ kind }) => kind === "spell") ? { record } : {}) };
  // What a plain item is says whether an infusion can go on it.
  if (!effects?.length && !damage && !gear && !armorTraining && !wizardBook && !castingItem && !devout && !feralGuardian && !directMagic) {
    return row.category || uses.length
      ? { ...(row.category ? { category: row.category as ItemCategory } : {}), name: row.name as string, ...(row.requires_attunement && uses.length ? { requiresAttunement: true } : {}), ...used } : undefined;
  }
  return {
    ...used,
    ...(castingItem && { castingItem }),
    ...(feralGuardian && { feralGuardian }),
    ...(gear ? { monkGear: gear, name: row.name as string } : {}),
    ...(row.category ? { category: row.category as ItemCategory } : {}),
    ...(devout ? { devout: true } : {}),
    ...(row.requires_attunement ? { requiresAttunement: true } : {}),
    ...(wizardBook ? { wizardBook } : {}),
    ...(armorTraining ? { armorTraining: true } : {}),
    ...(directMagic && { directMagic }),
    ...(effects?.length ? { effects } : {}),
    ...(strength ? { strength } : {}),
    ...(damage ? {
      weapon: {
        ...(row.import_key && !row.locally_edited ? { printed: true } : {}),
        name: row.name as string, ...(row.base_name && row.base_name !== row.name ? { kind: row.base_name as string } : {}), ...(row.rarity !== "none" ? { rarity: row.rarity as ItemRarity } : {}),
        damage, ...(weaponCategory ? { weaponCategory } : {}), ...(range ? { range } : {}),
        ...(properties?.length ? { properties } : {}), ...(mastery?.length ? { mastery } : {}),
      },
    } : {}),
  };
}

type InventoryReplaceResult = EntityInventoryReplaceResult<"dnd5e">;
type InventoryAppendResult = EntityInventoryAppendResult<"dnd5e">;
type InvalidLink = { status: "invalidLink"; row: number; reason: "unavailable" | "notConcrete" };

/** A new server-owned row ID, in the namespace legacy derived IDs (`l-`) never use. */
export const newInventoryRowId = (): DnD5eInventoryRowId => `r-${randomUUID().replaceAll("-", "")}`;

function readInventoryColumn(entityId: number, revision: number, value: unknown): DnD5eIdentifiedInventoryItem[] {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  // Stored lists were validated on write; re-validating keeps a hand-edited row from reaching clients malformed.
  const items = parsed === null || parsed === undefined ? [] : validateStoredInventory(parsed);
  return resolveInventoryRowIds(entityId, revision, items);
}

// The linked catalog rows, keyed by ID, as `campaignId` sees them (null: the library defaults).
// `lock` share-locks the items and their families for a write.
async function fetchCatalogLinks(
  db: SqlExecutor,
  ids: number[],
  lock: boolean,
  campaignId: number | null
): Promise<Map<number, CatalogLink>> {
  // Bind the whole set once: a hit can exceed MySQL’s 65,535 placeholders, and chunks could see different rules.
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT i.id, i.name, i.source, i.category, i.rarity, i.kind, ${RULES_SQL},
            (COALESCE(iv.is_hidden, i.is_hidden) = 1 OR COALESCE(fv.is_hidden, f.is_hidden, 0) = 1) AS hidden,
            (i.availability = 'all' OR iv.item_id IS NOT NULL) AS in_scope,
            (i.deleted_at IS NOT NULL OR f.deleted_at IS NOT NULL) AS deleted
     FROM dnd5e.items i
     CROSS JOIN (SELECT CAST(? AS SIGNED) AS id) cs
     JOIN JSON_TABLE(?, '$[*]' COLUMNS (id INT PATH '$')) linked ON linked.id = i.id
     LEFT JOIN dnd5e.items f ON f.id = i.family_id
     LEFT JOIN dnd5e.items b ON b.id = i.base_item_id AND ${baseVisibleTo(PLAYERS)}
     LEFT JOIN dnd5e.item_campaigns iv ON iv.item_id = i.id AND iv.campaign_id = cs.id
     LEFT JOIN dnd5e.item_campaigns fv ON fv.item_id = f.id AND fv.campaign_id = cs.id${lock ? " FOR SHARE OF i, f" : ""}`,
    [campaignId, JSON.stringify(unique)]
  );
  return new Map(rows.map(row => [row.id as number, {
    id: row.id as number,
    name: row.name as string,
    source: row.source as string,
    category: (row.category as string | null) ?? null,
    rarity: row.rarity as ItemRarity,
    concrete: row.kind === "concrete",
    hidden: Boolean(row.hidden),
    deleted: Boolean(row.deleted),
    inScope: Boolean(row.in_scope),
    rules: readRules(row),
  }]));
}

/** The campaigns a character is in: the parties that hold it, and those a listed character is placed in. */
async function campaignsOfCharacter(db: SqlExecutor, entityId: number): Promise<number[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT campaign_id AS id FROM core.campaign_party WHERE entity_id = ?
     UNION SELECT ev.campaign_id FROM core.entity_campaigns ev
       JOIN core.entities c ON c.id = ev.entity_id AND c.availability = 'listed' WHERE ev.entity_id = ?
     ORDER BY id`, [entityId, entityId]
  );
  return rows.map(row => row.id as number);
}

/**
 * The links a character's sheet is calculated with: the viewer's own `links`, read in their campaign. With no campaign
 * selected, an item counts when the players of any campaign the character is in see it; a character in none keeps the
 * library's reading. For withRules only: never show a viewer these links.
 */
async function sheetLinks(
  db: SqlExecutor, entityId: number, links: Map<number, CatalogLink>, viewer: InventoryViewer,
): Promise<Map<number, CatalogLink>> {
  if (campaignOf(viewer) !== null || links.size === 0) return links;
  const campaigns = await campaignsOfCharacter(db, entityId);
  if (campaigns.length === 0) return links;
  const merged = new Map<number, CatalogLink>();
  for (const campaignId of campaigns) {
    for (const [id, link] of await fetchCatalogLinks(db, [...links.keys()], false, campaignId)) {
      if (!playerSees(merged.get(id))) merged.set(id, link);
    }
  }
  return merged;
}

const linkedIds = (items: DnD5eInventoryItem[]) =>
  items.flatMap(item => (item.itemId === undefined ? [] : [item.itemId]));

const campaignOf = (viewer: InventoryViewer) => (viewer.isGm ? viewer.campaignId : viewer.party.campaignId);

/** Whether a player's read shows this link (see toEntries). */
const playerSees = (link: CatalogLink | undefined) => link !== undefined && !link.deleted && link.inScope && !link.hidden;

/** The link of a stored row that the writer's read left out (a player's unseen link), if any. */
const unseenLink = (row: DnD5eInventoryItem, links: Map<number, CatalogLink>, writer: InventoryViewer): number | undefined =>
  !writer.isGm && row.itemId !== undefined && !playerSees(links.get(row.itemId)) ? row.itemId : undefined;

// What the writer's read showed of a row (stored) or what its write sent (incoming): label, quantity,
// notes and visible link. Used to recognise a row an older client sent back without its ID.
function visibleKey(row: DnD5eInventoryItem, hiddenLink: boolean): string {
  return JSON.stringify([row.name, row.quantity, row.notes ?? "", hiddenLink ? null : row.itemId ?? null]);
}

type Reconciled =
  | { status: "ok"; items: DnD5eIdentifiedInventoryItem[] }
  | { status: "invalidRowId"; row: number; reason: "foreign" | "duplicate" }
  /** A tracked copy would be restacked, relinked, or left unmatched by a write with ID-less rows. */
  | { status: "trackedConflict" };

/**
 * Matches a whole-list write to the locked stored rows, giving each incoming row its identity and the
 * server-owned metadata of the row it continues. In order:
 * 1. A row naming a `rowId` continues that stored row (a foreign or repeated ID is invalid).
 * 2. If every incoming row names an ID, omitted tracked copies are deleted. If any incoming
 *    row lacks an ID, each unnamed tracked copy must match exactly one ID-less row with the same
 *    visible fields, with no competing stored row. A kept copy must keep its link and quantity one.
 * 3. Remaining ID-less rows (players first, as before row IDs): an unlinked row takes back the link
 *    of a stored row of the same name whose link their read left out, preferring one it shows
 *    unchanged, then in list order. Then rows keep the ID of an unchanged plain row, then of any
 *    plain row of the same name. These matches never carry metadata.
 * 4. Anything else is a new row with a new ID.
 * A player's row continuing a stored row whose link they cannot see keeps that link unless it sets one.
 */
function reconcileRows(
  stored: DnD5eIdentifiedInventoryItem[],
  incoming: DnD5eInventoryItem[],
  storedLinks: Map<number, CatalogLink>,
  writer: InventoryViewer
): Reconciled {
  const storedIndex = new Map(stored.map((row, index) => [row.rowId, index]));
  const continues: (number | undefined)[] = incoming.map(() => undefined);
  const taken = new Set<number>();

  for (const [i, row] of incoming.entries()) {
    if (row.rowId === undefined) continue;
    const s = storedIndex.get(row.rowId);
    if (s === undefined) return { status: "invalidRowId", row: i + 1, reason: "foreign" };
    if (taken.has(s)) return { status: "invalidRowId", row: i + 1, reason: "duplicate" };
    continues[i] = s;
    taken.add(s);
  }

  const storedKey = stored.map(row => visibleKey(row, unseenLink(row, storedLinks, writer) !== undefined));
  const incomingKey = incoming.map(row => visibleKey(row, false));
  const freeIncoming = (i: number) => continues[i] === undefined && incoming[i].rowId === undefined;
  const freeStored = (s: number) => !taken.has(s);

  const hasIdlessRows = incoming.some(row => row.rowId === undefined);
  for (const [s, row] of stored.entries()) {
    if (!hasIdlessRows || !freeStored(s) || row.copy === undefined) continue;
    const candidates = incoming.flatMap((_, i) => (freeIncoming(i) && incomingKey[i] === storedKey[s] ? [i] : []));
    const peers = stored.filter((_, other) => freeStored(other) && storedKey[other] === storedKey[s]).length;
    if (candidates.length !== 1 || peers !== 1) return { status: "trackedConflict" };
    continues[candidates[0]] = s;
    taken.add(s);
  }

  const effectiveLink = (i: number): number | undefined => {
    const s = continues[i];
    const row = incoming[i];
    if (row.itemId !== undefined || s === undefined) return row.itemId;
    return unseenLink(stored[s], storedLinks, writer);
  };

  for (const [i, row] of incoming.entries()) {
    const s = continues[i];
    if (s === undefined || stored[s].copy === undefined) continue;
    if (row.quantity !== 1 || effectiveLink(i) !== stored[s].itemId) return { status: "trackedConflict" };
  }

  const plain = (s: number) => freeStored(s) && stored[s].copy === undefined;
  const hidden = (s: number) => unseenLink(stored[s], storedLinks, writer) !== undefined;
  const reclaims = (i: number, s: number) => hidden(s) && incoming[i].itemId === undefined && stored[s].name === incoming[i].name;
  const passes: Array<(i: number, s: number) => boolean> = [
    // Unseen links first, so an unchanged plain row of the same name cannot take the place of a row
    // whose link the player's read left out (that link would be lost).
    (i, s) => reclaims(i, s) && storedKey[s] === incomingKey[i],
    reclaims,
    (i, s) => storedKey[s] === incomingKey[i],
    (i, s) => stored[s].name === incoming[i].name && !hidden(s),
  ];
  for (const matches of passes) {
    for (const i of incoming.keys()) {
      if (!freeIncoming(i)) continue;
      const s = stored.findIndex((_, candidate) => plain(candidate) && matches(i, candidate));
      if (s === -1) continue;
      continues[i] = s;
      taken.add(s);
    }
  }

  return {
    status: "ok",
    items: incoming.map((row, i) => {
      const s = continues[i];
      const previous = s === undefined ? undefined : stored[s];
      const itemId = effectiveLink(i);
      const equipped = row.equipped ?? previous?.equipped;
      return {
        name: row.name,
        quantity: row.quantity,
        ...(row.notes !== undefined ? { notes: row.notes } : {}),
        ...(itemId !== undefined ? { itemId } : {}),
        ...(itemId === undefined && row.category !== undefined ? { category: row.category } : {}),
        ...(itemId === undefined && row.rarity !== undefined ? { rarity: row.rarity } : {}),
        ...(itemId === undefined && row.requiresAttunement ? { requiresAttunement: true } : {}),
        ...(itemId === undefined && row.chargeCapacity !== undefined ? { chargeCapacity: row.chargeCapacity } : {}),
        ...(equipped ? { equipped } : {}),
        rowId: previous?.rowId ?? newInventoryRowId(),
        ...(previous?.copy ? { copy: previous.copy } : {}),
      };
    }),
  };
}

function projectLink(link: CatalogLink, includeHidden: boolean) {
  return {
    name: link.name,
    source: link.source,
    ...(link.category ? { category: link.category } : {}),
    rarity: link.rarity,
    ...(includeHidden && link.hidden ? { hidden: true as const } : {}),
  };
}

/** Stored rows with what their items do on a character sheet, as the campaign's players see them. */
const withRules = (items: DnD5eIdentifiedInventoryItem[], links: Map<number, CatalogLink>): DnD5eIdentifiedInventoryEntry[] =>
  items.map(row => {
    const link = row.itemId === undefined ? undefined : links.get(row.itemId);
    return link?.rules && playerSees(link) ? { ...row, rules: link.rules } : row;
  });

/** The stored rows with their `rules`, for calculating the sheet on the server. Not a viewer's projection: links stay. */
export async function attachItemRules(
  connection: SqlExecutor, items: DnD5eIdentifiedInventoryItem[], viewer: InventoryViewer,
): Promise<DnD5eIdentifiedInventoryEntry[]> {
  return withRules(items, await fetchCatalogLinks(connection, linkedIds(items), false, campaignOf(viewer)));
}

/** A character's carried rows with their `rules`, for a template write that holds the entity row. */
export async function readRowsWithRules(
  connection: SqlExecutor, entityId: number, viewer: InventoryViewer,
): Promise<DnD5eIdentifiedInventoryEntry[]> {
  return (await readRowsWithRulesByEntity(connection, [entityId], viewer)).get(entityId) ?? [];
}

/**
 * readRowsWithRules for several characters, keyed by entity ID (a missing entity has no key). One
 * statement reads every linked catalog row, so an item two of them carry has the same rules for both
 * even in a READ COMMITTED transaction. Takes no locks: the caller holds the entity rows or a read snapshot.
 */
export async function readRowsWithRulesByEntity(
  connection: SqlExecutor, entityIds: readonly number[], viewer: InventoryViewer,
): Promise<Map<number, DnD5eIdentifiedInventoryEntry[]>> {
  if (entityIds.length === 0) return new Map();
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT id, inventory, COALESCE(inventory_revision, 0) AS revision
     FROM dnd5e.entities WHERE id IN (${entityIds.map(() => "?").join(", ")})`, [...entityIds]
  );
  const carried = rows.map(row => {
    const entityId = row.id as number;
    return { entityId, items: readInventoryColumn(entityId, Number(row.revision), row.inventory) };
  });
  const links = await fetchCatalogLinks(connection, carried.flatMap(({ items }) => linkedIds(items)), false, campaignOf(viewer));
  const read = new Map<number, DnD5eIdentifiedInventoryEntry[]>();
  for (const { entityId, items } of carried) read.set(entityId, withRules(items, await sheetLinks(connection, entityId, links, viewer)));
  return read;
}

function toEntries(items: DnD5eIdentifiedInventoryItem[], links: Map<number, CatalogLink>, viewer: InventoryViewer): DnD5eIdentifiedInventoryEntry[] {
  return withRules(items, links).map(({ itemId, ...row }) => {
    if (itemId === undefined) return row;
    const link = links.get(itemId);
    const available = link !== undefined && !link.deleted;
    if (!viewer.isGm) {
      return available && link.inScope && !link.hidden ? { ...row, itemId, item: projectLink(link, false) } : row;
    }
    if (!available) return { ...row, itemId };
    if (!link.inScope) return { ...row, itemId, catalogOutOfScope: true };
    return { ...row, itemId, item: projectLink(link, true) };
  });
}

/**
 * Projects stored rows (with their resolved IDs) for the viewer, adding what they may know of each
 * link in the viewer's campaign. `lock` share-locks the linked catalog rows (inside a write).
 */
export async function projectInventory(
  connection: PoolConnection,
  items: DnD5eIdentifiedInventoryItem[],
  revision: number,
  viewer: InventoryViewer,
  lock = false
): Promise<DnD5eIdentifiedInventory> {
  const links = await fetchCatalogLinks(connection, linkedIds(items), lock, campaignOf(viewer));
  return { items: toEntries(items, links, viewer), revision };
}

/**
 * The inventory of an entity that has one, as the viewer may see it, read on the caller's connection
 * (for one consistent read of a sheet and its gear), or null when it is missing or ineligible. A
 * player qualifies only for one of their characters in the campaign's party. Writes nothing.
 */
export async function readInventory(connection: PoolConnection, entityId: number, viewer: InventoryViewer): Promise<DnD5eIdentifiedInventory | null> {
  const where = viewer.isGm
    ? `c.id = ? AND ${HAS_INVENTORY_SQL}`
    : `c.id = ? AND ${PARTY_CHARACTER_WHERE}`;
  const params = viewer.isGm ? [entityId] : [entityId, viewer.party.userId, viewer.party.campaignId];
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT e.inventory, COALESCE(e.inventory_revision, 0) AS revision
     FROM core.entities c JOIN dnd5e.entities e ON c.id = e.id WHERE ${where}`,
    params
  );
  if (!rows[0]) return null;
  const revision = Number(rows[0].revision);
  return projectInventory(connection, readInventoryColumn(entityId, revision, rows[0].inventory), revision, viewer);
}

/**
 * The inventory of an entity that has one, as the viewer may see it, or null when it is missing
 * or ineligible. A player qualifies only for one of their characters in the campaign's party.
 */
async function getInventory(entityId: number, viewer: InventoryViewer): Promise<DnD5eIdentifiedInventory | null> {
  // One read view for the list and its catalog rows, so a concurrent hide cannot slip between them.
  return withReadSnapshot(dnd5ePool, connection => readInventory(connection, entityId, viewer));
}

/** A locked stored list (see lockInventoryForWrite): rows with their resolved IDs and the stored revision. */
export type LockedInventory = { entityId: number; items: DnD5eIdentifiedInventoryItem[]; revision: number };

/**
 * Locks an eligible entity's row FOR UPDATE on the caller's transaction and returns its stored list
 * with resolved row IDs, or null when it is missing or ineligible (for a player: not one of their
 * characters in the campaign's party). See the lock order at the top of this file. The caller checks
 * its expected revision against `revision` before writing.
 */
export async function lockInventoryForWrite(
  connection: PoolConnection,
  entityId: number,
  writer: InventoryViewer
): Promise<LockedInventory | null> {
  // The lock also keeps a concurrent role or Featured change from slipping between the check and the write.
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT e.inventory, COALESCE(e.inventory_revision, 0) AS revision
     FROM dnd5e.entities e WHERE e.id = ? AND ${HAS_INVENTORY_SQL} FOR UPDATE`,
    [entityId]
  );
  if (!rows[0]) return null;
  if (!writer.isGm && !await isPartyCharacter(connection, writer.party, entityId)) return null;
  const revision = Number(rows[0].revision);
  return { entityId, items: readInventoryColumn(entityId, revision, rows[0].inventory), revision };
}

async function writeInventory(connection: PoolConnection, entityId: number, items: DnD5eIdentifiedInventoryItem[]): Promise<number> {
  await connection.execute(
    "UPDATE dnd5e.entities SET inventory = ?, inventory_revision = COALESCE(inventory_revision, 0) + 1 WHERE id = ?",
    [JSON.stringify(items), entityId]
  );
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT inventory_revision AS revision FROM dnd5e.entities WHERE id = ?",
    [entityId]
  );
  return Number(rows[0].revision);
}

/**
 * Each link must name a concrete catalog item that is not deleted (and, for a player, that they can
 * see), except a link the stored list already has, so an editor round trip keeps its history: rows
 * can be edited, moved or detached, but no new row may link it. A row that continues a stored row by
 * identity (`continued[i]`: the row its ID names, or a split copy's source stack) may keep only that
 * row's own link. Other rows (an older editor's, or new ones) share the links of the stored rows no
 * identity continues, each at most as many times as they have it.
 */
function checkLinks(
  stored: DnD5eIdentifiedInventoryItem[],
  items: DnD5eInventoryItem[],
  continued: (DnD5eInventoryItem | undefined)[],
  links: Map<number, CatalogLink>,
  writer: InventoryViewer
): InvalidLink | null {
  const named = new Set(continued);
  const historical = new Map<number, number>();
  for (const id of linkedIds(stored.filter(row => !named.has(row)))) historical.set(id, (historical.get(id) ?? 0) + 1);
  for (const [index, item] of items.entries()) {
    if (item.itemId === undefined) continue;
    const link = links.get(item.itemId);
    if (!link) return { status: "invalidLink", row: index + 1, reason: "unavailable" };
    if (link.deleted || (!writer.isGm && !playerSees(link))) {
      const own = continued[index];
      if (own !== undefined) {
        if (own.itemId !== item.itemId) return { status: "invalidLink", row: index + 1, reason: "unavailable" };
      } else {
        const remaining = historical.get(item.itemId) ?? 0;
        if (remaining === 0) return { status: "invalidLink", row: index + 1, reason: "unavailable" };
        historical.set(item.itemId, remaining - 1);
      }
    }
    if (!link.concrete) return { status: "invalidLink", row: index + 1, reason: "notConcrete" };
  }
  return null;
}

export type StoreLockedInventoryResult =
  /** `settled`: the sheet row and current HP, when the write moved the maximum HP credit under them. */
  | { status: "saved"; items: DnD5eIdentifiedInventoryItem[]; inventory: DnD5eIdentifiedInventory; settled?: SettledVitals }
  | { status: "full" }
  | InvalidLink;

/**
 * One physical copy split out of a locked stack: `rowId` is the copy's new ID (from
 * newInventoryRowId, e.g. the ID a sheet command planned the split with), `sourceRowId` the stack's.
 */
export type InventorySplit = { sourceRowId: DnD5eInventoryRowId; rowId: DnD5eInventoryRowId };

/**
 * Checks a server-built list's row IDs and declared splits against the locked list and returns, per
 * row, the locked row it continues by identity: the row its ID names, or a split copy's source stack
 * (undefined for a row without an ID, which is new). An ID must be a locked row's or a declared split
 * copy's, once. Each split copy must be a quantity-one row with a new `r-` ID and its source's link;
 * the source stack must stay in the list, and its quantity plus its copies must equal its locked
 * quantity. Throws an Error otherwise (a programming error in the command).
 */
function continuedRows(
  locked: DnD5eIdentifiedInventoryItem[], items: DnD5eStoredInventoryItem[], splits: InventorySplit[]
): (DnD5eIdentifiedInventoryItem | undefined)[] {
  const lockedById = new Map(locked.map(row => [row.rowId, row]));
  const sources = new Map(splits.map(split => [split.rowId, split.sourceRowId]));
  if (sources.size !== splits.length) throw new Error("A split copy is declared more than once");
  const used = new Set<string>();
  const copiesOf = new Map<DnD5eInventoryRowId, number>();
  const continued = items.map((row, index) => {
    if (row.rowId === undefined) return undefined;
    if (used.has(row.rowId)) throw new Error(`Item ${index + 1}: rowId appears more than once`);
    used.add(row.rowId);
    const own = lockedById.get(row.rowId);
    if (own !== undefined) return own;
    const sourceRowId = sources.get(row.rowId);
    const source = sourceRowId === undefined ? undefined : lockedById.get(sourceRowId);
    if (!source || !row.rowId.startsWith("r-")) throw new Error(`Item ${index + 1}: rowId is not a row of this inventory`);
    if (row.quantity !== 1 || row.itemId !== source.itemId) {
      throw new Error(`Item ${index + 1}: a split copy is one item with its stack's link`);
    }
    copiesOf.set(source.rowId, (copiesOf.get(source.rowId) ?? 0) + 1);
    return source;
  });
  if ([...sources.keys()].some(rowId => !used.has(rowId))) throw new Error("A declared split copy is missing from the list");
  for (const [sourceRowId, copies] of copiesOf) {
    const stack = items.find(row => row.rowId === sourceRowId);
    if (!stack || stack.quantity + copies !== lockedById.get(sourceRowId)?.quantity) {
      throw new Error(`Split copies of ${sourceRowId} do not match its stored quantity`);
    }
  }
  return continued;
}

/**
 * Replaces a locked inventory (from lockInventoryForWrite on the same connection) with `items`, a
 * server-built list such as a sheet command's result: advances inventory_revision and returns the
 * stored rows (with every persisted ID) and their projection for the writer. Rows keep the `rowId`
 * they name, which must be one of the locked rows' IDs or a declared split copy's, and appear once;
 * a row without one is new and gets a fresh ID. A split copy continues its source stack (see
 * continuedRows), so it may keep a link the writer could not add now, as the stack does. Server-owned
 * `copy` state is stored as given, after validation. Links follow checkLinks. Returns
 * "full" over the row limit and writes nothing on any failure. Throws an Error for a malformed list,
 * an unknown or repeated ID, or a split that does not match the locked stack.
 */
export async function storeLockedInventory(
  connection: PoolConnection,
  locked: LockedInventory,
  items: DnD5eStoredInventoryItem[],
  writer: InventoryViewer,
  { splits = [] }: { splits?: InventorySplit[] } = {}
): Promise<StoreLockedInventoryResult> {
  if (items.length > INVENTORY_LIMITS.items) return { status: "full" };
  const validated = validateStoredInventory(items);
  const continued = continuedRows(locked.items, validated, splits);
  const identified = validated.map((row): DnD5eIdentifiedInventoryItem => ({ ...row, rowId: row.rowId ?? newInventoryRowId() }));
  const links = await fetchCatalogLinks(connection, linkedIds([...locked.items, ...identified]), true, campaignOf(writer));
  const invalid = checkLinks(locked.items, identified, continued, links, writer);
  if (invalid) return invalid;
  const revision = await writeInventory(connection, locked.entityId, identified);
  const rules = await sheetLinks(connection, locked.entityId, links, writer);
  const settled = await syncPcStatBlock(connection, locked.entityId, withRules(locked.items, rules), withRules(identified, rules));
  return { status: "saved", items: identified, settled, inventory: { items: toEntries(identified, links, writer), revision } };
}

/**
 * Replace a whole inventory (see the writers above). With `expectedRevision`, only while the stored
 * revision matches; otherwise nothing is written and the result carries the stored list as the
 * writer reads it. Rows are matched to stored rows by reconcileRows: a foreign or repeated `rowId`
 * is a 400. Relinking or restacking a tracked copy or leaving one unmatched in a write with
 * ID-less rows returns the same conflict as a stale revision. Links follow checkLinks. Returns
 * null, writing nothing, for a missing or ineligible entity.
 */
async function replaceInventory(
  entityId: number,
  replacement: DnD5eInventoryItem[],
  expectedRevision: number | undefined,
  writer: InventoryViewer
): Promise<InventoryReplaceResult | null> {
  return withTransaction(dnd5ePool, async connection => {
    const campaignId = campaignOf(writer);
    const stored = await lockInventoryForWrite(connection, entityId, writer);
    if (!stored) return null;
    const conflict = async () =>
      ({ status: "conflict" as const, inventory: await projectInventory(connection, stored.items, stored.revision, writer) });
    if (expectedRevision !== undefined && expectedRevision !== stored.revision) return conflict();

    const storedLinks = await fetchCatalogLinks(connection, linkedIds(stored.items), true, campaignId);
    const reconciled = reconcileRows(stored.items, replacement, storedLinks, writer);
    if (reconciled.status === "invalidRowId") {
      throw new ValidationError(reconciled.reason === "duplicate"
        ? `Item ${reconciled.row}: rowId appears more than once`
        : `Item ${reconciled.row}: rowId is not a row of this inventory`);
    }
    if (reconciled.status === "trackedConflict") return conflict();

    const items = reconciled.items;
    const storedById = new Map(stored.items.map(row => [row.rowId, row]));
    const named = replacement.map(row => (row.rowId === undefined ? undefined : storedById.get(row.rowId)));
    const links = await fetchCatalogLinks(connection, linkedIds(items), true, campaignId);
    const invalid = checkLinks(stored.items, items, named, links, writer);
    if (invalid) return invalid;

    const revision = await writeInventory(connection, entityId, items);
    // One reading of each item for both lists: an item hidden between the two reads is no change of this write.
    const rules = await sheetLinks(connection, entityId, new Map([...storedLinks, ...links]), writer);
    await syncPcStatBlock(connection, entityId, withRules(stored.items, rules), withRules(items, rules));
    return { status: "saved", inventory: { items: toEntries(items, links, writer), revision } };
  }, "READ COMMITTED");
}

/**
 * Append one catalog item to the latest stored list, saved under the item's current name. The item
 * must be concrete and not deleted; a GM may give a hidden one, a player only one they can see.
 * Returns null for a missing or ineligible entity.
 */
async function appendInventoryItem(
  entityId: number, append: DnD5eInventoryAppend, writer: InventoryViewer
): Promise<InventoryAppendResult | null> {
  return withTransaction(dnd5ePool, async connection => {
    const stored = await lockInventoryForWrite(connection, entityId, writer);
    if (!stored) return null;

    const [item] = (await fetchCatalogLinks(connection, [append.itemId], true, campaignOf(writer))).values();
    if (!item || item.deleted || !item.concrete || (!writer.isGm && !playerSees(item))) return { status: "itemUnavailable" };
    if (stored.items.length >= INVENTORY_LIMITS.items) return { status: "full" };

    const items: DnD5eIdentifiedInventoryItem[] = [
      ...stored.items,
      {
        name: append.name ?? item.name, quantity: append.quantity, ...(append.notes !== undefined ? { notes: append.notes } : {}),
        itemId: item.id, rowId: newInventoryRowId(),
      },
    ];
    const revision = await writeInventory(connection, entityId, items);
    const links = await fetchCatalogLinks(connection, linkedIds(items), true, campaignOf(writer));
    const rules = await sheetLinks(connection, entityId, links, writer);
    await syncPcStatBlock(connection, entityId, withRules(stored.items, rules), withRules(items, rules));
    return { status: "saved", inventory: { items: toEntries(items, links, writer), revision } };
  }, "READ COMMITTED");
}

export default { getInventory, replaceInventory, appendInventoryItem };

/** A Build write already holds this inventory lock and settles its own stats and HP from the surviving rows. */
export async function pruneArtificerItems(connection: PoolConnection, locked: LockedInventory, ids: ReadonlySet<string>) {
  const items = locked.items.filter(row => !row.copy?.artificer || !ids.has(row.rowId));
  if (items.length === locked.items.length) return locked;
  const revision = await writeInventory(connection, locked.entityId, items);
  return { ...locked, items, revision };
}

/** An encounter correction already owns this character's locks. Restore what its items paid only, preserving every other row,
 * and what the items change on the stat block. Answers the sheet row where that moved it. */
export async function restoreItemPayments(
  connection: PoolConnection, entityId: number, viewer: InventoryViewer, payments: readonly ItemPayment[], redo: boolean,
) {
  const locked = await lockInventoryForWrite(connection, entityId, viewer);
  const items = locked && reverseItemPayments(locked.items, payments, redo);
  if (!items) throw new Error("What paid changed during correction.");
  await writeInventory(connection, entityId, items);
  const links = await fetchCatalogLinks(connection, linkedIds([...locked.items, ...items]), true, campaignOf(viewer));
  const rules = await sheetLinks(connection, entityId, links, viewer);
  return (await syncPcStatBlock(connection, entityId, withRules(locked.items, rules), withRules(items, rules)))?.row;
}
