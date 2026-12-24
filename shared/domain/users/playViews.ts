import { isPlainObject } from "../encounters/settings.js";
import { isPositionalPlayKey, type PlayEntry } from "../encounters/dnd5e/pcPlayEntries.js";

/**
 * What a GM shows or hides on their own Play tab of a character, by Play key. An entry without a choice follows
 * the player. It belongs to the GM's account and is never part of the character.
 */
export type PlayView = Record<string, boolean>;

/** By the character's entity ID. */
export type PlayViews = Record<string, PlayView>;

/** Null gives an entry, or a whole character, back to the player's choice. */
export type PlayViewsPatch = Record<string, Record<string, boolean | null> | null>;

/** Generous for a real table, small enough for a row that is read with the account. */
export const PLAY_VIEW_LIMITS = { characters: 100, entries: 200, keyLength: 300 };

export function validatePlayViewsPatch(value: unknown): asserts value is PlayViewsPatch {
  if (!isPlainObject(value)) throw new Error("playViews must be an object");
  for (const [entityId, view] of Object.entries(value)) {
    if (!/^[1-9]\d{0,9}$/.test(entityId)) throw new Error("playViews needs character IDs");
    if (view === null) continue;
    if (!isPlainObject(view)) throw new Error("A character's Play choices must be an object or null");
    for (const [key, choice] of Object.entries(view)) {
      if (key === "" || key.length > PLAY_VIEW_LIMITS.keyLength || key === "__proto__") throw new Error("Unsupported Play entry");
      if (choice !== null && typeof choice !== "boolean") throw new Error("A Play choice must be true, false or null");
      if (choice !== null && isPositionalPlayKey(key)) throw new Error("This action has no lasting key, so it follows the player");
    }
  }
}

/** Merges per character and per entry, so two tabs only replace each other's choice of one entry. */
export function mergePlayViews(current: unknown, patch: PlayViewsPatch): PlayViews {
  const merged: PlayViews = isPlainObject(current) ? { ...current as PlayViews } : {};
  for (const [entityId, entries] of Object.entries(patch)) {
    const view: PlayView = entries && isPlainObject(merged[entityId]) ? { ...merged[entityId] } : {};
    for (const [key, choice] of Object.entries(entries ?? {})) {
      if (choice === null) delete view[key];
      else view[key] = choice;
    }
    if (Object.keys(view).length === 0) delete merged[entityId];
    else merged[entityId] = view;
  }
  return merged;
}

/** Why these views cannot be stored, or undefined. */
export function playViewsProblem(views: PlayViews): string | undefined {
  if (Object.keys(views).length > PLAY_VIEW_LIMITS.characters) return `Play choices are kept for at most ${PLAY_VIEW_LIMITS.characters} characters`;
  if (Object.values(views).some(view => Object.keys(view).length > PLAY_VIEW_LIMITS.entries)) {
    return `At most ${PLAY_VIEW_LIMITS.entries} Play choices are kept for one character`;
  }
  return undefined;
}

export function playViewOf(views: unknown, entityId: number): PlayView {
  const view = isPlainObject(views) && Object.hasOwn(views, entityId) ? views[entityId] : undefined;
  return isPlainObject(view) ? view as PlayView : {};
}

/** The GM's own choice for an entry, undefined while it follows the player. */
export function playChoice(view: PlayView, key: string): boolean | undefined {
  if (isPositionalPlayKey(key) || !Object.hasOwn(view, key)) return undefined;
  return typeof view[key] === "boolean" ? view[key] : undefined;
}

/** Whether the entry stands on the GM's Play tab. */
export const shownInView = (view: PlayView, { key, shown }: Pick<PlayEntry, "key" | "shown">): boolean => playChoice(view, key) ?? shown;
