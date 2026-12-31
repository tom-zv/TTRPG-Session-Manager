import { useState } from "react";
import { effectKey, type EffectOffer } from "shared/DTO/effects/library.js";

/** By `effectKey`. */
type EffectLists = { favorites: string[]; recent: string[] };
const RECENT = 5;
const key = (userId: number) => `ttrpg.effects.${userId}`;
/** What could not be stored, for as long as the page is open. */
const unstored = new Map<number, EffectLists>();

const keys = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter(entry => typeof entry === "string"))] : [];

function read(userId: number): EffectLists {
  const kept = unstored.get(userId);
  if (kept) return kept;
  try {
    const { favorites, recent } = JSON.parse(localStorage.getItem(key(userId)) ?? "{}") ?? {};
    return { favorites: keys(favorites), recent: keys(recent).slice(0, RECENT) };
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

/** An application of an offered effect was accepted. The latest five stay. */
export const rememberApplied = (userId: number, effect: EffectOffer) =>
  change(userId, ({ recent }) => ({ recent: [effectKey(effect), ...recent.filter(other => other !== effectKey(effect))].slice(0, RECENT) }));

/** One person's favorite and recently applied effects in this browser, by key only. */
export function useEffectLists(userId: number) {
  const [lists, setLists] = useState(() => read(userId));
  return {
    ...lists,
    toggleFavorite: (effect: string) => setLists(change(userId, ({ favorites }) => ({
      favorites: favorites.includes(effect) ? favorites.filter(other => other !== effect) : [...favorites, effect],
    }))),
  };
}
