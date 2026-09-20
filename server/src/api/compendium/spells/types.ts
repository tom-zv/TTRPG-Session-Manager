import type { SpellCastingUnit, SpellInput, SpellSchool, SpellTagType } from "shared/domain/dnd5e/spell.js";

// dnd5e.spells row, as written by the importer and the API.
export interface SpellWriteDB {
  name: string;
  source: string;
  page: number | null;
  level: number;
  school: SpellSchool;
  ritual: boolean;
  concentration: boolean;
  casting_time: string;
  casting_unit: SpellCastingUnit;
  casting_trigger: string | null;
  range_text: string;
  range_feet: number | null;
  comp_v: boolean;
  comp_s: boolean;
  comp_m: boolean;
  material: string | null;
  material_cost_cp: number | null;
  material_consumed: boolean;
  duration: string;
  description: string;
  higher_levels: string | null;
}

/**
 * Who is reading, and in which campaign: GMs see hidden spells, players only visible ones, both
 * among the spells in every campaign and those listed for this one. A null campaign (GMs only)
 * reads the library: the every-campaign spells with their defaults.
 */
export interface SpellViewer {
  isGm: boolean;
  campaignId: number | null;
}

/** Campaign state of a spell row as the read's campaign sees it. */
export interface SpellScopeDB {
  is_hidden: boolean;                 // as the read's campaign sees it
  library_hidden: boolean;            // the stored flag: an 'all' spell's library default
  overridden: boolean;                // the read's campaign overrides an 'all' spell's default
  campaign_ids: number[] | null;      // a listed spell's campaigns; null for an 'all' spell
}

export interface SpellDB extends SpellWriteDB, SpellScopeDB {
  id: number;
  import_key: string | null;
  locally_edited: boolean;
  derived_from_id: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface SpellTagDB {
  tag_type: SpellTagType;
  tag: string;
}

export type SpellSummaryDB = Pick<SpellDB,
  "id" | "name" | "source" | "level" | "school" | "ritual" | "concentration" |
  "casting_time" | "casting_unit" | "comp_v" | "comp_s" | "comp_m" | "import_key" | "locally_edited"> & SpellScopeDB;

/** What a write needs to know about a row. */
export interface SpellLockDB {
  id: number;
  availability: "all" | "listed";
  library_hidden: boolean;            // the stored is_hidden
  locally_edited: boolean;
  deleted: boolean;
  official: SpellInput | null;        // null for homebrew
  spell: SpellWriteDB;
  tags: SpellTagDB[];
}
