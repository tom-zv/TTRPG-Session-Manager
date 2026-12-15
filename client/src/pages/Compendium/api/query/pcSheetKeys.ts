import type { PcEligibilityRequest } from "shared/DTO/pcCatalog/eligibility.js";
import type { PcCatalogQuery } from "shared/DTO/pcCatalog/types.js";
import type { ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";

export const PC_SHEET_KEYS = {
  all: ["compendium", "dnd5e", "pcSheets"] as const,
  viewer: (viewer: ItemViewer) => [...PC_SHEET_KEYS.all, ITEM_KEYS.scopeSegment(viewer)] as const,
  detail: (viewer: ItemViewer, entityId: number) => [...PC_SHEET_KEYS.viewer(viewer), entityId] as const,
  /** The party's levels in the viewer's campaign (GM). */
  partyLevels: (viewer: ItemViewer) => [...PC_SHEET_KEYS.viewer(viewer), "partyLevels"] as const,
  none: () => [...PC_SHEET_KEYS.all, "none"] as const,
};

export const PC_CATALOG_KEYS = {
  all: ["compendium", "dnd5e", "pcCatalog"] as const,
  viewer: (viewer: ItemViewer) => [...PC_CATALOG_KEYS.all, ITEM_KEYS.scopeSegment(viewer)] as const,
  eligibility: (viewer: ItemViewer) => [...PC_CATALOG_KEYS.viewer(viewer), "eligible"] as const,
  eligible: (viewer: ItemViewer, request: Omit<PcEligibilityRequest, "campaignId">) =>
    [...PC_CATALOG_KEYS.eligibility(viewer), request] as const,
  list: (viewer: ItemViewer, query: Omit<PcCatalogQuery, "campaignId">) =>
    [...PC_CATALOG_KEYS.viewer(viewer), "list", query] as const,
  detail: (viewer: ItemViewer, id: number) => [...PC_CATALOG_KEYS.viewer(viewer), "detail", id] as const,
  /** One batch of a text's {@option} references, for one visit. */
  resolve: (viewer: ItemViewer, visit: ReferenceVisitKey, refs: readonly string[]) =>
    [...PC_CATALOG_KEYS.viewer(viewer), "resolve", visit, refs] as const,
  /** The option a link preview shows, for one visit. */
  preview: (viewer: ItemViewer, visit: ReferenceVisitKey, id: number) =>
    [...PC_CATALOG_KEYS.viewer(viewer), "preview", visit, id] as const,
  none: () => [...PC_CATALOG_KEYS.all, "none"] as const,
};
