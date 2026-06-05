import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Traits, actions and spellcasting flow into columns that this module places, not the browser, so
 * every browser shows the same columns (Firefox has no `break-before: column` outside print).
 *
 * The body is laid out as one column as wide as a column (its `padding-inline-end` takes the rest
 * of the width), with each section and its entry list `display: contents`, so its boxes are the
 * headings, entries and other children in flow order. This module measures the blocks in that
 * flow, picks where columns start so the tallest column is as short as it can be, and moves each
 * run of blocks into its column with `position: relative` offsets. The body's height is set to the
 * tallest column. The DOM never changes, so nothing remounts and focus stays where it is.
 *
 * A block is a section's heading together with its first entry (so a heading never ends a column)
 * or any later entry. Anything else (the "+ Add section" menu, a status line, an element marked
 * `data-column-keep`) stays with the block before it.
 *
 * While `frozen` (editing), the starts are kept as long as the blocks and the column count are the
 * same: an entry that grows while typed, a field that opens, a card that replaces its block, only
 * lengthen their own column. Only an added, removed or moved block, or a width that changes the
 * column count, places the columns again.
 */

/** Columns are at least this wide (in rem), and there are at most `MAX_COLUMNS`. */
const COLUMN_MIN_REM = 18;
const MAX_COLUMNS = 3;
const PLACED_ATTRIBUTE = "data-columns-placed";
const ITEM_ATTRIBUTE = "data-column-item";
const KEEP_SELECTOR = "[data-column-keep]";

export type ColumnItem = { element: HTMLElement; startsBlock: boolean };

/**
 * The boxes of the body in flow order, and whether each starts a block. A section's last child,
 * when it is not also its first, is its entry list (`display: contents` in the CSS, as the section).
 */
export const collectColumnItems = (container: HTMLElement): ColumnItem[] => {
  const items: ColumnItem[] = [];
  for (const child of container.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.tagName !== "SECTION") {
      items.push({ element: child, startsBlock: false });
      continue;
    }
    const list = child.lastElementChild !== child.firstElementChild ? child.lastElementChild : null;
    for (const part of child.children) {
      if (!(part instanceof HTMLElement)) continue;
      if (part !== list) {
        items.push({ element: part, startsBlock: part === child.firstElementChild });
        continue;
      }
      // The entries under the heading; the first stays with the heading.
      [...part.children].forEach((entry, index) => {
        if (entry instanceof HTMLElement) items.push({ element: entry, startsBlock: index > 0 && !entry.matches(KEEP_SELECTOR) });
      });
    }
  }
  return items;
};

/** The block of each item: items before the first block start belong to the first block. */
const blocksOf = (items: readonly ColumnItem[]): number[] => {
  let block = -1;
  return items.map(item => {
    if (item.startsBlock || block < 0) block += 1;
    return block;
  });
};

/**
 * Splits blocks of these heights, in order, into at most `columns` runs so the tallest run is as
 * short as possible. Returns the index of the block each later run starts at. On a tie the
 * earlier columns take more, as in print.
 */
export const placeColumnBreaks = (heights: readonly number[], columns: number): number[] => {
  const count = heights.length;
  const runs = Math.max(1, Math.min(columns, count));
  if (runs <= 1) return [];
  const prefix = [0];
  for (const height of heights) prefix.push(prefix[prefix.length - 1] + Math.max(0, height));
  const sum = (from: number, to: number) => prefix[to] - prefix[from];
  // best[k][i]: the tallest run when the first i blocks fill k runs; from[k][i]: where the last starts.
  const best: number[][] = [prefix.map((_, i) => (i === 0 ? 0 : Infinity))];
  const from: number[][] = [prefix.map(() => 0)];
  for (let k = 1; k <= runs; k += 1) {
    best[k] = [0];
    from[k] = [0];
    for (let i = 1; i <= count; i += 1) {
      let tallest = Infinity;
      let start = 0;
      // Ties go to the latest start, so the earlier runs take more.
      for (let p = 0; p < i; p += 1) {
        const candidate = Math.max(best[k - 1][p], sum(p, i));
        if (candidate <= tallest) {
          tallest = candidate;
          start = p;
        }
      }
      best[k][i] = tallest;
      from[k][i] = start;
    }
  }
  const starts: number[] = [];
  let end = count;
  for (let k = runs; k > 1; k -= 1) {
    const start = from[k][end];
    if (start > 0) starts.unshift(start);
    end = start;
  }
  return starts;
};

/** How many columns fit the body's width, and how wide each is. */
const columnLayout = (container: HTMLElement): { count: number; width: number; gap: number } => {
  const style = getComputedStyle(container);
  // The padding this module adds is not part of the width the columns share.
  const added = parseFloat(container.style.getPropertyValue("--sheet-column-rest")) || 0;
  const width = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + added;
  // `column-gap` has no effect on a block box, but it carries the gap from the CSS.
  const gap = parseFloat(style.columnGap) || 0;
  const minimum = COLUMN_MIN_REM * parseFloat(getComputedStyle(document.documentElement).fontSize);
  const count = Math.max(1, Math.min(MAX_COLUMNS, Math.floor((width + gap) / (minimum + gap))));
  return { count, width: (width - gap * (count - 1)) / count, gap };
};

