import type { ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";

/**
 * Spell queries are scoped like item queries (see ITEM_KEYS): by account, role and campaign, since
 * hidden spells appear only in a GM's entries and visibility and campaign lists differ per campaign.
 * Casters are GM-only and read in the GM's campaign.
 */
export const SPELL_KEYS = {
  all: ["spells", "dnd5e"] as const,
  viewer: (viewer: ItemViewer) => [...SPELL_KEYS.all, ITEM_KEYS.scopeSegment(viewer)] as const,
  index: (viewer: ItemViewer, visit: ReferenceVisitKey = 0) => [...SPELL_KEYS.viewer(viewer), "index", visit] as const,
  detail: (viewer: ItemViewer, id: number, visit: ReferenceVisitKey = 0) => [...SPELL_KEYS.viewer(viewer), "detail", id, visit] as const,
  /** Every caster list of every scope: entity writes change who lists a spell. */
  casterLists: () => [...SPELL_KEYS.all, "casters"] as const,
  casters: (viewer: ItemViewer, id: number) => [...SPELL_KEYS.casterLists(), ITEM_KEYS.scopeSegment(viewer), id] as const,
  /** A disabled read (signed out, or a player without a campaign) asks nothing. */
  none: () => [...SPELL_KEYS.all, "none"] as const,
};
