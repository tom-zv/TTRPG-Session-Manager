import { useMemo } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { ITEM_LIMITS, ITEM_LIST_LIMITS, type ItemRow } from "shared/domain/dnd5e/item.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { useDebouncedValue } from "src/hooks/useDebouncedValue.js";
import { capitalize } from "src/utils/text.js";
import { useItemIndex } from "src/pages/Compendium/api/query/useItemQueries.js";
import { useSpellIndex } from "src/pages/Compendium/api/query/useSpellQueries.js";
import { formatItemLink } from "src/pages/Compendium/components/items/itemFormat.js";
import { compendiumLinkSearch, type CompendiumSection } from "src/pages/Compendium/hooks/useCompendiumUrl.js";
import { useItemViewer } from "src/pages/Compendium/hooks/useItemViewer.js";
import { useDnD5eEntitySummaries } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { line, type QuickEntry } from "./rankEntries.js";

/** Items are searched on the server, from this many characters and once typing pauses. */
const ITEM_SEARCH_FROM = 2;
const ITEM_SEARCH_DELAY_MS = 250;

const ROLE_KINDS = { creature: ["creature", "Creature"], npc: ["npc", "NPC"], pc: ["pc", "Character"] } as const;

type ToCompendium = (section: CompendiumSection, id: number) => QuickEntry["to"];

const creatureEntry = (creature: DnD5eEntitySummary, to: ToCompendium): QuickEntry => {
  const [kind, label] = ROLE_KINDS[creature.role];
  return {
    key: `entity:${creature.templateId}`,
    id: creature.templateId,
    kind,
    name: creature.name,
    source: creature.source,
    detail: kind === "pc" ? label : line(label, creature.cr && `CR ${creature.cr}`, creature.source),
    hidden: creature.gm?.hidden,
    to: to("entities", creature.templateId),
  };
};

const spellEntry = (spell: SpellSummary, to: ToCompendium): QuickEntry => ({
  key: `spell:${spell.id}`,
  id: spell.id,
  kind: "spell",
  name: spell.name,
  source: spell.source,
  detail: line("Spell", spell.level === 0 ? "Cantrip" : `Level ${spell.level}`, spell.source),
  aliases: spell.aliases,
  hidden: spell.gm?.hidden,
  to: to("spells", spell.id),
});

const itemEntry = (item: ItemRow, to: ToCompendium, aliasMatch: boolean): QuickEntry => ({
  key: `item:${item.id}`,
  id: item.id,
  kind: "item",
  name: item.name,
  source: item.source,
  detail: line(
    "Item",
    capitalize(item.category),
    item.rarity !== "none" && item.rarity,
    item.source,
    // A variant names its exact base printing.
    item.family && item.base && formatItemLink(item.base),
  ),
  aliasMatch,
  hidden: item.gm?.hidden || item.gm?.hiddenByFamily,
  to: to("items", item.id),
});

/** One source of entries, and whether it is still loading or failed. */
export interface EntrySource {
  name: string;
  loading: boolean;
  failed: boolean;
}

/**
 * The creatures, characters, spells and items of the selected campaign that the typed text can find,
 * each kind as it arrives. Items are searched on the server; everything else is ranked by the caller.
 */
export function useCompendiumEntries(query: string) {
  const { ready, campaignId } = useCampaignScope();
  const viewer = useItemViewer();
  const { pathname } = useLocation();
  const [params] = useSearchParams();

  // The server refuses a longer search.
  const typed = query.trim().slice(0, ITEM_LIST_LIMITS.query);
  const settled = useDebouncedValue(typed, ITEM_SEARCH_DELAY_MS);
  const searchingItems = typed.length >= ITEM_SEARCH_FROM;

  const creatures = useDnD5eEntitySummaries(campaignId, { enabled: ready });
  const spells = useSpellIndex();
  const items = useItemIndex(
    viewer ?? { userId: 0, isGm: false, campaignId: null },
    { q: settled },
    { enabled: viewer !== null && settled.length >= ITEM_SEARCH_FROM },
  );

  // The Compendium keeps the parameters it does not own; another page's are left behind.
  const compendiumParams = pathname === "/compendium" ? params.toString() : "";
  const to = useMemo<ToCompendium>(() => (section, id) => ({
    pathname: "/compendium",
    search: compendiumLinkSearch(new URLSearchParams(compendiumParams), section, id),
  }), [compendiumParams]);

  const creatureEntries = useMemo(() => creatures.data?.map(row => creatureEntry(row, to)) ?? [], [creatures.data, to]);
  const spellEntries = useMemo(() => spells.data?.map(row => spellEntry(row, to)) ?? [], [spells.data, to]);
  // Only an answer for exactly the typed text says which items another name matched.
  const itemsAnswered = settled === typed && !items.isPlaceholderData && query.trim().length <= ITEM_LIMITS.name;
  const itemEntries = useMemo(
    () => (searchingItems ? items.data?.items.map(row => itemEntry(row, to, itemsAnswered)) ?? [] : []),
    [searchingItems, items.data, itemsAnswered, to],
  );

  const entries = useMemo(() => [...creatureEntries, ...spellEntries, ...itemEntries], [creatureEntries, spellEntries, itemEntries]);
  const itemsPending = searchingItems && !items.isError && (settled !== typed || items.isFetching);
  const sources: EntrySource[] = [
    { name: "creatures", loading: creatures.isLoading, failed: creatures.isError },
    { name: "spells", loading: spells.isLoading, failed: spells.isError },
    { name: "items", loading: itemsPending, failed: searchingItems && items.isError && settled === typed },
  ];
  return { entries, sources };
}
