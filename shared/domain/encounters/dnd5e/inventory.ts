import {
  ITEM_CATEGORIES,
  ITEM_ID_MAX,
  ITEM_RARITIES,
  type ItemCategory,
  type ItemDamage,
  type ItemEffect,
  type ItemRarity,
} from "../../dnd5e/item.js";
import { DAMAGE_TYPE_NAMES } from "shared/domain/dnd5e/statChange.js";
import type { ItemUse } from "../../dnd5e/itemUse.js";
import type { WizardBook } from "./pcWizard/volumeCatalog.js";
import type { ArtificerCopy } from "shared/DTO/pcSheets/artificer.js";
import { isArtificerCopy } from "./artificer/rules.js";
import { isFeaturedNpc, type EntitySettings } from "./settings.js";
import type { PcCastingItem } from "./pcCastingItems.js";
import type { GuardianRank } from "./pcDruid/guardian.js";

/**
 * A manual record of what a template carries. Order is the GM's; names may repeat
 * (two "Healing potion" rows with different notes are fine).
 *
 * `itemId` optionally links the row to a dnd5e.items catalog item. `name` stays the saved label:
 * it is what a viewer sees when the item is hidden from them or deleted, so a link never replaces
 * it and a row is never linked by matching names. Rows without `itemId` are plain free text.
 *
 * `rowId` is the carried row's opaque, server-owned identity (see DnD5eInventoryRowId). A write
 * names it to keep a row's identity through reorders and edits; a write that omits it (an older
 * client) is matched by the server's compatibility rules, and a new row gets a fresh ID.
 */
export type DnD5eInventoryItem = {
  name: string;
  quantity: number;
  notes?: string;
  itemId?: number;
  rowId?: DnD5eInventoryRowId;
  /** Optional catalog-aligned metadata for custom (unlinked) items; omitted on linked catalog rows. */
  category?: ItemCategory;
  rarity?: ItemRarity;
  requiresAttunement?: boolean;
  chargeCapacity?: number;
  /**
   * Worn or wielded, so the item's `equipped` effects apply. Stored only while true. A write that
   * leaves it out keeps the flag of the row it continues; false clears it.
   */
  equipped?: boolean;
};

/**
 * Opaque carried-row identity, unique within one entity's inventory. Every read supplies one, even
 * for a list stored before IDs existed: such a row's ID derives from the entity, the stored revision
 * and the row position (`l-` namespace), so repeated reads agree without a rewrite. The next write
 * persists the IDs of the rows it keeps; new rows get server-generated IDs (`r-` namespace). Clients
 * never mint IDs: a write may only name IDs the stored list has.
 */
export type DnD5eInventoryRowId = string;

/**
 * Server-owned state of one physical copy, kept on a quantity-one row: attunement and bounded
 * charges. Only explicit sheet commands set it, splitting a copy out of a stack when needed. A
 * whole-list replacement may remove the copy when every retained row names its ID. Keeping the
 * copy preserves its state and link, and requires quantity one.
 */
export type DnD5eInventoryCopyState = {
  cauldron?: true;
  artificer?: ArtificerCopy;
  attuned?: true;
  /** Shared identity that lets copies of a custom (unlinked) item be attuned; see PcItemCopyState. */
  customAttunement?: { identity: string };
  charges?: { current: number; max: number };
  /** The one damage type of this copy, where its item has a row that is `fixed`. */
  damageType?: string;
};

/**
 * A row as dnd5e.entities.inventory stores it: the write fields plus server-owned metadata.
 * `rowId` is absent only on rows stored before IDs existed. Only the server writes this shape.
 */
export type DnD5eStoredInventoryItem = DnD5eInventoryItem & {
  copy?: DnD5eInventoryCopyState;
};

/** A stored row with its resolved identity: what the server's locked-list seam hands to commands. */
export type DnD5eIdentifiedInventoryItem = DnD5eStoredInventoryItem & { rowId: DnD5eInventoryRowId };

