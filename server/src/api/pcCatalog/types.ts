import type { RowDataPacket } from "mysql2/promise";
import type { PcCatalogKind, PcCatalogOptionInput, PcCatalogQuery, PcCatalogRelationKind } from "shared/DTO/pcCatalog/types.js";
import type { PcCatalogIdentityRow } from "src/services/pcCatalog/pcCatalogRepository.js";
import type { PcCatalogContent } from "src/utils/5etools/pc-catalog-transformer.js";

export type PcCatalogListQuery = Omit<PcCatalogQuery, "campaignId" | "limit" | "offset"> & { limit: number; offset: number };

export interface PcCatalogListRow extends RowDataPacket, Omit<PcCatalogIdentityRow, "id"> {
  id: number | null;
  total: number;
  campaign_id: number | null;
  is_hidden: number;
  parent: PcCatalogIdentityRow | null;
}

export interface PcCatalogWriteRow extends RowDataPacket {
  id: number;
  campaign_id: number | null;
  kind: PcCatalogKind;
  imported: number;
}

export interface PcCatalogIncomingLink extends RowDataPacket {
  option_id: number;
  relation: PcCatalogRelationKind;
}

export interface PcCatalogLink {
  relation: PcCatalogRelationKind;
  target: Pick<PcCatalogWriteRow, "id" | "kind">;
  level?: number;
  grantsSubclass?: boolean;
}

export interface PcCatalogStoredOption extends Pick<PcCatalogOptionInput, "kind" | "name" | "source" | "edition" | "level" | "families"> {
  content: PcCatalogContent;
  links: PcCatalogLink[];
}
