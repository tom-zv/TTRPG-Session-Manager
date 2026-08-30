import type { PcCatalogKind, PcCatalogOptionIdentity } from "../../DTO/pcCatalog/types.js";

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

/** One entry per reference, in order. Null: hidden from this viewer, missing, or several options fit. */
export interface OptionResolveResult {
  results: Array<{ ref: OptionRef; option: PcCatalogOptionIdentity | null }>;
}
