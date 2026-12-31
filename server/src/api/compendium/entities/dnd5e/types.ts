import type { CreatureCatalog } from "shared/domain/encounters/dnd5e/catalog.js";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import type { ActionUse } from "shared/domain/dnd5e/actionUse.js";
import type { CompendiumGmState } from "shared/domain/compendiumScope.js";

import { CoreEntityDB, CoreEntitySummaryDB } from "../types.js";
import type { EntitySettings } from "shared/domain/encounters/dnd5e/settings.js";
import type { PrintedDetails } from "shared/domain/encounters/dnd5e/printedDetails.js";
import type {
  DnD5eEntitySize,
  SpellcastingDisplay,
  SpellEntry,
  SpellFrequencyGroup,
} from "shared/domain/encounters/dnd5e/entity.js";

export interface DamageModifierDB {
  damage_type: string;
  condition_note?: string;
}

export interface ConditionImmunityDB {
  condition_name: string;
  condition_note?: string;
}

export interface EntityTraitDB {
  name: string;
  description: string;
  use_rules?: ActionUse | null;
  sort_order?: number;
}

export interface EntityActionDB {
  name: string;
  description: string;
  use_rules?: ActionUse | null;
  action_type: string;
  sort_order?: number;
}

// Represents spell slots for a particular level
export interface SpellcastingLevelDB {
  level: number;
  slots?: number;
  lower_level?: number;
  spells: SpellEntry[];
}

// Represents a complete spellcasting ability after DB query
export interface EntitySpellcastingDB {
  name: string;
  display_as?: SpellcastingDisplay;
  ability?: string;           // spellcasting ability: 'int', 'wis', 'cha'
  save_dc?: number;
  spell_attack_bonus?: number;
  descriptions: string[];
  hide_spell_list?: boolean;
  // slot-based spellcasting
  levels?: SpellcastingLevelDB[];
  // usage-based spellcasting, in display order
  frequency_groups?: SpellFrequencyGroup[];
}

export interface DnD5eEntityDB extends CoreEntityDB {
  catalog?: CreatureCatalog | null;
  class_build?: PcBuild | null;
  import_key?: string | null;
  settings?: EntitySettings;
  role: 'pc' | 'npc' | 'creature';
  creature_type?: string;
  type_tags?: string[];
  cr?: string;
  ac: number;
  hp: number;
  hp_formula?: string;
  printed_details?: PrintedDetails;
  speeds: { [key: string]: number };
  size: DnD5eEntitySize;
  alignment: string;
  ability_scores: {
    str: number;
    dex: number;
    con: number;
    int: number;
    wis: number;
    cha: number;
  };
  saves?: { [key: string]: string };
  skills?: { [key: string]: string };
  passive_perception?: number;
  senses?: string[];
  languages?: string[];
  resistances?: DamageModifierDB[];
  immunities?: DamageModifierDB[];
  vulnerabilities?: DamageModifierDB[];
  condition_immunities?: ConditionImmunityDB[];
  traits?: EntityTraitDB[];
  actions?: EntityActionDB[];
  spellcasting?: EntitySpellcastingDB[];
  legendary_action_count?: number;
  legendary_header?: string[];
  // Provenance (ENTITY_SELECT). `source` is writable; the rest is written by the importer and the server.
  source: string;
  page?: number | null;
  /** Habitat, treasure and group, written by the importer. */
  classification_tags?: Array<{ type: "environment" | "treasure" | "group"; tag: string }> | null;
  imported: number | boolean;
  locally_edited: number | boolean;
  import_revision?: string | null;
  deleted_at?: Date | string | null;
  derived_from_id?: number | null;
}

/** Selected by every entity and summary read; never taken from a request body. */
export type ProvenanceColumn = "source" | "page" | "classification_tags" | "imported" | "locally_edited" | "import_revision" | "deleted_at" | "derived_from_id";

type NullableWriteColumn =
  | "image_url" | "creature_type" | "type_tags" | "cr" | "hp_formula" | "printed_details" | "speeds" | "saves" | "skills"
  | "passive_perception" | "languages" | "legendary_header";

type WritableColumns = Omit<DnD5eEntityDB, "catalog" | "class_build" | "import_key" | "id" | "created_at" | "controller_user_ids" | "controller_revision" | ProvenanceColumn> & { source?: string };
export type DnD5eEntityWriteDB = {
  [K in keyof WritableColumns]: WritableColumns[K] | (K extends NullableWriteColumn ? null : never);
};

export type DnD5eEntityUpdateDB = Partial<DnD5eEntityWriteDB>;

export interface DnD5eEntitySummaryDB extends CoreEntitySummaryDB {
  role: 'pc' | 'npc' | 'creature';
  cr?: string | null;
  hp: number;
  hp_by_rule?: number | boolean | null;
  creature_type?: string | null;
  size: DnD5eEntitySize;
  featured_npc?: number | boolean;
  source: string;
  page?: number | null;
  imported: number | boolean;
  locally_edited: number | boolean;
  /** Compendium reads: campaign state in the read's campaign (answered to GMs only). */
  scope?: CompendiumGmState;
}