/**
 * What a reader may know of a row's linked catalog item, added by the server to each read.
 * A player gets it, and the row's `itemId`, only while the item is visible to them. A GM always
 * gets the `itemId`; `item` is absent for a deleted or out-of-campaign catalog item. `hidden`
 * marks a link that exists here but is hidden from players in this projection.
 */
export type DnD5eInventoryItemLink = {
  name: string;
  source: string;
  category?: string | null;
  rarity?: ItemRarity;
  hidden?: true;
};

/** A catalog item as it was read, and its family as well where the item's uses are the family's. */
export interface ItemRecord { id: number; revision: number; family?: { id: number; revision: number } }

/**
 * What a linked item does on a player character's sheet. Present only while the players of the
 * read's campaign can see the item, also in a GM's read, so every viewer calculates the same sheet.
 */
export type DnD5eInventoryItemRules = {
  /** Amulet of the Devout, TCE. Its daily use belongs to the attuned copy. */
  devout?: true;
  /** Exact identity of a visible, unedited item with special spell bonus requirements. */
  castingItem?: PcCastingItem;
  /** The three printed states of the Hide of the Feral Guardian. */
  feralGuardian?: GuardianRank;
  /** A reviewed, visible catalog printing. Free-text inventory names never grant a bonus. */
  monkGear?: import("shared/DTO/pcSheets/monk.js").PcMonkGear;
  category?: ItemCategory;
  /** The catalog's name, for an item with neither effects nor a weapon's attack. */
  name?: string;
  requiresAttunement?: true;
  /** Printed spellbook abilities, resolved from a visible catalog record. */
  wizardBook?: WizardBook;
  /** Elven Chain treats the wearer as trained with this particular piece. */
  armorTraining?: true;
  /** The user activates these spell effects without casting them (XDMG pp254, 286). */
  directMagic?: "driftglobe" | "etherealArmor";
  effects?: ItemEffect[];
  /** What it lets its bearer do, from the item itself or from its family. */
  uses?: ItemUse[];
  /** The catalog record behind its uses, its spells and its mastery, as it was read. */
  record?: ItemRecord;
  /** The Strength score armor asks for, or it slows its wearer. */
  strength?: number;
  /** A weapon's own attack, with the catalog's name and rarity (absent for `none`), which rows without `item` carry only here. */
  /** `kind`: the base weapon it is one of, where it has another name. */
  weapon?: { name?: string; kind?: string; printed?: true; rarity?: ItemRarity; damage: ItemDamage; weaponCategory?: string; range?: string; properties?: string[]; mastery?: string[] };
};

/**
 * Read-only fields added by the server. Server reads always set `rowId`; it stays optional in this
 * general transport type so callers and fixtures that omit it still compile (the PC sheet uses
 * DnD5eIdentifiedInventoryEntry). A write may echo server-owned `copy` state, which is ignored.
 */
export type DnD5eInventoryEntry = DnD5eInventoryItem & {
  item?: DnD5eInventoryItemLink;
  rules?: DnD5eInventoryItemRules;
  /** GM only. The stored link belongs to another campaign. */
  catalogOutOfScope?: true;
  copy?: DnD5eInventoryCopyState;
};

/** A projected row whose identity is guaranteed (every server read). */
export type DnD5eIdentifiedInventoryEntry = DnD5eInventoryEntry & { rowId: DnD5eInventoryRowId };

/**
 * GET, PUT and POST .../items under /api/dnd5e/entities/:id/inventory answer with this body.
 * `revision` counts the writes to the list (an inventory never written is revision 0).
 */
export type DnD5eInventory = { items: DnD5eInventoryEntry[]; revision: number };

/** An inventory read whose rows all carry their identity (every server read). */
export type DnD5eIdentifiedInventory = { items: DnD5eIdentifiedInventoryEntry[]; revision: number };

/**
 * PUT /api/dnd5e/entities/:id/inventory body. With `expectedRevision`, the list replaces the
 * stored one only while the stored revision still matches; without it, it always does.
 */
export type DnD5eInventoryReplacement = { items: DnD5eInventoryItem[]; expectedRevision?: number };

