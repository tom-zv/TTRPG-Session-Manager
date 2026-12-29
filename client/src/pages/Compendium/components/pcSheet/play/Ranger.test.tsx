import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import { favored, rangerFixture, tireless } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { previewRest } from "../rest/RestDialog.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { pcCastChoices } from "./CastPopover.js";
import { PlayTab } from "./PlayTab.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const button = (name: string) => screen.getByRole("button", { name });

test.each(["full", "quick"] as const)("%s Play sends the chosen payment and keeps the alternative independent", async variant => {
  const user = userEvent.setup();
  const base = rangerFixture(1);
  const classId = "wizard" as PcClassId;
  base.build.classes.push({ id: classId, origin: { name: "Wizard", applied: ["effect.wizard=wizard"] }, level: 1, hitDie: 6, spellcasting: "full" });
  const sheet = reprojectSheet(base, { ranger: base.ranger, context: variant === "quick" ? boundNeris.context : base.context,
    play: { ...base.play, spent: { [favored]: 1 }, wizards: [{ classId, concentrating: true }] } });
  const { recorder } = renderSheet(<PlayTab layout="compact" variant={variant} />, { sheet });
  await user.click(button("Cast Hunter's Mark"));
  const popup = within(screen.getByRole("dialog", { name: "Cast Hunter's Mark" }));
  const free = popup.getByRole("button", { name: /Favored Enemy/ });
  const slot = popup.getByRole("button", { name: /Level 1 slot/ });
  expect(free).toHaveTextContent("1 of 2 left");
  expect(slot).toHaveTextContent(variant === "full" ? "Ends your previous Concentration" : "Level 1 slot");
  await user.click(variant === "quick" ? free : slot);
  expect(recorder.runs).toEqual([expect.objectContaining({ kind: "cast",
    payment: variant === "quick" ? { kind: "freeUse", poolId: favored } : { kind: "slot", poolId: "slot:1" } })]);
});

test("Tireless previews the rest and rolled amount, and waits for an explicit temporary HP choice", async () => {
  const user = userEvent.setup();
  const base = rangerFixture();
  const sheet = reprojectSheet(base, { ranger: base.ranger, play: { ...base.play, tempHp: 12, exhaustion: 2 } });
  expect(previewRest(sheet, { kind: "short", completed: true })).toMatchObject({
    ok: true, changes: [{ label: "Exhaustion", before: 2, after: 1 }],
  });
  const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet, rollDie: () => 4 });
  await user.click(button("Use Tireless"));
  await user.type(screen.getByRole("spinbutton", { name: "d8 result" }), "9");
  expect(button("Spend 1 use")).toBeDisabled();
  await user.click(button("Cancel"));
  expect(recorder.runs).toEqual([]);
  await user.click(button("Use Tireless"));
  await user.click(button("Roll d8"));
  expect(screen.getByText("7 temporary HP")).toBeVisible();
  expect(button("Spend 1 use")).toBeDisabled();
  await user.selectOptions(screen.getByRole("combobox", { name: /Temporary HP/ }), "keep");
  await user.click(button("Spend 1 use"));
  expect(recorder.runs).toEqual([{ kind: "tireless", roll: 4, tempHp: "keep", poolId: tireless, expected: sheet.revisions }]);
});

test("bound quick sheet rolls without writing vitals and cannot rest", async () => {
  const user = userEvent.setup();
  const base = rangerFixture();
  const sheet = reprojectSheet(base, { ranger: base.ranger, context: boundNeris.context });
  const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet, rollDie: () => 5 });
  await user.click(button("Roll Tireless"));
  await user.click(button("Roll d8"));
  expect(screen.getByText(/on the combat board/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Spend 1 use" })).toBeNull();
  expect(recorder.runs).toEqual([]);
  expect(previewRest(sheet, { kind: "short", completed: true }).ok).toBe(false);
  expect(previewPcSheetCommand(sheet, { kind: "tireless", roll: 5, poolId: tireless, expected: sheet.revisions }))
    .toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
});

test("armor removes both payments", () => {
  const base = rangerFixture();
  const sheet = reprojectSheet(base, { ranger: base.ranger, inventory: [
    { rowId: "plate", name: "Plate Armor", equipped: true, quantity: 1, rules: { category: "heavy armor" } },
  ] });
  const { sourceId, id } = sheet.calculated.spells[0];
  expect(pcCastChoices(sheet, sourceId, id)).toEqual([]);
});
