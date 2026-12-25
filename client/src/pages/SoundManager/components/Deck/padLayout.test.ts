import { expect, it } from "vitest";
import { PAD_GAP, fitPads } from "./padLayout.js";

it("gives a board an even block that fits a wide area", () => {
  const shape = (count: number) => {
    const { columns } = fitPads(count, 1270, 520);
    return [columns, Math.ceil(count / columns)];
  };
  expect(shape(16)).toEqual([4, 4]);
  expect(shape(15)).toEqual([5, 3]);
  expect(shape(12)).toEqual([4, 3]);
  expect(shape(3)).toEqual([3, 1]);
});

it("keeps a board within an area that has room for a pad, and lets a long one scroll", () => {
  for (const [count, width, height] of [[16, 700, 300], [40, 900, 200], [5, 320, 90], [1, 150, 40], [3, 140, 400]] as const) {
    const layout = fitPads(count, width, height);
    expect(layout.columns).toBeGreaterThan(0);
    expect(layout.columns * (layout.width + PAD_GAP) - PAD_GAP).toBeLessThanOrEqual(width);
    // Tall enough for the name row and the volume row even when the area is not.
    expect(layout.height).toBeGreaterThanOrEqual(64);
  }
});

it("keeps the smallest usable pad in an area narrower than it, to be scrolled to", () => {
  for (const width of [139, 22, 0]) {
    expect(fitPads(12, width, 520)).toEqual({ columns: 1, width: 140, height: 64 });
  }
});
