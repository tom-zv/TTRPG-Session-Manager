import { useState } from "react";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CompositionDefinition, CompositionDuplicate, CompositionEdit, EncounterComposition, EncounterNotes } from "shared/DTO/encounterLibrary.js";
import type { SaveRosterSelection } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { overlappingWrites } from "src/api/query/overlappingWrites.js";
import { inCampaign, readFailure, requestJson } from "src/api/request.js";
import { LIBRARY_KEYS } from "./query/libraryKeys.js";

const base = "/api/dnd5e/encounters/library";

export function useLibrary(userId: number, campaignId: number | null) {
  return useQuery({
    queryKey: LIBRARY_KEYS.list(userId, campaignId),
    queryFn: ({ signal }) => requestJson<EncounterComposition[]>(inCampaign(base, campaignId),
      "Could not load the encounter library.", { signal }),
    refetchOnMount: "always", staleTime: 0, retry: false,
  });
}

type Write = { campaignId: number | null } & (
  | { action: "create"; input: SaveRosterSelection | CompositionDefinition }
  | { action: "edit"; id: number; input: CompositionEdit }
  | { action: "duplicate"; id: number; input: CompositionDuplicate }
  | { action: "delete"; id: number; input: Pick<EncounterComposition, "revision"> }
);

const beginWrite = overlappingWrites();

export function useLibraryWrite() {
  const client = useQueryClient();
  return useMutation({
    onMutate: command => command.action === "create" ? undefined : beginWrite(client, command.id),
    mutationFn: (command: Write) => {
      const { campaignId, action, input } = command;
      const path = action === "create" ? base : base + "/" + command.id + (action === "duplicate" ? "/duplicate" : "");
      const method = action === "delete" ? "DELETE" : action === "edit" ? "PUT" : "POST";
      return requestJson<EncounterComposition | undefined>(inCampaign(path, campaignId), "Could not save composition.",
        { method, body: JSON.stringify(input) }, async (response, fallback) => {
          const { message, body } = await readFailure(response, fallback);
          const revision = typeof body.revision === "number" ? " Current revision " + body.revision + "." : "";
          return new Error(response.status === 409 ? "Conflict. " + message + revision + " Your draft is still here."
            : response.status === 404 ? "Composition or reference unavailable in this scope." : message);
        });
    },
    onSettled: (_data, _error, _command, pending) => {
      pending?.finish();
      return client.invalidateQueries({ queryKey: LIBRARY_KEYS.all });
    },
  });
}

// Keep only the reviewed identities across navigation. A lost POST response has no
// encounter ID. In that case the GM must choose from the refreshed campaign list.
export type PendingComposition = Pick<EncounterComposition, "id" | "revision"> & { encounterId?: number; creating?: boolean };

function readPending(key: string): PendingComposition | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (value && typeof value === "object" && "id" in value && "revision" in value &&
      Number.isSafeInteger(value.id) && Number.isSafeInteger(value.revision) &&
      (!("encounterId" in value) || Number.isSafeInteger(value.encounterId))) return value as PendingComposition;
  } catch { /* Session storage can be disabled. */ }
  return null;
}

export function usePendingComposition(userId: number, campaignId: number) {
  const client = useQueryClient();
  const queryKey = LIBRARY_KEYS.pending(userId, campaignId);
  const key = queryKey.join(".");
  const { data } = useQuery({
    queryKey, queryFn: skipToken, initialData: () => readPending(key), gcTime: Infinity,
  });
  // Each transition owns the exact cached object, even across remounts. Choosing
  // an ID or starting over retires callbacks for earlier uses of the same revision.
  function remember(next: PendingComposition | null, expected = data) {
    if (client.getQueryData(queryKey) !== expected) return false;
    client.setQueryData(queryKey, next);
    try {
      // After a page reload there is no longer a POST to wait for.
      if (next) sessionStorage.setItem(key, JSON.stringify({ id: next.id, revision: next.revision, encounterId: next.encounterId }));
      else sessionStorage.removeItem(key);
    } catch { /* The query cache still covers this visit. */ }
    return true;
  }
  return { pending: data, remember };
}

const beginNotesWrite = overlappingWrites();

function readDraft(key: string): EncounterNotes | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (value && typeof value === "object" && "text" in value && typeof value.text === "string"
      && "revision" in value && typeof value.revision === "number" && Number.isSafeInteger(value.revision)
      && value.revision >= 0) return { text: value.text, revision: value.revision };
  } catch { /* The query cache still covers this visit. */ }
  return null;
}

const notesDraftKey = (userId: number, campaignId: number, encounterId: number) =>
  ["encounterNotesDraft", userId, campaignId, encounterId] as const;

/** The draft alone, for a mark on a closed tool. It reads nothing from the server. */
export function useNotesDraft(userId: number, campaignId: number, encounterId: number) {
  const queryKey = notesDraftKey(userId, campaignId, encounterId);
  return useQuery({ queryKey, queryFn: skipToken, initialData: () => readDraft(queryKey.join(".")), gcTime: Infinity }).data;
}

export function useEncounterNotes(userId: number, campaignId: number, encounterId: number) {
  const client = useQueryClient();
  const url = inCampaign(base + "/notes/" + encounterId, campaignId);
  const queryKey = ["encounterNotes", userId, url] as const;
  const draftKey = notesDraftKey(userId, campaignId, encounterId);
  const key = draftKey.join(".");
  const saved = useQuery({
    queryKey, queryFn: ({ signal }) => requestJson<EncounterNotes>(url, "Could not read notes.", { signal }),
    refetchOnMount: "always", retry: false, gcTime: 0,
  });
  const draft = useNotesDraft(userId, campaignId, encounterId);
  // Controlled input must update synchronously. Query notifications can arrive after the next keystroke.
  const [, setEditVersion] = useState(0);
  function edit(next: EncounterNotes | null) {
    client.setQueryData(draftKey, next);
    setEditVersion(version => version + 1);
    try {
      if (next) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch { /* Storage may be disabled. */ }
  }
  const save = useMutation({
    onMutate: () => beginNotesWrite(client, encounterId),
    mutationFn: ({ input, revision }: { input: EncounterNotes; revision: number }) => requestJson<EncounterNotes>(url, "Could not save notes.",
      { method: "PUT", body: JSON.stringify({ text: input.text, revision }) }),
    onSuccess: (result, { input }) => {
      client.setQueryData<EncounterNotes>(queryKey, current =>
        current && current.revision > result.revision ? current : result);
      // A remounted editor may already have a different draft.
      if (client.getQueryData(draftKey) === input) edit(null);
    },
    onSettled: (_result, _error, _input, pending) => {
      pending?.finish();
      return client.invalidateQueries({ queryKey });
    },
  });
  return { saved, draft, edit, save };
}
