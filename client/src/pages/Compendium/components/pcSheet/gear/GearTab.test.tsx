import { act, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { useEffect, useState } from "react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ItemListResult, ItemRef, ItemSummary } from "shared/domain/dnd5e/item.js";
import type { DnD5eInventoryReplacement } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcInventoryRow, PcSheet } from "shared/DTO/pcSheets/types.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { ITEM_LISTS, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { InventoryConflictError } from "../../../api/inventoryApi.js";
import { attunementFullNeris, GEAR_IDS, gearHeavyNeris, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { PcSheetAdapterContext, type PcSheetAdapter } from "../adapter.js";
import { PlayerReaderContext } from "../ui/gmReader.js";
import { deferred, renderSheet } from "../testSupport/renderSheet.js";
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
      effects: [{ kind: "attack", attackBonus: 1, damageBonus: 1 }],
    },
    ...patch,
  });
  const cloak: PcInventoryRow = {
    rowId: "r-cloak", name: "Cloak of Protection", quantity: 1, itemId: 41, item: { name: "Cloak of Protection", source: "XDMG", category: "wondrous item", rarity: "uncommon" },
    attunement: {}, copy: { attuned: true },
    rules: { category: "wondrous item", requiresAttunement: true, effects: [{ kind: "armorClass", mode: "bonus", value: 1 }, { kind: "saves", bonus: 1 }] },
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

  test("the contributes line names each active bonus, says what waits for equipping, and a hidden item says nothing", () => {
    renderGear(effectsSheet([runeBlade(), cloak, hiddenRing]));
    expect(row("Cloak of Protection")).toHaveTextContent("Adds +1 to Armor Class · +1 to saving throws");
    expect(row("Rune Blade")).toHaveTextContent("When equipped: +1 to attack and damage rolls");
    expect(within(row("Rune Blade")).queryByText(/^Adds/)).not.toBeInTheDocument();
    expect(row("Odd ring")).not.toHaveTextContent(/Adds|When equipped|When attuned/);
    // Read-only viewers see the effects too, without the equip control.
    expect(within(row("Rune Blade")).queryByRole("button", { name: "Equip Rune Blade" })).not.toBeInTheDocument();
  });

  test("Add attack copies the equipped weapon's suggested attack into the build once", async () => {
    const user = userEvent.setup();
    const sheet = effectsSheet([runeBlade({ equipped: true })]);
    const { recorder } = renderGear(sheet);
    expect(row("Rune Blade")).toHaveTextContent("Adds +1 to attack and damage rolls");

    await user.click(within(row("Rune Blade")).getByRole("button", { name: "Add attack: Rune Blade" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const { build, expectedRevision } = recorder.saves[0];
    expect(expectedRevision).toBe(sheet.revisions.build);
    expect(build.attacks).toHaveLength(sheet.build.attacks.length + 1);
    const added = build.attacks.at(-1)!;
    expect(added).toMatchObject({ id: "item:r-blade", name: "Rune Blade", roll: { kind: "attack", adjustment: 1 } });
    expect(added).not.toHaveProperty("rollValue");
    expect(added).not.toHaveProperty("rowId");
    expect(await within(row("Rune Blade")).findByText("Its attack is in your Actions.")).toBeVisible();
    expect(within(row("Rune Blade")).queryByRole("button", { name: /Add attack/ })).not.toBeInTheDocument();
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
    expect(recorder.runs[0]).toEqual({ kind: "spendCharge", rowId: "r-wand", amount: 3, expected: { inventory: sheet.inventory.revision } });
    await waitFor(() => expect(within(row("Wand of Fire")).getByRole("status", { name: "Wand of Fire charges remaining" })).toHaveTextContent("4 / 7"));

    const pool = sheet.calculated.itemSpells[0].spells[1].poolId;
    await user.click(within(row("Wand of Fire")).getByRole("button", { name: "Cast Burning Hands from Wand of Fire" }));
    await waitFor(() => expect(recorder.runs).toHaveLength(2));
    expect(recorder.runs[1]).toMatchObject({ kind: "spendPool", poolId: pool, amount: 1 });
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
      rules: { requiresAttunement: true, effects: [{ kind: "armorClass", mode: "bonus", value: 1 }] } };
    let stored = effectsSheet([hiddenRing]);
    const { recorder } = renderSheet(<GearTab layout="wide" />, {
      sheet: stored, refresh: () => stored, providers: { user: { id: 2, username: "player", isGm: false, createdAt: "", lastLogin: "" } },
    });
    await waitFor(() => expect(recorder.refreshes).toBe(1));
    expect(row("Odd ring")).not.toHaveTextContent(/Adds/);

    stored = effectsSheet([shown]);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await waitFor(() => expect(inventory()).toHaveTextContent("Adds +1 to Armor Class"));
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

  test("an item's own save DC and attack bonus stand on their spells, and the character's numbers cover only the rest", () => {
    const own = effectsSheet([wand]).calculated.itemSpells[0];
    const attack = `attack +${own.attack}`;
    const atWill = { cost: { kind: "atWill" }, requires: "carried" } as const;
    const holding = (rowId: string, name: string, effects: NonNullable<PcInventoryRow["rules"]>["effects"]): PcInventoryRow =>
      ({ rowId, name, quantity: 1, itemId: 47, item: { name, source: "IRONVALE", category: "staff", rarity: "rare" }, rules: { category: "staff", effects } });
    renderGear(effectsSheet([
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
