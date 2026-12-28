import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import type { PcInventoryRow, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { classId, wizardBuild, wizardPlay, wizardSheet, wolf } from "shared/domain/encounters/dnd5e/pcWizard/fixtures.testSupport.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders } from "src/test/render.js";
import { INVENTORY_KEYS } from "./inventoryKeys.js";
import { usePcSheet } from "./usePcSheet.js";

const viewer = { userId: 2, isGm: false, campaignId: 3 };
const path = "/api/dnd5e/entities/:id/pc-sheet";
const variants = [
  { build: wizardBuild("bladesinger", "bladesong"), play: wizardPlay({ singing: true }), ac: 16, walk: 40, wis: 1, str: 8 },
  { build: wizardBuild("war", "durableMagic"), play: wizardPlay({ concentrating: true }), ac: 14, walk: 30, wis: 3, str: 8 },
  { build: wizardBuild("transmuter", "shapeShifter"), play: wizardPlay({ form: { beast: wolf, at: 1, temporary: true } },
    { tempHp: 11 }), ac: 12, walk: 40, wis: 1, str: 14 },
];

test.each(variants)("cached command, gear update and reread keep Wizard AC $ac and speed $walk once", async ({ build, play, ac, walk, str, wis }) => {
  const initial = wizardSheet(build, play, { revisions: { play: 2, build: 4 } }, ["setInspiration"]);
  const sheet = { ...initial, wizardBeasts: [{ ...wolf, id: 123 }] };
  const later = { ...sheet, play: { ...play, inspired: true }, revisions: { ...sheet.revisions, play: 3 } };
  const id = sheet.entity.templateId;
  server.use(http.get(path, () => json(sheet)), http.post(path + "/commands", () => json(later)));
  const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, id));
  await waitFor(() => expect(result.current.data?.revisions.play).toBe(2));
  const check = () => expect(result.current.latest()).toMatchObject({
    calculated: { ac: { total: ac }, speeds: { walk }, abilities: { str: { score: str } }, saves: { wis: { total: wis } } },
    wizardBeasts: [{ id: 123 }], revisions: { build: 4, play: 3 },
  });
  await act(async () => {
    expect(await result.current.run({ kind: "setInspiration", inspired: true, expected: sheet.revisions })).toMatchObject({ kind: "ok" });
  });
  check();
  queryClient.setQueryData(INVENTORY_KEYS.projection(viewer, id), { revision: 2, items: [{ rowId: "rope", quantity: 1, name: "Rope" }] });
  await act(async () => { await result.current.refetch(); });
  check();
  expect(result.current.latest()?.revisions.inventory).toBe(2);
});

test("a newer gear reply retains only the visible pages of the same attuned copy across an older Build answer", async () => {
  const build = wizardBuild("abjurer");
  build.spellSources = [{ id: "book" as PcSpellSourceId, origin: { name: "Wizard" }, classId, spells: [] }];
  const gear: PcInventoryRow = { rowId: "folio", name: "Verses", itemId: 9, rules: { wizardBook: "verses" },
    quantity: 1, copy: { attuned: true } };
  const page = { name: "Shield", level: 1, spellId: 92, magic: { school: "abjuration", castingUnit: "reaction", damage: [] } } as const;
  const item = { ...gear, wizardPages: [{ ...page, magic: { ...page.magic, damage: [] } }] };
  const make = (revision: number) => ({
    ...wizardSheet(build, wizardPlay({}), { inventory: [item], revisions: { build: revision, inventory: 1 } }),
    wizardBeasts: [{ ...wolf, id: revision }],
  });
  let current = make(4);
  const id = current.entity.templateId;
  server.use(http.get(path, () => json(current)));
  const { result, queryClient } = renderHookWithProviders(() => usePcSheet(viewer, id));
  await waitFor(() => expect(result.current.data?.inventory.items[0].wizardPages).toHaveLength(1));
  current = make(3);
  const read = async (row: PcInventoryRow, revision: number) => {
    queryClient.setQueryData(INVENTORY_KEYS.projection(viewer, id), { revision, items: [row] });
    await act(async () => { await result.current.refetch(); });
    const fresh = result.current.latest()!;
    expect(fresh.wizardBeasts?.[0].id).toBe(4);
    expect(fresh.revisions.inventory).toBe(revision);
    return fresh.calculated.spells.map(spell => spell.name);
  };
  expect(await read(gear, 2)).toContain("Shield");
  expect(await read({ ...gear, itemId: 11 }, 3)).not.toContain("Shield");
  expect(await read({ ...gear, copy: undefined }, 4)).not.toContain("Shield");
  expect(await read({ ...gear, itemId: undefined, rules: undefined }, 5)).not.toContain("Shield");
});
