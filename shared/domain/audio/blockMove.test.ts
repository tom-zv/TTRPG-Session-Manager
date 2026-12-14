import { expect, test } from "vitest";
import { blockMove } from "./blockMove.js";

test("a gapped selection keeps collection order even when selected backwards across the anchor", () => {
  const items = [1, 2, 3, 4, 5].map(id => ({ id }));
  const moved = blockMove(items, { fileIds: [4, 2], beforeFileId: 3 });
  expect(moved?.map(item => item.id)).toEqual([1, 2, 4, 3, 5]);
  expect(items.map(item => item.id)).toEqual([1, 2, 3, 4, 5]);
});
