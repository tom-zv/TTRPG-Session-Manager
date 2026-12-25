/** Mouse buttons 4 and 5, which the DOM numbers 3 and 4. */
export type HistoryDirection = "back" | "forward";

/** Acts on a press and returns true, or returns false to leave it to whatever is asked next. */
export type HistoryButtonHandler = (direction: HistoryDirection, target: Node | null) => boolean;

/** Asked in this order: what is open on top, then the view, then the app's own history. */
const LAYERS = ["overlay", "view", "app"] as const;
export type HistoryButtonLayer = (typeof LAYERS)[number];

/** Per layer, the latest last: it is on top, so it is asked first. */
const handlers: Record<HistoryButtonLayer, HistoryButtonHandler[]> = { overlay: [], view: [], app: [] };

const directionOf = (event: MouseEvent): HistoryDirection | null =>
  event.button === 3 ? "back" : event.button === 4 ? "forward" : null;

// The page sees nothing of these buttons. A press would otherwise pick the list row under the pointer,
// close a menu before its release is judged, or move the focus.
const hide = (event: MouseEvent) => {
  if (directionOf(event) === null) return false;
  // Not a pointerdown: preventing that one drops the mouse events after it, and Chrome then navigates.
  if (event.type !== "pointerdown") event.preventDefault();
  event.stopImmediatePropagation();
  return true;
};

const onRelease = (event: MouseEvent) => {
  if (!event.cancelable) return;
  const direction = directionOf(event);
  // Preventing the release keeps the browser from moving through its history as well.
  if (direction === null || !hide(event)) return;
  const target = event.target instanceof Node ? event.target : null;
  for (const layer of LAYERS) {
    for (const handler of [...handlers[layer]].reverse()) {
      if (handler(direction, target)) return;
    }
  }
};

const PRESSES = ["pointerdown", "mousedown"] as const;

const isIdle = () => LAYERS.every(layer => handlers[layer].length === 0);

/** Asks `handler` about each press until the returned function is called. */
export function addHistoryButtonHandler(layer: HistoryButtonLayer, handler: HistoryButtonHandler): () => void {
  if (isIdle()) {
    PRESSES.forEach(type => window.addEventListener(type, hide, true));
    window.addEventListener("mouseup", onRelease, true);
  }
  handlers[layer].push(handler);
  return () => {
    handlers[layer] = handlers[layer].filter(other => other !== handler);
    if (!isIdle()) return;
    PRESSES.forEach(type => window.removeEventListener(type, hide, true));
    window.removeEventListener("mouseup", onRelease, true);
  };
}
