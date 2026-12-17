import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { TurnDock } from "./TurnDock.js";

test("a disabled advance still leaves the GM correction path available", async () => {
  const user = userEvent.setup();
  const advance = vi.fn();
  const correct = vi.fn();
  render(
    <TurnDock
      currentRound={1}
      activeEntityName="No active entity"
      onNextTurn={advance}
      canMutate
      disabled
      correction={<button onClick={correct}>Stats &amp; Log</button>}
    />
  );
  expect(screen.queryByText(/^Next:/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Next Turn/ }));
  expect(advance).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Stats & Log" }));
  expect(correct).toHaveBeenCalledOnce();
});
