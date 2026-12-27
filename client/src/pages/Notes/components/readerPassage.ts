import type { Passage as EditorPassage } from "../services/noteSurface.js";
import type { ReaderPosition } from "../services/workspaceState.js";

// The editor uses a client Y coordinate. History stores a pane-relative offset and a fraction
// of the block so the same passage can be found after text wraps at a different width.
type HistoryPassage = ReaderPosition["passage"];

/**
 * The rendered block that best shows source `line`: the innermost block covering it, otherwise
 * the next block after it (a hidden frontmatter or comment line), otherwise the last one before it.
 */
function findSourceBlock(container: HTMLElement, line: number): HTMLElement | null {
  let covering: { element: HTMLElement; start: number; end: number } | null = null;
  let after: HTMLElement | null = null;
  let before: HTMLElement | null = null;
  for (const element of container.querySelectorAll<HTMLElement>("[data-source-line]")) {
    const start = Number(element.dataset.sourceLine);
    const end = Number(element.dataset.sourceEndLine ?? start);
    if (!Number.isFinite(start)) continue;
    if (start <= line && line <= end) {
      // Later starts and shorter spans are deeper; on a tie the later element is the nested one.
      if (!covering || start > covering.start || (start === covering.start && end <= covering.end)) {
        covering = { element, start, end };
      }
    } else if (start > line) {
      after ??= element;
    } else {
      before = element;
    }
  }
  return covering?.element ?? after ?? before;
}

/** A revealed or shown block; an empty anchor stands for its callout. */
const shownBlock = (block: HTMLElement) =>
  block.hasAttribute("data-source-anchor") ? block.closest<HTMLElement>("aside") ?? block : block;

/** The element to scroll to and mark for a link or search hit. */
export function findShownBlock(body: HTMLElement, line: number): HTMLElement | null {
  const block = findSourceBlock(body, line);
  return block && shownBlock(block);
}

function blocksInView(body: HTMLElement) {
  const view = body.getBoundingClientRect();
  const seen: { element: HTMLElement; start: number; end: number; rect: DOMRect }[] = [];
  for (const element of body.querySelectorAll<HTMLElement>("[data-source-line]")) {
    if (element.hasAttribute("data-source-anchor")) continue;
    const start = Number(element.dataset.sourceLine);
    const end = Number(element.dataset.sourceEndLine ?? start);
    if (!Number.isFinite(start)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= view.top || rect.top >= view.bottom) continue;
    seen.push({ element, start, end: Number.isFinite(end) ? Math.max(end, start) : start, rect });
  }
  return { view, seen };
}

type SeenBlock = ReturnType<typeof blocksInView>["seen"][number];

/** Earlier first; for one start line the shorter (inner) block. */
const bySource = (a: SeenBlock, b: SeenBlock) => a.start - b.start || a.end - b.end;

/** The first block in view, or with two columns side by side the first heading in view. */
function topBlock(body: HTMLElement, view: DOMRect, seen: SeenBlock[]): SeenBlock | undefined {
  const lefts = seen.map(({ rect }) => rect.left);
  const sideBySide = body.querySelector('[data-columns="2"]') !== null
    && Math.max(...lefts) - Math.min(...lefts) > view.width / 3;
  const heading = sideBySide
    ? seen.filter(({ element }) => /^H[1-6]$/.test(element.tagName)).sort(bySource)[0]
    : undefined;
  return heading ?? [...seen].sort(bySource)[0];
}

/**
 * The passage the GM is reading in `body`, to start the editor there. A block holding the reader's
 * own text selection or caret wins. Otherwise it is the first block in view in source order; with
 * two columns side by side the first heading in view comes first, since the left column's top is
 * usually the end of the previous section. A block that starts above the view gives the line at
 * the view's top. Null when no rendered block is in view.
 */
export function readerPassage(body: HTMLElement): EditorPassage | null {
  const { view, seen } = blocksInView(body);
  if (seen.length === 0) return null;
  const focus = document.getSelection()?.focusNode;
  const selected = focus && body.contains(focus)
    ? seen.filter(({ element }) => element.contains(focus)).sort((a, b) => b.start - a.start || a.end - b.end)[0]
    : undefined;
  const pick = selected ?? topBlock(body, view, seen)!;

  if (pick.rect.top < view.top && pick.end > pick.start) {
    const share = (view.top - pick.rect.top) / pick.rect.height;
    return { line: Math.min(pick.end, pick.start + Math.floor(share * (pick.end - pick.start + 1))), top: view.top };
  }
  return { line: pick.start, top: Math.max(view.top, pick.rect.top) };
}

/**
 * Scrolls `body` so the rendered block for `passage.line` sits where the passage was on screen,
 * kept within the upper half of the view. False when the note has no rendered block.
 */
export function showReaderPassage(body: HTMLElement, passage: EditorPassage): boolean {
  const block = findShownBlock(body, passage.line);
  if (!block) return false;
  const view = body.getBoundingClientRect();
  const at = Math.min(Math.max(passage.top, view.top), view.top + view.height / 2);
  body.scrollTop += block.getBoundingClientRect().top - at;
  return true;
}

/** Where the reader is, for a tab's history. A selection does not count: Back returns to the same view. */
export function historyPassage(body: HTMLElement): HistoryPassage {
  const { view, seen } = blocksInView(body);
  const pick = topBlock(body, view, seen);
  if (!pick) return null;
  const { start: line, end, rect } = pick;
  return { line, end, offset: Math.max(0, rect.top - view.top), into: Math.max(0, view.top - rect.top) / rect.height };
}

/** Puts a remembered position back, by its passage where the note still has that block. */
export function restorePosition(body: HTMLElement, { scrollTop, passage }: ReaderPosition) {
  const block = passage && (
    [...body.querySelectorAll<HTMLElement>(
      `[data-source-line="${passage.line}"][data-source-end-line="${passage.end}"]:not([data-source-anchor])`,
    )].at(-1) ?? findSourceBlock(body, passage.line));
  if (!passage || !block) {
    body.scrollTop = scrollTop;
    return;
  }
  const rect = shownBlock(block).getBoundingClientRect();
  body.scrollTop += rect.top + passage.into * rect.height - body.getBoundingClientRect().top - passage.offset;
}
