import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcFeatureId, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcBuildEditor, useDetailsDraft } from "../host/PcBuildEditor.js";
import { RUNE_IDS, runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { boundNeris, persistentContext, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { PlayVitals } from "./VitalsStrip.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const shield: PcInventoryRow = {
  rowId: "shield", name: "Shield", quantity: 1, equipped: true,
  rules: { category: "shield", effects: [{ kind: "add", to: "ac", amount: 2 }] },
};
const { entity, build } = runeguardTamsin;

test.each([[false, 15, 16], [true, 17, 14]] as const)("Play saves Monk even when the shield suspends it (equipped %s)", async (equipped, initial, total) => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(runeguardTamsin, {
    entity: { ...entity, abilityScores: { ...entity.abilityScores, dex: 14, con: 16, wis: 18 } },
    inventory: [{ ...shield, equipped }],
    build: {
      ...build, armor: { options: [], manual: null, selectedId: PC_ARMOR_FORMULAS.barbarian.id },
      species: { name: "Training", applied: ["effect.armor=formula:barbarian", "effect.armor=formula:monk", 'effect.change={"kind":"add","to":"ac","amount":1,"needs":"heavyArmor"}'] },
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
  expect(screen.getByText(/Dwarf \+3, Tough \+6\. Pending: \+6 HP from benefits or Constitution\./)).toBeVisible();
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
  expect(screen.getByText("Set by Verdan at level 1")).toBeVisible();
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

test("a stale settle keeps the conflict in the maximum HP row after another view settles", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(runeguardTamsin, {
    context: persistentContext({ commands: ["settleMaxHp"] }),
    build: { ...build, hpCredit: 0, species: { name: "Dwarf", applied: ["effect.hp=level:1"] } },
  });
  const settled = reprojectSheet(sheet, { entity: { ...entity, hp: entity.hp + 3 }, build: { ...sheet.build, hpCredit: 3 } });
  renderSheet(<PlayVitals />, { sheet, run: () => ({ kind: "conflict", sheet: settled, reason: "The character has changed." }) });
  await user.click(screen.getByRole("button", { name: "Settle max HP" }));
  expect(screen.queryByRole("button", { name: "Settle max HP" })).toBeNull();
  const row = screen.getByRole("group", { name: "Maximum HP" });
  const dismiss = screen.getByRole("button", { name: "Dismiss" });
  expect(row).toContainElement(dismiss);
  await user.click(dismiss);
  expect(row).not.toBeInTheDocument();
});

test("Details names the level when Verdan became Medium even after further levels", () => {
  const sheet = reprojectSheet(runeguardTamsin, {
    build: {
      ...build, classes: build.classes.map(entry => ({ ...entry, level: 7 })),
      levels: Array.from({ length: 7 }, (_, i) => ({ level: i + 1, classId: RUNE_IDS.classId, spells: [], hp: { method: "average", value: 7 } })),
      species: { name: "Verdan", applied: ["effect.size=small@1,medium@5"] },
    },
  });
  renderSheet(<Basics />, { sheet });
  expect(screen.getByText("Set by Verdan at level 5")).toBeVisible();
});

test("Details drops a removed formula on conflict without selecting another or losing other edits", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(runeguardTamsin, {
    build: {
      ...build, armor: { options: [], manual: null },
      species: { name: "Training", applied: ["effect.armor=formula:monk", "effect.armor=formula:barbarian"] },
    },
  });
  const newer = reprojectSheet(sheet, {
    build: { ...sheet.build, species: { name: "Replacement", applied: ["effect.armor=formula:barbarian"] } },
    revisions: { ...sheet.revisions, build: sheet.revisions.build + 1 },
  });
  const { recorder } = renderSheet(<Basics />, { sheet, saveBuild: change => saveLocally(newer, change) });
  await user.click(screen.getByRole("radio", { name: /Monk/ }));
  await user.selectOptions(screen.getByLabelText("Size"), "large");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByRole("radio", { name: "Equipment or unarmored" })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(recorder.saves[1]?.entity?.size).toBe("large");
  expect(recorder.saves[1].build.armor.selectedId).toBeUndefined();
});
