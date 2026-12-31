import type { DnD5eEntityDB, ProvenanceColumn } from "src/api/compendium/entities/dnd5e/types.js";

export interface FiveEToolsMonster {
  [key: string]: unknown;
  name?: string;
  source?: string;
  page?: number;
}

export interface EntityTagDB {
  tag_type: string;
  tag: string;
}

export interface FiveEToolsEntityImportPayload {
  entity: Omit<DnD5eEntityDB, "id" | "created_at" | ProvenanceColumn>;
  tags: EntityTagDB[];
  source?: string;
  page?: number;
  /** Reactions it can take a round, where the book says a number. A setting of the creature, which stays the GM's. */
  reactions?: number;
  warnings: string[];
}
