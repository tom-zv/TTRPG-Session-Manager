import { expect, test } from "vitest";
import type { DnD5eInventoryEntry } from "shared/domain/encounters/dnd5e/inventory.js";
import { changeGear, emptyDraft, gearFields, mergeGear } from "./gearDraft.js";

const row = { rowId: "r-wand", name: "Wand", quantity: 1, equipped: true } as const;

test("a link needs confirmation before clearing custom details changed since the pick", () => {
  const draft = changeGear(emptyDraft, gearFields(row), { itemId: 42 });
  const changed = { ...row, chargeCapacity: 3, requiresAttunement: true };
  expect(() => mergeGear(changed, draft)).toThrow(/Requires attunement.*yes.*Max charges.*3/);
  expect(mergeGear(changed, { ...draft, confirmed: gearFields(changed) })).toEqual({ ...row, itemId: 42 });
});

test("a custom edit cannot silently remove a new link, or copy its projected fields after confirmation", () => {
  const draft = changeGear(emptyDraft, gearFields(row), { rarity: "rare" });
  const linked: DnD5eInventoryEntry = {
    ...row, itemId: 5, item: { name: "Fire wand", source: "DMG" }, category: "wand", chargeCapacity: 9,
  };
  expect(() => mergeGear(linked, draft)).toThrow(/Catalog link.*Fire wand/);
  expect(mergeGear(linked, { ...draft, confirmed: gearFields(linked) })).toEqual({ ...row, rarity: "rare" });
});

test("a new custom detail survives when both people detach the same link", () => {
  const draft = changeGear(emptyDraft, gearFields({ ...row, itemId: 1 }), { itemId: null, category: "wand" });
  expect(mergeGear({ ...row, chargeCapacity: 4 }, draft)).toEqual({ ...row, category: "wand", chargeCapacity: 4 });
});

test("a charged copy cannot be detached, even on another save", () => {
  const linked = { ...row, itemId: 1 };
  const draft = changeGear(emptyDraft, gearFields(linked), { itemId: null });
  const charged = { ...linked, copy: { charges: { current: 2, max: 4 } } };
  expect(() => mergeGear(charged, { ...draft, confirmed: gearFields(charged) })).toThrow(/charged/);
});

test("the newest stored row can already be gone when the queued save takes its turn", () => {
  const draft = changeGear(emptyDraft, gearFields(row), { notes: "Mine" });
  expect(() => mergeGear(undefined, draft)).toThrow(/removed/);
});
