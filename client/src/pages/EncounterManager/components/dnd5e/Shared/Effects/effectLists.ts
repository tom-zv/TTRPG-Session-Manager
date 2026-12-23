import { useState } from "react";

type EffectLists = { favorites: number[]; recent: number[] };
const RECENT = 5;
const key = (userId: number) => `ttrpg.effects.${userId}`;
/** What could not be stored, for as long as the page is open. */
const unstored = new Map<number, EffectLists>();

const ids = (value: unknown): number[] => Array.isArray(value) ? [...new Set(value.filter(id => Number.isSafeInteger(id)))] : [];

function read(userId: number): EffectLists {
  const kept = unstored.get(userId);
  if (kept) return kept;
  try {
    const { favorites, recent } = JSON.parse(localStorage.getItem(key(userId)) ?? "{}") ?? {};
    return { favorites: ids(favorites), recent: ids(recent).slice(0, RECENT) };
  } catch {
    return { favorites: [], recent: [] };
  }
}

/** Another tab may have written since this one read, so a change starts from what is stored now. */
function change(userId: number, patch: (lists: EffectLists) => Partial<EffectLists>) {
  const lists = read(userId);
  const next = { ...lists, ...patch(lists) };
  try {
    localStorage.setItem(key(userId), JSON.stringify(next));
    unstored.delete(userId);
  } catch {
    unstored.set(userId, next);
  }
  return next;
}

/** An application of a saved effect was accepted. The latest five stay. */
export const rememberApplied = (userId: number, id: number) =>
  change(userId, ({ recent }) => ({ recent: [id, ...recent.filter(other => other !== id)].slice(0, RECENT) }));

/** One person's favorite and recently applied effects in this browser, by ID only. */
export function useEffectLists(userId: number) {
  const [lists, setLists] = useState(() => read(userId));
  return {
    ...lists,
    toggleFavorite: (id: number) => setLists(change(userId, ({ favorites }) => ({
      favorites: favorites.includes(id) ? favorites.filter(other => other !== id) : [...favorites, id],
    }))),
  };
}
