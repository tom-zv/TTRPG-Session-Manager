import type { ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import type { SpellUsageScope } from "shared/domain/dnd5e/spell.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";

/**
 * Spell queries are scoped like item queries (see ITEM_KEYS): by account, role and campaign, since
 * hidden spells appear only in a GM's entries and visibility and campaign lists differ per campaign.
 * Usage is GM-only. The campaign list and the impact of a shared edit have separate keys.
 */
export const SPELL_KEYS = {
  all: ["spells", "dnd5e"] as const,
  viewer: (viewer: ItemViewer) => [...SPELL_KEYS.all, ITEM_KEYS.scopeSegment(viewer)] as const,
  index: (viewer: ItemViewer, visit: ReferenceVisitKey = 0) => [...SPELL_KEYS.viewer(viewer), "index", visit] as const,
  detail: (viewer: ItemViewer, id: number, visit: ReferenceVisitKey = 0) => [...SPELL_KEYS.viewer(viewer), "detail", id, visit] as const,
  /** What uses each spell, in every scope: writes to other records change it. */
  usageLists: () => [...SPELL_KEYS.all, "usage"] as const,
  usage: (viewer: ItemViewer, id: number, scope: SpellUsageScope) =>
    [...SPELL_KEYS.usageLists(), ITEM_KEYS.scopeSegment(viewer), id, scope] as const,
  /** A disabled read (signed out, or a player without a campaign) asks nothing. */
  none: () => [...SPELL_KEYS.all, "none"] as const,
};

/**
 * The official version a Reset dialog reads, per family. It is read fresh each time the dialog
 * opens (no cache lifetime), so a write only has to drop what a dialog left behind.
 */
export const OFFICIAL_KEYS = {
  all: ["compendium", "dnd5e", "official"] as const,
  spell: (viewer: ItemViewer, id: number) => [...OFFICIAL_KEYS.all, "spell", ITEM_KEYS.scopeSegment(viewer), id] as const,
  item: (viewer: ItemViewer, id: number) => [...OFFICIAL_KEYS.all, "item", ITEM_KEYS.scopeSegment(viewer), id] as const,
  entity: (viewer: ItemViewer, id: number) => [...OFFICIAL_KEYS.all, "entity", ITEM_KEYS.scopeSegment(viewer), id] as const,
  option: (viewer: ItemViewer, id: number) => [...OFFICIAL_KEYS.all, "option", ITEM_KEYS.scopeSegment(viewer), id] as const,
};
