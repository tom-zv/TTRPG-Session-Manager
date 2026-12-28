import type { RowDataPacket } from "mysql2/promise";
import type { PcCatalogKind, PcCatalogOrigin, PcCatalogQuery, PcCatalogRelationKind } from "shared/DTO/pcCatalog/types.js";
import type { PcCatalogIdentityRow, PcCatalogOfficial, PcCatalogPlacementRow } from "./pcCatalogOptionModel.js";
import type { PcCatalogContent } from "src/imports/5etools/convert/pc-catalog-converter.js";

export interface PcEligibilityRow extends RowDataPacket, PcCatalogIdentityRow {
  parent: PcCatalogIdentityRow | null;
  rules: unknown;
  positions: number[] | null;
  repeatable: boolean | null;
}

export interface PcEligibilityLinkRow extends RowDataPacket {
  id: number;
  kind: PcCatalogKind;
  name: string;
  origin: PcCatalogOrigin;
  import_key: string | null;
  official_name: string | null;
  parent_id: number | null;
  /** The classes whose subclasses this class also offers. */
  lender_ids: number[] | null;
  spellcasting: PcCatalogContent["metadata"]["spellcasting"] | null;
  choices: PcCatalogContent["choices"];
}

export type PcCatalogListQuery = Omit<PcCatalogQuery, "campaignId" | "limit" | "offset"> & { limit: number; offset: number };

export interface PcCatalogListRow extends RowDataPacket, Omit<PcCatalogIdentityRow, "id">, PcCatalogPlacementRow {
  id: number | null;
  total: number;
  parent: PcCatalogIdentityRow | null;
}

export interface PcCatalogWriteRow extends RowDataPacket {
  revision: number;
  id: number;
  kind: PcCatalogKind;
  availability: "all" | "listed";
  is_hidden: number;
  locally_edited: number;
  official: PcCatalogOfficial | null;
}

export interface PcCatalogTargetRow extends RowDataPacket {
  id: number;
  kind: PcCatalogKind;
  deleted: number;
  available: number;
}

export interface PcCatalogIncomingLink extends RowDataPacket {
  option_id: number;
  relation: PcCatalogRelationKind;
}
