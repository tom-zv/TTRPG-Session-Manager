import { useSyncExternalStore } from "react";

/** An on/off choice of the Notes page, remembered in this browser and shared by its windows. */
export function createBrowserSwitch(key: string, byDefault: boolean) {
  const listeners = new Set<() => void>();
  /** The choice of this visit, for a browser that stores nothing. */
  let chosen: boolean | null = null;

  function read(): boolean {
    if (chosen !== null) return chosen;
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? byDefault : stored === "on";
    } catch {
      return byDefault;
    }
  }

  function set(on: boolean) {
    try {
      localStorage.setItem(key, on ? "on" : "off");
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

  return (): [boolean, (on: boolean) => void] => [useSyncExternalStore(subscribe, read), set];
}
