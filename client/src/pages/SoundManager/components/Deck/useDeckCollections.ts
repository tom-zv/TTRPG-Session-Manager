import { useCallback, useMemo, useState } from "react";
import { useCollectionQuery } from "../../api/collections/useCollectionQueries.js";
import type { AudioCollection } from "../../types/AudioItem.js";

export type DeckType = "sfx" | "ambience";

/** Selection is shared by the workspace, expanded decks and collapsed mixer. */
export type DeckCollections = {
  collections: readonly AudioCollection[];
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
  selected: AudioCollection | undefined;
  revealRequest: number;
  reveal: (id: number) => void;
  onSelect: (collectionId: number) => void;
};

/**
 * The collections of a deck, from the type's list query. An optimistic create has no id until the
 * refetch, so it gets no tab yet.
 */
export function useDeckCollections(type: DeckType) {
  const { data, isLoading, error, refetch } = useCollectionQuery(type, -1);
  const collections = useMemo(
    () => ((data?.items ?? []) as AudioCollection[]).filter((collection) => typeof collection.id === "number" && collection.id > 0),
    [data]
  );
  return { collections, isLoading, error, refetch };
}

const storageKey = (type: DeckType) => `soundManager.deck.${type}.collectionId`;

// localStorage holds a per-viewer convenience only, so every access may fail (private mode,
// blocked storage) and the deck must work without it.
const readStoredId = (type: DeckType): number | null => {
  try {
    const raw = localStorage.getItem(storageKey(type));
    const id = raw === null ? NaN : Number(raw);
    return Number.isInteger(id) ? id : null;
  } catch {
    return null;
  }
};

const writeStoredId = (type: DeckType, id: number) => {
  try {
    localStorage.setItem(storageKey(type), String(id));
  } catch {
    // Not remembered; the deck still selects it for this session.
  }
};

/**
 * The deck's selected collection id. Until the GM picks a tab it is the preferred collection (the
 * running ambience scene) when present, else the first. A picked tab is remembered per deck; if
 * that collection is gone (deleted), the first collection is selected.
 */
export function useDeckSelection(
  type: DeckType,
  collections: readonly AudioCollection[],
  preferredId?: number
) {
  const [chosenId, setChosenId] = useState<number | null>(() => readStoredId(type));

  let selectedId: number | null = null;
  if (collections.length > 0) {
    const has = (id: number) => collections.some((collection) => collection.id === id);
    if (chosenId !== null) selectedId = has(chosenId) ? chosenId : collections[0].id;
    else selectedId = preferredId !== undefined && has(preferredId) ? preferredId : collections[0].id;
  }

  const select = useCallback(
    (id: number) => {
      setChosenId(id);
      writeStoredId(type, id);
    },
    [type]
  );

  return [selectedId, select] as const;
}

export function useSelectedDeck(type: DeckType, preferredId?: number): DeckCollections {
  const list = useDeckCollections(type);
  const [id, onSelect] = useDeckSelection(type, list.collections, preferredId);
  const [revealRequest, setRevealRequest] = useState(0);
  return {
    ...list,
    selected: list.collections.find((collection) => collection.id === id),
    onSelect,
    revealRequest,
    reveal(target) {
      onSelect(target);
      setRevealRequest((request) => request + 1);
    },
  };
}
