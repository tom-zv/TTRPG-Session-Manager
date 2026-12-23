import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcFeature, PcFeatureId, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { PcCatalogItemPick } from "shared/DTO/pcCatalog/types.js";
import { pcItemPickMark } from "shared/domain/encounters/dnd5e/pcItemPicks.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { GearTab } from "../gear/GearTab.js";
import { gearHeavyNeris, readOnlyContext, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { FeatureDetail } from "./FeaturePreview.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const mail: PcInventoryRow = {
  rowId: "r-mail", name: "Chain Mail", quantity: 1, equipped: true,
  rules: { category: "heavy armor", effects: [{ kind: "armorClass", mode: "base", value: 16, dexCap: 0 }] },
};
const blade: PcInventoryRow = {
  rowId: "r-blade", name: "Longsword", quantity: 1, equipped: true,
  rules: { category: "melee weapon", weapon: { name: "Longsword", damage: { dice: "1d8", type: "slashing" }, weaponCategory: "martial" } },
};
const infusion = (id: string, name: string, rule: PcCatalogItemPick, itemRowId?: string): PcFeature => ({
  id: id as PcFeatureId, name, category: "class", choices: [], paragraphs: ["Text."],
  source: { name, catalogId: id.length + 9000, applied: [pcItemPickMark(rule)] }, ...(itemRowId ? { itemRowId } : {}),
});
const defense = (rowId?: string) => infusion("defense", "Enhanced Defense", { bond: "infusion", items: ["armor", "shield"], bonus: { to: "armorClass", amount: 1 } }, rowId);
const repulsion = infusion("repel", "Arcane Propulsion Armor", { bond: "infusion", items: ["armor"], speed: 5 }, "r-mail");
const weapon = infusion("weapon-1", "Enhanced Weapon", { bond: "infusion", items: ["weapon"], bonus: { to: "weapon", amount: 1 } }, "r-blade");
const sheetWith = (features: PcFeature[], rows = [mail, blade], more = {}) => reprojectSheet(gearHeavyNeris, {
  inventory: rows, build: { ...gearHeavyNeris.build, features: [...features, ...gearHeavyNeris.build.features], attacks: [], armor: { options: [], manual: null } }, ...more,
});
/** The feature as the sheet now holds it. */
const held = ({ sheet }: { sheet: { build: { features: PcFeature[] } } }) => <FeatureDetail full feature={sheet.build.features[0]} />;

test("choosing an item saves its row on the feature, and No item takes it away", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(held, { sheet: sheetWith([defense(), repulsion]) });
  const choice = screen.getByRole("combobox", { name: "Item" });
  expect(within(choice).getAllByRole("option").map(option => option.textContent)).toEqual(["No item", "Chain Mail (has Arcane Propulsion Armor)"]);
  await user.selectOptions(choice, "r-mail");
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0].build.features.slice(0, 2).map(feature => feature.itemRowId)).toEqual(["r-mail", "r-mail"]);
  await waitFor(() => expect(choice).toHaveValue("r-mail"));
  await user.selectOptions(choice, "No item");
  await waitFor(() => expect(recorder.saves).toHaveLength(2));
  expect(recorder.saves[1].build.features[0]).not.toHaveProperty("itemRowId");
});

test("a row that is gone shows as no item", () => {
  renderSheet(held, { sheet: sheetWith([defense("r-gone")]) });
  expect(screen.getByRole("combobox", { name: "Item" })).toHaveValue("");
});

test("a viewer who cannot edit the sheet reads the item and has no control", () => {
  renderSheet(held, { sheet: sheetWith([defense("r-mail")], undefined, { context: readOnlyContext() }) });
  expect(screen.getByText("Item: Chain Mail")).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("Add attack stores the attack without the infusion, which the sheet keeps adding", async () => {
  const user = userEvent.setup();
  const plain = sheetWith([]);
  const { recorder } = renderSheet(<GearTab layout="wide" />, {
    sheet: sheetWith([weapon]), providers: { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } },
  });
  await user.click(screen.getByRole("button", { name: "Add attack: Longsword" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  const { build } = recorder.saves[0];
  const stored = plain.calculated.suggestedAttacks.map(({ rollValue: _roll, damageValues: _damage, rowId: _row, ...attack }) => attack);
  expect(build.attacks).toEqual(stored);
  const total = (sheet: typeof plain) => sheet.calculated.attacks.find(attack => attack.id === "item:r-blade")!.rollValue;
  expect(total(reprojectSheet(sheetWith([weapon]), { build }))).toBe(Number(plain.calculated.suggestedAttacks[0].rollValue) + 1);
});
