import { render, waitFor } from "@testing-library/react";
import { GiChest, GiMimicChest, GiRoundShield } from "react-icons/gi";
import { expect, test } from "vitest";
import { Glyph } from "./Glyph.js";

test("a late icon load draws only the current disguise and a missing override restores the token", async () => {
  // The mark is decorative. Compare the actual silhouette, since the label stays the same.
  const { container, rerender } = render(<Glyph iconKey="GiMimicChest" />);
  const path = (root: HTMLElement) => root.querySelector("path")?.getAttribute("d");
  const token = path(render(<GiRoundShield />).container);
  const chest = path(render(<GiChest />).container);
  const mimic = path(render(<GiMimicChest />).container);
  expect(path(container)).toBe(token);
  rerender(<Glyph iconKey="GiChest" />);
  await waitFor(() => expect(path(container)).toBe(chest));
  rerender(<Glyph iconKey="GiMimicChest" />);
  await waitFor(() => expect(path(container)).toBe(mimic));
  rerender(<Glyph iconKey="GiChest" />);
  expect(path(container)).toBe(chest);
  rerender(<Glyph iconKey="GiUnknownIcon" />);
  expect(path(container)).toBe(token);
});
