import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { ReferencePreview } from "./ReferencePreview.js";

beforeEach(() => { vi.useFakeTimers(); installLayoutApis(); });
afterEach(() => { vi.useRealTimers(); });

test("a preview closed with Escape stays closed until the pointer leaves", () => {
  render(<ReferencePreview label="Owlbear" closeLabel="Close Owlbear" prefetch={() => {}} preview="Rules">Owlbear</ReferencePreview>);
  const trigger = screen.getByRole("button", { name: "Owlbear" });
  // Also what the browser reports when the closing popover uncovers the trigger under a resting pointer.
  const enter = () => {
    fireEvent.pointerOver(trigger, { pointerType: "mouse", relatedTarget: document.body });
    act(() => { vi.advanceTimersByTime(400); });
  };

  enter();
  expect(screen.getByRole("dialog", { name: "Owlbear" })).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  enter();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  fireEvent.pointerOut(trigger, { pointerType: "mouse", relatedTarget: document.body });
  enter();
  expect(screen.getByRole("dialog", { name: "Owlbear" })).toBeInTheDocument();
});
