import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  Dnd5eSource, SourceCreateInput, SourceUpdateInput, VocabularyKind, VocabularyTerm,
  VocabularyTermInput, VocabularyTermUpdateInput,
} from "shared/DTO/dnd5eLibrary/types.js";
import { LibraryApi } from "../libraryApi.js";
import { LIBRARY_KEYS } from "./libraryKeys.js";

/** The registered sources (with how many live records each holds). Signed-in users read them. */
export function useSources(enabled = true) {
  return useQuery({
    queryKey: LIBRARY_KEYS.sources(),
    queryFn: ({ signal }) => LibraryApi.listSources(signal),
    enabled,
    staleTime: Infinity,
  });
}

/** Every term of every kind, fetched once and shared by all editors. */
export function useVocabulary(enabled = true) {
  return useQuery({
    queryKey: LIBRARY_KEYS.vocabulary(),
    queryFn: ({ signal }) => LibraryApi.listTerms(signal),
    enabled,
    staleTime: Infinity,
  });
}

/**
 * What a record editor reads: the vocabulary and the source list, both fetched once. Closing the
 * editor refreshes the sources, since saving a record with a new code registers a homebrew source
 * and changes the counts.
 */
export function useEditorLibrary() {
  const queryClient = useQueryClient();
  useVocabulary();
  useSources();
  useEffect(() => () => { void refreshSources(queryClient); }, [queryClient]);
}

/** A record write can register a new source, so a saved record may change the source list. */
export const refreshSources = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: LIBRARY_KEYS.sources() });


const sortSources = (sources: readonly Dnd5eSource[]) =>
  [...sources].sort((left, right) => left.name.localeCompare(right.name) || left.code.localeCompare(right.code));

export function useCreateSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SourceCreateInput) => LibraryApi.createSource(input),
    onSuccess: source => {
      queryClient.setQueryData<Dnd5eSource[]>(LIBRARY_KEYS.sources(), current =>
        current && sortSources([...current.filter(entry => entry.code !== source.code), { ...source, recordCount: 0 }]));
      return refreshSources(queryClient);
    },
  });
}

export function useUpdateSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ code, input }: { code: string; input: SourceUpdateInput }) => LibraryApi.updateSource(code, input),
    onSuccess: () => refreshSources(queryClient),
  });
}

export function useDeleteSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => LibraryApi.deleteSource(code),
    onSuccess: (_result, code) => {
      queryClient.setQueryData<Dnd5eSource[]>(LIBRARY_KEYS.sources(), current =>
        current?.filter(entry => entry.code !== code));
    },
  });
}

/** Puts a changed term in the shared list at once, so open editors offer it without a reload. */
const putTerm = (queryClient: QueryClient, term: VocabularyTerm, replaces?: string) =>
  queryClient.setQueryData<VocabularyTerm[]>(LIBRARY_KEYS.vocabulary(), current =>
    current && [
      ...current.filter(entry => !(entry.kind === term.kind && (entry.code === term.code || entry.code === replaces))),
      term,
    ]);

export function useCreateTerm() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, code, input }: { kind: VocabularyKind; code: string; input: VocabularyTermInput }) =>
      LibraryApi.createTerm(kind, code, input),
    onSuccess: term => { putTerm(queryClient, term); },
  });
}

export function useUpdateTerm() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, code, input }: { kind: VocabularyKind; code: string; input: VocabularyTermUpdateInput }) =>
      LibraryApi.updateTerm(kind, code, input),
    onSuccess: (term, { code }) => { putTerm(queryClient, term, code); },
  });
}

export function useDeleteTerm() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, code }: { kind: VocabularyKind; code: string }) => LibraryApi.deleteTerm(kind, code),
    onSuccess: (_result, { kind, code }) => {
      queryClient.setQueryData<VocabularyTerm[]>(LIBRARY_KEYS.vocabulary(), current =>
        current?.filter(entry => !(entry.kind === kind && entry.code === code)));
    },
  });
}
