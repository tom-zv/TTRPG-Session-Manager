import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent, type RefObject } from "react";
import { moveAction, placeAction } from "shared/domain/notes/actionEdit.js";
import { isFoundAction, scanActions, type FoundMarker } from "shared/domain/notes/actionScanner.js";
import { moveReference, placeReference, referenceWords } from "shared/domain/notes/referenceEdit.js";
import type { ActionPlacement, NoteAction, ParseResult } from "shared/domain/notes/types.js";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { isEditableTarget } from "src/services/keyboard/shortcuts.js";
import { isCueDrag, pickUpCue, putDownCue, startCueDrag, startReferenceDrag, useCarriedCue, type Carried } from "../services/cueCarry.js";
import { besideRow, rowTargets, targetAt, type CueTarget, type RenderedNote } from "../services/cueTargets.js";
import type { EditStatus } from "./useNoteEdits.js";

/** How long a cue that just landed stays marked. */
const LANDED_MS = 1400;

/** What the last placement did, for as long as it can be undone. */
export interface PlacedNotice {
  message: string;
  path: string;
  /** The note before the placement, and the hash it got from it. */
  previous: string;
  hash: string;
  /** The cue's marker offset in the new text; absent on the shelf. */
  landedAt?: number;
  /** Placed with the keyboard: focus goes along. */
  focus: boolean;
}

const placedMessage = (placement: ActionPlacement, phrase?: string) => {
  switch (placement.at) {
    case "phrase":
      return phrase ? `Linked “${phrase}”` : "Linked the phrase";
    case "text":
      return "Placed in the text";
    case "side":
      return "Placed beside the text";
    case "row":
      return "Placed on its own line";
    case "beside":
      return "Placed in the row";
    case "shelf":
      return "Put on the shelf";
  }
};

/** What a marker does or names, to know it again in another place. */
const contentOf = (found: FoundMarker) => JSON.stringify(isFoundAction(found) ? found.action.effects : found.reference);

/** Where the placed marker is now: of the ones that say the same, the nearest to where it was put. */
function findLanded(content: string, placed: string, placement: ActionPlacement): number | undefined {
  if (placement.at === "shelf") return undefined;
  const wanted = placement.at === "phrase" ? placement.start : placement.offset;
  return scanActions(content).actions
    .filter(found => found.form !== "shelf" && contentOf(found) === placed)
    .map(found => found.range.start)
    .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))[0];
}

interface CuePlacementOptions {
  path: string | null;
  note: NoteDTO | undefined;
  bodyRef: RefObject<HTMLElement | null>;
  renderedRef: RefObject<RenderedNote | null>;
  /** The note is shown for reading and may be changed now. */
  enabled: boolean;
  /** This view has the keyboard while a picked-up cue is being placed. */
  hasKeyboard: boolean;
  apply: (change: (content: string) => ParseResult<string>) => Promise<EditStatus>;
  onResult: (path: string, status: EditStatus, action?: NoteAction) => void;
}

/**
 * Putting cues into the rendered note: dragged or picked up, onto a phrase, between words, between
 * blocks or on the shelf. Each placement is one save that can be undone until the note changes.
 */
