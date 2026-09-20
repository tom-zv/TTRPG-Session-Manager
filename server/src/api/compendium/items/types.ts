import type { ItemCategory, ItemInput, ItemKind, ItemRarity, StoredItemDetails } from "shared/domain/dnd5e/item.js";

/** A relation row of an item as the importer resolved it (dnd5e.item_relations). */
export interface ItemOfficialRelation {
  relation: "group_member" | "pack_content";
  position: number;
  memberRef: string;
  memberItemId: number | null;
  quantity: number | null;
}

/**
 * dnd5e.items.official: the record as the importer last produced it. `input` is the PUT write shape;
 * `upstream` is the preserved source record (effects read it); `relations` are the member rows.
 */
export interface ItemOfficial {
  input: ItemInput;
  upstream?: Record<string, unknown>;
  relations: ItemOfficialRelation[];
}

/**
 * Who is reading, and in which campaign: GMs see hidden items, players only visible ones, both
 * among the items in every campaign and those listed for this one. Nobody sees deleted items. A
 * null campaign (GMs only) reads the library: the every-campaign items with their defaults.
 */
export interface ItemViewer {
  isGm: boolean;
  campaignId: number | null;
}

// A dnd5e.items row as the item API reads it, with its family and its viewer-visible base item.
export interface ItemSummaryDB {
  id: number;
  kind: ItemKind;
  import_key: string | null;
  name: string;
  source: string;
  category: ItemCategory | null;
  rarity: ItemRarity;
  requires_attunement: boolean;
  attunement_note: string | null;
  value_cp: number | null;
  weight_lb: number | null;
  is_hidden: boolean;                 // as the read's campaign sees it
  library_hidden: boolean;            // the stored flag: an 'all' item's library default
  overridden: boolean;                // the read's campaign overrides an 'all' item's default
  campaign_ids: number[] | null;      // a listed item's campaigns; null for an 'all' item
  locally_edited: boolean;
  family_id: number | null;
  family_name: string | null;
  family_source: string | null;
  family_hidden: boolean;
  base_item_id: number | null;        // the stored link, whether or not the viewer can see it
  base_name: string | null;           // set only when the viewer can see the base item
  base_source: string | null;
  aliases: string[];
}

export interface ItemDB extends ItemSummaryDB {
  page: number | null;
  details: StoredItemDetails;
  import_revision: string | null;
  derived_from_id: number | null;
}

// Columns the item API writes. Kind, import identity, family and provenance are never written here.
export interface ItemWriteDB {
  name: string;
  source: string;
  page: number | null;
  category: ItemCategory | null;
  rarity: ItemRarity;
  requires_attunement: boolean;
  attunement_note: string | null;
  value_cp: string | null;            // exact 4-place decimal text
  weight_lb: string | null;
  details: StoredItemDetails;
  base_item_id: number | null;
}

/** What the service needs to know about a row before it writes it, read under a row lock. */
export interface ItemLockDB {
  id: number;
  kind: ItemKind;
  import_key: string | null;
  family_id: number | null;
  base_item_id: number | null;
  availability: "all" | "listed";
  library_hidden: boolean;            // the stored is_hidden
  locally_edited: boolean;
  deleted: boolean;
  details: StoredItemDetails;
  official: ItemOfficial | null;
  name: string;
  source: string;
}
