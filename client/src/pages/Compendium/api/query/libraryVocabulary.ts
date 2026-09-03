import { BUILT_IN_VOCABULARY, type Dnd5eSource, type VocabularyKind, type VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import type { EntityVocabulary } from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { ItemVocabulary } from "shared/domain/dnd5e/item.js";
import { getActiveQueryClient } from "src/QueryProvider.js";
import { LIBRARY_KEYS } from "./libraryKeys.js";

// The editors' field specs are module constants, outside React, so they read the shared vocabulary
// from the query cache (filled by `useVocabulary`, which every editor mounts). Until it loads, or
// when it cannot be read, the built-in terms apply, so a field is never empty.

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Built-in terms of `kind` in their seeded order, labelled as the seed labels them. */
export function builtInTerms(kind: VocabularyKind): VocabularyTerm[] {
  return BUILT_IN_VOCABULARY[kind].map((code, position) => ({
    kind, code, label: capitalize(code), builtIn: true, position,
  }));
}

/** The built-in terms first in seeded order, then custom ones by position (the server's order). */
export function orderTerms(terms: readonly VocabularyTerm[]): VocabularyTerm[] {
  return [...terms].sort((left, right) =>
    Number(right.builtIn) - Number(left.builtIn) || left.position - right.position || left.code.localeCompare(right.code));
}

export const termsOfKind = (terms: readonly VocabularyTerm[], kind: VocabularyKind): VocabularyTerm[] =>
  orderTerms(terms.filter(term => term.kind === kind));

/** Every term the cache holds for `kind`, or the built-in terms before the first load. */
export function currentTerms(kind: VocabularyKind): VocabularyTerm[] {
  const cached = getActiveQueryClient().getQueryData<VocabularyTerm[]>(LIBRARY_KEYS.vocabulary());
  const own = cached ? termsOfKind(cached, kind) : [];
  return own.length > 0 ? own : builtInTerms(kind);
}

/** `{ value: code, label }` choices for a select or suggestion list. */
export const termOptions = (kind: VocabularyKind): Array<{ value: string; label: string }> =>
  currentTerms(kind).map(term => ({ value: term.code, label: term.label }));

export const termCodes = (kind: VocabularyKind): string[] => currentTerms(kind).map(term => term.code);

/** The code of the term that `text` names, ignoring case (the vocabulary's collation), or undefined. */
export const findTermCode = (kind: VocabularyKind, text: string): string | undefined => {
  const wanted = text.trim().toLowerCase();
  return currentTerms(kind).find(term => term.code.toLowerCase() === wanted)?.code;
};

export const entityVocabulary = (): EntityVocabulary => ({
  damageType: termCodes("damageType"),
  condition: termCodes("condition"),
  creatureSize: termCodes("creatureSize"),
});

export const itemVocabulary = (): ItemVocabulary => ({
  itemCategory: termCodes("itemCategory"),
  itemRarity: termCodes("itemRarity"),
  itemProperty: termCodes("itemProperty"),
  damageType: termCodes("damageType"),
  condition: termCodes("condition"),
});

export const spellSchoolCodes = (): string[] => termCodes("spellSchool");

/** Registered sources as suggestions for a source field: the code is the value, the name its label. */
export function sourceOptions(): Array<{ value: string; label: string }> {
  const cached = getActiveQueryClient().getQueryData<Dnd5eSource[]>(LIBRARY_KEYS.sources()) ?? [];
  return cached.map(source => ({ value: source.code, label: source.name === source.code ? source.code : `${source.name} (${source.code})` }));
}