export function useCuePlacement({
  path, note, bodyRef, renderedRef, enabled, hasKeyboard, apply, onResult,
}: CuePlacementOptions) {
  const carried = useCarriedCue();
  const [shownTarget, setTarget] = useState<CueTarget | null>(null);
  const [notice, setNotice] = useState<PlacedNotice | null>(null);
  const [overShelf, setOverShelf] = useState(false);
  // The latest aim, ahead of the render that shows it: drags can report twice before one.
  const aimed = useRef<{ at: string; target: CueTarget | null }>({ at: "", target: null });
  const placing = enabled && carried?.mode === "place";
  const target = enabled && carried ? shownTarget : null;

  const isMove = (cue: Carried, copy: boolean) => !copy && cue.from.path === path;

  /** The note's text with `cue` at `placement`. */
  const write = (content: string, cue: Carried, placement: ActionPlacement, copy: boolean) => {
    if (cue.kind === "reference") {
      return isMove(cue, copy) ? moveReference(content, cue.from.target, placement) : placeReference(content, placement, cue.reference);
    }
    if (isMove(cue, copy)) return moveAction(content, cue.from.target, placement);
    // It takes the name of the next phrase instead.
    const unnamed = cue.namedByPhrase && placement.at === "phrase";
    return placeAction(content, placement, unnamed ? { ...cue.action, label: "" } : cue.action);
  };

  /** The place under the pointer, or null where the cue cannot go or already is. */
  const aim = (x: number, y: number, cue: Carried, copy: boolean): CueTarget | null => {
    const rendered = renderedRef.current;
    if (!note || !rendered || rendered.content !== note.content) return null;
    const found = targetAt(rendered, x, y);
    if (!found) return null;
    const result = write(note.content, cue, found.placement, copy);
    return result.ok && result.value !== note.content ? found : null;
  };

  const show = (event: { clientX: number; clientY: number }, cue: Carried, copy: boolean): CueTarget | null => {
    // Drags report several times a second without moving; a scroll moves the text under the pointer.
    const at = [event.clientX, event.clientY, bodyRef.current?.scrollTop, copy, note?.hash].join();
    if (at === aimed.current.at) return aimed.current.target;
    const next = aim(event.clientX, event.clientY, cue, copy);
    aimed.current = { at, target: next };
    setTarget(current => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    return next;
  };

  const clearTarget = () => {
    aimed.current = { at: "", target: null };
    setTarget(null);
  };

  /** `placed` is the marker's `contentOf`; a cue that could not be written is offered as `action`. */
  const commitMarker = async (
    placed: string,
    action: NoteAction | undefined,
    placement: ActionPlacement,
    change: (content: string) => ParseResult<string>,
    { phrase, focus = false }: { phrase?: string; focus?: boolean } = {},
  ) => {
    if (!note) return;
    const { path: notePath, content: previous, hash } = note;
    setNotice(null);
    const status = await apply(change);
    onResult(notePath, status, action);
    if (!status.saved || status.saved.hash === hash) return;
    setNotice({
      message: placedMessage(placement, phrase),
      path: notePath,
      previous,
      hash: status.saved.hash,
      landedAt: findLanded(status.saved.content, placed, placement),
      focus,
    });
  };

  const commit = (
    action: NoteAction,
    placement: ActionPlacement,
    change: (content: string) => ParseResult<string>,
    options?: { phrase?: string; focus?: boolean },
  ) => commitMarker(JSON.stringify(action.effects), action, placement, change, options);

  /** A change that is not a cue, such as a link made from selected text, with the same way back. */
  const commitText = async (change: (content: string) => ParseResult<string>, message: string) => {
    if (!note) return;
    const { path: notePath, content: previous, hash } = note;
    setNotice(null);
    const status = await apply(change);
    onResult(notePath, status);
    if (status.saved && status.saved.hash !== hash) {
      setNotice({ message, path: notePath, previous, hash: status.saved.hash, focus: false });
    }
  };

  const put = (cue: Carried, placement: ActionPlacement, options: { copy?: boolean; phrase?: string; focus?: boolean } = {}) => {
    const { copy = false, ...rest } = options;
    putDownCue();
    clearTarget();
    setOverShelf(false);
    // The marker's offsets are from the version it was picked up from.
    if (note && isMove(cue, copy) && cue.from.hash !== note.hash) {
      onResult(note.path, { error: "changed" }, cue.kind === "cue" ? cue.action : undefined);
      return;
    }
    const placed = JSON.stringify(cue.kind === "cue" ? cue.action.effects : cue.reference);
    void commitMarker(placed, cue.kind === "cue" ? cue.action : undefined, placement, content => write(content, cue, placement, copy), rest);
  };

  /** `event` for a drag; without it the cue is picked up, to be placed with a click or the keyboard. */
  const pickUp = (found: FoundMarker, event?: DragEvent<HTMLElement>) => {
    if (!note) return;
    clearTarget();
    setNotice(null);
    if (!isFoundAction(found)) {
      const words = referenceWords(note.content, found);
      if (event) startReferenceDrag(event, found.reference, words);
      pickUpCue({
        kind: "reference",
        mode: event ? "drag" : "place",
        reference: found.reference,
        words,
        from: { path: note.path, hash: note.hash, target: found },
      });
      return;
    }
    if (event) startCueDrag(event, found.action);
    pickUpCue({
      kind: "cue",
      mode: event ? "drag" : "place",
      action: found.action,
      namedByPhrase: found.wrapped !== undefined
        && note.content.slice(found.wrapped.start, found.wrapped.end).trim() === found.action.label,
      from: { path: note.path, hash: note.hash, target: found },
    });
  };

  const wantsCopy = (event: { ctrlKey: boolean; altKey: boolean; metaKey: boolean }) =>
    event.ctrlKey || event.altKey || event.metaKey;
  const dropEffect = (cue: Carried, copy: boolean) => (isMove(cue, copy) ? "move" : "copy");

  const bodyHandlers = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !carried || !isCueDrag(event)) return;
      const copy = wantsCopy(event);
      if (!show(event, carried, copy)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = dropEffect(carried, copy);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) clearTarget();
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !carried || !isCueDrag(event)) return;
      event.preventDefault();
      const copy = wantsCopy(event);
      const at = show(event, carried, copy);
      if (at) put(carried, at.placement, { copy, phrase: at.phrase });
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (placing) show(event, carried, wantsCopy(event));
    },
    onPointerLeave: () => {
      if (placing) clearTarget();
    },
    // Captured, so placing a cue on top of another one does not play that one.
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      if (!placing) return;
      event.preventDefault();
      event.stopPropagation();
      const copy = wantsCopy(event);
      const at = show(event, carried, copy);
      if (at) put(carried, at.placement, { copy, phrase: at.phrase });
    },
  };

  const canShelve = enabled && carried?.kind === "cue"
    && !(carried.from.path === path && carried.from.target.form === "shelf");
  const shelfHandlers = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!canShelve || !carried || !isCueDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = dropEffect(carried, wantsCopy(event));
      setOverShelf(true);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOverShelf(false);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!canShelve || !carried || !isCueDrag(event)) return;
      event.preventDefault();
      put(carried, { at: "shelf" }, { copy: wantsCopy(event) });
    },
  };

  const shelve = () => {
    if (canShelve && carried) put(carried, { at: "shelf" });
  };

  /** Steps through the gaps between blocks. */
  const step = (by: 1 | -1) => {
    const rendered = renderedRef.current;
    const body = bodyRef.current;
    if (!rendered || !body || !note || !carried) return;
    const rows = rowTargets(rendered).filter(row => {
      const result = write(note.content, carried, row.placement, false);
      return result.ok && result.value !== note.content;
    });
    const view = body.getBoundingClientRect();
    const origin = rendered.container.getBoundingClientRect().top;
    // From the shown place, or the top of what is on screen.
    const from = shownTarget ? shownTarget.rects[0]?.top ?? 0 : view.top - origin - by;
    const next = by > 0
      ? rows.find(row => row.rects[0].top > from + 1)
      : rows.findLast(row => row.rects[0].top < from - 1);
    if (!next) return;
    aimed.current = { at: "", target: next };
    setTarget(next);
    const top = origin + next.rects[0].top;
    if (top < view.top + 48 || top > view.bottom - 96) body.scrollTop += top - (view.top + view.height / 2);
  };

  /** From the gap above a paragraph to the margin beside it. */
  const stepAside = () => {
    const beside = shownTarget && renderedRef.current && besideRow(renderedRef.current, shownTarget);
    if (!beside) return;
    aimed.current = { at: "", target: beside };
    setTarget(beside);
  };

  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    onKey.current = event => {
      if (event.key === "Escape") putDownCue();
      // Typing, and the buttons that end the placement another way, keep their keys.
      else if (isEditableTarget(event.target)) return;
      else if (event.target instanceof Element && event.target.closest("[data-cue-controls]")) return;
      else if (event.key === "ArrowDown") step(1);
      else if (event.key === "ArrowUp") step(-1);
      else if (event.key === "ArrowRight") stepAside();
      else if (event.key === "Enter" && target && carried) {
        put(carried, target.placement, { phrase: target.phrase, focus: true });
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
  });
  const listens = placing && hasKeyboard;
  useEffect(() => {
    if (!listens) return;
    const handle = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [listens]);

  // The aim of an earlier cue does not carry over to the next one.
  if (!carried && (shownTarget || overShelf)) {
    setTarget(null);
    setOverShelf(false);
  }

  // Undo is offered only for the note as this placement left it.
  const shownNotice = notice && note && notice.path === path && notice.hash === note.hash ? notice : null;

  // The placed cue is marked for a moment: a link in a long paragraph is easy to lose.
  const landed = shownNotice?.landedAt;
  const takesFocus = shownNotice?.focus;
  useLayoutEffect(() => {
    if (landed === undefined) return;
    const cue = renderedRef.current?.container.querySelector<HTMLElement>(`[data-cue-range^="${landed}-"]`);
    if (!cue) return;
    cue.setAttribute("data-landed", "");
    if (takesFocus) cue.querySelector<HTMLElement>("[data-effect]")?.focus({ preventScroll: true });
    const timer = setTimeout(() => cue.removeAttribute("data-landed"), LANDED_MS);
    return () => clearTimeout(timer);
  }, [landed, renderedRef, shownNotice?.hash, takesFocus]);

  const undo = async () => {
    if (!shownNotice) return;
    setNotice(null);
    onResult(shownNotice.path, await apply(() => ({ ok: true, value: shownNotice.previous })));
  };

  return {
    carried: enabled ? carried : null,
    placing,
    target,
    overShelf: overShelf && canShelve,
    canShelve,
    notice: shownNotice,
    bodyHandlers,
    shelfHandlers,
    pickUp,
    putDown: putDownCue,
    shelve,
    commit,
    commitText,
    undo,
    dismissNotice: useCallback(() => setNotice(null), []),
  };
}
