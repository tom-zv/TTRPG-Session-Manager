import { act, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { PcCommandOutcome } from "../adapter.js";
import { poolCounter } from "../play/ResourceCounter.js";
import { NERIS_IDS, nerisVoss } from "../testSupport/fixtures.js";
import { applyLocally, deferred, renderSheet } from "../testSupport/renderSheet.js";
import { GmReaderContext } from "./gmReader.js";
import { PipCounter } from "./PipCounter.js";

const label = "Pact Magic";
const poolId = `pact:${NERIS_IDS.warlock}` as const;
const binding = poolCounter(poolId);
const remaining = () => screen.getByRole("status", { name: `${label} remaining` });
const pip = (action: "Spend" | "Restore", index: number) =>
  screen.getByRole("button", { name: `${action} one ${label} use (pip ${index})` });

test("a filled pip spends one use, an empty pip restores one, and focus stays on the pressed pip at the bounds", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PipCounter label={label} {...binding} />, { sheet: nerisVoss });

  expect(remaining()).toHaveTextContent("1 / 2");
  expect(within(screen.getByRole("group", { name: label })).getAllByRole("button")).toHaveLength(2);
  await user.click(pip("Spend", 1));
  expect(remaining()).toHaveTextContent("0 / 2");
  expect(pip("Restore", 1)).toHaveFocus();

  await user.keyboard("{Enter}");
  expect(remaining()).toHaveTextContent("1 / 2");
  await user.click(pip("Restore", 2));
  expect(remaining()).toHaveTextContent("2 / 2");
  expect(pip("Spend", 2)).toHaveFocus();
  expect(recorder.runs).toEqual([
    { kind: "spendPool", poolId, amount: 1, expected: { build: 3, play: 12 } },
    { kind: "restorePool", poolId, amount: 1, expected: { build: 3, play: 13 } },
    { kind: "restorePool", poolId, amount: 1, expected: { build: 3, play: 14 } },
  ]);
});

test.each([[0, true], [9, false]])("capacity %i uses the stepper and enforces its bounds", (capacity, restoreDisabled) => {
  renderSheet(<PipCounter {...binding} label={label} read={() => ({ current: 0, capacity })} />, { sheet: nerisVoss });

  expect(remaining()).toHaveTextContent(`0 / ${capacity}`);
  const group = within(screen.getByRole("group", { name: label }));
  expect(group.getAllByRole("button")).toHaveLength(2);
  expect(group.getByRole("button", { name: `Spend one ${label} use` })).toBeDisabled();
  expect(group.getByRole("button", { name: `Restore one ${label} use` })).toHaveProperty("disabled", restoreDisabled);
});

test("a pending spend shows at once and locks nothing, and a conflict puts the canonical count back with a dismissible note", async () => {
  const user = userEvent.setup();
  const pending = deferred<PcCommandOutcome>();
  const { recorder } = renderSheet(
    <>
      <PipCounter label={label} {...binding} />
      <PipCounter label="Other control" {...binding} />
    </>,
    { sheet: nerisVoss, run: () => pending.promise },
  );
  const other = screen.getByRole("button", { name: "Spend one Other control use (pip 1)" });
  await user.click(pip("Spend", 1));
  expect(remaining()).toHaveTextContent("0 / 2");
  expect(pip("Restore", 1)).toBeEnabled();
  expect(pip("Restore", 2)).toBeEnabled();
  expect(other).toBeEnabled();

  await act(async () => pending.resolve({ kind: "conflict", sheet: nerisVoss, reason: "Changed on another sheet." }));
  expect(remaining()).toHaveTextContent("1 / 2");
  expect(screen.getByText(/Changed on another sheet.*Pact Magic: 1 of 2 left/)).toBeVisible();
  expect(pip("Spend", 1)).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(/Changed on another sheet/)).not.toBeInTheDocument();
  expect(recorder.runs).toEqual([{ kind: "spendPool", poolId, amount: 1, expected: { build: 3, play: 12 } }]);
});

test("a spend on another counter waits its turn and is sent with the revisions the first one left", async () => {
  const user = userEvent.setup();
  const first = deferred<void>();
  const { recorder } = renderSheet(
    <>
      <PipCounter label={label} {...binding} />
      <PipCounter label="Other control" {...binding} />
    </>,
    { sheet: nerisVoss, run: async (command, current) => {
      if (command.kind === "restorePool") await first.promise;
      return applyLocally(current, command);
    } },
  );
  await user.click(pip("Restore", 2));
  await user.click(screen.getByRole("button", { name: "Spend one Other control use (pip 1)" }));
  expect(recorder.runs).toHaveLength(1);

  await act(async () => first.resolve());
  expect(recorder.runs).toEqual([
    { kind: "restorePool", poolId, amount: 1, expected: { build: 3, play: 12 } },
    { kind: "spendPool", poolId, amount: 1, expected: { build: 3, play: 13 } },
  ]);
  expect(remaining()).toHaveTextContent("1 / 2");
});

test("a queued spend is not sent when the write before it could not be confirmed", async () => {
  const user = userEvent.setup();
  const first = deferred<PcCommandOutcome>();
  const { recorder } = renderSheet(
    <>
      <PipCounter label={label} {...binding} />
      <PipCounter label="Other control" {...binding} />
    </>,
    { sheet: nerisVoss, run: () => first.promise },
  );
  await user.click(pip("Restore", 2));
  await user.click(screen.getByRole("button", { name: "Spend one Other control use (pip 1)" }));
  expect(remaining()).toHaveTextContent("1 / 2");
  await act(async () => first.resolve({ kind: "failed", message: "Network error.", retryable: true }));
  expect(await screen.findByText("Network error.")).toBeVisible();
  // Both predictions are gone: the count is the stored one, and the queued spend was never sent.
  expect(remaining()).toHaveTextContent("1 / 2");
  expect(screen.getByRole("button", { name: "Spend one Other control use (pip 1)" })).toBeDisabled();
  expect(recorder.runs).toHaveLength(1);
});

test("presses on one counter are each shown at once and sent in order, each from the sheet the last one left", async () => {
  const user = userEvent.setup();
  const first = deferred<void>();
  const { recorder } = renderSheet(<PipCounter label={label} {...binding} />, {
    sheet: nerisVoss,
    run: async (command, current) => {
      if (command.kind === "restorePool") await first.promise;
      return applyLocally(current, command);
    },
  });
  await user.click(pip("Restore", 2));
  expect(remaining()).toHaveTextContent("2 / 2");
  await user.click(pip("Spend", 2));
  await user.click(pip("Spend", 1));
  expect(remaining()).toHaveTextContent("0 / 2");
  expect(recorder.runs).toHaveLength(1);

  await act(async () => first.resolve());
  expect(remaining()).toHaveTextContent("0 / 2");
  expect(recorder.runs.map(run => run.expected)).toEqual([
    { build: 3, play: 12 }, { build: 3, play: 13 }, { build: 3, play: 14 },
  ]);
});

test("uses without a limit read Unlimited, with nothing to press or type, also for the GM reader", () => {
  const read = () => ({ current: 6, capacity: 6, unlimited: true as const });
  renderSheet(
    <>
      <PipCounter {...binding} label={label} read={read} />
      <GmReaderContext value={true}><PipCounter {...binding} label="Rages" detail="Long rest" read={read} /></GmReaderContext>
    </>,
    { sheet: nerisVoss },
  );
  expect(remaining()).toHaveTextContent(/^Unlimited$/);
  expect(screen.getByRole("status", { name: "Rages remaining" })).toHaveTextContent(/^Unlimited$/);
  expect(screen.queryAllByRole("button")).toEqual([]);
});
