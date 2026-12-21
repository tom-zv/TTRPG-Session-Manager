import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { PcFeatureId, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { PcCommandOutcome } from "../adapter.js";
import { usePcSheetAdapter } from "../adapter.js";
import { useCommand } from "../useCommand.js";
import { GEAR_IDS, NERIS_IDS, gearHeavyNeris, nerisVoss, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { applyLocally, deferred, renderSheet } from "../testSupport/renderSheet.js";
import { GmReaderContext } from "../ui/gmReader.js";
import { PipCounter } from "../ui/PipCounter.js";
import { PlayTab } from "./PlayTab.js";
import { chargeCounter, poolCounter } from "./ResourceCounter.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const poolId = `pact:${NERIS_IDS.warlock}` as const;
const large = (current: number) => ({ ...poolCounter(poolId), read: () => ({ current, capacity: 12 }) });

test("a large pool takes a typed amount with a balance preview and refuses what cannot be spent", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(
    <GmReaderContext.Provider value><PipCounter label="Ki" {...large(9)} /></GmReaderContext.Provider>,
    { sheet: nerisVoss },
  );
  await user.click(screen.getByRole("button", { name: /Ki remaining: 9 of 12/ }));
  const amount = screen.getByRole("textbox", { name: "Ki amount" });
  await user.type(amount, "20");
  expect(screen.getByRole("button", { name: "Spend" })).toBeDisabled();
  expect(screen.getByText(/Only 9 to spend or 3 to restore/)).toBeInTheDocument();
  await user.clear(amount);
  await user.type(amount, "0");
  expect(screen.getByText(/whole number of 1 or more/)).toBeInTheDocument();
  await user.clear(amount);
  await user.type(amount, "4");
  expect(screen.getByText(/Spend: 5/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Restore" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Spend" }));
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "spendPool", poolId, amount: 4 })]);
});

test.each(["Escape", "Spend"])("closing the amount with %s returns focus to the value that opened it", async how => {
  const user = userEvent.setup();
  renderSheet(
    <GmReaderContext.Provider value><PipCounter label="Ki" {...large(9)} /></GmReaderContext.Provider>,
    { sheet: nerisVoss },
  );
  await user.click(screen.getByRole("button", { name: /Ki remaining/ }));
  await user.type(screen.getByRole("textbox", { name: "Ki amount" }), "4");
  if (how === "Escape") await user.keyboard("{Escape}");
  else await user.click(screen.getByRole("button", { name: "Spend" }));
  expect(screen.queryByRole("textbox", { name: "Ki amount" })).toBeNull();
  expect(screen.getByRole("button", { name: /Ki remaining/ })).toHaveFocus();
});

test("outside the GM reader a counter has no typed entry", () => {
  renderSheet(<PipCounter label="Ki" {...large(9)} />, { sheet: nerisVoss });
  expect(screen.queryByRole("button", { name: /Enter an amount/ })).toBeNull();
});

test("the GM reader keeps the six saves in one row and expands to scores and passive Perception", async () => {
  const user = userEvent.setup();
  renderSheet(
    <GmReaderContext.Provider value><PlayTab layout="compact" variant="quick" /></GmReaderContext.Provider>,
    { sheet: nerisVoss },
  );
  const saves = screen.getByRole("list", { name: "Saving throws" });
  expect(within(saves).getAllByRole("listitem")).toHaveLength(6);
  const toggle = screen.getByRole("button", { name: "Scores & skills" });
  expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBeNull();
  await user.click(toggle);
  const details = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(within(details).getByText(/Passive Perception/)).toBeInTheDocument();
  expect(within(details).getAllByText("Score", { exact: false })).toHaveLength(6);
  expect(screen.getByRole("button", { name: "Jump to Limited uses" })).toBeInTheDocument();
});

// ---- Fix round 1 ----

