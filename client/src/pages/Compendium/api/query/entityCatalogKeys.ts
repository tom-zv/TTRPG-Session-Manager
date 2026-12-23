import type { ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";

/**
 * A player's Compendium reads of the entity catalog: the entities visible in their campaign and
 * their reference sheets. Also what a text's {@creature} references name, for a GM too. Scoped like item queries (account, role, campaign) and by tab visit, so a
 * return to Entities reads again. Kept apart from ENTITY_KEYS: encounter templates load every entity
 * on the board, which must never fill these lists.
 */
export const ENTITY_CATALOG_KEYS = {
  all: ["compendium", "dnd5e", "entityCatalog"] as const,
  viewer: (viewer: ItemViewer) => [...ENTITY_CATALOG_KEYS.all, ITEM_KEYS.scopeSegment(viewer)] as const,
  index: (viewer: ItemViewer, visit: ReferenceVisitKey) => [...ENTITY_CATALOG_KEYS.viewer(viewer), "index", visit] as const,
  reference: (viewer: ItemViewer, id: number, visit: ReferenceVisitKey) =>
    [...ENTITY_CATALOG_KEYS.viewer(viewer), "reference", id, visit] as const,
  /** The list a menu or dialog picks a creature from; dropped when none is open. */
  links: (viewer: ItemViewer, visit: ReferenceVisitKey) => [...ENTITY_CATALOG_KEYS.viewer(viewer), "links", visit] as const,
  /** One batch of a text's {@creature} references, for one visit. */
  resolve: (viewer: ItemViewer, visit: ReferenceVisitKey, refs: readonly string[]) =>
    [...ENTITY_CATALOG_KEYS.viewer(viewer), "resolve", visit, refs] as const,
};
