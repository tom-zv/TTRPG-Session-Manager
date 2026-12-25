import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { NoteTreeEntryDTO } from "shared/DTO/notes/types.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import { encounterPaths } from "src/app/campaignSelection.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { useDnD5eEncounterSummaries } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { NOTE_KEYS } from "src/pages/Notes/api/query/keys.js";
import { useNoteTree } from "src/pages/Notes/api/query/useNoteQueries.js";
import { line, type QuickEntry } from "./rankEntries.js";
import { useCompendiumEntries, type EntrySource } from "./useCompendiumEntries.js";

/** The encounter list's own words. */
const PHASE_LABELS: Record<EncounterPhase, string> = { setup: "In prep", running: "Running", ended: "Ended" };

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
  const compendium = useCompendiumEntries(query);
  const encounters = useDnD5eEncounterSummaries(campaignId);
  const notes = useNoteTree({ enabled: true });
  // Notes change in Obsidian too, so the list is read again each time.
  const queryClient = useQueryClient();
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: NOTE_KEYS.tree(), exact: true }, { cancelRefetch: false });
  }, [queryClient]);

  const encounterEntries = useMemo(() => encounters.data?.map(encounterEntry) ?? [], [encounters.data]);

  // Without a vault the list is empty, and nothing is said about notes.
  const noteEntries = useMemo(() => notes.data?.notes.map(noteEntry) ?? [], [notes.data]);

  const entries = useMemo(
    () => [...encounterEntries, ...compendium.entries, ...noteEntries],
    [encounterEntries, compendium.entries, noteEntries],
  );

  const sources: EntrySource[] = [
    { name: "encounters", loading: encounters.isLoading, failed: encounters.isError },
    ...compendium.sources,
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
