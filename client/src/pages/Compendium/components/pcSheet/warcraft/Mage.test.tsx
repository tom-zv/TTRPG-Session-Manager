import { beforeEach, expect, test } from "vitest";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { WARCRAFT_MARK } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { NERIS_IDS as ids, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { PlayTab } from "../play/PlayTab.js";
import { SpellsTab } from "../spells/SpellsTab.js";

beforeEach(() => {
  installMatchMedia(360);
  installLayoutApis();
});

function casting() {
  const { build, context, play } = structuredClone(nerisVoss);
  context.capabilities.commands.push("warcraft");
  for (const id of ["clearcasting", "streak"]) build.features.push({
    id: id as PcFeatureId, category: "feat", name: id, choices: [], paragraphs: [],
    source: { name: id, applied: [WARCRAFT_MARK + id] },
  });
  build.spellSources[0].spells[0].magic = { school: "evocation", damage: ["fire"], attack: true, castingUnit: "action" };
  build.spellSources[1].spells[0].magic = { school: "evocation", damage: ["force"], attack: true, castingUnit: "action" };
  play.mageCast = { at: 3, sourceId: ids.wizardSource, spellId: ids.fireBolt, rank: 0 };
  return reprojectSheet(nerisVoss, { build, context, play, revisions: { build: 2, play: 3, inventory: 0 } });
}

test("a Clearcasting critical opens the other class’s real cantrip chooser with no slot", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: casting() });
  await user.click(screen.getByRole("button", { name: /Clearcasting · Fire Bolt/ }));
  const panel = within(screen.getByRole("dialog", { name: "Mage feats" }));
  const eldritch = panel.getByRole("button", { name: /Eldritch Blast · Warlock/ });
  expect(eldritch).toBeDisabled();
  expect(panel.queryByRole("button", { name: /Shield/ })).toBeNull();
  await user.click(panel.getByRole("checkbox", { name: /Critical Hit/ }));
  await user.click(eldritch);
  const picker = within(screen.getByRole("dialog", { name: "Cast Eldritch Blast" }));
  expect(picker.getByText(/spends your Reaction/)).toBeVisible();
  await user.click(picker.getByRole("button", { name: "At will" }));
  expect(recorder.runs[0]).toMatchObject({ kind: "cast", sourceId: ids.warlockSource, spellId: ids.eldritchBlast,
    payment: { kind: "atWill" }, clearcasting: { at: 3, critical: true } });
  expect(await panel.findByText(/I scored a Critical Hit with Eldritch Blast/)).toBeVisible();
  expect(panel.queryByLabelText(/Critical Hit with Fire Bolt/)).toBeNull();
  expect(panel.getByLabelText(/Critical Hit/)).not.toBeChecked();
});

test("Spells distinguishes a spell from a hazard, tracks a creature and offers extinguishing it", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<SpellsTab layout="compact" />, { sheet: casting() });
  await user.click(screen.getByRole("button", { name: /Clearcasting · Fire Bolt/ }));
  const panel = within(screen.getByRole("dialog", { name: "Mage feats" }));
  const resolve = panel.getByRole("button", { name: "Resolve Fire damage" });
  await user.type(panel.getByLabelText("Fire before defenses"), "7");
  expect(resolve).toBeDisabled();
  await user.type(panel.getByLabelText("Creature"), "Ogre");
  await user.click(panel.getByLabelText("Resistance"));
  await user.click(resolve);
  expect(await panel.findByText("7 Fire damage")).toBeVisible();
  expect(panel.getByText(/Resistance ignored/)).toBeVisible();
  const burning = within(panel.getByRole("group", { name: /Ogre · 1d4/ }));
  expect(burning.getByLabelText("Resistance")).not.toBeChecked();
  await user.click(burning.getByRole("button", { name: "Extinguished" }));
  expect(panel.queryByRole("group", { name: /Ogre · 1d4/ })).toBeNull();
  expect(recorder.runs).toMatchObject([{ action: { action: { at: 3, target: "Ogre", resistant: true } } },
    { action: { action: { kind: "extinguish", target: "Ogre" } } }]);
});
