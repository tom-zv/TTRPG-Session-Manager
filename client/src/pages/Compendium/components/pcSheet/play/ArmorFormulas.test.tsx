import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcFeatureId, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcBuildEditor, useDetailsDraft } from "../host/PcBuildEditor.js";
import { runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { boundNeris, persistentContext, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { PlayVitals } from "./VitalsStrip.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const shield: PcInventoryRow = {
  rowId: "shield", name: "Shield", quantity: 1, equipped: true,
  rules: { category: "shield", effects: [{ kind: "armorClass", mode: "bonus", value: 2 }] },
};
const { entity, build } = runeguardTamsin;

test.each([[false, 15, 16], [true, 17, 14]] as const)("Play saves Monk even when the shield suspends it (equipped %s)", async (equipped, initial, total) => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(runeguardTamsin, {
    entity: { ...entity, abilityScores: { ...entity.abilityScores, dex: 14, con: 16, wis: 18 } },
    inventory: [{ ...shield, equipped }],
    build: {
      ...build, armor: { options: [], manual: null, selectedId: PC_ARMOR_FORMULAS.barbarian.id },
      species: { name: "Training", applied: ["effect.armor=formula:barbarian", "effect.armor=formula:monk", "effect.armorBonus=heavy:1"] },
    },
  });
  const { recorder } = renderSheet(<PlayVitals />, { sheet });
  await user.click(screen.getByRole("button", { name: new RegExp(`Armor Class ${initial}`) }));
  expect(screen.getAllByRole("radio")).toHaveLength(3);
  expect(screen.getByRole("radio", { name: /Barbarian/ })).toBeChecked();
  await user.click(screen.getByRole("radio", { name: equipped ? /Monk.*shield.*14/i : /Monk.*16/ }));
  expect(recorder.saves[0].build.armor.selectedId).toBe("formula:monk");
  expect(screen.getByRole("button", { name: new RegExp(`Armor Class ${total}`) })).toBeVisible();
});

test("Play names current benefits while bound and sends both released revisions to settle once", async () => {
  const user = userEvent.setup();
  const pending = reprojectSheet(runeguardTamsin, {
    entity: { ...entity, hp: 31 },
    context: persistentContext({ commands: ["settleMaxHp"] }),
    build: {
      ...build, hpCredit: 3, species: { name: "Dwarf", applied: ["effect.hp=level:1"] },
      features: [{ id: "tough" as PcFeatureId, name: "Tough", category: "feat", choices: [], paragraphs: [],
        source: { name: "Tough", applied: ["effect.hp=level:2"] } }],
    },
  });
  const bound = renderSheet(<PlayVitals />, { sheet: reprojectSheet(pending, { context: boundNeris.context }) });
  expect(screen.getByText(/Dwarf \+3, Tough \+6.*included: 3.*Pending: \+6 HP.*after the encounter/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Settle max HP" })).toBeDisabled();
  bound.unmount();
  const { recorder } = renderSheet(<PlayVitals />, {
    sheet: pending, run: () => ({ kind: "ok", sheet: reprojectSheet(pending, {
      entity: { ...pending.entity, hp: 37 }, build: { ...pending.build, hpCredit: 9 },
    }) }),
  });
  await user.click(screen.getByRole("button", { name: "Settle max HP" }));
  expect(recorder.runs).toEqual([{ kind: "settleMaxHp", expected: { build: pending.revisions.build, play: pending.revisions.play } }]);
  expect(screen.queryByRole("button", { name: "Settle max HP" })).toBeNull();
});

function Basics() {
  const session = useDetailsDraft();
  return <PcBuildEditor onClose={() => {}} details={{
    onDirtyChange: () => {}, saveLocked: false, session: { ...session, section: "basics" },
  }} />;
}

test("Details stores a size override independently of manual AC and restores both derived values", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(runeguardTamsin, {
    entity: { ...entity, abilityScores: { ...entity.abilityScores, dex: 14, wis: 18 } },
    build: {
      ...build, armor: { options: [], manual: null },
      species: { name: "Verdan", applied: ["effect.size=small@1,medium@5", "effect.armor=formula:monk"] },
    },
  });
  const { recorder } = renderSheet(<Basics />, { sheet });
  expect(screen.getByText("Set by Verdan at level 3")).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Size"), "large");
  await user.click(screen.getByRole("radio", { name: /Monk/ }));
  await user.type(screen.getByLabelText("Armor Class"), "18");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(recorder.saves[0].build).toMatchObject({ sizeOverride: "large", armor: { selectedId: "formula:monk", manual: 18 } });
  expect(recorder.saves[0].entity).toBeUndefined();
  await user.click(screen.getByRole("button", { name: "Use derived size" }));
  await user.clear(screen.getByLabelText("Armor Class"));
  expect(screen.getByRole("option", { name: "Small (derived)", selected: true })).toBeInTheDocument();
  expect(screen.getByPlaceholderText("From armor (16)")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(recorder.saves[1].build).toMatchObject({ sizeOverride: null, armor: { selectedId: "formula:monk", manual: null } });
});
