import { createContext } from "react";

/**
 * True inside the GM's encounter sheet reader (a PC read from the live board). It selects the reader's
 * compact Play layout and pool amount entry; the player's quick sheet and the Compendium sheet leave it false.
 */
export const GmReaderContext = createContext(false);

/**
 * True inside the player's encounter sheet (desktop pane and phone). It selects the flat rows of the player board
 * study; Compendium hosts and the GM reader leave it false.
 */
export const PlayerReaderContext = createContext(false);

/**
 * Called as a focused typed-amount field leaves the page (its sheet was replaced, for instance by a turn change).
 * The rest of an amount being typed must not reach the board (0 jumps, Enter presses whatever has focus), so its
 * digits, Backspace, Enter and any held key are dropped briefly. Every other fresh key press is a shortcut the user
 * means, and ends this.
 */
export function swallowOrphanedTyping(): void {
  const stop = (event: KeyboardEvent) => {
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    if (!event.repeat && (modified || !/^(\d|Backspace|Enter)$/.test(event.key))) return release();
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  const release = () => {
    window.removeEventListener("keydown", stop, true);
    window.removeEventListener("pointerdown", release, true);
    clearTimeout(timer);
  };
  const timer = setTimeout(release, 1500);
  window.addEventListener("keydown", stop, true);
  window.addEventListener("pointerdown", release, true);
}