/**
 * POST /api/dnd5e/entities/:id/inventory/items body (GM): append one catalog item to the latest
 * stored list. The row is saved as `name`, or as the catalog item's name without one. Players see the
 * saved name even while the item is hidden from them.
 */
export type DnD5eInventoryAppend = { itemId: number; quantity: number; name?: string; notes?: string };

/** The 409 body for a replacement whose expectedRevision is stale: the stored list, unchanged. */
export type DnD5eInventoryConflict = { message: string; revision: number; items: DnD5eInventoryEntry[] };

// A saved name holds a whole catalog item name (ITEM_LIMITS.name), since an append copies it.
export const INVENTORY_LIMITS = { items: 500, name: 255, notes: 2000, revision: 4_294_967_295, rowId: 64, charges: 999 } as const;

/** Row IDs are short opaque tokens; the server's namespaces use letters, digits and dashes. */
const ROW_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Only player characters and featured NPCs keep an inventory. Other templates retain stored items but show none. */
export function hasInventory(entity: { role: string; settings?: EntitySettings }): boolean {
  return entity.role === "pc" || isFeaturedNpc(entity);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Quantity, notes and link rules shared by list rows and appends. Throws an Error starting with `row`.
function validateRowFields(row: string, fields: Record<string, unknown>): Pick<DnD5eInventoryItem, "quantity" | "notes" | "itemId"> {
  const { quantity, notes, itemId } = fields;

  if (typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error(`${row}: quantity must be a whole number of at least 1`);
  }

  if (notes !== undefined && notes !== null && typeof notes !== "string") throw new Error(`${row}: notes must be text`);
  const trimmedNotes = typeof notes === "string" ? notes.trim() : "";
  if (trimmedNotes.length > INVENTORY_LIMITS.notes) throw new Error(`${row}: notes are longer than ${INVENTORY_LIMITS.notes} characters`);

  if (itemId !== undefined && itemId !== null
    && (typeof itemId !== "number" || !Number.isInteger(itemId) || itemId < 1 || itemId > ITEM_ID_MAX)) {
    throw new Error(`${row}: itemId must be a catalog item id`);
  }

  return {
    quantity,
    ...(trimmedNotes ? { notes: trimmedNotes } : {}),
    ...(typeof itemId === "number" ? { itemId } : {}),
  };
}

function validateRowId(row: string, rowId: unknown): DnD5eInventoryRowId | undefined {
  if (rowId === undefined || rowId === null) return undefined;
  if (typeof rowId !== "string" || rowId.length === 0 || rowId.length > INVENTORY_LIMITS.rowId || !ROW_ID_PATTERN.test(rowId)) {
    throw new Error(`${row}: rowId must be an inventory row ID`);
  }
  return rowId;
}

function validateRowName(row: string, name: unknown): string {
  if (typeof name !== "string" || name.trim() === "") throw new Error(`${row} needs a name`);
  const trimmedName = name.trim();
  if (trimmedName.length > INVENTORY_LIMITS.name) throw new Error(`${row}: name is longer than ${INVENTORY_LIMITS.name} characters`);
  return trimmedName;
}

// The fields every row has, in the order a stored row keeps them. Throws an Error starting with `row`.
function validateWriteRow(row: string, raw: unknown): DnD5eInventoryItem {
  if (!isRecord(raw)) throw new Error(`${row} must be an object`);
  const name = validateRowName(row, raw.name);
  const { quantity, notes, itemId } = validateRowFields(row, raw);
  const rowId = validateRowId(row, raw.rowId);
  const { equipped } = raw;
  if (equipped !== undefined && equipped !== null && typeof equipped !== "boolean") throw new Error(`${row}: equipped must be true or false`);
  let customMeta: Pick<DnD5eInventoryItem, "category" | "rarity" | "requiresAttunement" | "chargeCapacity"> = {};
  if (itemId === undefined) {
    const { category, rarity, requiresAttunement, chargeCapacity } = raw;
    if (category !== undefined && category !== null && category !== "") {
      if (typeof category !== "string" || !(ITEM_CATEGORIES as readonly string[]).includes(category)) {
        throw new Error(`${row}: category must be a valid item category`);
      }
      customMeta = { ...customMeta, category: category as ItemCategory };
    }
    if (rarity !== undefined && rarity !== null && rarity !== "") {
      if (typeof rarity !== "string" || !(ITEM_RARITIES as readonly string[]).includes(rarity)) {
        throw new Error(`${row}: rarity must be a valid item rarity`);
      }
      customMeta = { ...customMeta, rarity: rarity as ItemRarity };
    }
    if (requiresAttunement !== undefined && requiresAttunement !== null) {
      if (typeof requiresAttunement !== "boolean") {
        throw new Error(`${row}: requiresAttunement must be true or false`);
      }
      if (requiresAttunement) customMeta = { ...customMeta, requiresAttunement: true };
    }
    if (chargeCapacity !== undefined && chargeCapacity !== null) {
      if (typeof chargeCapacity !== "number" || !Number.isSafeInteger(chargeCapacity) || chargeCapacity < 1 || chargeCapacity > INVENTORY_LIMITS.charges) {
        throw new Error(`${row}: chargeCapacity must be a whole number from 1 to ${INVENTORY_LIMITS.charges}`);
      }
      customMeta = { ...customMeta, chargeCapacity };
    }
  }
  return {
    name,
    quantity,
    ...(notes !== undefined ? { notes } : {}),
    ...(itemId !== undefined ? { itemId } : {}),
    ...(rowId !== undefined ? { rowId } : {}),
    ...(typeof equipped === "boolean" ? { equipped } : {}),
    ...customMeta,
  };
}

function validateList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("items must be an array");
  if (value.length > INVENTORY_LIMITS.items) throw new Error(`An inventory holds at most ${INVENTORY_LIMITS.items} items`);
  return value;
}

