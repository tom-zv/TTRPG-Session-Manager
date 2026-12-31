import { act, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useEffect, useRef, useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { useHistoryButtons } from "src/hooks/useHistoryButtons.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { Popover } from "../Popover/Popover.js";
import Dialog, { closeOpenDialogs } from "./Dialog.js";

beforeEach(installLayoutApis);

const outsidePress = (timeStamp: number, button = 0) => {
  const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button });
  Object.defineProperty(event, "timeStamp", { value: timeStamp });
  act(() => void document.body.dispatchEvent(event));
};

describe("Dialog outside press", () => {
  test("a press outside the dialog closes it", () => {
    const onClose = vi.fn();
    render(<Dialog isOpen onClose={onClose} title="Details">Body</Dialog>);

    outsidePress(performance.now() + 1000);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a press outside with the middle or right button leaves it open", () => {
    const onClose = vi.fn();
    render(<Dialog isOpen onClose={onClose} title="Details">Body</Dialog>);

    for (const button of [1, 2]) outsidePress(performance.now() + 1000, button);
    expect(onClose).not.toHaveBeenCalled();

    outsidePress(performance.now() + 1000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a press outside with the middle or right button keeps focus in the dialog", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Dialog isOpen onClose={onClose} title="Details">
        <button type="button">Cancel</button>
        <p>Body text</p>
      </Dialog>
    );
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const overlay = screen.getByLabelText("Dialog overlay");
    // Let the dialog's own initial focus land first.
    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    });
    act(() => cancel.focus());

    // user-event moves focus on a press the page does not prevent, as a browser does.
    await user.pointer([{ keys: "[MouseMiddle]", target: overlay }]);
    await user.pointer([{ keys: "[MouseRight]", target: overlay }]);
    expect(cancel).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();

    // Inside the dialog a press keeps its default: selection, menus and middle-click still work.
    for (const button of [1, 2]) {
      expect(fireEvent.mouseDown(screen.getByText("Body text"), { button })).toBe(true);
    }
    // The primary press outside is unchanged: not prevented, and it closes the dialog.
    expect(fireEvent.mouseDown(overlay, { button: 0 })).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("the press that opened the dialog does not close it, but the next one does", () => {
    const onClose = vi.fn();
    // The opening press began before the dialog mounted, as a row's mousedown does.
    const openingPress = performance.now() - 1;
    render(<Dialog isOpen onClose={onClose} title="Details">Body</Dialog>);

    outsidePress(openingPress);
    expect(onClose).not.toHaveBeenCalled();

    outsidePress(performance.now() + 1000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a press inside the dialog never closes it", () => {
    const onClose = vi.fn();
    render(<Dialog isOpen onClose={onClose} title="Details">Body</Dialog>);

    fireEvent.mouseDown(screen.getByText("Body"));

    expect(onClose).not.toHaveBeenCalled();
  });
});

/** A mouse side button pressed and let go. Answers whether the browser may act on it. */
const pressSideButton = (button: 3 | 4, target: Element = document.body) => {
  // A browser sends no mouse events after a prevented pointerdown, and then moves through its history.
  expect(fireEvent.pointerDown(target, { button })).toBe(true);
  fireEvent.mouseDown(target, { button });
  return fireEvent.mouseUp(target, { button });
};

describe("mouse Back and Forward", () => {
  test("Back closes only the topmost overlay, wherever it is pressed, and Forward leaves it open", () => {
    const calls: string[] = [];
    const Layers = () => {
      const [open, setOpen] = useState(["dialog", "popover", "inner dialog"]);
      const anchorRef = useRef<HTMLButtonElement>(null);
      const close = (name: string) => {
        calls.push(name);
        setOpen(current => current.filter(other => other !== name));
      };
      // Each opens from the one before it, so each is mounted after it.
      const [shown, setShown] = useState(1);
      useEffect(() => setShown(count => Math.min(3, count + 1)), [shown]);
      const isOpen = (name: string, index: number) => shown > index && open.includes(name);
      return (
        <>
          <button ref={anchorRef} type="button">Anchor</button>
          <Dialog isOpen={isOpen("dialog", 0)} onClose={() => close("dialog")} title="Outer">Outer body</Dialog>
          {isOpen("popover", 1) && (
            <Popover id="menu" label="Menu" anchorRef={anchorRef} onClose={() => close("popover")}>Menu body</Popover>
          )}
          <Dialog isOpen={isOpen("inner dialog", 2)} onClose={() => close("inner dialog")} title="Inner">Inner body</Dialog>
        </>
      );
    };
    render(<Layers />);
    const inner = screen.getByText("Inner body");

    expect(pressSideButton(4, inner)).toBe(false);
    expect(calls).toEqual([]);

    expect(pressSideButton(3, inner)).toBe(false);
    expect(calls).toEqual(["inner dialog"]);
    expect(pressSideButton(3)).toBe(false);
    expect(calls).toEqual(["inner dialog", "popover"]);
    expect(pressSideButton(3)).toBe(false);
    expect(calls).toEqual(["inner dialog", "popover", "dialog"]);
  });

  test("a question about leaving stays open", () => {
    const onClose = vi.fn();
    render(
      <Dialog isOpen historyButtons="hold" onClose={onClose} title="Leave?">
        <button type="button">Cancel</button>
      </Dialog>
    );
    const overlay = screen.getByLabelText("Dialog overlay");
    // Prevented, so the browser does not move focus out of the dialog.
    expect(fireEvent.mouseDown(overlay, { button: 3 })).toBe(false);
    expect(pressSideButton(3, overlay)).toBe(false);
    expect(pressSideButton(4, overlay)).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  test("a hover preview closes and lets the page move", () => {
    const onClose = vi.fn();
    const move = vi.fn(() => true);
    const Page = () => {
      const anchorRef = useRef<HTMLButtonElement>(null);
      useHistoryButtons("view", move);
      return (
        <>
          <button ref={anchorRef} type="button">Mention</button>
          <Popover id="preview" label="Preview" anchorRef={anchorRef} isPassing onClose={onClose}>Text</Popover>
        </>
      );
    };
    render(<Page />);

    pressSideButton(3, screen.getByText("Mention"));

    expect(onClose).toHaveBeenCalled();
    expect(move).toHaveBeenCalledWith("back", expect.anything());
  });
});

describe("closing every dialog to leave the page", () => {
  function Nested({ onInnerClose }: { onInnerClose: (close: () => void) => void }) {
    const [outer, setOuter] = useState(true);
    const [inner, setInner] = useState(true);
    return (
      <Dialog isOpen={outer} onClose={() => setOuter(false)} title="Sheet">
        <Dialog isOpen={inner} onClose={() => onInnerClose(() => setInner(false))} title="Edit">Body</Dialog>
      </Dialog>
    );
  }

  test("nested dialogs all close", () => {
    render(<Nested onInnerClose={close => close()} />);
    let closed: boolean | undefined;
    act(() => { closed = closeOpenDialogs(); });
    expect(closed).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("a dialog that refuses to close keeps itself and those under it open", () => {
    render(<Nested onInnerClose={() => {}} />);
    let closed: boolean | undefined;
    act(() => { closed = closeOpenDialogs(); });
    expect(closed).toBe(false);
    expect(screen.getByRole("dialog", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Sheet", hidden: true })).toBeInTheDocument();
  });
});

describe("nested Dialog stack", () => {
  const NestedHarness = ({
    onOuterClose,
    onInnerClose,
    innerFocusable = true,
  }: {
    onOuterClose: () => void;
    onInnerClose: () => void;
    innerFocusable?: boolean;
  }) => {
    const [outerOpen, setOuterOpen] = useState(true);
    const [innerOpen, setInnerOpen] = useState(false);

    return (
      <Dialog
        isOpen={outerOpen}
        onClose={() => {
          onOuterClose();
          setOuterOpen(false);
        }}
        title="Outer"
      >
        <button type="button" onClick={() => setInnerOpen(true)}>
          Open inner
        </button>
        {innerOpen && (
          <Dialog
            isOpen
            onClose={() => {
              onInnerClose();
              setInnerOpen(false);
            }}
            title="Inner"
          >
            {innerFocusable ? (
              <button type="button">Inner action</button>
            ) : (
              <span>Inner text</span>
            )}
          </Dialog>
        )}
      </Dialog>
    );
  };

  test("a mousedown inside the inner dialog closes neither dialog", () => {
    const onOuterClose = vi.fn();
    const onInnerClose = vi.fn();
    render(<NestedHarness onOuterClose={onOuterClose} onInnerClose={onInnerClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Open inner" }));
    const innerAction = screen.getByRole("button", { name: "Inner action" });
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    Object.defineProperty(press, "timeStamp", { value: performance.now() + 1000 });
    act(() => void innerAction.dispatchEvent(press));

    expect(onInnerClose).not.toHaveBeenCalled();
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Inner" })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Outer", hidden: true })).toBeInTheDocument();
  });

  test("Escape closes only the inner dialog and leaves the outer dialog interactive", () => {
    const onOuterClose = vi.fn();
    const onInnerClose = vi.fn();
    render(<NestedHarness onOuterClose={onOuterClose} onInnerClose={onInnerClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Open inner" }));
    fireEvent.keyDown(document, { key: "Escape" });

    expect(onInnerClose).toHaveBeenCalledTimes(1);
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Inner" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOuterClose).toHaveBeenCalledTimes(1);
  });

  test("an outside press while both dialogs are open closes only the inner dialog", () => {
    const onOuterClose = vi.fn();
    const onInnerClose = vi.fn();
    render(<NestedHarness onOuterClose={onOuterClose} onInnerClose={onInnerClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Open inner" }));
    outsidePress(performance.now() + 1000);

    expect(onInnerClose).toHaveBeenCalledTimes(1);
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Inner" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();
  });

  test("Tab trapping applies only to the topmost dialog", () => {
    render(<NestedHarness onOuterClose={vi.fn()} onInnerClose={vi.fn()} innerFocusable={false} />);

    fireEvent.click(screen.getByRole("button", { name: "Open inner" }));
    const innerDialog = screen.getByRole("dialog", { name: "Inner" });
    const closeButton = innerDialog.querySelector<HTMLButtonElement>(".close-button");
    expect(closeButton).not.toBeNull();
    // Hide close button from offsetParent-based focusable lookup to simulate an inner dialog with no focusables in jsdom,
    // and ensure Tab focuses the inner dialog rather than letting the outer dialog steal focus.
    innerDialog.focus();
    fireEvent.keyDown(document, { key: "Tab" });

    expect(document.activeElement).toBe(innerDialog);
  });

  test("Tab stops at a folded section that starts the dialog", () => {
    const parent = vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
    render(
      <Dialog isOpen hideHeader onClose={vi.fn()} title="Folded">
        <details><summary>Six sheets</summary>Mira</details>
        <button type="button">Confirm</button>
      </Dialog>
    );
    const section = screen.getByText("Six sheets"), confirm = screen.getByRole("button", { name: "Confirm" });

    confirm.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(section);
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(confirm);
    parent.mockRestore();
  });

  test("closing a child dialog mounted in the same render as its parent keeps focus inside the parent dialog", async () => {
    const SameRenderNested = () => {
      const [innerOpen, setInnerOpen] = useState(true);
      return (
        <Dialog isOpen onClose={vi.fn()} title="Outer">
          <button type="button">Outer button</button>
          {innerOpen && (
            <Dialog isOpen onClose={() => setInnerOpen(false)} title="Inner">
              <button type="button">Inner button</button>
            </Dialog>
          )}
        </Dialog>
      );
    };

    const outsideTrigger = document.createElement("button");
    document.body.appendChild(outsideTrigger);
    outsideTrigger.focus();

    try {
      render(<SameRenderNested />);
      await act(async () => {
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
      });
      const innerDialog = screen.getByRole("dialog", { name: "Inner" });
      expect(innerDialog.contains(document.activeElement)).toBe(true);

      fireEvent.keyDown(document, { key: "Escape" });

      const outerDialog = screen.getByRole("dialog", { name: "Outer" });
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      });

      expect(outerDialog.contains(document.activeElement)).toBe(true);
    } finally {
      outsideTrigger.remove();
    }
  });
});
