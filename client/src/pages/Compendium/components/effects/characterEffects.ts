import { useMemo } from "react";
import type { EffectRow, EffectSourceKind, EffectSuggestion, LibraryEffect } from "shared/DTO/effects/library.js";
import { useCampaignParty } from "src/api/query/useCampaignQueries.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useCharacterSuggestions } from "../../api/query/useEffectQueries.js";
import { useMyCharacterSummaries } from "../../api/query/useMyCharacterQueries.js";

/** A spell gives nobody a library effect. It has its own. */
const KIND_SECTIONS: Record<Exclude<EffectSourceKind, "spell">, string> = { option: "Features", item: "Items", entity: "Other" };
const GIVEN = "Given by the GM";
const BY_HAND = "Added by hand";
/** In list order. */
const HELD_SECTIONS = [...Object.values(KIND_SECTIONS), BY_HAND, GIVEN];

export interface EffectCharacter {
  id: number;
  name: string;
  /** The accounts that run it. */
  controllerIds: number[];
  /** Each effect of the library it has, with the section that says why. */
  effects: ReadonlyMap<number, string>;
  /** The effects its copies were made from, and stand in for. */
  originals: ReadonlySet<number>;
}

/** A row where it stands in the list. */
export interface ListedEffect {
  row: EffectRow;
  section: string;
  /** Who has it, when the list covers several characters. */
  holders?: string;
}

/** Why a character has the effect: the first kind of record on its sheet that grants it, or that someone added it. */
function heldSection({ matchedSources, given }: EffectSuggestion, effect: LibraryEffect) {
  if (given) return GIVEN;
  const kinds = effect.preset.sources?.flatMap((source, index) => matchedSources.some(matched =>
    matched.candidateId === source.candidateId && matched.disambiguator === source.disambiguator) ? effect.sourceLinks?.[index]?.kind ?? [] : []);
  return HELD_SECTIONS.find(section => kinds?.some(kind => kind !== "spell" && KIND_SECTIONS[kind] === section)) ?? BY_HAND;
}

/** The characters the viewer looks after here, with their effects: a player's own, or a GM's whole party. */
export function useCharacterEffects(viewer: ItemViewer) {
  const { userId, campaignId, isGm } = viewer;
  const party = useCampaignParty(campaignId, { enabled: isGm, refetchOnMount: true });
  const own = useMyCharacterSummaries(userId, campaignId ?? 0, { enabled: !isGm && campaignId !== null, refetchOnMount: true });
  const people = useMemo(() => isGm
    ? (party.data ?? []).map(({ entityId, name, controllers }) => ({ id: entityId, name, controllerIds: controllers.map(controller => controller.userId) }))
    : (own.data ?? []).map(({ templateId, name }) => ({ id: templateId, name, controllerIds: [userId] })),
  [isGm, party.data, own.data, userId]);
  const { data, loading, failed, retry } = useCharacterSuggestions(viewer, people.map(person => person.id));
  const characters = useMemo(() => people.map((person, index): EffectCharacter => {
    const held = data[index]?.flatMap(suggestion => suggestion.effect.kind === "library" ? [{ suggestion, effect: suggestion.effect }] : []);
    return {
      ...person,
      effects: new Map(held?.map(({ suggestion, effect }) => [effect.id, heldSection(suggestion, effect)])),
      originals: new Set(held?.flatMap(({ effect }) => effect.basedOn?.id ?? [])),
    };
  }), [people, data]);
  const list = isGm ? party : own;
  return {
    characters,
    loading: list.isLoading || loading,
    failed: list.isError || failed,
    retry: () => {
      if (list.isError) void list.refetch();
      void retry();
    },
  };
}

const inOrder = (order: readonly string[], items: ListedEffect[]) =>
  items.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));

const holdersOf = (id: number, characters: readonly EffectCharacter[]) => characters.filter(character => character.effects.has(id));

const nameHolders = (holders: readonly EffectCharacter[], characters: readonly EffectCharacter[]) =>
  characters.length > 1 ? holders.map(holder => holder.name).join(", ") : undefined;

/**
 * The list before a search: what these characters have, then the homebrew that is not on their sheets.
 * `rows` come sorted, and keep that order in each section.
 */
export function characterList(rows: readonly EffectRow[], characters: readonly EffectCharacter[], viewer: ItemViewer, picked?: number): ListedEffect[] {
  const shown = picked === undefined ? characters : characters.filter(character => character.id === picked);
  const homebrewSection = ({ id, maker }: EffectRow) => {
    if (!viewer.isGm) {
      if (maker?.id === viewer.userId) return "Your homebrew";
      // Copied already, or given to another of the player's characters.
      return characters.some(({ originals, effects }) => originals.has(id) || effects.get(id) === GIVEN) ? undefined : "Shared by the GM";
    }
    // One character's page leaves out what the other players made.
    return picked === undefined || shown.some(character => maker && character.controllerIds.includes(maker.id)) ? "Homebrew" : undefined;
  };
  return inOrder([...HELD_SECTIONS, "Your homebrew", "Shared by the GM", "Homebrew"], rows.flatMap(row => {
    const holders = holdersOf(row.id, shown);
    const sections = holders.map(holder => holder.effects.get(row.id));
    const section = holders.length > 0 ? HELD_SECTIONS.find(entry => sections.includes(entry))
      : row.origin === "homebrew" ? homebrewSection(row) : undefined;
    return section ? [{ row, section, holders: nameHolders(holders, shown) || undefined }] : [];
  }));
}

/** Search results: the whole library, after what the characters have and what was made at the table. */
export function searchList(rows: readonly EffectRow[], characters: readonly EffectCharacter[], viewer: ItemViewer): ListedEffect[] {
  const held = characters.length === 1 ? characters[0].name : viewer.isGm ? "The party" : "Your characters";
  return inOrder([held, "Homebrew", "Library"], rows.map(row => {
    const holders = holdersOf(row.id, characters);
    if (holders.length > 0) return { row, section: held, holders: nameHolders(holders, characters) };
    return { row, section: row.origin === "homebrew" ? "Homebrew" : "Library" };
  }));
}
