import { weaponBonus } from "shared/domain/dnd5e/statChange.js";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { StrictMode, useEffect, useState } from "react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ItemListResult, ItemRef, ItemSummary } from "shared/domain/dnd5e/item.js";
import type { DnD5eInventoryReplacement } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcAttack, PcAttackId, PcFeature, PcFeatureId, PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import { held } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { ITEM_LISTS, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { InventoryConflictError } from "../../../api/inventoryApi.js";
import { attunementFullNeris, boundNeris, GEAR_IDS, gearHeavyNeris, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { PcSheetAdapterContext, type PcCommandOutcome, type PcSheetAdapter } from "../adapter.js";
import { GmReaderContext, PlayerReaderContext } from "../ui/gmReader.js";
import { applyLocally, deferred, renderSheet } from "../testSupport/renderSheet.js";
import { SpellCatalogContext } from "../play/SpellActionPreview.js";
import { GearTab, type GearTabProps } from "./GearTab.js";
import type { GearInventoryEdit } from "./useInventoryWriter.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
  // Rows are looked up in the library by name and source; nothing here is in it, so each ref answers null.
  server.use(http.post("/api/dnd5e/items/resolve", async ({ request }) => {
    const { refs } = (await request.json()) as { refs: ItemRef[] };
    return json({ results: refs.map(ref => ({ ref, item: null })) });
  }));
});

function renderGear(sheet: PcSheet = gearHeavyNeris, props: Partial<GearTabProps> = {}) {
  return renderSheet(<GearTab layout="wide" {...props} />, {
    sheet,
    providers: { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } },
  });
}

const purse = () => screen.getByRole("region", { name: "Purse" });
const inventory = () => screen.getByRole("region", { name: "Inventory" });
const row = (name: string) => within(inventory()).getByText(name, { selector: "span" }).closest("li") as HTMLElement;

async function openCoin(user: ReturnType<typeof userEvent.setup>, name: RegExp, amount: string) {
  await user.click(within(purse()).getByRole("button", { name }));
  const input = within(screen.getByRole("dialog")).getByRole("spinbutton", { name: /amount/ });
  expect(input).toHaveFocus();
  await user.clear(input);
  await user.type(input, amount);
}

async function chooseAction(user: ReturnType<typeof userEvent.setup>, item: string, action: string) {
  await user.click(within(row(item)).getByRole("button", { name: `More actions for ${item}` }));
  await user.click(screen.getByRole("menuitem", { name: action }));
}

async function chooseViewOption(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(within(inventory()).getByRole("button", { name: /^Gear view:/ }));
  await user.click(screen.getByRole("menuitem", { name: label }));
}

/** Answers like the server: the saved list at the next revision, unless `save` rejects. */
function makeInventoryEdit(save: (replacement: DnD5eInventoryReplacement) => Promise<void> = async () => {}): GearInventoryEdit {
  return {
    viewer: { userId: 1, isGm: true, campaignId: 1 },
    save: async replacement => {
      await save(replacement);
      return { items: replacement.items, revision: (replacement.expectedRevision ?? 0) + 1 };
    },
  };
}

function offerCatalogSword() {
  const catalogSword: ItemSummary = {
    id: 42,
    name: "Longsword",
    source: "XPHB",
    aliases: [],
    kind: "concrete",
    category: "melee weapon",
    rarity: "none",
    requiresAttunement: false,
    origin: "imported",
  };
  server.use(
    http.get(ITEM_LISTS, () => {
      const result: ItemListResult = {
        items: [catalogSword],
        total: 1,
        offset: 0,
        limit: 50,
        facets: { kinds: [], categories: [], origins: [], rarities: [], sources: [] },
      };
      return json(result);
    }),
  );
}

describe("Purse", () => {
  test("totals five denominations from integer copper", () => {
    renderGear();
    expect(purse()).toHaveTextContent("94.92 GP equivalent");
    expect(within(purse()).getByRole("button", { name: /Electrum: 0 EP/ })).toBeInTheDocument();
  });

  test("a coin opens its add/spend popover anchored to the tile; Escape closes it and returns focus", async () => {
    const user = userEvent.setup();
    renderGear();
    const gold = within(purse()).getByRole("button", { name: /Gold: 74 GP/ });
    await user.click(gold);
    expect(gold).toHaveAttribute("aria-expanded", "true");
    const dialog = screen.getByRole("dialog", { name: "Gold pieces" });
    expect(gold).toHaveAttribute("aria-controls", dialog.id);
    expect(purse()).not.toContainElement(dialog);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(gold).toHaveFocus();
    expect(gold).toHaveAttribute("aria-expanded", "false");
  });

  test("spending more than the balance says how much there is and sends nothing", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    await openCoin(user, /Silver: 8 SP/, "13");
    await user.click(screen.getByRole("button", { name: "Spend SP" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Only 8 SP available.");
    expect(recorder.runs).toHaveLength(0);
  });

  test.each([["1.5", "Coins are whole numbers."], ["0", "Enter at least 1 coin."]])("an amount of %s is rejected before sending", async (amount, message) => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    await openCoin(user, /Gold: 74 GP/, amount);
    await user.click(screen.getByRole("button", { name: "Add GP" }));
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    await user.click(screen.getByRole("button", { name: "Spend GP" }));
    expect(recorder.runs).toHaveLength(0);
  });

  test.each(["3", "7"])("a late spend keeps the next entry of %s SP until Enter adds it once", async next => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const { recorder } = renderSheet(<GearTab layout="wide" />, {
      sheet: gearHeavyNeris,
      run: async (command, current) => {
        await pending.promise;
        return applyLocally(current, command);
      },
    });
    await openCoin(user, /Silver: 8 SP/, "7");
    await user.click(screen.getByRole("button", { name: "Spend SP" }));
    const input = screen.getByLabelText("SP amount");
    await user.click(input);
    await user.keyboard(`{Control>}a{/Control}${next}{Enter}`);
    await act(async () => pending.resolve());
    expect(input).toHaveValue(Number(next));
    expect(within(purse()).getByRole("button", { name: /Silver: 1 SP/ })).toBeVisible();
    expect(recorder.runs).toHaveLength(1);

    await user.keyboard("{Enter}");
    expect(input).toHaveValue(null);
    expect(recorder.runs).toEqual([
      { kind: "spendCoin", coin: "sp", amount: 7, expected: { play: gearHeavyNeris.revisions.play } },
      { kind: "addCoin", coin: "sp", amount: Number(next), expected: { play: gearHeavyNeris.revisions.play + 1 } },
    ]);
  });

  test("a failed add keeps the new amount and Retry only refreshes the sheet", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderSheet(<GearTab layout="wide" />, { sheet: gearHeavyNeris, run: () => pending.promise });
    await openCoin(user, /Silver: 8 SP/, "7");
    await user.keyboard("{Enter}");
    const input = screen.getByLabelText("SP amount");
    await user.clear(input);
    await user.type(input, "1.5");
    await act(async () => pending.resolve({ kind: "failed", message: "Network error.", retryable: true }));
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Add SP" })).toBeDisabled();
    const reads = recorder.refreshes;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(recorder.refreshes).toBe(reads + 1);
    expect(input).toHaveValue(1.5);
    await user.click(input);
    await user.keyboard("{Enter}");
    expect(input).toBeInvalid();
    expect(recorder.runs).toEqual([{ kind: "addCoin", coin: "sp", amount: 7, expected: { play: gearHeavyNeris.revisions.play } }]);
  });

  test("a valid add and spend each send one command for that denomination with the play revision", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    await openCoin(user, /Silver: 8 SP/, "8");
    await user.click(screen.getByRole("button", { name: "Spend SP" }));
    expect(await within(purse()).findByRole("button", { name: /Silver: 0 SP/ })).toBeInTheDocument();
    const input = screen.getByRole("spinbutton", { name: "SP amount" });
    await user.type(input, "3");
    await user.click(screen.getByRole("button", { name: "Add SP" }));
    expect(await within(purse()).findByRole("button", { name: /Silver: 3 SP/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(purse()).getByRole("button", { name: /Silver: 3 SP/ })).toHaveFocus();
    expect(recorder.runs).toEqual([
      { kind: "spendCoin", coin: "sp", amount: 8, expected: { play: gearHeavyNeris.revisions.play } },
      { kind: "addCoin", coin: "sp", amount: 3, expected: { play: gearHeavyNeris.revisions.play + 1 } },
    ]);
  });
  test("hiding the host and withdrawing commands dismisses an open coin popover; restoring them leaves it closed", async () => {
    const user = userEvent.setup();
    const setHidden = (hidden: boolean) => window.dispatchEvent(new CustomEvent("test-host-hidden", { detail: hidden }));
    function HostLike({ adapter }: { adapter: PcSheetAdapter }) {
      const [hidden, set] = useState(false);
      useEffect(() => {
        const onHidden = (event: Event) => set((event as CustomEvent<boolean>).detail);
        window.addEventListener("test-host-hidden", onHidden);
        return () => window.removeEventListener("test-host-hidden", onHidden);
      }, []);
      // Like PcSheetHost while a new scope loads: the old sheet is hidden and cannot write.
      const value = hidden
        ? { ...adapter, context: { ...adapter.context, capabilities: { editBuild: false, commands: [], liveActions: false } } }
        : adapter;
      return <div hidden={hidden}><PcSheetAdapterContext.Provider value={value}><GearTab layout="wide" /></PcSheetAdapterContext.Provider></div>;
    }
    renderSheet(adapter => <HostLike adapter={adapter} />, { sheet: gearHeavyNeris });
    await user.click(screen.getByRole("button", { name: /Gold: 74 GP/ }));
    expect(screen.getByRole("dialog", { name: "Gold pieces" })).toBeInTheDocument();
    act(() => setHidden(true));
    expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
    act(() => setHidden(false));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const gold = screen.getByRole("button", { name: /Gold: 74 GP/ });
    expect(gold).toHaveAttribute("aria-expanded", "false");
    await user.click(gold);
    expect(screen.getByRole("dialog", { name: "Gold pieces" })).toBeInTheDocument();
  });
});

describe("Attunement", () => {
  test("shows one box per slot: attuned items fill slots and the rest stay empty", () => {
    renderGear();
    const region = screen.getByRole("region", { name: "Attunement" });
    expect(region).toHaveTextContent("2 / 3 slots");
    const slots = within(region).getAllByRole("listitem");
    expect(slots.map(slot => slot.textContent)).toEqual(["Cloak of Protection", "Ring of Warmth", "Empty slot"]);
    expect(slots.map(slot => slot.dataset.filled)).toEqual(["true", "true", "false"]);
  });
});

