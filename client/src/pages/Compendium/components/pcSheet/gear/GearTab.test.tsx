import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { attunementFullNeris, GEAR_IDS, gearHeavyNeris, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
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
const row = (name: string) => screen.getByText(name, { selector: "span" }).closest("li") as HTMLElement;

async function openCoin(user: ReturnType<typeof userEvent.setup>, name: RegExp, amount: string) {
  await user.click(within(purse()).getByRole("button", { name }));
  const input = screen.getByRole("spinbutton", { name: /amount/ });
  await user.clear(input);
  await user.type(input, amount);
}

describe("Purse", () => {
  test("totals five denominations from integer copper", () => {
    renderGear();
    expect(purse()).toHaveTextContent("94.92 GP equivalent");
    expect(within(purse()).getByRole("button", { name: /Electrum: 0 EP/ })).toBeInTheDocument();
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

  test("a valid spend sends one command for that denomination with the play revision", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    await openCoin(user, /Silver: 8 SP/, "8");
    await user.click(screen.getByRole("button", { name: "Spend SP" }));
    expect(recorder.runs).toEqual([{ kind: "spendCoin", coin: "sp", amount: 8, expected: { play: gearHeavyNeris.revisions.play } }]);
    expect(await within(purse()).findByRole("button", { name: /Silver: 0 SP/ })).toBeInTheDocument();
  });
});

describe("Carried rows", () => {
  test("only a row carrying the server's coin marker offers Transfer to purse, never one named like money", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    expect(within(row("Gold idol")).queryByRole("button", { name: /Transfer/ })).not.toBeInTheDocument();
    await user.click(within(row("Pouch of gold coins")).getByRole("button", { name: "Transfer Pouch of gold coins to purse" }));
    const form = screen.getByRole("form", { name: "Transfer Pouch of gold coins to purse" });
    expect(within(form).getByRole("combobox", { name: "Denomination" })).toBeDisabled();
    const amount = within(form).getByRole("spinbutton", { name: "Coins to move" });
    await user.clear(amount);
    await user.type(amount, "5");
    await user.click(within(form).getByRole("button", { name: "Move to purse" }));
    expect(recorder.runs).toEqual([{
      kind: "transferCoin", rowId: GEAR_IDS.goldPouch, coin: "gp", amount: 5,
      expected: { play: gearHeavyNeris.revisions.play, inventory: gearHeavyNeris.inventory.revision },
    }]);
    expect(await within(purse()).findByRole("button", { name: /Gold: 79 GP/ })).toBeInTheDocument();
  });

  test("Consume sends one command naming the row and the inventory revision", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear();
    await user.click(screen.getByRole("button", { name: "Consume one Potion of Healing" }));
    expect(recorder.runs).toEqual([{ kind: "consumeItem", rowId: GEAR_IDS.potion, amount: 1, expected: { inventory: gearHeavyNeris.inventory.revision } }]);
    expect(await within(row("Potion of Healing")).findByText("×2")).toBeInTheDocument();
  });

  test("a fourth attunement is refused with the reason from the command outcome", async () => {
    const user = userEvent.setup();
    const { recorder } = renderGear(attunementFullNeris);
    expect(screen.getByRole("region", { name: "Attunement" })).toHaveTextContent("3 / 3 slots");
    await user.click(screen.getByRole("button", { name: "Attune Bracers of Archery" }));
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
    await user.click(screen.getByRole("button", { name: "End attunement to Ring of Warmth" }));
    expect(recorder.runs).toHaveLength(0);
    const form = screen.getByRole("form", { name: "End attunement to Ring of Warmth" });
    const confirm = within(form).getByRole("button", { name: "Confirm ending attunement" });
    expect(confirm).toBeDisabled();
    await user.click(within(form).getByRole("checkbox", { name: "Finished a short rest to end this attunement" }));
    await user.click(confirm);
    expect(recorder.runs).toEqual([{ kind: "endAttunement", rowId: GEAR_IDS.ring, completedRest: true, expected: { inventory: gearHeavyNeris.inventory.revision } }]);
    expect(await within(row("Ring of Warmth")).findByRole("button", { name: "Attune Ring of Warmth" })).toBeInTheDocument();
  });

  test("charges use the shared counter for the carried copy", () => {
    renderGear();
    expect(screen.getByRole("status", { name: "Wand of Magic Missiles charges remaining" })).toHaveTextContent("5 / 7");
  });

  test("Edit inventory appears only when the host supplies an editor", async () => {
    const user = userEvent.setup();
    const { unmount } = renderGear();
    expect(screen.queryByRole("button", { name: "Edit inventory" })).not.toBeInTheDocument();
    unmount();
    renderGear(gearHeavyNeris, { inventoryEditor: <p>Host inventory editor</p> });
    await user.click(screen.getByRole("button", { name: "Edit inventory" }));
    expect(screen.getByText("Host inventory editor")).toBeInTheDocument();
  });

  test("a viewer without commands sees the gear without any actions", () => {
    renderGear(reprojectSheet(gearHeavyNeris, { context: readOnlyContext() }));
    expect(purse()).toHaveTextContent("94.92 GP equivalent");
    expect(within(purse()).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Consume|Equip|Attune|Transfer/ })).not.toBeInTheDocument();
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
  await user.click(screen.getByRole("button", { name: "Spend one Wand of Sparks charges use" }));
  expect(await screen.findByText("2 / 3")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Set charges for Wand of Sparks" }));
  const form = within(screen.getByRole("form", { name: "Set charges for Wand of Sparks" }));
  const input = form.getByRole("spinbutton", { name: "Current charges" });
  await user.clear(input);
  await user.type(input, "1");
  await user.click(form.getByRole("button", { name: "Apply" }));
  expect(await screen.findByText("1 / 3")).toBeVisible();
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
