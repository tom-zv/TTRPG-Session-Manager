import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { ReactNode } from "react";
import type { ItemRef } from "shared/domain/dnd5e/item.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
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
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { FeaturesTab } from "../features/FeaturesTab.js";
import { GearTab } from "../gear/GearTab.js";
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

test.each([true, false])("a counter of more than eight takes a typed amount and a smaller one does not (GM reader %s)", async gm => {
  const user = userEvent.setup();
  const small = { ...poolCounter(poolId), read: () => ({ current: 8, capacity: 8 }) };
  const { recorder } = renderSheet(
    <GmReaderContext.Provider value={gm}>
      <PipCounter label="Ki" {...large(9)} />
      <PipCounter label="Luck" {...small} />
    </GmReaderContext.Provider>, { sheet: nerisVoss },
  );
  await user.click(screen.getByRole("button", { name: /Enter an amount/ }));
  await user.type(screen.getByRole("textbox", { name: "Ki amount" }), "4");
  await user.click(screen.getByRole("button", { name: "Spend" }));
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "spendPool", poolId, amount: 4 })]);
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

test.each([true, false])("Limited uses lists a pool that two features share, beside their counters in Actions (GM reader %s)", gm => {
  renderSheet(
    <GmReaderContext.Provider value={gm}><PlayTab layout="compact" variant="quick" /></GmReaderContext.Provider>,
    { sheet: twinned },
  );
  expect(within(screen.getByRole("region", { name: "Actions" })).getAllByRole("button", { name: /one Magical Cunning use \(pip 1\)/ })).toHaveLength(gm ? 1 : 2);
  expect(within(screen.getByRole("region", { name: "Limited uses" })).getAllByRole("button", { name: /one Magical Cunning use \(pip 1\)/ })).toHaveLength(1);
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
const bigWand = reprojectSheet(gearHeavyNeris, { inventory: gearHeavyNeris.inventory.items.map(row =>
  row.rowId === GEAR_IDS.wand ? { ...row, copy: { ...row.copy, charges: { current: 7, max: 9 } } } : row) });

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
      <SetWand to={8} />
      <PipCounter label="Wand" {...wandCounter} />
    </GmReaderContext.Provider>,
    { sheet: bigWand, run: async (command: PcSheetCommand, current): Promise<PcCommandOutcome> => {
      if (command.kind === "setCharges" && command.current === 8) await first.promise;
      return applyLocally(current, command);
    } },
  );
  await user.click(screen.getByRole("button", { name: "Set wand to 8" }));
  await user.click(screen.getByRole("button", { name: /Wand remaining: 7 of 9/ }));
  await user.type(screen.getByRole("textbox", { name: "Wand amount" }), "2");
  await user.click(screen.getByRole("button", { name: "Restore" }));
  first.resolve();
  expect(await screen.findByText(/no longer fits\. Nothing was sent\. Enter a new amount/)).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Wand amount" })).toBeInTheDocument();
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "setCharges", current: 8 })]);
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

// ---- Field guide bodies: Spells, Features and Gear keep every command; other hosts keep their controls ----

const inHost = (gm: boolean, node: ReactNode) => (
  <PcCatalogAdapterContext.Provider value={createFakeCatalog().adapter}>
    <GmReaderContext.Provider value={gm}>{node}</GmReaderContext.Provider>
  </PcCatalogAdapterContext.Provider>
);
const slotless = reprojectSheet(nerisVoss, {
  play: { ...nerisVoss.play, spent: { "slot:1": 4, "slot:2": 3, [`pact:${NERIS_IDS.warlock}`]: 2 } },
});

test.each([
  ["Play", <PlayTab key="play" layout="compact" variant="quick" />],
  ["Spells", <SpellsTab key="spells" layout="compact" />],
])("with no slot left, the reader's %s says No slots and keeps a disabled Cast that explains why", (_, tab) => {
  renderSheet(inHost(true, tab), { sheet: slotless });
  const cast = screen.getAllByRole("button", { name: "Cast Burning Hands" })[0];
  expect(cast).toBeDisabled();
  expect(document.getElementById(cast.getAttribute("aria-describedby")!)).toHaveTextContent(/No slots.*No level 1\+ spell slot remaining/);
});

test("the reader's Spells offers view and sort as menus and keeps slots, Cast and Edit spells", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(inHost(true, <SpellsTab layout="compact" />), { sheet: nerisVoss });
  expect(screen.getByRole("combobox", { name: "Spell sort" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit spells" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Cast Shield" })[0]).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Spend one Pact Magic (level 1) use (pip 1)" }));
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "spendPool" })]);
  await user.selectOptions(screen.getByRole("combobox", { name: "Spell view" }), "By level");
  expect(screen.queryByRole("combobox", { name: "Spell sort" })).toBeNull();
});

test("the player's and Compendium's Spells keep their segmented view and sort", () => {
  renderSheet(inHost(false, <SpellsTab layout="compact" />), { sheet: nerisVoss });
  expect(screen.getByRole("group", { name: "Spell view" })).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "Spell sort" })).toBeInTheDocument();
  expect(screen.queryByRole("combobox", { name: "Spell view" })).toBeNull();
});