const twinned = reprojectSheet(nerisVoss, {
  build: {
    ...nerisVoss.build,
    features: [
      ...nerisVoss.build.features,
      { ...nerisVoss.build.features.find(feature => feature.id === NERIS_IDS.magicalCunning)!, id: "twin-rite" as PcFeatureId, name: "Twin Rite" },
    ],
  },
});
const cunningPips = () => screen.queryAllByRole("button", { name: /one Magical Cunning use \(pip 1\)/ });

test("R5 · two actions sharing one pool draw one counter, and Limited uses does not repeat it", () => {
  renderSheet(
    <GmReaderContext.Provider value><PlayTab layout="compact" variant="quick" /></GmReaderContext.Provider>,
    { sheet: twinned },
  );
  expect(cunningPips()).toHaveLength(1);
  expect(within(screen.getByRole("region", { name: "Actions" })).getByRole("button", { name: /one Magical Cunning use \(pip 1\)/ })).toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Limited uses" })).queryAllByRole("button", { name: /Magical Cunning/ })).toHaveLength(0);
});

test("R5 · hiding the action leaves the pool under Limited uses, and showing it again moves the counter, never doubling it", async () => {
  const user = userEvent.setup();
  const hidden = reprojectSheet(nerisVoss, {
    context: readOnlyContext(),
    build: { ...nerisVoss.build, playChoices: { actions: { [NERIS_IDS.magicalCunning]: false }, limitedUses: { [NERIS_IDS.magicalCunningPool]: true } } },
  });
  renderSheet(<GmReaderContext.Provider value><PlayTab layout="compact" variant="quick" /></GmReaderContext.Provider>, { sheet: hidden });
  expect(cunningPips()).toHaveLength(1);
  expect(within(screen.getByRole("region", { name: "Limited uses" })).getAllByRole("button", { name: /Magical Cunning/ }).length).toBeGreaterThan(0);
  await user.click(screen.getByRole("button", { name: /^Show \d+ more actions/ }));
  expect(cunningPips()).toHaveLength(1);
  expect(within(screen.getByRole("region", { name: "Actions" })).getAllByRole("button", { name: /Magical Cunning/ }).length).toBeGreaterThan(0);
  expect(within(screen.getByRole("region", { name: "Limited uses" })).queryAllByRole("button", { name: /Magical Cunning/ })).toHaveLength(0);
});

test("R5 · two attacks linked to one feature draw one counter, wherever its rows are hidden or shown", async () => {
  const user = userEvent.setup();
  const attack = nerisVoss.build.attacks[0];
  const linked = (hidden: string[]) => reprojectSheet(nerisVoss, {
    context: readOnlyContext(),
    build: {
      ...nerisVoss.build,
      attacks: ["first", "second"].map(id => ({ ...attack, id: id as typeof attack.id, name: `Rite ${id}`, timing: "other" as const, roll: { kind: "manual" as const, text: "" }, featureId: NERIS_IDS.magicalCunning })),
      playChoices: { actions: Object.fromEntries([...hidden, NERIS_IDS.magicalCunning].map(key => [key, false])), limitedUses: { [NERIS_IDS.magicalCunningPool]: true } },
    },
  });
  for (const hidden of [[], ["first"], ["first", "second"]]) {
    const { unmount } = renderSheet(
      <GmReaderContext.Provider value><PlayTab layout="compact" variant="quick" /></GmReaderContext.Provider>, { sheet: linked(hidden) },
    );
    expect(screen.queryAllByText("Rite first")).toHaveLength(hidden.includes("first") ? 0 : 1);
    expect(cunningPips()).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: /^Show \d+ more actions/ }));
    expect(screen.getByText("Rite second")).toBeInTheDocument();
    expect(cunningPips()).toHaveLength(1);
    unmount();
  }
});

