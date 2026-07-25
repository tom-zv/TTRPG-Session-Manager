import { act, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { attunementFullNeris, GEAR_IDS, gearHeavyNeris, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { PcSheetAdapterContext, type PcSheetAdapter } from "../adapter.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { GearTab, type GearTabProps } from "./GearTab.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

function renderGear(sheet: PcSheet = gearHeavyNeris, props: Partial<GearTabProps> = {}) {
  return renderSheet(<GearTab layout="wide" {...props} />, { sheet });
}

const purse = () => screen.getByRole("region", { name: "Purse" });
const carried = () => screen.getByRole("region", { name: "Carried" });
const row = (name: string) => within(carried()).getByText(name, { selector: "span" }).closest("li") as HTMLElement;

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

describe("Carried rows", () => {
  test("search and filter chips narrow the carried list", async () => {
    const user = userEvent.setup();
    renderGear();
    const names = () => within(carried()).getAllByRole("listitem").map(item => item.querySelector("span")?.textContent);
    await user.click(within(carried()).getByRole("button", { name: "Attuned" }));
    expect(names()).toEqual(["Cloak of Protection", "Ring of Warmth"]);
    await user.click(within(carried()).getByRole("button", { name: "Charged" }));
    expect(names()).toEqual(["Wand of Magic Missiles"]);
    await user.click(within(carried()).getByRole("button", { name: "Equipped" }));
    expect(names()).toEqual(["Cloak of Protection"]);
    await user.click(within(carried()).getByRole("button", { name: "All" }));
    await user.type(within(carried()).getByRole("searchbox", { name: "Search carried items" }), "gold");
    expect(names()).toEqual(["Gold idol", "Pouch of gold coins"]);
    await user.type(within(carried()).getByRole("searchbox"), "zzz");
    expect(within(carried()).getByText("No carried items match.")).toBeInTheDocument();
  });

  test("Equip stays a visible one-click toggle while secondary actions live in the row menu", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    expect(within(row("Potion of Healing")).queryByRole("button", { name: /Consume/ })).not.toBeInTheDocument();
    await user.click(within(row("Bracers of Archery")).getByRole("button", { name: "Equip Bracers of Archery" }));
    expect(recorder.runs).toEqual([{ kind: "equip", rowId: GEAR_IDS.bracers, equipped: true, expected: { inventory: gearHeavyNeris.inventory.revision } }]);
    expect(await within(row("Bracers of Archery")).findByRole("button", { name: "Unequip Bracers of Archery" })).toBeInTheDocument();
  });

  test("only a row carrying the server's coin marker offers Transfer to purse, never one named like money", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    await user.click(within(row("Gold idol")).getByRole("button", { name: "More actions for Gold idol" }));
    expect(screen.queryByRole("menuitem", { name: /Transfer/ })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await chooseAction(user, "Pouch of gold coins", "Transfer to purse");
    const form = screen.getByRole("form", { name: "Transfer Pouch of gold coins to purse" });
    expect(within(form).getByRole("combobox", { name: "Denomination" })).toBeDisabled();
    const amount = within(form).getByRole("spinbutton", { name: "Coins to move" });
    expect(amount).toHaveFocus();
    await user.clear(amount);
    await user.type(amount, "5");
    await user.click(within(form).getByRole("button", { name: "Move to purse" }));
    expect(recorder.runs).toEqual([{
      kind: "transferCoin", rowId: GEAR_IDS.goldPouch, coin: "gp", amount: 5,
      expected: { play: gearHeavyNeris.revisions.play, inventory: gearHeavyNeris.inventory.revision },
    }]);
    expect(await within(purse()).findByRole("button", { name: /Gold: 79 GP/ })).toBeInTheDocument();
  });

  test.each([["Cancel", 0], ["a partial transfer", 1]])("closing the Transfer form by keyboard (%s) returns focus to the row's menu trigger", async (how, runs) => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    const trigger = within(row("Pouch of gold coins")).getByRole("button", { name: "More actions for Pouch of gold coins" });
    trigger.focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{End}");
    expect(screen.getByRole("menuitem", { name: "Transfer to purse" })).toHaveFocus();
    await user.keyboard("{Enter}");
    const form = screen.getByRole("form", { name: "Transfer Pouch of gold coins to purse" });
    const amount = within(form).getByRole("spinbutton", { name: "Coins to move" });
    expect(amount).toHaveFocus();
    await user.clear(amount);
    // Cancel: Tab past Move to purse to Cancel and press it. Transfer: Enter submits 5 GP.
    await user.type(amount, how === "Cancel" ? "5{Tab}{Tab}{Enter}" : "5{Enter}");
    await waitFor(() => expect(screen.queryByRole("form", { name: /Transfer/ })).not.toBeInTheDocument());
    expect(within(row("Pouch of gold coins")).getByRole("button", { name: "More actions for Pouch of gold coins" })).toHaveFocus();
    expect(recorder.runs).toHaveLength(runs);
    expect(within(purse()).getByRole("button", { name: runs ? /Gold: 79 GP/ : /Gold: 74 GP/ })).toBeInTheDocument();
  });

  test("transferring a whole row by keyboard moves focus to the carried search when the row disappears", async () => {
    const user = userEvent.setup();
    renderGear();
    await chooseAction(user, "Pouch of gold coins", "Transfer to purse");
    const amount = screen.getByRole("spinbutton", { name: "Coins to move" });
    expect(amount).toHaveValue(20);
    await user.type(amount, "{Enter}");
    expect(await within(purse()).findByRole("button", { name: /Gold: 94 GP/ })).toBeInTheDocument();
    expect(within(carried()).queryByText("Pouch of gold coins")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("searchbox", { name: "Search carried items" })).toHaveFocus());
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

  test("Edit inventory replaces the read-only list with the host editor until Done editing", async () => {
    const user = userEvent.setup();
    const { unmount } = renderGear();
    expect(screen.queryByRole("button", { name: "Edit inventory" })).not.toBeInTheDocument();
    unmount();
    renderGear(gearHeavyNeris, { inventoryEditor: <p>Host inventory editor</p> });
    await user.click(screen.getByRole("button", { name: "Edit inventory" }));
    expect(within(carried()).getByText("Host inventory editor")).toBeInTheDocument();
    expect(within(carried()).queryByText("Potion of Healing")).not.toBeInTheDocument();
    expect(within(carried()).queryByRole("list")).not.toBeInTheDocument();
    const done = screen.getByRole("button", { name: "Done editing" });
    expect(done).toHaveFocus();
    await user.click(done);
    expect(screen.queryByText("Host inventory editor")).not.toBeInTheDocument();
    expect(within(carried()).getByText("Potion of Healing")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit inventory" })).toHaveFocus();
  });

  test("a viewer without commands sees the gear without any actions", () => {
    renderGear(reprojectSheet(gearHeavyNeris, { context: readOnlyContext() }));
    expect(purse()).toHaveTextContent("94.92 GP equivalent");
    expect(within(purse()).queryByRole("button")).not.toBeInTheDocument();
    expect(within(carried()).queryByRole("button", { name: /^(Un)?[Ee]quip |More actions/ })).not.toBeInTheDocument();
    for (const pip of within(carried()).getAllByRole("button", { name: /charges use/ })) expect(pip).toBeDisabled();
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