test("the reader's Features spends uses from pips and keeps search and the Training link", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(inHost(true, <FeaturesTab layout="compact" />), { sheet: nerisVoss });
  expect(screen.getByRole("searchbox", { name: /Search features/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Training/ })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Restore one Magical Cunning use (pip 1)" }));
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "restorePool", poolId: NERIS_IDS.magicalCunningPool })]);
});

test("the reader's Gear lists charged items first and keeps their actions, search, Purse and Attunement", async () => {
  server.use(http.post("/api/dnd5e/items/resolve", async ({ request }) => {
    const { refs } = (await request.json()) as { refs: ItemRef[] };
    return json({ results: refs.map(ref => ({ ref, item: null })) });
  }));
  renderSheet(inHost(true, <GearTab layout="compact" />), { sheet: gearHeavyNeris });
  const headings = screen.getAllByRole("region").map(region => region.getAttribute("aria-labelledby")
    ? document.getElementById(region.getAttribute("aria-labelledby")!)?.textContent : region.getAttribute("aria-label"));
  expect(headings.indexOf("Charged items")).toBeGreaterThanOrEqual(0);
  expect(headings.indexOf("Charged items")).toBeLessThan(headings.indexOf("Inventory"));
  expect(headings.indexOf("Inventory")).toBeLessThan(headings.indexOf("Purse"));
  expect(headings).toContain("Attunement");
  const charged = screen.getByRole("region", { name: "Charged items" });
  expect(within(charged).getAllByRole("button", { name: /More actions for/ }).length).toBeGreaterThan(0);
  expect(screen.getByRole("searchbox", { name: "Search inventory" })).toBeInTheDocument();
});

const wandAndStaff = reprojectSheet(gearHeavyNeris, {
  inventory: [
    ...gearHeavyNeris.inventory.items.map(row => row.rowId === GEAR_IDS.wand
      ? { ...row, copy: { ...row.copy, attuned: true as const, customAttunement: { identity: GEAR_IDS.wand } } } : row),
    { rowId: "r-staff", name: "Staff of Frost", quantity: 1, copy: { charges: { current: 2, max: 6 } } },
  ],
});

test("the reader's Gear search, filter and sort apply to charged items too, with the field above them", async () => {
  server.use(http.post("/api/dnd5e/items/resolve", async ({ request }) => {
    const { refs } = (await request.json()) as { refs: ItemRef[] };
    return json({ results: refs.map(ref => ({ ref, item: null })) });
  }));
  const user = userEvent.setup();
  const { recorder } = renderSheet(inHost(true, <GearTab layout="compact" />), { sheet: wandAndStaff });
  const charged = () => screen.queryByRole("region", { name: "Charged items" });
  const chargedNames = () => [...(charged()?.querySelectorAll("li") ?? [])]
    .map(row => within(row).getByRole("button", { name: /^More actions for/ }).getAttribute("aria-label")!.replace("More actions for ", ""));
  const inventory = () => screen.getByRole("region", { name: "Inventory" });
  const search = screen.getByRole("searchbox", { name: "Search inventory" });
  const choose = async (option: string) => {
    await user.click(screen.getByRole("button", { name: /^Gear view:/ }));
    await user.click(screen.getByRole("menuitem", { name: option }));
  };
  // Before both lists, so filtering never moves it.
  expect(search.compareDocumentPosition(charged()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await choose("A–Z");
  expect(chargedNames()).toEqual(["Staff of Frost", "Wand of Magic Missiles"]);
  await choose("Inventory order");
  expect(chargedNames()).toEqual(["Wand of Magic Missiles", "Staff of Frost"]);

  await user.type(search, "staff");
  expect(chargedNames()).toEqual(["Staff of Frost"]);
  expect(charged()).toHaveTextContent("1 of 2 items");
  expect(inventory()).toHaveTextContent("0 of 6 items");
  expect(inventory()).toHaveTextContent("Matches are under Charged items.");
  await user.click(screen.getByRole("button", { name: "Spend one Staff of Frost charges use (pip 1)" }));
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "spendCharge", rowId: "r-staff" })]);

  await user.clear(search);
  await user.type(search, "zzz");
  expect(charged()).toBeNull();
  expect(inventory()).toHaveTextContent("No items match.");
  expect(screen.getByRole("searchbox", { name: "Search inventory" })).toBe(search);

  await user.clear(search);
  expect(chargedNames()).toHaveLength(2);
  expect(inventory()).toHaveTextContent("6 items");
  expect(inventory()).not.toHaveTextContent(/\d of \d/);

  await choose("Attuned");
  expect(chargedNames()).toEqual(["Wand of Magic Missiles"]);
  await user.click(screen.getByRole("button", { name: "Clear Attuned filter" }));
  expect(chargedNames()).toHaveLength(2);
});

test("below two columns the reader's jumps go both ways and hand focus to the way back", async () => {
  const user = userEvent.setup();
  renderSheet(inHost(true, <PlayTab layout="compact" variant="quick" />), { sheet: nerisVoss });
  const down = screen.getByRole("button", { name: "Jump to Limited uses" });
  const up = screen.getByRole("button", { name: "Jump to Actions" });
  down.focus();
  await user.keyboard("{Enter}");
  expect(up).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(down).toHaveFocus();
});

test("outside the GM reader Play has no Actions return jump", () => {
  renderSheet(inHost(false, <PlayTab layout="compact" variant="quick" />), { sheet: nerisVoss });
  expect(screen.queryByRole("button", { name: "Jump to Actions" })).toBeNull();
});
