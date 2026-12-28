import { hasOpenModalDialog } from "./shortcuts.js";

/** Ends the step whose focus is still on its way. */
let waiting: (() => void) | undefined;

/** True while a step still waits to place the focus. Code that returns the focus for another reason leaves it alone. */
export const focusIsHandedOn = (): boolean => waiting !== undefined;

const dialogOf = (element: Element | null) => element?.closest<HTMLElement>("dialog, [role='dialog']") ?? null;

/**
 * For a step whose own control goes away or turns off, which drops the keyboard focus to the page. Once `from` is gone
 * (null: it already is) and `to` finds an enabled element, focus moves there. It gives up as soon as the user presses
 * or focuses something else, or a dialog is open over the target.
 */
export function handOnFocus(from: Element | null, to: () => HTMLElement | null | undefined): void {
  waiting?.();
  let gone = !from;
  const home = dialogOf(from);
  const observer = new MutationObserver(check);
  function stop() {
    if (waiting === stop) waiting = undefined;
    observer.disconnect();
    document.removeEventListener("focusin", moved, true);
    document.removeEventListener("pointerdown", stop, true);
    document.removeEventListener("keydown", pressed, true);
  }
  function moved(event: FocusEvent) {
    if (event.target !== from) stop();
  }
  function pressed(event: KeyboardEvent) {
    // The press that started the step repeats while the key is held.
    if (!event.repeat) stop();
  }
  function check() {
    gone ||= !from?.isConnected || from.matches(":disabled");
    if (!gone) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== from) return stop();
    const target = to();
    if (hasOpenModalDialog(target ? dialogOf(target) : home)) return stop();
    if (!target || target.matches(":disabled")) return;
    stop();
    target.focus({ preventScroll: true });
  }
  waiting = stop;
  document.addEventListener("focusin", moved, true);
  document.addEventListener("pointerdown", stop, true);
  document.addEventListener("keydown", pressed, true);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
  check();
}
