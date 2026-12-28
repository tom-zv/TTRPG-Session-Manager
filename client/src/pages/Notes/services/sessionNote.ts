/** Which note is this session's: one per account, vault and campaign, remembered in this browser. */
import { useSyncExternalStore } from "react";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import type { DraftRecoveryScope } from "./draftRecovery.js";

const KEY_PREFIX = "ttrpg:notes:session-note:v1:";
/** Where the note is kept while no campaign is selected. */
const NO_CAMPAIGN = "none";

/** By vault, then by campaign. */
type Kept = Record<string, Record<string, string>>;

const keyOf = (accountId: string) => KEY_PREFIX + encodeURIComponent(accountId);
const campaignKey = (campaignId: number | null) => (campaignId === null ? NO_CAMPAIGN : String(campaignId));
const listeners = new Set<() => void>();
/** The choices of this visit, for a browser that stores nothing. */
const unstored = new Map<string, string>();

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function stored(accountId: string): string | null {
  const key = keyOf(accountId);
  if (unstored.has(key)) return unstored.get(key)!;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function read(text: string | null): Kept {
  if (text === null) return {};
  try {
    const value: unknown = JSON.parse(text);
    return Object.fromEntries(Object.entries(isObject(value) ? value : {}).map(([vaultId, notes]) => [
      vaultId,
      Object.fromEntries(Object.entries(isObject(notes) ? notes : {})
        .filter((entry): entry is [string, string] => validateNotePath(entry[1]) === null)),
    ]));
  } catch {
    return {};
  }
}

function write(accountId: string, kept: Kept) {
  const key = keyOf(accountId);
  const text = JSON.stringify(kept);
  try {
    localStorage.setItem(key, text);
    unstored.delete(key);
  } catch {
    unstored.set(key, text);
  }
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export interface SessionNote {
  path: string | null;
  /** The campaign has one in another vault. */
  isElsewhere: boolean;
}

function sessionNoteIn(kept: Kept, vaultId: string, campaignId: number | null): SessionNote {
  const campaign = campaignKey(campaignId);
  return {
    path: kept[vaultId]?.[campaign] ?? null,
    isElsewhere: Object.entries(kept).some(([vault, notes]) => vault !== vaultId && campaign in notes),
  };
}

export const sessionNoteOf = ({ accountId, vaultId }: DraftRecoveryScope, campaignId: number | null): SessionNote =>
  sessionNoteIn(read(stored(accountId)), vaultId, campaignId);

export function useSessionNote(scope: DraftRecoveryScope | null, campaignId: number | null): SessionNote {
  const text = useSyncExternalStore(subscribe, () => (scope ? stored(scope.accountId) : null));
  return scope ? sessionNoteIn(read(text), scope.vaultId, campaignId) : { path: null, isElsewhere: false };
}

export function setSessionNote({ accountId, vaultId }: DraftRecoveryScope, campaignId: number | null, path: string) {
  const kept = read(stored(accountId));
  write(accountId, { ...kept, [vaultId]: { ...kept[vaultId], [campaignKey(campaignId)]: path } });
}

/** The session notes of every campaign follow notes that were moved. */
export function renameSessionNotes({ accountId, vaultId }: DraftRecoveryScope, rename: (path: string) => string) {
  const kept = read(stored(accountId));
  const notes = Object.entries(kept[vaultId] ?? {});
  if (notes.every(([, path]) => rename(path) === path)) return;
  write(accountId, { ...kept, [vaultId]: Object.fromEntries(notes.map(([campaign, path]) => [campaign, rename(path)])) });
}

/** Capture the campaign choice at the press, before even a lazy Notes import can delay the read. */
export function snapshotSessionNote(accountId: string, campaignId: number) {
  const kept = read(stored(accountId));
  return (vaultId: string) => sessionNoteIn(kept, vaultId, campaignId).path;
}
