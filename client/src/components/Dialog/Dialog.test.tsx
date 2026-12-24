import { act, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import Dialog from "./Dialog.js";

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
    for (const button of [1, 2, 3, 4]) {
      expect(fireEvent.mouseDown(screen.getByText("Body text"), { button })).toBe(true);
    }
    // The primary press outside is unchanged: not prevented, and it closes the dialog.
    expect(fireEvent.mouseDown(overlay, { button: 0 })).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a press outside with the Back or Forward side button closes it, since the browser is leaving", () => {
    for (const button of [3, 4]) {
      const onClose = vi.fn();
      const { unmount } = render(<Dialog isOpen onClose={onClose} title="Details">Body</Dialog>);

      outsidePress(performance.now() + 1000, button);

      expect(onClose).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  test("a side button press outside follows the primary press's guards", () => {
    const onClose = vi.fn();
    const openingPress = performance.now() - 1;
    const { rerender } = render(<Dialog isOpen onClose={onClose} title="Details">Body</Dialog>);

    // The press that opened the dialog does not count as outside.
    outsidePress(openingPress, 3);
    expect(onClose).not.toHaveBeenCalled();

    // A standalone dialog has no outside to dismiss on.
    rerender(<Dialog isOpen noOverlay onClose={onClose} title="Details">Body</Dialog>);
    outsidePress(performance.now() + 1000, 4);
    expect(onClose).not.toHaveBeenCalled();
  });

  test("a dialog that keeps open on history buttons ignores Back and Forward outside and keeps focus", async () => {
    const onClose = vi.fn();
    render(
      <Dialog isOpen keepOpenOnHistoryButtons onClose={onClose} title="Details">
        <button type="button">Cancel</button>
      </Dialog>
    );
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const overlay = screen.getByLabelText("Dialog overlay");
    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    });
    act(() => cancel.focus());

    // Prevented, so the browser does not move focus out of the dialog (user-event has no keys for them).
    expect(fireEvent.mouseDown(overlay, { button: 3 })).toBe(false);
    expect(fireEvent.mouseDown(overlay, { button: 4 })).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(cancel).toHaveFocus();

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
