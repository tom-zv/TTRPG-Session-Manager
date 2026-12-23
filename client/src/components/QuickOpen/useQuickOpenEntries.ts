import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams, useLocation } from "react-router-dom";
import type { NoteTreeEntryDTO } from "shared/DTO/notes/types.js";
import { ITEM_LIMITS, ITEM_LIST_LIMITS, type ItemRow } from "shared/domain/dnd5e/item.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import { encounterPaths } from "src/app/campaignSelection.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { useDebouncedValue } from "src/hooks/useDebouncedValue.js";
import { capitalize } from "src/utils/text.js";
import { compendiumLinkSearch, type CompendiumSection } from "src/pages/Compendium/hooks/useCompendiumUrl.js";
import { useItemViewer } from "src/pages/Compendium/hooks/useItemViewer.js";
import { useItemIndex } from "src/pages/Compendium/api/query/useItemQueries.js";
import { useSpellIndex } from "src/pages/Compendium/api/query/useSpellQueries.js";
import { formatItemLink } from "src/pages/Compendium/components/items/itemFormat.js";
import { useDnD5eEntitySummaries } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { useDnD5eEncounterSummaries } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { NOTE_KEYS } from "src/pages/Notes/api/query/keys.js";
import { useNoteTree } from "src/pages/Notes/api/query/useNoteQueries.js";
import type { QuickEntry } from "./rankEntries.js";

/** Items are searched on the server, from this many characters and once typing pauses. */
const ITEM_SEARCH_FROM = 2;
const ITEM_SEARCH_DELAY_MS = 250;

/** The encounter list's own words. */
const PHASE_LABELS: Record<EncounterPhase, string> = { setup: "In prep", running: "Running", ended: "Ended" };

const ROLE_KINDS = { creature: ["creature", "Creature"], npc: ["npc", "NPC"], pc: ["pc", "Character"] } as const;

const line = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" · ");

type ToCompendium = (section: CompendiumSection, id: number) => QuickEntry["to"];

const creatureEntry = (creature: DnD5eEntitySummary, to: ToCompendium): QuickEntry => {
  const [kind, label] = ROLE_KINDS[creature.role];
  return {
    key: `entity:${creature.templateId}`,
    id: creature.templateId,
    kind,
    name: creature.name,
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

const encounterEntry = (encounter: DnD5eEncounterSummary): QuickEntry => ({
  key: `encounter:${encounter.id}`,
  id: encounter.id,
  kind: "encounter",
  name: encounter.name,
  detail: line("Encounter", encounter.phase && PHASE_LABELS[encounter.phase]),
  to: { pathname: encounterPaths.encounter(encounter.campaignId, encounter.id), search: "" },
});

/** A note by its title, under the folders that hold it. */
const noteEntry = ({ path }: NoteTreeEntryDTO): QuickEntry => {
  const folders = path.split("/");
  const name = folders.pop()!.replace(/\.md$/i, "");
  return {
    key: `note:${path}`,
    kind: "note",
    name,
    detail: line("Note", folders.join(" / ")),
    to: { pathname: "/notes", search: `?${new URLSearchParams({ note: path })}` },
  };
};

/**
 * Everything the box can open, each source as it arrives, and what to say about the sources still
 * loading or failed. Reading starts with the box; a source that failed is read again the next time.
 */
export function useQuickOpenEntries(query: string) {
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
  const encounters = useDnD5eEncounterSummaries(campaignId);
  const notes = useNoteTree({ enabled: true });
  // Notes change in Obsidian too, so the list is read again each time.
  const queryClient = useQueryClient();
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: NOTE_KEYS.tree(), exact: true }, { cancelRefetch: false });
  }, [queryClient]);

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
  const encounterEntries = useMemo(() => encounters.data?.map(encounterEntry) ?? [], [encounters.data]);

  // Without a vault the list is empty, and nothing is said about notes.
  const noteEntries = useMemo(() => notes.data?.notes.map(noteEntry) ?? [], [notes.data]);

  const entries = useMemo(
    () => [...encounterEntries, ...creatureEntries, ...spellEntries, ...itemEntries, ...noteEntries],
    [encounterEntries, creatureEntries, spellEntries, itemEntries, noteEntries],
  );

  const itemsPending = searchingItems && !items.isError && (settled !== typed || items.isFetching);
  const sources = [
    { name: "encounters", loading: encounters.isLoading, failed: encounters.isError },
    { name: "creatures", loading: creatures.isLoading, failed: creatures.isError },
    { name: "spells", loading: spells.isLoading, failed: spells.isError },
    { name: "items", loading: itemsPending, failed: searchingItems && items.isError && settled === typed },
    { name: "notes", loading: notes.isLoading, failed: notes.isError },
  ];

  return {
    entries,
    loading: sources.filter(source => source.loading).map(source => `Loading ${source.name}…`),
    failures: [
      ...sources.filter(source => source.failed)
        .map(source => `Could not load ${source.name}. Close and open this box to try again.`),
      ...(ready && campaignId === null ? ["Select a campaign to list encounters."] : []),
      ...(notes.data?.truncated ? ["The vault has too many notes to list them all."] : []),
    ],
  };
}
