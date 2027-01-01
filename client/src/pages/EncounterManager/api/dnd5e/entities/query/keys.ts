import { ITEM_KEYS, type ItemViewer } from "src/pages/Compendium/api/query/itemKeys.js";

// Query keys. Templates are the encounter template path, read by ID for everyone at the table.
// Summary lists are GM reads in one campaign (or the library), keyed by viewer and campaign like
// the Compendium's item queries, since each campaign has its own entities and visibility.
export const ENTITY_KEYS = {
  all: ['entities', 'dnd5e'] as const,
  /** Every viewer's and campaign's summary list. */
  summaryLists: () => [...ENTITY_KEYS.all, 'summaries'] as const,
  summaries: (viewer: ItemViewer) => [...ENTITY_KEYS.summaryLists(), ITEM_KEYS.scopeSegment(viewer)] as const,
  templates: () => [...ENTITY_KEYS.all, 'template'] as const,
  template: (id: number) => [...ENTITY_KEYS.templates(), id] as const,
  /** A disabled summary read (signed out, or not a GM) asks nothing. */
  none: () => [...ENTITY_KEYS.all, 'none'] as const,
};
