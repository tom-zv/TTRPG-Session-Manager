import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import { inscribed, knight } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { readOnlyContext } from "../../testSupport/fixtures.js";
import { renderSheet } from "../../testSupport/renderSheet.js";
import { PlayTab } from "../PlayTab.js";
import { PaladinActions } from "./PaladinActions.js";

beforeEach(() => {
  installMatchMedia(390);
  installLayoutApis();
});

describe("Paladin Play", () => {
  test("when only a level replacement is available, offer just the other two runes on this weapon", async () => {
    const sheet = inscribed("Frost");
    sheet.play.paladin!.forging!.replaceAt = 20;
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Frost" }));
    const panel = within(screen.getByRole("dialog"));
    const options = within(panel.getByLabelText("Rune")).getAllByRole("option");
    expect(options.map(option => option.textContent)).toEqual(["Blood", "Unholy"]);
    expect(panel.queryByLabelText("Melee weapon")).not.toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: "Replace with Blood" }));
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "inscribe", rune: "Blood", weapon: "weapon:maul" } });
  });

  test("casts Find Steed once with its free use and keeps a replacement an explicit choice", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PaladinActions />, { sheet: knight(13) });
    await user.click(screen.getByRole("button", { name: "Steed" }));
    const popup = within(screen.getByRole("dialog"));
    const summon = popup.getByRole("button", { name: /Summon steed/ });
    await user.selectOptions(popup.getByLabelText("Steed type"), "Fey");
    await user.click(summon);
    expect(await popup.findByText("Warhorse · Fey")).toBeInTheDocument();
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "summon", type: "Fey", cast: { payment: { kind: "freeUse" } } } });
    await user.click(popup.getByText("Cast Find Steed again"));
    const select = popup.getByLabelText("Pay for Find Steed");
    await user.selectOptions(select, within(select).getByRole("option", { name: /Level 4/ }));
    expect(popup.getByText(/AC 14 · 45 HP · Speed 60 ft. · Fly 60 ft./)).toBeInTheDocument();
    expect(popup.getByRole("button", { name: /Replace steed/ })).toBeEnabled();
    expect(recorder.runs).toHaveLength(1);
  });

  test("correcting both counts of the steed leaves its HP intact", async () => {
    const user = userEvent.setup();
    const sheet = knight(5);
    sheet.play.paladin = { owner: sheet.build.classes[0].id, steed: {
      form: "Elk", type: "Celestial", rank: 2, hp: 18, used: true, diceSpent: 1,
    } };
    renderSheet(<PaladinActions />, { sheet });
    await user.click(screen.getByRole("button", { name: "Steed" }));
    const popup = within(screen.getByRole("dialog"));
    await user.click(popup.getByRole("button", { name: "Restore one d10" }));
    expect(await popup.findByText(/Level 2 · 2d10 left/)).toBeInTheDocument();
    await user.click(popup.getByRole("button", { name: "Restore · Healing Touch" }));
    expect(await popup.findByRole("button", { name: "Mark used · Healing Touch" })).toBeInTheDocument();
    expect(popup.getByText("18 / 25 HP")).toBeInTheDocument();
  });

  test("the quick sheet can switch an elemental resistance without opening Build", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: knight(18, "genies") });
    await user.click(screen.getByRole("button", { name: "Aura · 30 ft." }));
    const popup = within(screen.getByRole("dialog"));
    await user.selectOptions(popup.getByLabelText(/Elemental Shielding/), "thunder");
    await user.click(popup.getByRole("button", { name: /Switch at turn start/ }));
    expect(await popup.findByText(/Elemental Shielding · thunder/)).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(0);
    expect(recorder.runs[0]).toMatchObject({ action: { kind: "element", element: "thunder" } });
  });

  test("a sheet without the command capability has no spending controls", () => {
    renderSheet(<PaladinActions />, { sheet: { ...knight(), context: readOnlyContext() } });
    expect(screen.queryByRole("group", { name: "Paladin actions" })).not.toBeInTheDocument();
  });
});