/**
 * Validates an inventory list from a write body (PUT) and returns it normalized. Old
 * `{ name, quantity, notes? }` rows stay valid; `itemId` and `rowId` are optional, and one list may
 * name a row ID only once. Server-owned fields a client echoes from its read, such as `item` and
 * `copy`, are dropped. Whether a linked item exists, and whether a named row ID belongs
 * to the stored list, are the server's checks. Throws an Error naming the row on a bad list.
 */
export function validateInventory(value: unknown): DnD5eInventoryItem[] {
  const seen = new Set<string>();
  return validateList(value).map((raw: unknown, index) => {
    const row = `Item ${index + 1}`;
    const item = validateWriteRow(row, raw);
    if (item.rowId !== undefined) {
      if (seen.has(item.rowId)) throw new Error(`${row}: rowId appears more than once`);
      seen.add(item.rowId);
    }
    return item;
  });
}

function validateCopyState(row: string, raw: unknown, quantity: number): DnD5eInventoryCopyState | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) throw new Error(`${row}: copy state must be an object`);
  const { attuned, charges, customAttunement, artificer, cauldron, damageType } = raw;
  if (cauldron !== undefined && cauldron !== true) throw new Error(`${row}: invalid cauldron vial`);
  if (artificer !== undefined && !isArtificerCopy(artificer)) throw new Error(`${row}: invalid Artificer copy`);
  if (attuned !== undefined && typeof attuned !== "boolean") throw new Error(`${row}: attuned must be true or false`);
  if (damageType !== undefined && !DAMAGE_TYPE_NAMES.some(type => type === damageType)) throw new Error(`${row}: unknown damage type`);
  let validCharges: DnD5eInventoryCopyState["charges"];
  if (charges !== undefined && charges !== null) {
    if (!isRecord(charges)) throw new Error(`${row}: charges must be an object`);
    const { current, max } = charges;
    const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);
    if (!whole(max) || max < 1 || max > INVENTORY_LIMITS.charges) {
      throw new Error(`${row}: charges.max must be a whole number from 1 to ${INVENTORY_LIMITS.charges}`);
    }
    if (!whole(current) || current < 0 || current > max) throw new Error(`${row}: charges.current must be a whole number from 0 to charges.max`);
    validCharges = { current, max };
  }
  let validCustom: DnD5eInventoryCopyState["customAttunement"];
  if (customAttunement !== undefined && customAttunement !== null) {
    const identity = isRecord(customAttunement) ? customAttunement.identity : undefined;
    if (typeof identity !== "string" || identity.length === 0 || identity.length > INVENTORY_LIMITS.name) {
      throw new Error(`${row}: customAttunement.identity must be a non-empty string of at most ${INVENTORY_LIMITS.name} characters`);
    }
    validCustom = { identity };
  }
  const state: DnD5eInventoryCopyState = {
    ...(cauldron && { cauldron }),
    ...(artificer ? { artificer } : {}),
    ...(attuned === true ? { attuned: true as const } : {}),
    ...(validCustom ? { customAttunement: validCustom } : {}),
    ...(validCharges ? { charges: validCharges } : {}),
    ...(damageType !== undefined ? { damageType: damageType as string } : {}),
  };
  if (Object.keys(state).length === 0) return undefined;
  if (quantity !== 1) throw new Error(`${row}: only a single copy (quantity 1) can carry copy state`);
  return state;
}

