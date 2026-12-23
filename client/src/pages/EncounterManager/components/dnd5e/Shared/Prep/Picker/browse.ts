import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import {
  EMPTY_ENTITY_FILTERS, ENTITY_VIEWS, filterEntities, sortEntities, type EntityFilterState, type EntitySort,
} from "src/pages/Compendium/components/entities/entityFilters.js";
import { ORIGIN_LABELS } from "src/pages/Compendium/components/provenance/OriginBadge.js";
import { capitalize } from "src/utils/text.js";

export interface Search extends EntityFilterState { tactic: string; sort: EntitySort }
export const FRESH_SEARCH: Search = { ...EMPTY_ENTITY_FILTERS, tactic: "", sort: "name" };

/** Clearing the filters keeps the text and the sorting. */
export const withoutFilters = ({ search, sort }: Search): Search => ({ ...FRESH_SEARCH, search, sort });

const FRACTIONS: Record<string, string> = { "1/8": "⅛", "1/4": "¼", "1/2": "½" };
export const crText = (cr: string) => FRACTIONS[cr] ?? cr;
export const rating = ({ role, cr, pcLevel }: EncounterPrepTemplate) =>
  role === "pc" ? pcLevel === null ? "Lvl ?" : `Lvl ${pcLevel}` : cr === null ? "CR ?" : `CR ${crText(cr)}`;
export const kindText = ({ role }: Pick<EncounterPrepTemplate, "role">) => role === "pc" ? "PC" : role === "npc" ? "NPC" : "Creature";
/** The server names a source nobody gave `homebrew`. It reads as the origin does. */
const bookText = (source: string) => source === "homebrew" ? ORIGIN_LABELS.homebrew : source;
/** The code of its book, or the party for a character enrolled there. */
export const sourceText = ({ partyMember, source }: EncounterPrepTemplate) => partyMember ? "Campaign party" : bookText(source);

/** The set filters in words, shown while their controls are folded away. */
export function filterLabels({ view, tactic, crMin, crMax, creatureType, size, origin, source }: Search): string[] {
  const range = crMin && crMax ? `CR ${crText(crMin)}–${crText(crMax)}` : crMin ? `CR ≥ ${crText(crMin)}` : crMax ? `CR ≤ ${crText(crMax)}` : "";
  return [view === "all" ? "" : view === "featured" ? "Featured NPCs" : ENTITY_VIEWS.find(entry => entry.value === view)!.label,
    tactic, range, creatureType && capitalize(creatureType), size && capitalize(size), origin && ORIGIN_LABELS[origin], bookText(source)].filter(Boolean);
}

export interface Results { rows: EncounterPrepTemplate[]; /** How many of them lead the list as recent additions. */ recent: number; fresh: boolean }

/** The primary or the secondary role may match. With nothing searched the recent additions come first. */
export function browse(templates: readonly EncounterPrepTemplate[], search: Search, recents: readonly number[]): Results {
  const found = filterEntities(templates, search).filter(({ tacticalRoles }) => !search.tactic || !!tacticalRoles?.some(role => role === search.tactic));
  const rows = sortEntities(found, search.sort);
  const fresh = !search.search.trim() && !filterLabels(search).length && search.sort === "name";
  if (!fresh) return { rows, recent: 0, fresh };
  const lead = recents.flatMap(id => rows.find(row => row.templateId === id) ?? []);
  return { rows: [...lead, ...rows.filter(row => !lead.includes(row))], recent: lead.length, fresh };
}
