import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KeyboardShortcutsProvider,
  useKeyboardShortcuts,
} from "./KeyboardShortcutsContext.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ChordHud } from "src/components/KeyboardShortcuts/ChordHud.js";
import { ShortcutsHelpDialog } from "src/components/KeyboardShortcuts/ShortcutsHelpDialog.js";

function TestHarness({
  active = true,
  onNavigate,
  onPrimary,
  onFallback,
  onSearch,
  onPlaySpace,
  primaryDeclines = false,
}: {
  active?: boolean;
  onNavigate?: (dest: string) => void;
  onPrimary?: () => void;
  onFallback?: () => void;
  onSearch?: () => void;
  onPlaySpace?: () => void;
  primaryDeclines?: boolean;
}) {
  const [modalOpen, setModalOpen] = useState(false);

  useKeyboardShortcuts({
    id: "test-nav",
    title: "Navigation",
    priority: 0,
    enabled: true,
    shortcuts: [
      {
        id: "go-sound",
        bindings: [{ chord: ["g", "s"] }],
        label: "Go to Sound Manager",
        chordLabel: "Sound",
        section: "navigation",
        action: () => { onNavigate?.("sound"); },
      },
      {
        id: "go-notes",
        bindings: [{ chord: ["g", "n"] }],
        label: "Go to Notes",
        chordLabel: "Notes",
        section: "navigation",
        action: () => { onNavigate?.("notes"); },
      },
    ],
  });

  useKeyboardShortcuts({
    id: "test-view-high",
    title: "Test View",
    priority: 20,
    enabled: active,
    shortcuts: [
      {
        id: "high-action",
        bindings: [{ key: "x" }],
        label: "High priority action",
        section: "view",
        action: () => {
          if (primaryDeclines) return false;
          onPrimary?.();
        },
      },
      {
        id: "search-action",
        bindings: [{ key: "/" }, { key: "k", ctrlOrMeta: true, allowInInput: true }],
        label: "Focus search",
        section: "view",
        action: () => { onSearch?.(); },
      },
      {
        id: "space-action",
        bindings: [{ key: " " }],
        label: "Play or pause",
        section: "view",
        action: () => { onPlaySpace?.(); },
      },
    ],
  });

  useKeyboardShortcuts({
    id: "test-view-low",
    title: "Test View",
    priority: 10,
    enabled: active,
    shortcuts: [
      {
        id: "low-action",
        bindings: [{ key: "x" }],
        label: "Fallback action",
        section: "view",
        action: () => { onFallback?.(); },
      },
    ],
  });

  return (
    <div>
      <input aria-label="Text input" />
      <button type="button" onClick={() => setModalOpen(true)}>Open modal</button>
      <Dialog isOpen={modalOpen} onClose={() => setModalOpen(false)} title="Blocking dialog">
        <button type="button" onClick={() => setModalOpen(false)}>Close modal</button>
      </Dialog>
      <ChordHud />
      <ShortcutsHelpDialog />
    </div>
  );
}

describe("KeyboardShortcutsProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("dispatches active shortcuts and ignores disabled groups", () => {
    const onPrimary = vi.fn();
    const { rerender } = render(
      <KeyboardShortcutsProvider>
        <TestHarness active={false} onPrimary={onPrimary} />
      </KeyboardShortcutsProvider>,
    );

    fireEvent.keyDown(document.body, { key: "x" });
    expect(onPrimary).not.toHaveBeenCalled();

    rerender(
      <KeyboardShortcutsProvider>
        <TestHarness active onPrimary={onPrimary} />
      </KeyboardShortcutsProvider>,
    );

    fireEvent.keyDown(document.body, { key: "x" });
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it("falls through to lower-priority handlers when a higher-priority action declines", () => {
    const onPrimary = vi.fn();
    const onFallback = vi.fn();
    render(
      <KeyboardShortcutsProvider>
        <TestHarness primaryDeclines onPrimary={onPrimary} onFallback={onFallback} />
      </KeyboardShortcutsProvider>,
    );

    fireEvent.keyDown(document.body, { key: "x" });
    expect(onPrimary).not.toHaveBeenCalled();
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it("ignores single-key shortcuts while typing in inputs but honors allowInInput modifier bindings", () => {
    const onSearch = vi.fn();
    const onPrimary = vi.fn();
    render(
      <KeyboardShortcutsProvider>
        <TestHarness onSearch={onSearch} onPrimary={onPrimary} />
      </KeyboardShortcutsProvider>,
    );

    const input = screen.getByLabelText("Text input");
    input.focus();

    fireEvent.keyDown(input, { key: "/" });
    fireEvent.keyDown(input, { key: "x" });
    expect(onSearch).not.toHaveBeenCalled();
    expect(onPrimary).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "k", ctrlKey: true });
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it("does not hijack Space when focus is on a button, but runs it on non-interactive targets", () => {
    const onPlaySpace = vi.fn();
    render(
      <KeyboardShortcutsProvider>
        <TestHarness onPlaySpace={onPlaySpace} />
      </KeyboardShortcutsProvider>,
    );

    const button = screen.getByRole("button", { name: "Open modal" });
    button.focus();
    fireEvent.keyDown(button, { key: " " });
    expect(onPlaySpace).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: " " });
    expect(onPlaySpace).toHaveBeenCalledTimes(1);
  });

  it("handles g-chords, displays the chord HUD after a pause, and swallows unrecognized second keys", () => {
    const onNavigate = vi.fn();
    const onPrimary = vi.fn();
    render(
      <KeyboardShortcutsProvider>
        <TestHarness onNavigate={onNavigate} onPrimary={onPrimary} />
      </KeyboardShortcutsProvider>,
    );

    // Fast chord does not need to wait for the HUD.
    fireEvent.keyDown(document.body, { key: "g" });
    expect(screen.queryByText("Go to")).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "s" });
    expect(onNavigate).toHaveBeenCalledWith("sound");

    // Pausing after `g` shows the chord HUD; pressing an unrecognized letter cancels without firing `x`.
    fireEvent.keyDown(document.body, { key: "g" });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByText("Go to")).toBeInTheDocument();
    expect(screen.getByText("Sound")).toBeInTheDocument();
    expect(screen.getByText("Notes")).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "x" });
    expect(onPrimary).not.toHaveBeenCalled();
    expect(screen.queryByText("Go to")).not.toBeInTheDocument();

    // Pressing Escape cancels a pending chord cleanly.
    fireEvent.keyDown(document.body, { key: "g" });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByText("Go to")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText("Go to")).not.toBeInTheDocument();
  });

  it("blocks shortcuts when a modal dialog is open and toggles the contextual help dialog with ?", () => {
    const onPrimary = vi.fn();
    render(
      <KeyboardShortcutsProvider>
        <TestHarness onPrimary={onPrimary} />
      </KeyboardShortcutsProvider>,
    );

    // Open blocking modal: shortcuts behind it must not fire.
    fireEvent.click(screen.getByRole("button", { name: "Open modal" }));
    fireEvent.keyDown(document.body, { key: "x" });
    expect(onPrimary).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close modal" }));

    // `?` opens the contextual shortcuts dialog and merges view groups with the same title.
    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    expect(screen.getByRole("heading", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "Test View" })).toHaveLength(1);
    expect(screen.getByText("High priority action")).toBeInTheDocument();
    expect(screen.getByText("Fallback action")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Navigation" })).toBeInTheDocument();

    // Pressing `?` again closes the dialog.
    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    expect(screen.queryByRole("heading", { name: "Keyboard shortcuts" })).not.toBeInTheDocument();
  });
});