/**
 * Validates a stored list (the dnd5e.entities.inventory column, or the server's own replacement for
 * it) and returns it normalized with its server-owned metadata. Unlike a write body, a stored list
 * keeps `copy` on quantity-one rows. resolveInventoryRowIds gives each row a unique identity even
 * when stored IDs repeat. Throws an Error naming the row.
 */
export function validateStoredInventory(value: unknown): DnD5eStoredInventoryItem[] {
  return validateList(value).map((raw: unknown, index) => {
    const row = `Item ${index + 1}`;
    const { equipped, ...item } = validateWriteRow(row, raw);
    const record = raw as Record<string, unknown>;
    const copy = validateCopyState(row, record.copy, item.quantity);
    return { ...item, ...(equipped ? { equipped } : {}), ...(copy ? { copy } : {}) };
  });
}

/**
 * The derived ID of a row stored before row IDs existed: entity, stored revision and position, in
 * the `l-` namespace that server-generated IDs (`r-`) never use.
 */
export function legacyInventoryRowId(entityId: number, revision: number, index: number): DnD5eInventoryRowId {
  return `l-${entityId}-${revision}-${index}`;
}

/**
 * Every stored row with its identity: its persisted `rowId`, or the derived legacy ID when it has
 * none (or repeats an earlier row's ID). Pure, so repeated reads of the same stored list agree.
 */
export function resolveInventoryRowIds(
  entityId: number, revision: number, items: DnD5eStoredInventoryItem[]
): DnD5eIdentifiedInventoryItem[] {
  const used = new Set<string>();
  return items.map((item, index) => {
    let rowId = item.rowId !== undefined && !used.has(item.rowId) ? item.rowId : legacyInventoryRowId(entityId, revision, index);
    // A hand-edited list could already use the derived ID; fall back to a suffixed one.
    for (let n = 1; used.has(rowId); n++) rowId = `${legacyInventoryRowId(entityId, revision, index)}-${n}`;
    used.add(rowId);
    return { ...item, rowId };
  });
}

/**
 * A PUT's expectedRevision: undefined when omitted (an unconditional replacement), otherwise a
 * whole number of at least 0. Throws an Error on anything else, null included, so a malformed
 * value never turns into an unconditional overwrite.
 */
export function validateExpectedRevision(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > INVENTORY_LIMITS.revision) {
    throw new Error("expectedRevision must be a whole number of at least 0");
  }
  return value;
}

/** Validates an append body and returns it normalized. Throws an Error on a bad body. */
export function validateInventoryAppend(value: unknown): DnD5eInventoryAppend {
  if (!isRecord(value)) throw new Error("The item to add must be an object");
  if (value.itemId === undefined || value.itemId === null) throw new Error("Choose a catalog item to add");
  const { quantity, notes, itemId } = validateRowFields("The item to add", value);
  // A blank name is refused: falling back to the catalog name could reveal a hidden item.
  const name = value.name === undefined ? undefined : validateRowName("The item to add", value.name);
  return { itemId: itemId as number, quantity, ...(name !== undefined ? { name } : {}), ...(notes !== undefined ? { notes } : {}) };
}
