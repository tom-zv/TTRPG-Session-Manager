/** Space between pads, in px. */
export const PAD_GAP = 10;

const MAX = { width: 196, height: 76 };
const MIN = { width: 140, height: 64 };
/** Column width a board falls back to once it is too long to fit, and so scrolls. */
const SCROLLING_WIDTH = 160;

export type PadLayout = { columns: number; width: number; height: number };

/**
 * The columns and pad size that fill a board's area best: the largest pads, less a charge for the
 * empty places of a part-filled last row, never taller than wide. 16 pads make 4 rows of 4, 15 make
 * 3 rows of 5. When the pads cannot all fit, the result fills the width and the board scrolls; an
 * area narrower than the smallest pad keeps that pad and scrolls sideways too.
 */
export function fitPads(count: number, areaWidth: number, areaHeight: number): PadLayout {
  let best: (PadLayout & { score: number }) | undefined;
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    if (rows > columns) continue;
    const width = Math.min(MAX.width, Math.floor((areaWidth - PAD_GAP * (columns - 1)) / columns));
    const height = Math.min(MAX.height, Math.floor((areaHeight - PAD_GAP * (rows - 1)) / rows));
    if (width < MIN.width || height < MIN.height) continue;
    const score = width * height * (1 - (0.6 * (columns * rows - count)) / columns);
    if (!best || score > best.score) best = { columns, width, height, score };
  }
  if (best) return { columns: best.columns, width: best.width, height: best.height };

  const columns = Math.max(1, Math.floor((areaWidth + PAD_GAP) / (SCROLLING_WIDTH + PAD_GAP)));
  const width = Math.min(MAX.width, Math.floor((areaWidth - PAD_GAP * (columns - 1)) / columns));
  return { columns, width: Math.max(width, MIN.width), height: MIN.height };
}
