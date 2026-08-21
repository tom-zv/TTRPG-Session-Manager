import type { RowDataPacket } from "mysql2/promise";
import type { PcCatalogKind, PcCatalogQuery, PcCatalogRelationKind } from "shared/DTO/pcCatalog/types.js";
import type { PcCatalogIdentityRow, PcCatalogOfficial, PcCatalogPlacementRow } from "src/services/pcCatalog/pcCatalogRepository.js";

export type PcCatalogListQuery = Omit<PcCatalogQuery, "campaignId" | "limit" | "offset"> & { limit: number; offset: number };

export interface PcCatalogListRow extends RowDataPacket, Omit<PcCatalogIdentityRow, "id">, PcCatalogPlacementRow {
  id: number | null;
  total: number;
  parent: PcCatalogIdentityRow | null;
}

export interface PcCatalogWriteRow extends RowDataPacket {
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
