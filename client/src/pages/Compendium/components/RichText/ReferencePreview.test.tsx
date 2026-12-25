import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { PcSheetContainerContext, SheetPreview } from "../pcSheet/play/SheetPreview.js";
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

test("a right click gives way to the menu it opens: no preview comes up under it, nor when it gives focus back", () => {
  render(<ReferencePreview label="Owlbear" closeLabel="Close Owlbear" prefetch={() => {}} preview="Rules">Owlbear</ReferencePreview>);
  const trigger = screen.getByRole("button", { name: "Owlbear" });
  fireEvent.pointerOver(trigger, { pointerType: "mouse", relatedTarget: document.body });
  fireEvent.contextMenu(trigger, { button: 2 });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  act(() => trigger.focus());
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  act(() => trigger.blur());
  act(() => trigger.focus());
  expect(screen.getByRole("dialog", { name: "Owlbear" })).toBeInTheDocument();
});

const inner = <ReferencePreview label="Prone" closeLabel="Close rule" prefetch={() => {}} preview="Crawling only.">prone</ReferencePreview>;
const press = (name: string) => {
  const button = screen.getByRole("button", { name });
  fireEvent.pointerDown(button);
  fireEvent.click(button, { detail: 1 });
};

test.each(["popover", "panel"])("a mention inside a sheet preview (%s) opens above it, and closing it leaves that preview open", presentation => {
  const sheet = { ref: { current: document.body }, narrow: presentation === "panel" };
  render(
    <PcSheetContainerContext.Provider value={sheet}>
      <SheetPreview label="Feature" closeLabel="Close feature" preview={<p>Falls {inner}.</p>}>Feature</SheetPreview>
    </PcSheetContainerContext.Provider>,
  );
  press("Feature");
  press("prone");
  const open = () => screen.queryAllByRole("dialog").map(dialog => dialog.getAttribute("aria-label"));
  expect(open()).toEqual(["Feature", "Prone"]);

  // A press inside the inner preview is no press outside the outer one.
  fireEvent.pointerDown(screen.getByText("Crawling only."));
  expect(open()).toEqual(["Feature", "Prone"]);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(open()).toEqual(["Feature"]);
  expect(screen.getByRole("button", { name: "prone" })).toHaveFocus();
  press("prone");
  press("Close rule");
  expect(open()).toEqual(["Feature"]);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(open()).toEqual([]);
});

test("a hovered preview closes once the pointer has left it and the one opened from it", () => {
  render(<ReferencePreview label="Feature" closeLabel="Close feature" prefetch={() => {}} preview={<p>Falls {inner}.</p>}>Feature</ReferencePreview>);
  const wait = () => act(() => { vi.advanceTimersByTime(400); });
  const move = (from: Element, to: Element) => {
    fireEvent.pointerOut(from, { pointerType: "mouse", relatedTarget: to });
    fireEvent.pointerOver(to, { pointerType: "mouse", relatedTarget: from });
    wait();
  };
  const open = () => screen.queryAllByRole("dialog").map(dialog => dialog.getAttribute("aria-label"));
  const hoverBoth = () => {
    move(document.body, screen.getByRole("button", { name: "Feature" }));
    move(screen.getByRole("button", { name: "Feature" }), screen.getByRole("button", { name: "prone" }));
    expect(open()).toEqual(["Feature", "Prone"]);
  };

  hoverBoth();
  move(screen.getByRole("button", { name: "prone" }), screen.getByText("Crawling only."));
  expect(open()).toEqual(["Feature", "Prone"]);
  move(screen.getByText("Crawling only."), document.body);
  wait();
  expect(open()).toEqual([]);

  // Pinned, the inner one holds both. Escape gives the focus back to its mention, which keeps the outer one.
  hoverBoth();
  press("prone");
  move(screen.getByRole("button", { name: "prone" }), document.body);
  expect(open()).toEqual(["Feature", "Prone"]);
  screen.getByRole("button", { name: "prone" }).focus();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  wait();
  expect(open()).toEqual(["Feature"]);
  act(() => screen.getByRole("button", { name: "prone" }).blur());
  wait();
  expect(open()).toEqual([]);
});
