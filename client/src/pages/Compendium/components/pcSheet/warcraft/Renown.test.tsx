import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import { WARCRAFT_MARK } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { WIZARD_MARK } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { PlayTab } from "../play/PlayTab.js";
import { StoryTab } from "../story/StoryTab.js";
import { RestDialog } from "../rest/RestDialog.js";

beforeEach(() => {
  installMatchMedia(375);
  installLayoutApis();
});

function character(azeroth = false) {
  const { build, context, play } = structuredClone(nerisVoss);
  context.capabilities.commands.push("warcraft");
  play.coins = { cp: 0, sp: 0, ep: 0, gp: 49, pp: 0 };
  build.classes[0].origin.applied = [WIZARD_MARK + (azeroth ? "mage" : "wizard")];
  build.classes[1].origin.applied = [WARCRAFT_MARK + "druid"];
  return reprojectSheet(nerisVoss, { context, build, play });
}

test("an ordinary Wizard can opt into the setting in Story, search eligible Arcana pages and see the cost and remaining favors", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<><StoryTab /><PlayTab layout="compact" /></>, { sheet: character() });
  expect(screen.queryByRole("button", { name: /Renown/ })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: /World of Warcraft campaign/ }));
  await user.click(await screen.findByRole("button", { name: /Renown · Kirin Tor 3 · Cenarion Circle 3/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Warcraft Renown" }));
  await user.click(dialog.getByText(/Arcana item · up to Uncommon/));
  await user.type(dialog.getByLabelText("Filter Arcana items"), "hat");
  const items = dialog.getByLabelText("Arcana item");
  expect(within(items).queryByText(/Hat of Many Spells/)).toBeNull();
  await user.selectOptions(items, "Hat of Wizardry");
  await user.click(dialog.getByLabelText(/Pay 50 GP from my coins/));
  expect(dialog.getByRole("button", { name: "Use 1 favor · 50 GP" })).toBeDisabled();
  expect(dialog.getByText(/You need 50 GP/)).toBeVisible();
  await user.click(dialog.getByLabelText(/Pay 50 GP from my coins/));
  await user.click(dialog.getByRole("button", { name: /Use 1 favor · 50 GP · paid separately/ }));
  expect(await dialog.findByText(/Kirin Tor favors · 2 left/)).toBeVisible();
  expect(recorder.runs[1]).toMatchObject({ kind: "warcraft", action: { kind: "item", item: "Hat of Wizardry", payment: "paid", price: 100 } });
  await user.click(dialog.getByLabelText(/My Bastion/));
  expect(await dialog.findByText(/Kirin Tor favors · 3 left/)).toBeVisible();
  await user.click(dialog.getByRole("button", { name: /Cenarion Circle/ }));
  const score = dialog.getByLabelText("Renown Score");
  await user.clear(score);
  await user.type(score, "25");
  await user.click(dialog.getByRole("button", { name: "Save score" }));
  expect(await dialog.findByText(/Wildguard Blessing/)).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Done" }));
  expect(screen.getByText("Advantage on saves against spells")).toBeVisible();
});

function RestAndQuickSheet() {
  const [open, setOpen] = useState(true);
  return <><RestDialog kind={open ? "long" : null} onClose={() => setOpen(false)} /><PlayTab layout="compact" variant="quick" /></>;
}

test("a sanctuary rest supplies one three-charge Charm. A spell on the quick sheet uses charges and no paid slot", async () => {
  const user = userEvent.setup();
  const sheet = character(true);
  sheet.play.warcraftRenown = { cenarion: 7 };
  const { recorder } = renderSheet(<RestAndQuickSheet />, { sheet });
  await user.click(screen.getByRole("checkbox", { name: /Cenarion Circle sanctuary/ }));
  await user.click(screen.getByRole("button", { name: "Finish long rest" }));
  expect(recorder.runs[0]).toMatchObject({ kind: "rest", rest: { kind: "long", cenarionSanctuary: true } });
  await user.click(await screen.findByRole("button", { name: /Renown .*Charm 3/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Warcraft Renown" }));
  await user.click(dialog.getByRole("button", { name: /Cenarion Circle/ }));
  await user.click(dialog.getByText(/Greater Restoration · Action/));
  await user.click(dialog.getByRole("button", { name: "Cast Greater Restoration" }));
  expect(await dialog.findByText(/Charm of Restoration · 1 \/ 3 charges/)).toBeVisible();
  expect(recorder.runs[1]).toMatchObject({ kind: "warcraft", action: { kind: "restoration", spell: "greater" } });
});

test("training tracks only completed days, requires confirmation and restores the last progress", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="compact" />, { sheet: character(true) });
  await user.click(screen.getByRole("button", { name: /Renown/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Warcraft Renown" }));
  await user.click(dialog.getByText(/Training · 30 days/));
  await user.selectOptions(dialog.getByLabelText("Learn from a trainer"), "Darnassian");
  await user.click(dialog.getByRole("button", { name: /Request training/ }));
  expect(await dialog.findByText("Darnassian · 0 / 30 days")).toBeVisible();
  const days = dialog.getByLabelText("Days completed");
  await user.clear(days);
  await user.type(days, "12");
  const button = dialog.getByRole("button", { name: "Record days" });
  expect(button).toBeDisabled();
  await user.click(dialog.getByLabelText(/8 consecutive hours/));
  await user.click(button);
  expect(recorder.runs[1]).toMatchObject({ kind: "warcraft", action: { kind: "train", index: 0, days: 12, fullDays: true } });
  expect(await dialog.findByText("Darnassian · 12 / 30 days")).toBeVisible();
});

test("the quick sheet chooses one sanctuary and spends only the Earthen Ring Charm beside the other factions", async () => {
  const user = userEvent.setup();
  const sheet = character(true);
  sheet.build.classes.push({ id: "shaman" as PcClassId, level: 1, hitDie: 12,
    origin: { name: "Shaman", applied: ["effect.barbarian=WoW", WARCRAFT_MARK + "azerothClass"] } });
  sheet.play.warcraftRenown = { cenarion: 7, charm: 1, earthen: 47 };
  const { recorder } = renderSheet(<RestAndQuickSheet />, { sheet: reprojectSheet(sheet) });
  const circle = screen.getByRole("checkbox", { name: /Cenarion Circle sanctuary/ });
  const ring = screen.getByRole("checkbox", { name: /Earthen Ring sanctuary/ });
  await user.click(circle);
  await user.click(ring);
  expect(circle).not.toBeChecked();
  expect(ring).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Finish long rest" }));
  expect(recorder.runs[0]).toMatchObject({ kind: "rest", rest: { kind: "long", earthenSanctuary: true } });
  expect(recorder.runs[0]).not.toHaveProperty("rest.cenarionSanctuary");
  await user.click(await screen.findByRole("button", { name: /Renown .*Kirin Tor 3 .*Cenarion Circle 10 .*Earthen Ring 50/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Warcraft Renown" }));
  await user.click(dialog.getByRole("button", { name: /Earthen Ring/ }));
  expect(dialog.getByText(/Shaman \+3/)).toBeVisible();
  expect(dialog.getByText(/Farseer/)).toBeVisible();
  expect(dialog.getByText(/until dawn/)).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Cast Summon Elemental" }));
  expect(await dialog.findByText(/Charm of the Earthen Ring · 2 \/ 3/)).toBeVisible();
  await user.click(dialog.getByRole("button", { name: /7 days passed/ }));
  expect(dialog.queryByRole("button", { name: "Cast Summon Elemental" })).toBeNull();
  await user.click(dialog.getByRole("button", { name: /Cenarion Circle/ }));
  expect(dialog.getByText(/Charm of Restoration · 1 \/ 3/)).toBeVisible();
});