test("R7 · the jump sits on the Actions heading and Features with All sits under Limited uses", async () => {
  const user = userEvent.setup();
  const changes: unknown[] = [];
  renderSheet(
    <GmReaderContext.Provider value><PlayTab layout="compact" variant="quick" onTabChange={(tab, destination) => changes.push([tab, destination])} /></GmReaderContext.Provider>,
    { sheet: nerisVoss },
  );
  const actions = within(screen.getByRole("region", { name: "Actions" }));
  expect(actions.getByRole("button", { name: "Jump to Limited uses" })).toBeInTheDocument();
  const features = within(screen.getByRole("region", { name: "Features" }));
  await user.click(features.getByRole("button", { name: /^All/ }));
  expect(changes).toEqual([["features", undefined]]);
  await user.click(features.getByRole("button", { name: "Arcane Recovery" }));
  await user.click(screen.getByRole("button", { name: "Open in Features" }));
  expect(changes.at(-1)).toEqual(["features", { featureId: NERIS_IDS.arcaneRecovery }]);
});

const wandCounter = chargeCounter(GEAR_IDS.wand);
function SetWand({ to }: { to: number }) {
  const command = useCommand();
  const { sheet } = usePcSheetAdapter();
  return (
    <button type="button" onClick={() => void command.submit({
      kind: "setCharges", rowId: GEAR_IDS.wand, current: to, expected: { inventory: sheet.inventory.revision },
    }, { rebuild: sheet => ({ kind: "setCharges", rowId: GEAR_IDS.wand, current: to, expected: { inventory: sheet.inventory.revision } }) })}>
      Set wand to {to}
    </button>
  );
}

test("R6 · a typed restore queued behind a write that leaves less room sends nothing and asks for a new amount", async () => {
  const user = userEvent.setup();
  const first = deferred<void>();
  const { recorder } = renderSheet(
    <GmReaderContext.Provider value>
      <SetWand to={6} />
      <PipCounter label="Wand" maxPips={4} {...wandCounter} />
    </GmReaderContext.Provider>,
    { sheet: gearHeavyNeris, run: async (command: PcSheetCommand, current): Promise<PcCommandOutcome> => {
      if (command.kind === "setCharges" && command.current === 6) await first.promise;
      return applyLocally(current, command);
    } },
  );
  await user.click(screen.getByRole("button", { name: "Set wand to 6" }));
  await user.click(screen.getByRole("button", { name: /Wand remaining: 5 of 7/ }));
  await user.type(screen.getByRole("textbox", { name: "Wand amount" }), "2");
  await user.click(screen.getByRole("button", { name: "Restore" }));
  first.resolve();
  expect(await screen.findByText(/no longer fits\. Nothing was sent\. Enter a new amount/)).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Wand amount" })).toBeInTheDocument();
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "setCharges", current: 6 })]);
});

test("R6 · typed Spend and Restore follow the capability checks, so a paused reader offers neither", async () => {
  const user = userEvent.setup();
  renderSheet(
    <GmReaderContext.Provider value><PipCounter label="Ki" {...large(9)} /></GmReaderContext.Provider>,
    { sheet: reprojectSheet(nerisVoss, { context: readOnlyContext() }) },
  );
  await user.click(screen.getByRole("button", { name: /Ki remaining: 9 of 12/ }));
  await user.type(screen.getByRole("textbox", { name: "Ki amount" }), "2");
  expect(screen.getByRole("button", { name: "Spend" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Restore" })).toBeDisabled();
});

test("R9 · a replaced amount field keeps the rest of its number off the board, and the next shortcut works at once", async () => {
  const user = userEvent.setup();
  const seen: string[] = [];
  const log = (event: KeyboardEvent) => seen.push(event.key);
  const { unmount } = renderSheet(
    <GmReaderContext.Provider value><PipCounter label="Ki" {...large(9)} /></GmReaderContext.Provider>,
    { sheet: nerisVoss },
  );
  await user.click(screen.getByRole("button", { name: /Ki remaining: 9 of 12/ }));
  expect(screen.getByRole("textbox", { name: "Ki amount" })).toHaveFocus();
  document.addEventListener("keydown", log);
  unmount();
  await user.keyboard("50{Enter}t5");
  document.removeEventListener("keydown", log);
  expect(seen).toEqual(["t", "5"]);
});