describe("Editing gear while the inventory changes", () => {
  const arrows: PcInventoryRow = { rowId: "r-arrows", name: "Arrows", quantity: 5 };
  const rope: PcInventoryRow = { rowId: "r-rope", name: "Rope", quantity: 2 };
  const linked: PcInventoryRow = {
    ...arrows, itemId: 42, item: { name: "Arrow", source: "PHB", category: "ammunition" },
  };
  const notes = () => screen.getByRole("textbox", { name: "Notes" });
  const qty = () => screen.getByRole("spinbutton", { name: "Qty" });
  const save = () => screen.getByRole("button", { name: "Save" });

  function setup(initial = [arrows], respond?: (request: DnD5eInventoryReplacement) => Promise<void>, gmReader = false) {
    const user = userEvent.setup();
    const saves: DnD5eInventoryReplacement[] = [];
    let sheet = reprojectSheet(gearHeavyNeris, { inventory: initial });
    let refresh: PcSheetAdapter["refresh"];
    const inventoryEdit = makeInventoryEdit(async request => {
      saves.push(request);
      await respond?.(request);
    });
    renderSheet(adapter => {
      refresh = adapter.refresh;
      const gear = <GearTab layout="wide" inventoryEdit={inventoryEdit} />;
      return gmReader ? <StrictMode><GmReaderContext.Provider value>{gear}</GmReaderContext.Provider></StrictMode> : gear;
    }, {
      sheet, refresh: () => sheet,
      providers: { user: { id: 2, username: "player", isGm: false, createdAt: "", lastLogin: "" } },
    });
    const receive = async (...items: PcInventoryRow[]) => {
      sheet = { ...sheet, inventory: { items, revision: sheet.inventory.revision + 1 } };
      await act(async () => { await refresh(); });
      return sheet.inventory.revision;
    };
    return { user, saves, receive, open: () => chooseAction(user, "Arrows", "Edit item") };
  }

  test("saving notes keeps the new quantity, equipment and the other row at the latest revision", async () => {
    const { user, open, saves, receive } = setup([arrows, rope]);
    await open();
    await user.type(notes(), "Hunting");
    const changed = { ...arrows, quantity: 3, equipped: true };
    const other = { ...rope, quantity: 4 };
    const expectedRevision = await receive(changed, other);
    await user.click(save());
    expect(saves).toEqual([{ expectedRevision, items: [{ ...changed, notes: "Hunting" }, other] }]);
  });

  test("a new link can move the row out of its group and search without losing focus or saving projections", async () => {
    const { user, open, saves, receive } = setup();
    await user.type(screen.getByRole("searchbox"), "Arrows");
    await open();
    await user.type(notes(), "Hunting");
    await receive({ ...linked, name: "Bolts", rarity: "rare", chargeCapacity: 6, attunement: {} });
    expect(notes()).toHaveFocus();
    expect(screen.getByLabelText("Name")).toHaveValue("Bolts");
    expect(screen.getByRole("button", { name: /Change catalog link.*Arrow/ })).toBeInTheDocument();
    await user.click(save());
    expect(saves[0].items).toEqual([{ ...arrows, name: "Bolts", itemId: 42, notes: "Hunting" }]);
    expect(inventory()).toHaveTextContent("No items match");
  });

  test("untouched custom fields follow the latest row even after a field is typed back to its starting value", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await receive({ ...arrows, quantity: 4 });
    expect(qty()).toHaveValue(4);
    await user.clear(qty());
    await user.type(qty(), "4");
    await user.type(notes(), "Spare");
    const changed = { ...arrows, quantity: 3, category: "gear", rarity: "rare", requiresAttunement: true, chargeCapacity: 4 } as const;
    await receive(changed);
    expect(qty()).toHaveValue(3);
    expect(screen.getByLabelText("Max charges")).toHaveValue(4);
    await user.click(save());
    expect(saves[0].items).toEqual([{ ...changed, notes: "Spare" }]);
  });

  test("a conflicting quantity needs confirmation again for each new value", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await user.clear(qty());
    await user.type(qty(), "7");
    for (const quantity of [3, 2, 5]) {
      await receive({ ...arrows, quantity });
      await user.click(save());
      expect(saves).toEqual([]);
      expect(screen.getByRole("alert")).toHaveTextContent(new RegExp(`Quantity.*${quantity}`));
      expect(qty()).toHaveValue(7);
    }
    await user.click(save());
    expect(saves[0].items).toEqual([{ ...arrows, quantity: 7 }]);
  });

  test("revising a conflicting quantity accepts the value already shown", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await user.clear(qty());
    await user.type(qty(), "4");
    await receive({ ...arrows, quantity: 3 });
    await user.click(save());
    expect(screen.getByRole("alert")).toHaveTextContent(/Quantity.*3/);
    await user.clear(qty());
    await user.type(qty(), "2");
    await user.click(save());
    expect(saves.map(request => request.items)).toEqual([[{ ...arrows, quantity: 2 }]]);
  });

  test("a reverted quantity starts fresh, even when a later conflict returns to a previously shown value", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await user.clear(qty());
    await user.type(qty(), "4");
    await receive({ ...arrows, quantity: 3 });
    await user.click(save());
    expect(screen.getByRole("alert")).toHaveTextContent(/Quantity.*3/);
    await user.clear(qty());
    await user.type(qty(), "5");
    await receive({ ...arrows, quantity: 6 });
    expect(qty()).toHaveValue(6);
    await user.clear(qty());
    await user.type(qty(), "2");
    await receive({ ...arrows, quantity: 3 });
    await user.click(save());
    expect(saves).toEqual([]);
    expect(screen.getByRole("alert")).toHaveTextContent(/Quantity.*3/);
  });

  test("restoring write access leaves the editor closed and focus in the search", async () => {
    const user = userEvent.setup();
    let allowWrites: (enabled: boolean) => void;
    function Host() {
      const [enabled, setEnabled] = useState(true);
      allowWrites = setEnabled;
      return <GearTab layout="wide" inventoryEdit={enabled ? makeInventoryEdit() : undefined} />;
    }
    renderSheet(<Host />, { sheet: reprojectSheet(gearHeavyNeris, { inventory: [arrows] }) });
    await chooseAction(user, "Arrows", "Edit item");
    await user.type(notes(), "Mine");
    act(() => allowWrites(false));
    expect(screen.queryByRole("form", { name: "Edit Arrows" })).not.toBeInTheDocument();
    const search = screen.getByRole("searchbox");
    await user.click(search);
    act(() => allowWrites(true));
    expect(screen.queryByRole("form", { name: "Edit Arrows" })).not.toBeInTheDocument();
    expect(search).toHaveFocus();
  });

  const wand: PcInventoryRow = { rowId: "r-wand", name: "Wand", quantity: 1, chargeCapacity: 3 };
  test("regrouping the GM inventory keeps the charged editor pinned until it closes", async () => {
    const { user, receive } = setup([wand, rope], undefined, true);
    await user.click(screen.getByRole("button", { name: "More actions for Wand" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit item" }));
    await user.type(notes(), "Mine");
    await user.click(screen.getByRole("button", { name: /^Gear view:/ }));
    await user.click(screen.getByRole("menuitem", { name: "By rarity" }));
    await receive(rope);
    expect(notes()).toHaveValue("Mine");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "Charged items" })).not.toBeInTheDocument();
  });

  test("regrouping releases an ordinary editor that unmounted", async () => {
    const { user, open, receive } = setup([arrows, rope]);
    await open();
    await chooseViewOption(user, "Ungrouped");
    expect(screen.queryByRole("form", { name: "Edit Arrows" })).not.toBeInTheDocument();
    await receive(rope);
    expect(inventory()).not.toHaveTextContent("Arrows");
  });

  test("GM counts exclude pinned items outside the search and removed items", async () => {
    const { user, receive } = setup([wand, rope], undefined, true);
    await user.click(screen.getByRole("button", { name: "More actions for Wand" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit item" }));
    await user.type(screen.getByRole("searchbox"), "Rope");
    const charged = screen.getByRole("region", { name: "Charged items" });
    expect(charged).toHaveTextContent("0 of 1 item");
    await receive(rope);
    expect(charged).toHaveTextContent("0 of 0 items");
    expect(inventory()).toHaveTextContent("1 of 1 item");
  });

  test("picking and detaching during a save discards earlier custom changes", async () => {
    offerCatalogSword();
    const first = deferred<void>();
    const { user, open, saves } = setup([arrows], () => first.promise);
    await open();
    await user.type(notes(), "Mine");
    await user.click(save());
    await user.selectOptions(screen.getByLabelText("Rarity"), "rare");
    await user.click(screen.getByRole("button", { name: "Link catalog item" }));
    const dialog = within(screen.getByRole("dialog"));
    await user.type(dialog.getByRole("searchbox"), "Longsword");
    await user.click(await dialog.findByRole("button", { name: /Longsword/ }));
    await user.click(screen.getByRole("button", { name: "Detach catalog link" }));
    await user.type(notes(), " too");
    await act(async () => first.resolve());
    expect(screen.getByLabelText("Rarity")).toHaveValue("");
    await user.click(save());
    expect(saves[1].items).toEqual([{ ...arrows, notes: "Mine too" }]);
  });

  test("confirming a second conflicting field does not ask about the first again", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await user.type(notes(), "Mine");
    await user.clear(qty());
    await user.type(qty(), "7");
    await receive({ ...arrows, quantity: 3 });
    await user.click(save());
    expect(screen.getByRole("alert")).toHaveTextContent(/Quantity.*3/);
    await receive({ ...arrows, quantity: 3, notes: "Other" });
    await user.click(save());
    expect(screen.getByRole("alert")).toHaveTextContent(/Notes.*Other/);
    expect(saves).toEqual([]);
    await user.click(save());
    expect(saves[0].items).toEqual([{ ...arrows, quantity: 7, notes: "Mine" }]);
  });

  test("Cancel after a conflict keeps the other note", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await user.type(notes(), "Mine");
    await receive({ ...arrows, notes: "Theirs" });
    await user.click(save());
    expect(screen.getByRole("alert")).toHaveTextContent(/Notes.*Theirs/);
    expect(notes()).toHaveValue("Mine");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(row("Arrows")).toHaveTextContent("Theirs");
    expect(saves).toEqual([]);
  });

  test("matching changes need no confirmation", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await user.type(notes(), "Mine");
    await user.type(screen.getByLabelText("Name"), "!");
    await receive({ ...arrows, notes: "Mine" });
    await user.click(save());
    expect(saves[0].items).toEqual([{ ...arrows, name: "Arrows!", notes: "Mine" }]);
  });

  test("a removed last row stays editable until Cancel and is never recreated", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await user.type(notes(), "Keep me");
    await receive({ ...arrows, quantity: 2 });
    await receive();
    expect(qty()).toHaveValue(2);
    await user.click(save());
    expect(screen.getByRole("alert")).toHaveTextContent(/removed/);
    expect(notes()).toHaveValue("Keep me");
    expect(saves).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(inventory()).toHaveTextContent("No items in inventory");
  });

  test("a newly tracked copy leaves typed quantity readable and does not steal notes focus or save", async () => {
    const { user, open, saves, receive } = setup([linked]);
    await open();
    await user.clear(qty());
    await user.type(qty(), "7");
    await user.type(notes(), "Mine");
    await receive({ ...linked, quantity: 1, copy: { attuned: true } });
    expect(notes()).toHaveFocus();
    expect(qty()).toHaveValue(7);
    await user.click(save());
    expect(screen.getByRole("alert")).toHaveTextContent(/attuned|charged/);
    expect(saves).toEqual([]);
  });

  test("the user can confirm a custom change after a new link arrives", async () => {
    const { user, open, saves, receive } = setup();
    await open();
    await user.selectOptions(screen.getByLabelText("Rarity"), "rare");
    await receive(linked);
    await user.click(save());
    expect(saves).toEqual([]);
    expect(screen.getByRole("alert")).toHaveTextContent(/Catalog link.*Arrow/);
    expect(screen.getByLabelText("Rarity")).toHaveValue("rare");
    await user.click(save());
    expect(saves[0].items).toEqual([{ ...arrows, rarity: "rare" }]);
  });

  test("a 409 keeps the draft until a manual retry merges the refreshed list", async () => {
    const { user, open, saves, receive } = setup([arrows], async () => {
      if (saves.length === 1) throw new InventoryConflictError({ message: "Stale", items: [{ ...arrows, quantity: 3 }], revision: 3 });
    });
    await open();
    await user.type(notes(), "Mine");
    await user.click(save());
    expect(screen.getByRole("alert")).toHaveTextContent(/Inventory changed elsewhere/);
    const expectedRevision = await receive({ ...arrows, quantity: 3 });
    expect(notes()).toHaveValue("Mine");
    expect(saves).toHaveLength(1);
    await user.click(save());
    expect(saves[1]).toEqual({ expectedRevision, items: [{ ...arrows, quantity: 3, notes: "Mine" }] });
  });

  test("a slow save leaves later typing open against the saved value, even when typed back to the original", async () => {
    const first = deferred<void>();
    const { user, open, saves, receive } = setup([arrows], () => first.promise);
    await open();
    await user.type(notes(), "Mine");
    await user.click(save());
    await user.clear(notes());
    await receive({ ...arrows, notes: "Mine" });
    await act(async () => first.resolve());
    expect(notes()).toHaveValue("");
    await user.click(save());
    expect(saves[1].items).toEqual([arrows]);
  });

  test("Escape cannot hide a failed save while Cancel is disabled", async () => {
    const first = deferred<void>();
    const { user, open } = setup([arrows], async () => { await first.promise; throw new Error("Offline"); });
    await open();
    await user.type(notes(), "Mine{Enter}{Escape}");
    await act(async () => first.resolve());
    expect(screen.getByRole("alert")).toHaveTextContent("Offline");
    expect(notes()).toHaveValue("Mine");
  });

  test("steps on two rows queued behind a slow step cannot undo a later quantity edit", async () => {
    const first = deferred<void>();
    const { user, saves } = setup([arrows, rope], () => first.promise);
    for (const name of ["Arrows", "Arrows", "Rope"]) {
      await user.click(screen.getByRole("button", { name: `Increase ${name} quantity` }));
    }
    await user.click(screen.getByRole("button", { name: /Edit quantity for Arrows .*7/ }));
    await user.clear(qty());
    await user.type(qty(), "8");
    await user.click(save());
    await act(async () => first.resolve());
    expect(saves.at(-1)?.items).toEqual([{ ...arrows, quantity: 8 }, { ...rope, quantity: 3 }]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Edit quantity for Arrows .*8/ })).toBeInTheDocument();
  });
});

