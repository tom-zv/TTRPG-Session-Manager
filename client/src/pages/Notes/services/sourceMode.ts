import { useSyncExternalStore } from "react";

const KEY = "ttrpg:notes:source-mode";
const listeners = new Set<() => void>();
/** The choice of this visit, for a browser that stores nothing. */
let chosen: boolean | null = null;

function read(): boolean {
  if (chosen !== null) return chosen;
  try {
    return localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

function set(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
    chosen = null;
  } catch {
    chosen = on;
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

/** Whether the editor shows only the text, without pictures and cue chips. Every open editor follows it. */
export const useSourceMode = (): [boolean, (on: boolean) => void] => [useSyncExternalStore(subscribe, read), set];