/**
 * Each block's top and height in the one-column flow, relative to the body's content top. Taken
 * with the offsets off; a block whose items draw no box takes no height.
 */
const measureBlocks = (container: HTMLElement, items: readonly ColumnItem[], blocks: readonly number[]) => {
  container.removeAttribute(PLACED_ATTRIBUTE);
  const box = container.getBoundingClientRect();
  const style = getComputedStyle(container);
  const top = box.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
  const bottom = box.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom) - top;
  const count = blocks.length ? blocks[blocks.length - 1] + 1 : 0;
  const tops: number[] = new Array<number>(count).fill(NaN);
  items.forEach((item, index) => {
    if (!Number.isNaN(tops[blocks[index]]) || item.element.getClientRects().length === 0) return;
    tops[blocks[index]] = item.element.getBoundingClientRect().top - top;
  });
  for (let index = count - 1; index >= 0; index -= 1) {
    if (Number.isNaN(tops[index])) tops[index] = index + 1 < count ? tops[index + 1] : bottom;
  }
  const heights = tops.map((blockTop, index) => (index + 1 < count ? tops[index + 1] : bottom) - blockTop);
  return { tops, heights, bottom };
};

const clearColumns = (container: HTMLElement) => {
  container.removeAttribute(PLACED_ATTRIBUTE);
  container.style.removeProperty("--sheet-column-rest");
};

/** What decides the placement while frozen: the blocks per child of the body and the column count. */
const shapeOf = (container: HTMLElement, items: readonly ColumnItem[], columns: number): string =>
  `${columns}|${[...container.children].map(child => (child.tagName === "SECTION" ? items.filter(item => item.startsBlock && child.contains(item.element)).length : "-")).join(",")}`;

/** Places the columns of the sheet body in `ref` (see the module comment). */
export const useSheetColumns = (ref: RefObject<HTMLElement | null>, frozen: boolean): void => {
  const placed = useRef<{ shape: string; starts: number[] } | null>(null);
  const frozenRef = useRef(frozen);

  useLayoutEffect(() => {
    // Entering or leaving edit mode places the columns again, once.
    if (frozenRef.current !== frozen) placed.current = null;
    frozenRef.current = frozen;
    const container = ref.current;
    if (!container) return undefined;

    const place = () => {
      const layout = columnLayout(container);
      if (layout.count <= 1) {
        clearColumns(container);
        placed.current = null;
        return;
      }
      // The flow takes one column's width before it is measured.
      const step = layout.width + layout.gap;
      container.style.setProperty("--sheet-column-rest", `${step * (layout.count - 1)}px`);
      container.style.setProperty("--sheet-column-step", `${step}px`);

      const items = collectColumnItems(container);
      const blocks = blocksOf(items);
      const { tops, heights, bottom } = measureBlocks(container, items, blocks);
      const shape = shapeOf(container, items, layout.count);
      const last = placed.current;
      // Same blocks while frozen: keep the starts, also for elements that replaced their block.
      const starts = frozenRef.current && last?.shape === shape ? last.starts : placeColumnBreaks(heights, layout.count);
      placed.current = { shape, starts };

      // Each run of blocks moves up to the top of its column and across to it.
      const runOf = heights.map((_, block) => starts.filter(start => start <= block).length);
      const runTops = [0, ...starts.map(start => tops[start])];
      const runEnds = [...starts.map(start => tops[start]), bottom];
      items.forEach((item, index) => {
        const run = runOf[blocks[index]] ?? 0;
        item.element.setAttribute(ITEM_ATTRIBUTE, "");
        item.element.style.setProperty("--sheet-column-x", `${run * step}px`);
        item.element.style.setProperty("--sheet-column-y", `${-runTops[run]}px`);
      });
      const tallest = Math.max(0, ...runEnds.map((end, run) => end - runTops[run]));
      container.style.setProperty("--sheet-column-height", `${Math.ceil(tallest)}px`);
      container.setAttribute(PLACED_ATTRIBUTE, "");
    };

    place();
    // Width (column count) and item heights: before paint, so a change never shows unplaced.
    let width = container.clientWidth;
    const resize = new ResizeObserver(entries => {
      const widthChanged = container.clientWidth !== width;
      width = container.clientWidth;
      if (widthChanged || entries.some(entry => entry.target !== container)) place();
    });
    // Every item: while frozen a taller item keeps the starts but moves the items after it.
    const observeItems = () => {
      resize.disconnect();
      resize.observe(container);
      for (const item of collectColumnItems(container)) resize.observe(item.element);
    };
    observeItems();
    // Added, removed, moved or replaced items.
    const mutations = new MutationObserver(() => {
      place();
      observeItems();
    });
    mutations.observe(container, { childList: true, subtree: true });
    return () => {
      resize.disconnect();
      mutations.disconnect();
    };
  }, [ref, frozen]);
};