describe("Inventory rows", () => {
  test("search and eye menu filters narrow the inventory list", async () => {
    const user = userEvent.setup();
    renderGear();
    const names = () => within(inventory()).getAllByRole("listitem").map(item => item.querySelector("span")?.textContent);
    await chooseViewOption(user, "Attuned");
    expect(names()).toEqual(["Cloak of Protection", "Ring of Warmth"]);
    await chooseViewOption(user, "Charged");
    expect(names()).toEqual(["Wand of Magic Missiles"]);
    await chooseViewOption(user, "Attunable");
    expect(names()).toEqual(["Bracers of Archery", "Cloak of Protection", "Ring of Warmth"]);
    await user.click(within(inventory()).getByRole("button", { name: "Clear Attunable filter" }));
    await user.type(within(inventory()).getByRole("searchbox", { name: "Search inventory" }), "gold");
    expect(names()).toEqual(["Gold idol", "Pouch of gold coins"]);
    await user.type(within(inventory()).getByRole("searchbox"), "zzz");
    expect(within(inventory()).getByText("No items match.")).toBeInTheDocument();
  });

  test("groups items by type by default, switches to rarity and ungrouped, and groups classified custom items alongside catalog items", async () => {
    const user = userEvent.setup();
    const mixed: PcInventoryRow[] = [
      { rowId: "r-bow", name: "Longbow", quantity: 1, itemId: 59, item: { name: "Longbow", source: "XPHB", category: "ranged weapon", rarity: "none" } },
      { rowId: "r-armor", name: "Studded Leather", quantity: 1, itemId: 100, item: { name: "Studded Leather", source: "XPHB", category: "light armor", rarity: "none" } },
      { rowId: "r-potion", name: "Potion of Healing", quantity: 2, itemId: 1258, item: { name: "Potion of Healing", source: "XPHB", category: "potion", rarity: "common" } },
      { rowId: "r-ring", name: "Ring of Protection", quantity: 1, itemId: 500, item: { name: "Ring of Protection", source: "XDMG", category: "ring", rarity: "rare" }, attunement: {} },
      { rowId: "r-custom-magic", name: "Sunblade", quantity: 1, category: "melee weapon", rarity: "rare", requiresAttunement: true },
      { rowId: "r-custom", name: "Grandfather's Compass", quantity: 1 },
    ];
    renderGear(reprojectSheet(gearHeavyNeris, { inventory: mixed }));
    const headings = () => within(inventory()).queryAllByRole("heading", { level: 4 }).map(h => h.textContent);
    expect(headings()).toEqual(["Weapons & ammo", "Armor & shields", "Magic & wondrous", "Consumables", "Custom & unclassified"]);

    await chooseViewOption(user, "By rarity");
    expect(headings()).toEqual(["Rare", "Common", "Mundane", "Custom & unclassified"]);

    await chooseViewOption(user, "Ungrouped");
    expect(headings()).toEqual([]);
  });

  test("offers Attune only for explicitly eligible items (catalog, optional attunement, and flagged custom items)", async () => {
    const user = userEvent.setup();
    const items: PcInventoryRow[] = [
      { rowId: "r-sword", name: "Longsword", quantity: 1, itemId: 1, item: { name: "Longsword", source: "XPHB", category: "melee weapon", rarity: "none" } },
      { rowId: "r-staff", name: "Staff of Power", quantity: 1, itemId: 2, item: { name: "Staff of Power", source: "XDMG", category: "staff", rarity: "very rare" }, attunement: { prerequisite: "by a sorcerer, warlock, or wizard" } },
      { rowId: "r-gem", name: "Spell Gem (Amber)", quantity: 1, itemId: 1608, item: { name: "Spell Gem (Amber)", source: "OotA", category: "wondrous item", rarity: "very rare" }, attunement: { optional: true } },
      { rowId: "r-custom-attune", name: "Heirloom Amulet", quantity: 1, requiresAttunement: true },
      { rowId: "r-custom", name: "Lucky Pebble", quantity: 1 },
      { rowId: "r-redacted-attuned", name: "Mysterious Ring", quantity: 1, copy: { attuned: true } },
    ];
    const { recorder } = renderGear(reprojectSheet(gearHeavyNeris, { inventory: items }));

    // Ordinary catalog item and plain custom item do not offer Attune.
    await user.click(within(row("Longsword")).getByRole("button", { name: "More actions for Longsword" }));
    expect(screen.queryByRole("menuitem", { name: "Attune" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(within(row("Lucky Pebble")).getByRole("button", { name: "More actions for Lucky Pebble" }));
    expect(screen.queryByRole("menuitem", { name: "Attune" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    // Optional attunement catalog item and flagged custom item both offer Attune.
    expect(within(row("Spell Gem (Amber)")).getByText("Attunable (opt.)")).toBeInTheDocument();
    expect(within(row("Heirloom Amulet")).getByText("Attunable")).toBeInTheDocument();
    await user.click(within(row("Heirloom Amulet")).getByRole("button", { name: "More actions for Heirloom Amulet" }));
    expect(screen.getByRole("menuitem", { name: "Attune" })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    // Already-attuned redacted/custom item keeps End attunement reachable.
    await user.click(within(row("Mysterious Ring")).getByRole("button", { name: "More actions for Mysterious Ring" }));
    expect(screen.getByRole("menuitem", { name: "End attunement" })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    // Eligible catalog item shows Attunable badge and requires confirming its prerequisite text.
    expect(within(row("Staff of Power")).getByText("Attunable")).toBeInTheDocument();
    await chooseAction(user, "Staff of Power", "Attune");
    const form = screen.getByRole("form", { name: "Attune to Staff of Power" });
    await user.click(within(form).getByRole("checkbox", { name: "Finished a short rest focused on the item" }));
    expect(within(form).getByRole("button", { name: "Confirm attunement" })).toBeDisabled();
    await user.click(within(form).getByRole("checkbox", { name: "Meets prerequisite (by a sorcerer, warlock, or wizard)" }));
    await user.click(within(form).getByRole("button", { name: "Confirm attunement" }));
    expect(recorder.runs).toEqual([{
      kind: "attune",
      rowId: "r-staff",
      completedRest: true,
      prerequisiteMet: true,
      expected: { build: gearHeavyNeris.revisions.build, inventory: gearHeavyNeris.inventory.revision },
    }]);
  });

  test("shows full stepper only when quantity > 1, compact ×1 pill on consumables/ammo at 1, and no quantity noise on ordinary equipment at 1", async () => {
    const user = userEvent.setup();
    const items: PcInventoryRow[] = [
      { rowId: "r-arrows", name: "Arrow", quantity: 20, itemId: 3, item: { name: "Arrow", source: "XPHB", category: "ammunition", rarity: "none" } },
      { rowId: "r-potion", name: "Potion of Healing", quantity: 1, itemId: 1258, item: { name: "Potion of Healing", source: "XPHB", category: "potion", rarity: "common" } },
      { rowId: "r-sword", name: "Longsword", quantity: 1, itemId: 1, item: { name: "Longsword", source: "XPHB", category: "melee weapon", rarity: "none" } },
    ];
    renderGear(reprojectSheet(gearHeavyNeris, { inventory: items }), { inventoryEdit: makeInventoryEdit() });

    // Quantity > 1 gets full stepper (− / 20 / +).
    expect(within(row("Arrow")).getByRole("button", { name: "Increase Arrow quantity" })).toBeInTheDocument();
    expect(within(row("Arrow")).getByRole("button", { name: "Decrease Arrow quantity" })).toBeInTheDocument();

    // Consumable at 1 gets compact clickable ×1 pill (not the full stepper).
    expect(within(row("Potion of Healing")).queryByRole("button", { name: /Increase/ })).not.toBeInTheDocument();
    const pill = within(row("Potion of Healing")).getByRole("button", { name: "Edit quantity for Potion of Healing (currently 1)" });
    expect(pill).toHaveTextContent("×1");
    await user.click(pill);
    expect(within(screen.getByRole("form", { name: "Edit Potion of Healing" })).getByRole("spinbutton", { name: "Qty" })).toHaveFocus();

    // Ordinary equipment at 1 shows no inline quantity control.
    expect(within(row("Longsword")).queryByRole("button", { name: /quantity/i })).not.toBeInTheDocument();
  });

  test("consuming the last copy moves focus to the inventory search when the row disappears", async () => {
    const user = userEvent.setup();
    renderGear();
    await chooseAction(user, "Gold idol", "Consume one");
    expect(within(inventory()).queryByText("Gold idol")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("searchbox", { name: "Search inventory" })).toHaveFocus());
  });

  test("Consume one from the menu sends one command naming the row and the inventory revision", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    await chooseAction(user, "Potion of Healing", "Consume one");
    expect(recorder.runs).toEqual([{ kind: "consumeItem", rowId: GEAR_IDS.potion, amount: 1, expected: { inventory: gearHeavyNeris.inventory.revision } }]);
    expect(await within(row("Potion of Healing")).findByText("×2")).toBeInTheDocument();
  });

  test("a fourth attunement is refused with the reason from the command outcome", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear(attunementFullNeris);
    expect(screen.getByRole("region", { name: "Attunement" })).toHaveTextContent("3 / 3 slots");
    await chooseAction(user, "Bracers of Archery", "Attune");
    expect(screen.getByRole("button", { name: "Confirm attunement" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Finished a short rest focused on the item" }));
    await user.click(screen.getByRole("button", { name: "Confirm attunement" }));
    expect(recorder.runs).toEqual([{
      kind: "attune", rowId: GEAR_IDS.bracers, completedRest: true,
      expected: { build: attunementFullNeris.revisions.build, inventory: attunementFullNeris.inventory.revision },
    }]);
    const bracers = row("Bracers of Archery");
    expect(await within(bracers).findByText(/attunement limit/)).toBeInTheDocument();
    expect(within(bracers).getByText(/3 of 3 attunement slots used/)).toBeInTheDocument();
    expect(within(bracers).queryByText("Attuned")).not.toBeInTheDocument();
  });

  test("ending attunement asks for the qualifying rest before sending anything", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    await chooseAction(user, "Ring of Warmth", "End attunement");
    expect(recorder.runs).toHaveLength(0);
    const form = screen.getByRole("form", { name: "End attunement to Ring of Warmth" });
    const confirm = within(form).getByRole("button", { name: "Confirm ending attunement" });
    expect(confirm).toBeDisabled();
    await user.click(within(form).getByRole("checkbox", { name: "Finished a short rest to end this attunement" }));
    await user.click(confirm);
    expect(recorder.runs).toEqual([{ kind: "endAttunement", rowId: GEAR_IDS.ring, completedRest: true, expected: { inventory: gearHeavyNeris.inventory.revision } }]);
    await user.click(await within(row("Ring of Warmth")).findByRole("button", { name: "More actions for Ring of Warmth" }));
    expect(screen.getByRole("menuitem", { name: "Attune" })).toBeInTheDocument();
  });

  test("small charge pools use pips: a filled pip spends one charge on the carried copy", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    const remaining = screen.getByRole("status", { name: "Wand of Magic Missiles charges remaining" });
    expect(remaining).toHaveTextContent("5 / 7");
    expect(within(row("Wand of Magic Missiles")).getAllByRole("button", { name: /charges use \(pip \d\)$/ })).toHaveLength(7);
    await user.click(screen.getByRole("button", { name: "Spend one Wand of Magic Missiles charges use (pip 5)" }));
    expect(recorder.runs).toEqual([{ kind: "spendCharge", rowId: GEAR_IDS.wand, amount: 1, expected: { inventory: gearHeavyNeris.inventory.revision } }]);
  });

  test("in-place stepper, quick quantity/notes edit, custom item metadata, remove and conflict handling reuse inventory saves", async () => {
    const user = userEvent.setup();
    const saves: DnD5eInventoryReplacement[] = [];
    const save = vi.fn(async (replacement: DnD5eInventoryReplacement) => {
      saves.push(replacement);
    });
    renderGear(gearHeavyNeris, { inventoryEdit: makeInventoryEdit(save) });

    // No separate Edit inventory mode button and no Equip button.
    expect(screen.queryByRole("button", { name: "Edit inventory" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Un)?[Ee]quip / })).not.toBeInTheDocument();

    // Direct +1 stepper click on Potion of Healing.
    await user.click(within(row("Potion of Healing")).getByRole("button", { name: "Increase Potion of Healing quantity" }));
    expect(saves).toHaveLength(1);
    expect(saves[0].expectedRevision).toBe(gearHeavyNeris.inventory.revision);
    expect(saves[0].items.find(i => i.rowId === GEAR_IDS.potion)?.quantity).toBe(4);

    // Quick quantity edit by clicking the stepper value on Potion of Healing.
    await user.click(within(row("Potion of Healing")).getByRole("button", { name: /Edit quantity for Potion of Healing/ }));
    const editForm = screen.getByRole("form", { name: "Edit Potion of Healing" });
    const qtyInput = within(editForm).getByRole("spinbutton", { name: "Qty" });
    expect(qtyInput).toHaveFocus();
    await user.clear(qtyInput);
    await user.type(qtyInput, "5");
    await user.click(within(editForm).getByRole("button", { name: "Save" }));
    expect(saves).toHaveLength(2);
    expect(saves[1].items.find(i => i.rowId === GEAR_IDS.potion)?.quantity).toBe(5);

    // Quick notes edit by clicking notes on Gold idol.
    await user.click(within(row("Gold idol")).getByRole("button", { name: "Edit notes for Gold idol" }));
    const notesForm = screen.getByRole("form", { name: "Edit Gold idol" });
    const notesInput = within(notesForm).getByRole("textbox", { name: "Notes" });
    expect(notesInput).toHaveFocus();
    await user.clear(notesInput);
    await user.type(notesInput, "Appraised at 250 gp");
    await user.click(within(notesForm).getByRole("button", { name: "Save" }));
    expect(saves).toHaveLength(3);
    expect(saves[2].items.find(i => i.rowId === GEAR_IDS.goldIdol)?.notes).toBe("Appraised at 250 gp");

    // Tracked copy hides Consume one but keeps Remove item available.
    await user.click(within(row("Cloak of Protection")).getByRole("button", { name: "More actions for Cloak of Protection" }));
    expect(screen.queryByRole("menuitem", { name: "Consume one" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Remove item" })).not.toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");

    // Untracked item can be removed directly.
    await chooseAction(user, "Gold idol", "Remove item");
    expect(saves).toHaveLength(4);
    expect(saves[3].items.some(i => i.rowId === GEAR_IDS.goldIdol)).toBe(false);

    // Add custom item inline with catalog-aligned metadata (category, rarity, requiresAttunement).
    await user.click(within(inventory()).getByRole("button", { name: "Add item" }));
    await user.click(screen.getByRole("tab", { name: "Custom item" }));
    const addForm = screen.getByRole("form", { name: "Add custom item" });
    await user.type(within(addForm).getByRole("textbox", { name: "Name" }), "Sunblade");
    await user.selectOptions(within(addForm).getByRole("combobox", { name: "Category" }), "melee weapon");
    await user.selectOptions(within(addForm).getByRole("combobox", { name: "Rarity" }), "rare");
    await user.click(within(addForm).getByRole("checkbox", { name: "Requires attunement" }));
    await user.click(within(addForm).getByRole("button", { name: "Add item" }));
    expect(saves).toHaveLength(5);
    expect(saves[4].items.at(-1)).toEqual({
      name: "Sunblade",
      quantity: 1,
      category: "melee weapon",
      rarity: "rare",
      requiresAttunement: true,
    });

    // 409 conflict surfaces an alert without silently overwriting.
    save.mockRejectedValueOnce(new InventoryConflictError({ message: "Inventory changed.", items: [], revision: gearHeavyNeris.inventory.revision + 1 }));
    await chooseAction(user, "Potion of Healing", "Remove item");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Inventory changed elsewhere/);
  });

  test("editing an item modifies the row in place with live Name, Notes, Qty, detach link, and custom metadata without expanding across columns", async () => {
    const user = userEvent.setup();
    const saves: DnD5eInventoryReplacement[] = [];
    const save = vi.fn(async (replacement: DnD5eInventoryReplacement) => {
      saves.push(replacement);
    });
    const potion: PcInventoryRow = {
      rowId: "r-potion",
      name: "Potion of Healing",
      quantity: 2,
      notes: "Belt pouch",
      itemId: 1258,
      item: { name: "Potion of Healing", source: "XPHB", category: "potion", rarity: "common" },
    };
    renderGear(reprojectSheet(gearHeavyNeris, { inventory: [potion] }), { inventoryEdit: makeInventoryEdit(save) });

    const listItem = row("Potion of Healing");
    await chooseAction(user, "Potion of Healing", "Edit item");

    // Stays in its grid cell (no data-expanded jump) and swaps the view row to edit controls.
    expect(listItem).not.toHaveAttribute("data-expanded");
    expect(listItem).toHaveAttribute("data-editing", "true");
    expect(within(listItem).queryByRole("button", { name: "More actions for Potion of Healing" })).not.toBeInTheDocument();

    const form = within(listItem).getByRole("form", { name: "Edit Potion of Healing" });
    const nameInput = within(form).getByRole("textbox", { name: "Name" });
    expect(nameInput).toHaveFocus();

    // Edit Name and Notes directly in place.
    await user.clear(nameInput);
    await user.type(nameInput, "Elixir of Vigor");
    const notesInput = within(form).getByRole("textbox", { name: "Notes" });
    await user.clear(notesInput);
    await user.type(notesInput, "Brewed in Baldur's Gate");

    // Small linked chip shows the catalog link; detaching reveals inline custom metadata controls.
    expect(within(form).getByRole("button", { name: /Change catalog link \(Potion of Healing \(XPHB\)\)/ })).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: "Detach catalog link" }));
    expect(within(form).getByRole("button", { name: "Link catalog item" })).toBeInTheDocument();

    await user.selectOptions(within(form).getByRole("combobox", { name: "Category" }), "potion");
    await user.selectOptions(within(form).getByRole("combobox", { name: "Rarity" }), "uncommon");
    await user.type(within(form).getByRole("spinbutton", { name: "Max charges" }), "3");
    const attunableToggle = within(form).getByRole("button", { name: "Requires attunement" });
    expect(attunableToggle).toHaveAttribute("aria-pressed", "false");
    await user.click(attunableToggle);
    expect(attunableToggle).toHaveAttribute("aria-pressed", "true");

    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(saves).toHaveLength(1);
    expect(saves[0].items).toEqual([{
      rowId: "r-potion",
      name: "Elixir of Vigor",
      quantity: 2,
      notes: "Brewed in Baldur's Gate",
      category: "potion",
      rarity: "uncommon",
      requiresAttunement: true,
      chargeCapacity: 3,
    }]);
  });

  test("linking a catalog item opens an anchored popover picker; Escape closes the picker first, then cancels row edit", async () => {
    const user = userEvent.setup();
    const saves: DnD5eInventoryReplacement[] = [];
    const save = vi.fn(async (replacement: DnD5eInventoryReplacement) => {
      saves.push(replacement);
    });
    offerCatalogSword();

    renderGear(gearHeavyNeris, { inventoryEdit: makeInventoryEdit(save) });
    const listItem = row("Gold idol");
    await chooseAction(user, "Gold idol", "Edit item");

    const linkTrigger = within(listItem).getByRole("button", { name: "Link catalog item" });
    await user.click(linkTrigger);

    // Picker opens in a portaled dialog anchored outside the row so it never stretches the list.
    const dialog = screen.getByRole("dialog", { name: "Choose a catalog item for Gold idol" });
    expect(listItem).not.toContainElement(dialog);

    // First Escape closes only the picker popover and keeps row edit open.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(listItem).getByRole("form", { name: "Edit Gold idol" })).toBeInTheDocument();
    expect(linkTrigger).toHaveFocus();

    // Pick a catalog item to link the row, then save.
    await user.click(linkTrigger);
    const search = within(screen.getByRole("dialog")).getByRole("searchbox", { name: "Search the item catalog" });
    await user.type(search, "Longsword");
    await user.click(await within(screen.getByRole("dialog")).findByRole("button", { name: /Longsword/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(listItem).getByRole("button", { name: /Change catalog link \(Longsword \(XPHB\)\)/ })).toBeInTheDocument();
    expect(within(listItem).queryByRole("combobox", { name: "Category" })).not.toBeInTheDocument();

    await user.click(within(listItem).getByRole("button", { name: "Save" }));
    expect(saves).toHaveLength(1);
    expect(saves[0].items.find(entry => entry.rowId === GEAR_IDS.goldIdol)?.itemId).toBe(42);

    // Opening edit mode and pressing Escape without the picker open cancels and restores menu focus.
    await chooseAction(user, "Gold idol", "Edit item");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form", { name: "Edit Gold idol" })).not.toBeInTheDocument();
    expect(within(row("Gold idol")).getByRole("button", { name: "More actions for Gold idol" })).toHaveFocus();
  });

  test("quantity steps show at once, leave other controls enabled, and a burst across rows becomes one follow-up save", async () => {
    const user = userEvent.setup();
    const saves: DnD5eInventoryReplacement[] = [];
    const first = deferred<void>();
    renderGear(gearHeavyNeris, { inventoryEdit: makeInventoryEdit(async replacement => {
      saves.push(replacement);
      if (saves.length === 1) await first.promise;
    }) });
    const stepper = (item: string) => within(screen.getByRole("group", { name: `Quantity for ${item}` }));
    const increase = (item: string) => stepper(item).getByRole("button", { name: `Increase ${item} quantity` });
    const quantities = (index: number) => [GEAR_IDS.potion, GEAR_IDS.goldPouch]
      .map(id => saves[index].items.find(entry => entry.rowId === id)?.quantity);

    await user.click(increase("Potion of Healing"));
    expect(stepper("Potion of Healing").getByRole("button", { name: /currently 4/ })).toBeInTheDocument();
    for (const button of stepper("Pouch of gold coins").getAllByRole("button")) expect(button).toBeEnabled();
    await user.click(increase("Potion of Healing"));
    await user.click(increase("Potion of Healing"));
    await user.click(stepper("Pouch of gold coins").getByRole("button", { name: /^Decrease/ }));
    expect(stepper("Potion of Healing").getByRole("button", { name: /currently 6/ })).toBeInTheDocument();
    expect(saves).toHaveLength(1);
    expect(quantities(0)).toEqual([4, 20]);

    await act(async () => first.resolve());
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(quantities(1)).toEqual([6, 19]);
    expect(saves[1].expectedRevision).toBe(gearHeavyNeris.inventory.revision + 1);
    expect(stepper("Potion of Healing").getByRole("button", { name: /currently 6/ })).toBeInTheDocument();
  });

  test("a failed quantity save returns to the stored quantity and says so", async () => {
    const user = userEvent.setup();
    const answer = deferred<void>();
    renderGear(gearHeavyNeris, { inventoryEdit: makeInventoryEdit(async () => {
      await answer.promise;
      throw new Error("Connection lost");
    }) });
    await user.click(screen.getByRole("button", { name: "Increase Potion of Healing quantity" }));
    expect(screen.getByRole("button", { name: /Potion of Healing \(currently 4\)/ })).toBeInTheDocument();
    await act(async () => answer.resolve());
    expect(await screen.findByRole("alert")).toHaveTextContent("Connection lost");
    expect(screen.getByRole("button", { name: /Potion of Healing \(currently 3\)/ })).toBeInTheDocument();
  });

  test("tracked copies keep quantity and catalog link fixed during in-place editing while allowing name and notes edits", async () => {
    const user = userEvent.setup();
    const saves: DnD5eInventoryReplacement[] = [];
    const save = vi.fn(async (replacement: DnD5eInventoryReplacement) => {
      saves.push(replacement);
    });
    renderGear(gearHeavyNeris, { inventoryEdit: makeInventoryEdit(save) });

    const cloakRow = row("Cloak of Protection");
    await chooseAction(user, "Cloak of Protection", "Edit item");
    const form = within(cloakRow).getByRole("form", { name: "Edit Cloak of Protection" });
    expect(within(form).queryByRole("spinbutton", { name: "Qty" })).not.toBeInTheDocument();
    expect(within(form).queryByRole("button", { name: /Change catalog link/ })).not.toBeInTheDocument();
    expect(within(form).queryByRole("button", { name: "Detach catalog link" })).not.toBeInTheDocument();

    const notesInput = within(form).getByRole("textbox", { name: "Notes" });
    await user.type(notesInput, "Worn over armor{Enter}");
    expect(saves).toHaveLength(1);
    expect(saves[0].items.find(entry => entry.rowId === GEAR_IDS.cloak)).toMatchObject({
      rowId: GEAR_IDS.cloak,
      name: "Cloak of Protection",
      quantity: 1,
      notes: "Worn over armor",
    });
  });

  test("a viewer without commands sees the gear without any actions", () => {
    renderGear(reprojectSheet(gearHeavyNeris, { context: readOnlyContext() }));
    expect(purse()).toHaveTextContent("94.92 GP equivalent");
    expect(within(purse()).queryByRole("button")).not.toBeInTheDocument();
    expect(within(inventory()).queryByRole("button", { name: /More actions/ })).not.toBeInTheDocument();
    for (const pip of within(inventory()).getAllByRole("button", { name: /charges use/ })) expect(pip).toBeDisabled();
  });
});

test("a visible charge capacity supports a first spend and subsequent correction on the carried copy", async () => {
  const user = userEvent.setup();
  const wand = { rowId: "uncharged-wand", itemId: 791, name: "Wand of Sparks", quantity: 1, chargeCapacity: 3 };
  const sheet = reprojectSheet(gearHeavyNeris, { inventory: [wand] });
  // The command planner's item rules are supplied by the real server. Return the canonical answers
  // a visible linked wand gets, including the first tracked copy.
  const { recorder } = renderSheet(<GearTab layout="compact" />, {
    sheet,
    // Signed in as the other tests are, so the session the page finds is answered.
    providers: { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } },
    run: (command, current) => {
      const remaining = command.kind === "setCharges" ? command.current : 2;
      return { kind: "ok", sheet: reprojectSheet(current, {
        inventory: [{ ...wand, copy: { charges: { current: remaining, max: 3 } } }],
        revisions: { ...current.revisions, inventory: current.revisions.inventory + 1 },
      }) };
    },
  });
  const counter = { name: "Wand of Sparks charges remaining" };
  expect(screen.getByRole("status", counter)).toHaveTextContent("3 / 3");
  await user.click(screen.getByRole("button", { name: "Spend one Wand of Sparks charges use (pip 3)" }));
  expect(await screen.findByText("2 / 3")).toBeVisible();
  await chooseAction(user, "Wand of Sparks", "Set charges");
  const form = within(screen.getByRole("form", { name: "Set charges for Wand of Sparks" }));
  const input = form.getByRole("spinbutton", { name: "Current charges" });
  await user.clear(input);
  await user.type(input, "1");
  await user.click(form.getByRole("button", { name: "Apply" }));
  expect(await screen.findByText("1 / 3")).toBeVisible();
  expect(screen.queryByRole("form", { name: "Set charges for Wand of Sparks" })).not.toBeInTheDocument();
  expect(recorder.runs).toEqual([
    { kind: "spendCharge", rowId: wand.rowId, amount: 1, expected: { inventory: sheet.revisions.inventory } },
    { kind: "setCharges", rowId: wand.rowId, current: 1, expected: { inventory: sheet.revisions.inventory + 1 } },
  ]);
});

test("a copy whose charges are rolled asks for that number, which is then its maximum", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<GearTab layout="compact" />, { sheet: reprojectSheet(gearHeavyNeris, { inventory: [{ rowId: "blade", itemId: 791, name: "Blade", quantity: 1, chargeRoll: "1d8 + 1" }] }),
    providers: { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } } });
  await chooseAction(user, "Blade", "Set charges");
  const form = within(screen.getByRole("form", { name: "Set charges for Blade" }));
  expect(form.getByRole("button", { name: "Apply" })).toBeDisabled();
  await user.type(form.getByRole("spinbutton", { name: "Charges rolled (1d8 + 1)" }), "5");
  await user.click(form.getByRole("button", { name: "Apply" }));
  expect(await screen.findByRole("status", { name: "Blade charges remaining" })).toHaveTextContent("5 / 5");
  expect(recorder.runs).toMatchObject([{ kind: "setCharges", current: 5, rolled: true }]);

  // Mistyped: the same control takes the number again, up or down. Counting alone leaves the maximum.
  const enter = async (value: string, correct: boolean) => {
    await chooseAction(user, "Blade", "Set charges");
    const again = within(screen.getByRole("form", { name: "Set charges for Blade" }));
    if (correct) await user.click(again.getByRole("checkbox", { name: "Correct what was rolled" }));
    const input = again.getByRole("spinbutton");
    await user.clear(input);
    await user.type(input, value);
    await user.click(again.getByRole("button", { name: "Apply" }));
  };
  const shown = (text: string) => waitFor(() => expect(screen.getByRole("status", { name: "Blade charges remaining" })).toHaveTextContent(text));
  await enter("7", true);
  await shown("7 / 7");
  await enter("3", true);
  await shown("3 / 3");
  await enter("2", false);
  await shown("2 / 3");
});

test("a rule/eligibility conflict shows its real reason without claiming a concurrent edit", async () => {
  const { conflictMessage } = await import("../useCommand.js");
  expect(conflictMessage("Cannot attune to two copies of the same item.", "1 of 3 attunement slots used.", "eligibility"))
    .toBe("Cannot attune to two copies of the same item. 1 of 3 attunement slots used.");
  expect(conflictMessage("The character has changed.", "2 of 3 left.", "stale"))
    .toBe("Changed elsewhere, so this was not applied. The character has changed. 2 of 3 left.");
});

describe("Item effects on gear rows", () => {
  const runeBlade = (patch: Partial<PcInventoryRow> = {}): PcInventoryRow => ({
    rowId: "r-blade", name: "Rune Blade", quantity: 1, itemId: 40, item: { name: "Rune Blade", source: "IRONVALE", category: "melee weapon", rarity: "uncommon" },
    rules: {
      category: "melee weapon",
      weapon: { damage: { dice: "1d8", type: "slashing" }, weaponCategory: "martial" },
      effects: [...weaponBonus(1)],
    },
    ...patch,
  });
  const cloak: PcInventoryRow = {
    rowId: "r-cloak", name: "Cloak of Protection", quantity: 1, itemId: 41, item: { name: "Cloak of Protection", source: "XDMG", category: "wondrous item", rarity: "uncommon" },
    attunement: {}, copy: { attuned: true },
    rules: { category: "wondrous item", requiresAttunement: true, effects: [{ kind: "add", to: "ac", amount: 1 }, { kind: "add", to: "save", amount: 1 }] },
  };
  const wand: PcInventoryRow = {
    rowId: "r-wand", name: "Wand of Fire", quantity: 1, itemId: 42, item: { name: "Wand of Fire", source: "IRONVALE", category: "wand", rarity: "rare" },
    copy: { charges: { current: 7, max: 7 } },
    rules: {
      category: "wand",
      effects: [
        { kind: "spell", name: "Fireball", spellId: 12, cost: { kind: "charges", amount: 3 }, requires: "carried" },
        { kind: "spell", name: "Burning Hands", cost: { kind: "perRest", uses: 1, rest: "long" }, requires: "carried" },
      ],
    },
  };
  const hiddenRing: PcInventoryRow = { rowId: "r-hidden", name: "Odd ring", quantity: 1, itemId: 43, item: { name: "Odd ring", source: "IRONVALE", hidden: true } };
  const effectsSheet = (rows: PcInventoryRow[]) => reprojectSheet(gearHeavyNeris, { inventory: rows });

  beforeEach(() => {
    server.use(http.get("/api/dnd5e/items/:id", ({ params }) => json({
      item: {
        id: Number(params.id), kind: "concrete", origin: "homebrew", name: "Wand of Fire", source: "IRONVALE", rarity: "rare",
        requiresAttunement: false, aliases: [], details: { charges: 7, recharge: "dawn", rechargeAmount: "1d6 + 1" },
      },
    })));
  });

  test("equipping sends the flag in the whole-list save and keeps the other rows' flags", async () => {
    const user = userEvent.setup();
    const saves: DnD5eInventoryReplacement[] = [];
    const shield: PcInventoryRow = { rowId: "r-shield", name: "Shield", quantity: 1, equipped: true, rules: { category: "shield" } };
    renderGear(effectsSheet([runeBlade(), shield]), { inventoryEdit: makeInventoryEdit(async replacement => void saves.push(replacement)) });

    const toggle = within(row("Rune Blade")).getByRole("button", { name: "Equip Rune Blade" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(within(row("Shield")).getByRole("button", { name: "Equip Shield" })).toHaveAttribute("aria-pressed", "true");
    await user.click(toggle);
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0].items.find(entry => entry.rowId === "r-blade")).toMatchObject({ itemId: 40, equipped: true });
    expect(saves[0].items.find(entry => entry.rowId === "r-shield")).toMatchObject({ equipped: true });
  });

  test("the equip preview explains missing training before the player puts armor or a shield on", () => {
    const build = structuredClone(gearHeavyNeris.build);
    for (const { origin } of build.classes) Object.assign(origin, { book: "XPHB", catalogRevision: 1 });
    build.training.armor = ["Light"];
    renderGear(reprojectSheet(gearHeavyNeris, { build, inventory: [
      { rowId: "r-shield", name: "Shield", quantity: 1, rules: { category: "shield", effects: [{ kind: "add", to: "ac", amount: 2 }] } },
      { rowId: "r-mail", name: "Mail", quantity: 1, rules: { category: "heavy armor" } },
      { rowId: "r-chain", name: "Elven Chain", quantity: 1, rules: { category: "heavy armor", armorTraining: true } },
    ] }));
    expect(row("Shield")).toHaveTextContent("No AC bonus without Shield training");
    expect(row("Shield")).not.toHaveTextContent("+2");
    expect(row("Mail")).toHaveTextContent("No spellcasting, Disadvantage");
    expect(row("Elven Chain")).not.toHaveTextContent("No spellcasting");
  });

  test("Monk gear can be worn even without a generic item effect, and shows what else it needs", async () => {
    const user = userEvent.setup();
    const saves: DnD5eInventoryReplacement[] = [];
    const rows: PcInventoryRow[] = [
      { rowId: "r-belt", name: "Belt", itemId: 61, quantity: 1, attunement: {}, copy: { attuned: true },
        rules: { category: "wondrous item", monkGear: { kind: "belt", bonus: 2 } } },
      { rowId: "r-claw", name: "Tattoo", itemId: 62, quantity: 1, equipped: true, attunement: {},
        rules: { category: "wondrous item", monkGear: { kind: "tattoo" } } },
      { rowId: "r-wraps", name: "Wraps", itemId: 63, quantity: 1, equipped: true,
        rules: { category: "wondrous item", effects: [{ kind: "add", to: "attack", amount: 3, only: { with: ["unarmed"] } }] } },
      { rowId: "r-arrows", name: "+1 Arrows", itemId: 64, quantity: 12,
        rules: { category: "ammunition", effects: [{ kind: "add", to: "attack", amount: 1, only: { with: ["rangedWeapon"] }, when: "fired with it", requires: "carried" }] } },
      hiddenRing,
    ];
    renderGear(reprojectSheet(gearHeavyNeris, { build: held(12), inventory: rows }),
      { inventoryEdit: makeInventoryEdit(async replacement => void saves.push(replacement)) });
    expect(row("Belt")).toHaveTextContent("When equipped: +2 to Monk save DC");
    expect(row("Tattoo")).toHaveTextContent("When attuned: Eldritch Maul once per dawn");
    expect(row("Wraps")).toHaveTextContent("Gives Attack +3 with an Unarmed Strike");
    // Ammunition works from the bag.
    expect(row("+1 Arrows")).toHaveTextContent("Gives Attack +1 with a ranged weapon, fired with it");
    expect(within(row("+1 Arrows")).queryByRole("button", { name: /^Equip/ })).not.toBeInTheDocument();
    expect(within(row("Odd ring")).queryByRole("button", { name: "Equip Odd ring" })).not.toBeInTheDocument();
    await user.click(within(row("Belt")).getByRole("button", { name: "Equip Belt" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0].items.find(entry => entry.rowId === "r-belt")).toMatchObject({ itemId: 61, equipped: true });
  });

  test("the contributes line names each active bonus, says what waits for equipping, and a hidden item says nothing", () => {
    renderGear(effectsSheet([runeBlade(), cloak, hiddenRing]));
    expect(row("Cloak of Protection")).toHaveTextContent("Gives AC +1 · +1 to saving throws");
    expect(row("Rune Blade")).toHaveTextContent("When equipped: Attack and damage +1 with this weapon");
    expect(within(row("Rune Blade")).queryByText(/^Gives/)).not.toBeInTheDocument();
    expect(row("Odd ring")).not.toHaveTextContent(/Gives|When equipped|When attuned/);
    // One of them ends with the grip and the other with the item, so they are two.
    cleanup();
    const [attack, damage] = weaponBonus(1);
    const blade = runeBlade({ equipped: true });
    renderGear(effectsSheet([{ ...blade, rules: { ...blade.rules, effects: [{ ...attack, requires: "carried" }, damage] } }]));
    expect(row("Rune Blade")).toHaveTextContent("Gives Attack +1 with this weapon · Damage +1 with this weapon");
    cleanup();
    renderGear(effectsSheet([runeBlade()]));
    // Read-only viewers see the effects too, without the equip control.
    expect(within(row("Rune Blade")).queryByRole("button", { name: "Equip Rune Blade" })).not.toBeInTheDocument();
  });

  test("Add attack puts the equipped weapon into the build once, without the bonus the sheet adds, and Play shows its total", async () => {
    const user = userEvent.setup();
    const sheet = effectsSheet([runeBlade({ equipped: true })]);
    const { recorder } = renderGear(sheet);
    expect(row("Rune Blade")).toHaveTextContent("Gives Attack and damage +1 with this weapon");

    await user.click(within(row("Rune Blade")).getByRole("button", { name: "Add attack: Rune Blade" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const { build, expectedRevision } = recorder.saves[0];
    expect(expectedRevision).toBe(sheet.revisions.build);
    expect(build.attacks).toHaveLength(sheet.build.attacks.length + 1);
    const added = build.attacks.at(-1)!;
    expect(added).toMatchObject({ id: "item:r-blade", name: "Rune Blade", followsItem: 40, roll: { kind: "attack" } });
    expect(added.roll).not.toHaveProperty("adjustment");
    const [suggested] = sheet.calculated.suggestedAttacks;
    expect(reprojectSheet(sheet, { build }).calculated.attacks.at(-1)).toMatchObject({ rollValue: suggested.rollValue, damageValues: suggested.damageValues });
    expect(added).not.toHaveProperty("rollValue");
    expect(added).not.toHaveProperty("rowId");
    expect(await within(row("Rune Blade")).findByText("Its attack is in your Actions.")).toBeVisible();
    expect(within(row("Rune Blade")).queryByRole("button", { name: /(Add|Update) attack/ })).not.toBeInTheDocument();
  });

  describe("an attack copied before attacks followed their item", () => {
    /** The Rune Blade as it was copied with the +1 it then had, renamed and linked by the player, before a second attack. */
    const copied = (row: PcInventoryRow, feature?: PcFeatureId): PcSheet => {
      const sheet = effectsSheet([row]);
      const { stored } = effectsSheet([runeBlade({ equipped: true })]).calculated.suggestedAttacks[0];
      const plain = { ...stored };
      delete plain.followsItem;
      const copy: PcAttack = {
        ...plain, name: "Old Faithful", notes: "Hums", featureId: feature, roll: { ...plain.roll, adjustment: 1 } as PcAttack["roll"],
        damage: [{ ...plain.damage[0], flat: 1 }],
      };
      return reprojectSheet(sheet, { build: { ...sheet.build, attacks: [copy, ...sheet.build.attacks] } });
    };
    const plus = (amount: number) => runeBlade({ equipped: true, rules: { ...runeBlade().rules, effects: [...weaponBonus(amount)] } });
    const shown = (sheet: PcSheet) => {
      const attack = sheet.calculated.attacks.find(entry => entry.id === "item:r-blade")!;
      return `${Number(attack.rollValue) < 0 ? "" : "+"}${attack.rollValue} to hit, ${attack.damageValues[0].expression}`;
    };

    test("says nothing while its numbers are the weapon's", () => {
      renderGear(copied(plus(1)));
      expect(row("Rune Blade")).toHaveTextContent("Its attack is in your Actions.");
      expect(screen.queryByRole("button", { name: /Update attack/ })).not.toBeInTheDocument();
    });

    test("names both numbers when they differ, and the button brings it up to date in its place with its name, notes and feature", async () => {
      const user = userEvent.setup();
      const linked = gearHeavyNeris.build.features[0].id;
      const sheet = copied(plus(3), linked);
      const { recorder } = renderGear(sheet);
      const { rollValue, damageValues } = sheet.calculated.suggestedAttacks[0];
      expect(row("Rune Blade")).toHaveTextContent(`in your Actions with ${shown(sheet)}. The weapon now has +${rollValue} to hit, ${damageValues[0].expression}.`);
      expect(recorder.saves).toEqual([]);

      await user.click(screen.getByRole("button", { name: "Update attack: Rune Blade" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      const { build } = recorder.saves[0];
      expect(build.attacks.map(attack => attack.id)).toEqual(sheet.build.attacks.map(attack => attack.id));
      expect(build.attacks[0]).toMatchObject({ followsItem: 40, name: "Old Faithful", notes: "Hums", featureId: linked });
      expect(build.attacks.slice(1)).toEqual(sheet.build.attacks.slice(1));
      expect(shown(reprojectSheet(sheet, { build }))).toBe(`+${rollValue} to hit, ${damageValues[0].expression}`);
      await waitFor(() => expect(screen.queryByRole("button", { name: /Update attack/ })).not.toBeInTheDocument());
    });

    test("the player's damage type and fixed total stay: neither is a difference, and the button keeps both", async () => {
      const user = userEvent.setup();
      const own = (sheet: PcSheet) => reprojectSheet(sheet, { build: { ...sheet.build, attacks: sheet.build.attacks.map((attack, index) => index ? attack : {
        ...attack, roll: { ...attack.roll, override: 9 } as PcAttack["roll"], damage: [{ ...attack.damage[0], type: "fire" }],
      }) } });
      const same = renderGear(own(copied(plus(1))));
      expect(row("Rune Blade")).toHaveTextContent("Its attack is in your Actions.");
      same.unmount();

      const sheet = own(copied(plus(3)));
      const { recorder } = renderGear(sheet);
      expect(row("Rune Blade")).toHaveTextContent(/with \+9 to hit, 1d8\S*\. The weapon now has \+9 to hit, 1d8/);
      await user.click(screen.getByRole("button", { name: "Update attack: Rune Blade" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      expect(recorder.saves[0].build.attacks[0]).toMatchObject({ roll: { override: 9 }, damage: [{ type: "fire" }] });
    });

    test("a row linked to another weapon says so, and the button adopts that weapon", async () => {
      const user = userEvent.setup();
      const first = effectsSheet([runeBlade({ equipped: true })]);
      const { stored } = first.calculated.suggestedAttacks[0];
      const bow = runeBlade({ equipped: true, itemId: 77, rules: {
        category: "ranged weapon", weapon: { damage: { dice: "1d8", type: "piercing" }, weaponCategory: "martial", range: "150/600 ft" },
      } });
      const sheet = reprojectSheet(effectsSheet([bow]), { build: { ...first.build, attacks: [stored] } });
      const { recorder } = renderGear(sheet);
      expect(row("Rune Blade")).toHaveTextContent(/from the item linked before, with .*slashing\. This weapon has .*piercing, 150\/600 ft\./);
      await user.click(screen.getByRole("button", { name: "Update attack: Rune Blade" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      expect(recorder.saves[0].build.attacks[0]).toMatchObject({ followsItem: 77, range: "150/600 ft", roll: { ability: "dex" }, damage: [{ type: "piercing" }] });
      await waitFor(() => expect(screen.queryByRole("button", { name: /Update attack/ })).not.toBeInTheDocument());
    });

    test("a pact weapon mark is no difference, and a viewer who cannot edit the build gets no button", () => {
      const sheet = copied(plus(1));
      const pact: PcFeature = { id: "pact" as PcFeatureId, name: "Pact", category: "class", choices: [], paragraphs: [], source: { name: "Pact", applied: ["effect.weapon=pactBlade"] } };
      const marked = reprojectSheet(sheet, { build: { ...sheet.build, features: [...sheet.build.features, pact], pactWeaponId: "item:r-blade" as PcAttackId } });
      // The mark counts on the copy: Charisma, which the suggestion alone does not have.
      expect(marked.calculated.attacks[0].rollValue).not.toBe(marked.calculated.suggestedAttacks[0].rollValue);
      const view = renderGear(marked);
      expect(screen.queryByRole("button", { name: /Update attack/ })).not.toBeInTheDocument();
      view.unmount();

      const old = copied(plus(3));
      renderGear({ ...old, context: readOnlyContext() });
      expect(row("Rune Blade")).toHaveTextContent("The weapon now has");
      expect(screen.queryByRole("button", { name: /Update attack/ })).not.toBeInTheDocument();
    });
  });

  test("a spell the item casts at once does not warn of the concentration that its own long casting would end", () => {
    const beads = (timing?: "bonus action"): PcInventoryRow => ({ rowId: "r-beads", name: "Beads", quantity: 1, equipped: true, rules: { category: "wondrous item", effects: [{ kind: "spell", name: "Wind Walk", ...(timing && { timing }), cost: { kind: "atWill" } }] } });
    const show = (row: PcInventoryRow) => renderSheet(<SpellCatalogContext.Provider value={() => ({ preview: null, prefetch: () => {}, casting: { level: 6, concentration: false, castingTime: "1 minute" } })}><GearTab layout="compact" /></SpellCatalogContext.Provider>,
      { sheet: reprojectSheet(gearHeavyNeris, { context: boundNeris.context, inventory: [row] }), providers: { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } } });
    const warning = /End the previous concentration/;
    const { unmount } = show(beads());
    expect(row("Beads")).toHaveTextContent(warning);
    unmount();
    show(beads("bonus action"));
    expect(row("Beads")).not.toHaveTextContent(warning);
  });

  test("casting an item spell pays its cost: charges from the row, or one use of its pool; the recharge rule shows", async () => {
    const user = userEvent.setup();
    const sheet = effectsSheet([wand]);
    const { recorder } = renderGear(sheet);
    const wandRow = row("Wand of Fire");
    expect(wandRow).toHaveTextContent("Fireball");
    expect(wandRow).toHaveTextContent("3 charges");
    expect(wandRow).toHaveTextContent("once per long rest · 1 / 1 left");
    expect(await within(wandRow).findByText("Recharges 1d6 + 1 at dawn")).toBeVisible();

    await user.click(within(wandRow).getByRole("button", { name: "Cast Fireball from Wand of Fire" }));
    await waitFor(() => expect(recorder.runs).toHaveLength(1));
    expect(recorder.runs[0]).toEqual({
      kind: "castItem", rowId: "r-wand", name: "Fireball", payment: { kind: "charges", amount: 3 }, expected: sheet.revisions,
    });
    await waitFor(() => expect(within(row("Wand of Fire")).getByRole("status", { name: "Wand of Fire charges remaining" })).toHaveTextContent("4 / 7"));

    const pool = sheet.calculated.itemSpells[0].spells[1].poolId;
    await user.click(within(row("Wand of Fire")).getByRole("button", { name: "Cast Burning Hands from Wand of Fire" }));
    await waitFor(() => expect(recorder.runs).toHaveLength(2));
    expect(recorder.runs[1]).toMatchObject({ kind: "castItem", name: "Burning Hands", payment: { kind: "perRest", poolId: pool } });
    expect(await within(row("Wand of Fire")).findByText(/once per long rest · 0 \/ 1 left/)).toBeVisible();
    expect(within(row("Wand of Fire")).getByRole("button", { name: "Cast Burning Hands from Wand of Fire" })).toBeDisabled();
  });

  test("inside the modal sheet, a row's menu, a coin and the link picker open within the modal so a tap reaches them", async () => {
    const user = userEvent.setup();
    renderSheet(
      <Dialog isOpen onClose={() => {}} title="Neris sheet"><GearTab layout="compact" inventoryEdit={makeInventoryEdit()} /></Dialog>,
      { sheet: effectsSheet([cloak, runeBlade()]), providers: { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } } },
    );
    const modal = screen.getByRole("dialog", { name: "Neris sheet" });
    await user.click(within(row("Cloak of Protection")).getByRole("button", { name: "More actions for Cloak of Protection" }));
    expect(within(modal).getByRole("menuitem", { name: "End attunement" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(within(purse()).getByRole("button", { name: /Gold: 74 GP/ }));
    expect(within(modal).getByRole("dialog", { name: "Gold pieces" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await chooseAction(user, "Rune Blade", "Edit item");
    await user.click(screen.getByRole("button", { name: /Change catalog link/ }));
    expect(within(modal).getByRole("dialog", { name: "Choose a catalog item for Rune Blade" })).toBeInTheDocument();
  });

  test("an item the GM shows to players appears when Gear opens or the page is looked at again", async () => {
    const shown: PcInventoryRow = { ...hiddenRing, name: "Odd ring", item: { name: "Ring of Warding", source: "IRONVALE" }, copy: { attuned: true }, attunement: {},
      rules: { requiresAttunement: true, effects: [{ kind: "add", to: "ac", amount: 1 }] } };
    let stored = effectsSheet([hiddenRing]);
    const { recorder } = renderSheet(<GearTab layout="wide" />, {
      sheet: stored, refresh: () => stored, providers: { user: { id: 2, username: "player", isGm: false, createdAt: "", lastLogin: "" } },
    });
    await waitFor(() => expect(recorder.refreshes).toBe(1));
    expect(row("Odd ring")).not.toHaveTextContent(/Gives/);

    stored = effectsSheet([shown]);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await waitFor(() => expect(inventory()).toHaveTextContent("Gives AC +1"));
    } finally {
      visibility.mockRestore();
    }
  });

  test("an item spell that cannot be cast stays listed with the reason and a disabled Cast", () => {
    const staff: PcInventoryRow = {
      rowId: "r-staff", name: "Staff of Frost", quantity: 1, itemId: 46, item: { name: "Staff of Frost", source: "IRONVALE", category: "staff", rarity: "rare" },
      equipped: true, attunement: {}, copy: { charges: { current: 0, max: 10 } },
      rules: { category: "staff", requiresAttunement: true, effects: [{ kind: "spell", name: "Cone of Cold", cost: { kind: "charges", amount: 5 } }] },
    };
    const emptyWand: PcInventoryRow = { ...wand, copy: { charges: { current: 1, max: 7 } } };
    renderGear(effectsSheet([staff, emptyWand]));
    const cone = within(row("Staff of Frost")).getByRole("button", { name: "Cast Cone of Cold from Staff of Frost" });
    expect(cone).toBeDisabled();
    expect(cone).toHaveAccessibleDescription("Needs attunement");
    const fireball = within(row("Wand of Fire")).getByRole("button", { name: "Cast Fireball from Wand of Fire" });
    expect(fireball).toBeDisabled();
    expect(fireball).toHaveAccessibleDescription("Not enough charges left");
    expect(within(row("Wand of Fire")).getByRole("button", { name: "Cast Burning Hands from Wand of Fire" })).toBeEnabled();
  });

  test("the Driftglobe emits light without a spell attack, spellcasting or any charge for its ordinary light", async () => {
    const user = userEvent.setup();
    const globe: PcInventoryRow = {
      rowId: "globe", name: "Driftglobe", itemId: 49, quantity: 1,
      item: { name: "Driftglobe", source: "XDMG", category: "wondrous item", rarity: "uncommon" },
      rules: { directMagic: "driftglobe", effects: [
        { kind: "spell", name: "Light", cost: { kind: "atWill" } },
        { kind: "spell", name: "Daylight", cost: { kind: "perRest", uses: 1, rest: "dawn" } },
      ] },
    };
    const { recorder } = renderGear(effectsSheet([globe]));
    const effects = within(row("Driftglobe")).getByRole("region", { name: "Effects from Driftglobe" });
    expect(effects).toHaveTextContent("Command within 60 ft.");
    expect(effects).not.toHaveTextContent(/attack|save DC|Cast/);
    expect(within(effects).getAllByRole("button")).toHaveLength(1);
    await user.click(within(effects).getByRole("button", { name: "Use Daylight from Driftglobe" }));
    await waitFor(() => expect(recorder.runs).toHaveLength(1));
    expect(recorder.runs[0]).toMatchObject({ rowId: "globe", payment: { kind: "perRest" } });
    await waitFor(() => expect(within(row("Driftglobe")).getByRole("button", { name: "Use Daylight from Driftglobe" })).toBeDisabled());
  });

  test("item spell rows keep their own rolls and only ready items allow at-will casting", async () => {
    const user = userEvent.setup();
    const own = effectsSheet([wand]).calculated.itemSpells[0];
    const attack = `attack +${own.attack}`;
    const atWill = { cost: { kind: "atWill" }, requires: "carried" } as const;
    const holding = (rowId: string, name: string, effects: NonNullable<PcInventoryRow["rules"]>["effects"]): PcInventoryRow =>
      ({ rowId, name, quantity: 1, itemId: 47, item: { name, source: "IRONVALE", category: "staff", rarity: "rare" }, rules: { category: "staff", effects } });
    const { recorder } = renderGear(effectsSheet([
      wand,
      holding("r-mixed", "Mixed Staff", [
        { kind: "spell", name: "Hold Person", saveDc: 12, ...atWill }, { kind: "spell", name: "Ray of Frost", ...atWill },
      ]),
      holding("r-fixed", "Fixed Staff", [{ kind: "spell", name: "Ice Knife", saveDc: 13, attackBonus: 5, ...atWill }]),
      holding("r-waiting", "Waiting Staff", [{ kind: "spell", name: "Banishment", saveDc: 20, cost: { kind: "atWill" }, requires: "equipped" }]),
    ]));
    const spells = (item: string) => within(row(item)).getByRole("region", { name: `Spells from ${item}` });
    const line = (item: string, spell: string) => within(spells(item)).getByText(spell).closest("li");

    expect(within(spells("Wand of Fire")).getByText(`· ${attack}, save DC ${own.dc}`)).toBeVisible();
    expect(within(spells("Mixed Staff")).getByText(`· ${attack}, save DC ${own.dc} unless noted`)).toBeVisible();
    expect(line("Mixed Staff", "Hold Person")).toHaveTextContent("save DC 12 · at will");
    expect(line("Mixed Staff", "Ray of Frost")).not.toHaveTextContent("DC");
    expect(line("Fixed Staff", "Ice Knife")).toHaveTextContent("attack +5 · save DC 13");
    expect(spells("Fixed Staff")).not.toHaveTextContent(`DC ${own.dc}`);
    expect(spells("Fixed Staff")).not.toHaveTextContent(attack);
    expect(line("Waiting Staff", "Banishment")).toHaveTextContent("save DC 20");
    expect(within(spells("Waiting Staff")).getByRole("button", { name: "Cast Banishment from Waiting Staff" })).toBeDisabled();
    await user.click(within(spells("Mixed Staff")).getByRole("button", { name: "Cast Ray of Frost from Mixed Staff" }));
    await waitFor(() => expect(recorder.runs).toHaveLength(1));
    expect(recorder.runs[0]).toMatchObject({
      kind: "castItem", name: "Ray of Frost", rowId: "r-mixed", payment: { kind: "atWill" },
    });
  });

  test("an item in a category the GM registered groups under that term's label", async () => {
    server.use(http.get("/api/dnd5e/vocabulary", () => json({
      terms: [{ kind: "itemCategory", code: "focus", label: "Spellcasting focus", builtIn: false, position: 30 }],
    })));
    renderGear(effectsSheet([
      { rowId: "r-orb", name: "Crystal Orb", quantity: 1, itemId: 44, item: { name: "Crystal Orb", source: "IRONVALE", category: "focus", rarity: "none" } },
      { rowId: "r-odd", name: "Odd stone", quantity: 1, itemId: 45, item: { name: "Odd stone", source: "IRONVALE", category: "pebble", rarity: "none" } },
    ]));
    expect(await within(inventory()).findByRole("heading", { name: "Spellcasting focus" })).toBeVisible();
    expect(within(inventory()).getByRole("region", { name: "Spellcasting focus" })).toHaveTextContent("Crystal Orb");
    expect(within(inventory()).getByRole("region", { name: "Custom & unclassified" })).toHaveTextContent("Odd stone");
  });
});

test("the player's encounter sheet lists equipped gear and the pack ahead of the purse and attunement", () => {
  const [first, ...rest] = gearHeavyNeris.inventory.items;
  const sheet = reprojectSheet(gearHeavyNeris, { inventory: [{ ...first, equipped: true }, ...rest.map(item => ({ ...item, equipped: false }))] });
  renderSheet(<PlayerReaderContext.Provider value><GearTab layout="compact" /></PlayerReaderContext.Provider>, { sheet });
  const headings = screen.getAllByRole("heading").map(heading => heading.textContent ?? "");
  const at = (name: RegExp) => headings.findIndex(text => name.test(text));
  expect(at(/^Equipped/)).toBeGreaterThanOrEqual(0);
  expect(at(/^Pack/)).toBeGreaterThan(at(/^Equipped/));
  expect(at(/^Purse/)).toBeGreaterThan(at(/^Pack/));
  expect(at(/^Attunement/)).toBeGreaterThan(at(/^Pack/));
  expect(screen.getByText("Manage inventory in Compendium.")).toBeInTheDocument();
});

test("an equipped row says so only where its group does not", async () => {
  const [first, second] = gearHeavyNeris.inventory.items;
  const sheet = reprojectSheet(gearHeavyNeris, { inventory: [{ ...first, equipped: true }, { ...second, equipped: false }] });
  renderSheet(<PlayerReaderContext.Provider value><GearTab layout="compact" /></PlayerReaderContext.Provider>, { sheet });
  const marked = () => within(inventory()).getAllByRole("listitem").filter(row => /Equipped/.test(row.textContent ?? ""));
  expect(within(inventory()).getAllByRole("listitem")).toHaveLength(2);
  expect(marked()).toEqual([]);

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^Gear view/ }));
  await user.click(screen.getByRole("menuitem", { name: "Ungrouped" }));
  expect(marked()).toHaveLength(1);
  expect(marked()[0]).toHaveTextContent(first.name);
});

test.each([false, true])("the one damage type of a dragon's weapon is chosen in Gear, changed and taken back (player's phone: %s)", async player => {
  const user = userEvent.setup();
  if (player) installMatchMedia(375, { pointer: "coarse" });
  const bow: PcInventoryRow = { rowId: "r-bow", itemId: 12, name: "Dragon Bow", quantity: 1, equipped: true, rules: { category: "ranged weapon",
    effects: [{ kind: "add", to: "damage", amount: { count: 1, sides: 6 }, types: ["cold", "fire"], only: { with: ["this"] }, fixed: true }] } };
  const flail: PcInventoryRow = { ...bow, rowId: "r-flail", name: "Flail", rules: { ...bow.rules, effects: bow.rules!.effects!.map(({ fixed: _fixed, ...effect }) => effect) } };
  const { recorder } = renderSheet(<PlayerReaderContext.Provider value={player}><GearTab layout="compact" /></PlayerReaderContext.Provider>, {
    sheet: reprojectSheet(gearHeavyNeris, { inventory: [bow, flail] }), providers: { user: { id: 1, username: "gm", isGm: !player, createdAt: "", lastLogin: "" } } });
  const choice = screen.getByRole("combobox", { name: "Damage type of Dragon Bow" }), row = within(choice.closest("li")!);
  expect(choice).toHaveDisplayValue("ask at every hit");
  expect(screen.queryByRole("combobox", { name: "Damage type of Flail" })).not.toBeInTheDocument();
  expect(row.getByText("Damage +1d6 Cold or Fire with this weapon, one of them for each copy")).toBeVisible();
  for (const [option, text] of [["Fire", "Damage +1d6 Fire with this weapon"], ["Cold", "Damage +1d6 Cold with this weapon"], ["ask at every hit", /one of them for each copy/]] as const) {
    await user.selectOptions(choice, option);
    expect(await row.findByText(text)).toBeVisible();
    expect(choice).toHaveDisplayValue(option);
  }
  expect(recorder.runs.map(run => run.kind === "setDamageType" && run.damageType)).toEqual(["fire", "cold", undefined]);
});

const dragonBow = (types: string[], rest: Partial<PcInventoryRow> = {}): PcInventoryRow => ({
  rowId: "r-bow", itemId: 12, item: { name: "Dragon Bow", source: "IRONVALE", rarity: "rare" }, name: "Dragon Bow", quantity: 1, attunement: {},
  rules: { category: "ranged weapon", effects: types.length ? [{ kind: "add", to: "damage", amount: { count: 1, sides: 6 }, types, only: { with: ["this"] }, fixed: true }] : [] }, ...rest });
const gmUser = { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } };

test("no damage type is chosen while attuning splits the stack, and then it goes to the copy it was chosen for", async () => {
  const user = userEvent.setup();
  const answer = deferred<void>();
  const { recorder } = renderSheet(<GearTab layout="wide" />, {
    sheet: reprojectSheet(gearHeavyNeris, { inventory: [dragonBow(["cold", "fire"], { quantity: 2, equipped: true })] }), providers: gmUser,
    run: async (command, current) => {
      if (command.kind === "attune") await answer.promise;
      return applyLocally(current, command, { splitRowId: "r-split", itemRules: new Map(["r-bow", "r-split"].map(id => [id, { attunement: { identity: id } }])) });
    },
  });
  await chooseAction(user, "Dragon Bow", "Attune");
  await user.click(screen.getByRole("checkbox", { name: /Finished a short rest/ }));
  await user.click(screen.getByRole("button", { name: "Confirm attunement" }));
  const choices = () => screen.getAllByRole("combobox", { name: "Damage type of Dragon Bow" });
  await user.selectOptions(choices()[0], "Fire");
  expect(choices()[0]).toBeDisabled();
  await act(async () => answer.resolve());
  await waitFor(() => expect(choices()).toHaveLength(2));
  expect(choices().map(choice => (choice as HTMLSelectElement).value)).toEqual(["", ""]);

  const held = screen.getByText("Attuned", { selector: "li li, li *" }).closest("li")!;
  await user.selectOptions(within(held).getByRole("combobox"), "Fire");
  expect(await within(held).findByText("Damage +1d6 Fire with this weapon")).toBeVisible();
  expect(choices().map(choice => [choice.closest("li") === held, (choice as HTMLSelectElement).value])).toEqual([[false, ""], [true, "fire"]]);
  expect(recorder.runs).toMatchObject([{ kind: "attune" }, { kind: "setDamageType", rowId: "r-split", damageType: "fire" }]);
});

test.each([["no type", []], ["other types", ["acid", "cold"]]])("a chosen damage type is cleared after the item was edited to have %s, and the copy can be edited again", async (_, types) => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(gearHeavyNeris, { inventory: [dragonBow(["cold", "fire"])] });
  // Gear also reads the sheet again when it opens.
  let edited = false;
  const { recorder } = renderSheet(adapter => <>
    <GearTab layout="wide" inventoryEdit={makeInventoryEdit()} />
    <button type="button" onClick={() => void adapter.refresh()}>Refresh</button>
  </>, { sheet, providers: gmUser,
    refresh: current => !edited ? undefined : reprojectSheet(current, { inventory: current.inventory.items.map(item => ({ ...item, rules: dragonBow(types).rules })) }) });
  const choice = () => screen.queryByRole("combobox", { name: "Damage type of Dragon Bow" });
  const clear = () => screen.queryByRole("button", { name: "Clear the damage type of Dragon Bow" });
  await user.selectOptions(choice()!, "Fire");
  expect(choice()).toHaveDisplayValue("Fire");
  expect(clear()).not.toBeInTheDocument();

  edited = true;
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByText("Fire damage was chosen, but is not offered now.")).toBeVisible();
  expect(choice() !== null).toBe(types.length > 0);
  await chooseAction(user, "Dragon Bow", "Edit item");
  expect(screen.getByTitle("Catalog link and quantity stay fixed while attuned, charged or set to a damage type")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));

  await user.click(clear()!);
  await waitFor(() => expect(clear()).not.toBeInTheDocument());
  expect(recorder.runs.at(-1)).toEqual({ kind: "setDamageType", rowId: "r-bow", expected: { inventory: expect.any(Number) } });
  await chooseAction(user, "Dragon Bow", "Edit item");
  expect(screen.getByRole("spinbutton", { name: "Qty" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Detach catalog link" })).toBeEnabled();
});
