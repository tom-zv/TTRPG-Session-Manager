/**
 * The lines the GM marked in a note, in the editor or in the reading view, for who asks about them.
 * They stay while the focus is elsewhere, so that a message about them can be written.
 */
import { useSyncExternalStore } from "react";
import { textareaValue } from "../hooks/useNoteDraft.js";

export interface MarkedLines {
  path: string;
  /** Counted from 1, both included. */
  from: number;
  to: number;
  text: string;
}

let marked: MarkedLines | null = null;
const listeners = new Set<() => void>();

function set(next: MarkedLines | null): void {
  if (next?.path === marked?.path && next?.from === marked?.from && next?.to === marked?.to && next?.text === marked?.text) return;
  marked = next;
  listeners.forEach(listener => listener());
}

/** Marks lines of `source`, the note's text. */
export function markLines(path: string, source: string, from: number, to: number): void {
  set({ path, from, to, text: textareaValue(source).split("\n").slice(from - 1, to).join("\n") });
}

/** Marks the lines that a selection in the text touches. An empty one marks nothing. */
export function markSelection(path: string, source: string, start: number, end: number): void {
  if (start === end) return clearMarkedLines(path);
  const text = textareaValue(source);
  const lineAt = (offset: number) => text.slice(0, offset).split("\n").length;
  // A selection that ends behind a line break does not reach into the next line.
  markLines(path, source, lineAt(start), lineAt(text[end - 1] === "\n" ? end - 1 : end));
}

export function clearMarkedLines(path: string): void {
  if (marked?.path === path) set(null);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useMarkedLines(path: string | null): MarkedLines | null {
  const current = useSyncExternalStore(subscribe, () => marked);
  return current?.path === path ? current : null;
}

/**
 * The source lines of the rendered blocks that the selection has text or a picture in; null when it
 * is in none. Of nested blocks the innermost count.
 */
export function selectedSourceLines(container: Element, range: Range): { from: number; to: number } | null {
  const has = (block: Element): boolean => {
    if (!range.intersectsNode(block)) return false;
    // A triple click ends at the start of the next block, which is not marked.
    const part = document.createRange();
    part.selectNodeContents(block);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    return part.toString().trim() !== "" || part.cloneContents().querySelector("img") !== null;
  };
  const touched = [...container.querySelectorAll<HTMLElement>("[data-source-line]:not([data-source-anchor])")].filter(has);
  const blocks = touched.filter(block => !touched.some(other => other !== block && block.contains(other)));
  if (blocks.length === 0) return null;
  return {
    from: Math.min(...blocks.map(block => Number(block.dataset.sourceLine))),
    to: Math.max(...blocks.map(block => Number(block.dataset.sourceEndLine ?? block.dataset.sourceLine))),
  };
}
