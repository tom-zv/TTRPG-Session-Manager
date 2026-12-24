import { act, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { useKeptDraftGuard, type KeptDraft } from "./keptDraft.js";

test("a question whose draft goes away does not come back with a later draft", () => {
  let guard: LeaveGuard = () => {};
  const Host = ({ kept }: { kept: KeptDraft | null }) => {
    const { guard: ask, question } = useKeptDraftGuard(kept);
    guard = ask;
    return question;
  };
  const draft = (name: string): KeptDraft => ({ name, discard: vi.fn() });
  const dialog = () => screen.queryByRole("dialog", { name: "Discard unsaved build changes?" });
  const onLeave = vi.fn();
  const { rerender } = render(<Host kept={draft("Neris Voss")} />);
  act(() => void guard(onLeave));
  expect(dialog()).toBeVisible();

  rerender(<Host kept={null} />);
  expect(dialog()).not.toBeInTheDocument();
  rerender(<Host kept={draft("Old Bram")} />);
  expect(dialog()).not.toBeInTheDocument();
  expect(onLeave).not.toHaveBeenCalled();
});
