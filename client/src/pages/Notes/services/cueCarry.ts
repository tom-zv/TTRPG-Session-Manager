import { useSyncExternalStore, type DragEvent } from "react";
import { formatActionMarker, formatLinkOpenMarker, formatReferenceCloseMarker } from "shared/domain/notes/actionMarker.js";
import type { FoundAction, FoundCompendiumReference } from "shared/domain/notes/actionScanner.js";
import type { CompendiumReference, NoteAction } from "shared/domain/notes/types.js";

export const NOTE_ACTION_MIME = "application/x-ttrpg-note-action";
/** Its own type, so that nothing which takes a cue takes a reference. */
const NOTE_REFERENCE_MIME = "application/x-ttrpg-note-reference";

/** A cue on its way to another place. A drag cannot read its data before the drop, so it is kept here. */
interface CarriedCue {
  kind: "cue";
  /** Dragged, or picked up with Move and placed with a click or the keyboard. */
  mode: "drag" | "place";
  action: NoteAction;
  /** A link without a label of its own: `action.label` is its phrase. */
  namedByPhrase: boolean;
  /** Where it comes from; `hash` is the version of the note that `target` was read from. */
  from: { path: string; hash: string; target: FoundAction };
}

/** Words that refer to the Compendium, on their way to other words. */
interface CarriedReference {
  kind: "reference";
  mode: "drag" | "place";
  reference: CompendiumReference;
  /** The words it is on. */
  words: string;
  from: { path: string; hash: string; target: FoundCompendiumReference };
}

export type Carried = CarriedCue | CarriedReference;

let carried: Carried | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

/** One cue for the whole page, since it can go from one pane to another. */
export const getCarriedCue = () => carried;

export function pickUpCue(cue: Carried): void {
  carried = cue;
  // Chrome ends a drag whose source changes while it starts.
  if (cue.mode === "drag") setTimeout(notify);
  else notify();
}

export function putDownCue(): void {
  if (!carried) return;
  carried = null;
  notify();
}

// The dragged cue may leave the page (its note was saved or reloaded) and never report the drag's
// end. The pointer only moves when no drag runs.
const endLostDrag = () => {
  if (carried?.mode === "drag") putDownCue();
};

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) document.addEventListener("pointermove", endLostDrag);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) document.removeEventListener("pointermove", endLostDrag);
  };
}

export const useCarriedCue = () => useSyncExternalStore(subscribe, getCarriedCue);

/** Fills a drag of `action`. As plain text it is the marker, so a text editor takes it too. */
export function startCueDrag(event: DragEvent<HTMLElement>, action: NoteAction): void {
  event.dataTransfer.setData(NOTE_ACTION_MIME, JSON.stringify(action));
  event.dataTransfer.setData("text/plain", formatActionMarker(action));
  event.dataTransfer.effectAllowed = "copyMove";
}

/** Fills a drag of a reference. As plain text it is the pair with its words. */
export function startReferenceDrag(event: DragEvent<HTMLElement>, reference: CompendiumReference, words: string): void {
  event.dataTransfer.setData(NOTE_REFERENCE_MIME, JSON.stringify(reference));
  event.dataTransfer.setData("text/plain", formatLinkOpenMarker() + words + formatReferenceCloseMarker(reference, false));
  event.dataTransfer.effectAllowed = "copyMove";
}

/** A cue or a reference of a note is dragged. */
export const isCueDrag = ({ dataTransfer: { types } }: DragEvent<HTMLElement>) =>
  types.includes(NOTE_ACTION_MIME) || types.includes(NOTE_REFERENCE_MIME);
