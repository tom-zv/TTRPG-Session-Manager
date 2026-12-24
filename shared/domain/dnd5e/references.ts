import type { PcCatalogKind, PcCatalogOptionIdentity } from "../../DTO/pcCatalog/types.js";
import type { DnD5eEntitySummary } from "../encounters/dnd5e/entity.js";

/** How many records a rename repair changed, per Compendium family. A record counts once in `total`. */
export interface RenameResult {
  entities: number;
  items: number;
  spells: number;
  options: number;
  /** Player characters whose sheet changed. */
  characters: number;
  total: number;
}

/** GET /api/dnd5e/items/:id/usage and /pc-options/:id/usage (GM): the records that use this one, by name. */
export interface RecordUsage {
  /** Stat blocks that mention it, or (an item) carry it. */
  entities: Array<{ id: number; name: string }>;
  items: Array<{ id: number; name: string; source: string }>;
  spells: Array<{ id: number; name: string; source: string }>;
  options: Array<{ id: number; kind: PcCatalogKind; name: string; source: string }>;
  /** Player characters that carry the item, or have the option on their sheet. */
  characters: Array<{ id: number; name: string }>;
}

/** An {@option} mention: its name, and its source and kind when the author gave them. */
export interface OptionRef {
  name: string;
  source?: string;
  kind?: PcCatalogKind;
}

export const OPTION_RESOLVE_LIMIT = 100;

/** POST /api/dnd5e/pc-options/resolve */
export interface OptionResolveRequest {
  refs: OptionRef[];
}

/**
 * One entry per reference, in order. Null: hidden from this viewer, missing, or several options of the
 * campaign fit, also when this viewer sees only one of them.
 */
export interface OptionResolveResult {
  results: Array<{ ref: OptionRef; option: PcCatalogOptionIdentity | null }>;
}

/** A {@creature} mention: its name, and its source when the text gives one. */
export interface EntityRef {
  name: string;
  source?: string;
}

export const ENTITY_RESOLVE_LIMIT = 100;

/** POST /api/dnd5e/entities/resolve?campaignId= */
export interface EntityResolveRequest {
  refs: EntityRef[];
}

/** What a mention shows of its creature before the sheet is read. */
export type EntityIdentity = Pick<DnD5eEntitySummary, "templateId" | "name" | "role" | "creatureType" | "size" | "source"> & {
  /** GM reads: players of the read's campaign do not see it. */
  hidden?: true;
};

/**
 * One entry per reference, in order. Null: hidden from this viewer, missing, or several creatures of
 * the campaign fit, also when this viewer sees only one of them. Player characters never fit.
 */
export interface EntityResolveResult {
  results: Array<{ ref: EntityRef; entity: EntityIdentity | null }>;
}
