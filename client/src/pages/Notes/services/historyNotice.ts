/** Why saves cannot keep what they replace, told once per note for as long as the page is open. */
import { useSyncExternalStore } from "react";

const told = new Set<string>();
const shown = new Map<string, string>();
const listeners = new Set<() => void>();

const publish = () => listeners.forEach(listener => listener());

/** Call after each save, with null when the replaced text was kept. */
export function reportHistory(path: string, problem: string | null) {
  if (problem === null) {
    if (shown.delete(path)) publish();
    return;
  }
  if (told.has(path)) return;
  told.add(path);
  shown.set(path, problem);
  publish();
}

export function dismissHistoryNotice(path: string) {
  if (shown.delete(path)) publish();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const useHistoryNotice = (path: string | null): string | null =>
  useSyncExternalStore(subscribe, () => (path === null ? null : shown.get(path) ?? null));
