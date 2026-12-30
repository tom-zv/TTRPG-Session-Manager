import { expect, test } from "vitest";
import type { PcClassId, PcFeatureId, PcManualPoolId, PcSheet, PcSheetCommand, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { printed as ranger, rangerFixture, rebuilt } from "./pcRanger.testSupport.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "./pcResources.js";
import { settleBeastAwards } from "./pcBeastAwards.js";
import { hauntPayments, winterWalker } from "./pcWinterWalker.js";

const printed = { ...ranger, winterWalker: 50, rime: 51, haunt: 52, winterHeading: 53 };
const own = "haunt" as PcManualPoolId;
const marks = [{ sourceId: "source" as PcSpellSourceId, spellId: "mark" as PcSpellId }];

function winter(level: number): PcSheet {
  const base = rangerFixture(level);
  const build = structuredClone(base.build);
  const [{ id: classId, ...entry }] = build.classes;
  build.classes[0] = { ...entry, id: classId, subclass: { catalogId: printed.winterWalker, name: "Winter Walker", choices: [] } };
  const source = { catalogId: printed.haunt, name: "Frozen Haunt" };
  build.features.push(
    { id: "rime" as PcFeatureId, classId, level: 3, name: "Hunter's Rime", category: "subclass", choices: [], paragraphs: [], source: { catalogId: printed.rime, name: "Hunter's Rime" } },
    { id: "haunt" as PcFeatureId, classId, level: 15, name: source.name, category: "subclass", choices: [], paragraphs: [], source, poolIds: [own] });
  build.pools.push({ id: own, label: source.name, source, resourceKey: "frozen-haunt", capacity: 0,
    scaling: { kind: "fixed", amount: 1, classId }, recovery: [{ on: "long", kind: "all" }] });
  const sheet = rebuilt(base, build);
  return { ...sheet, winterWalker: winterWalker(sheet.build, printed, marks) };
}
const cast = (sheet: PcSheet, change: object): PcSheetCommand => ({ kind: "cast", ...marks[0], expected: sheet.revisions,
  payment: { kind: "slot", poolId: "slot:4" as never }, ...change });

test("the benefit follows the held subclass at its level, never a feature it left behind or one without its import", () => {
  const read = (sheet: PcSheet, from = printed) => winterWalker(sheet.build, from, marks);
  expect([2, 3, 14, 15].map(level => read(winter(level)))).toEqual([undefined, { level: 3, marks }, { level: 14, marks }, { level: 15, marks, haunt: own }]);
  const sheet = winter(15);
  expect(winterWalker(sheet.build, printed, [])).toBeUndefined();
  expect(read(sheet, { ...printed, winterWalker: 60 })).toBeUndefined();
  const other = structuredClone(sheet);
  delete other.build.classes[0].subclass;
  expect(read(other)).toBeUndefined();
  // A counter typed by hand says nothing about what the form costs.
  const typed = structuredClone(sheet);
  typed.build.pools.find(pool => pool.id === own)!.source = { name: "Frozen Haunt" };
  expect(read(typed)).toEqual({ level: 15, marks });
  // The other class of a mixed character does not raise the level.
  const mixed = structuredClone(sheet);
  mixed.build.classes.push({ ...mixed.build.classes[0], id: "fighter" as PcClassId, level: 5, subclass: undefined });
  expect(read(mixed)?.level).toBe(15);
});

test("a linked copy of the same features on another class, or on an old Ranger, gives nothing in any order", () => {
  const { build } = winter(3);
  const [own] = build.classes;
  const other = "fighter" as PcClassId;
  const [rime, form] = build.features;
  const copies = [rime, form].map(row => ({ ...row, id: ("copy-" + row.id) as PcFeatureId, classId: other }));
  for (const parent of [{ name: "Fighter", choices: [] }, { ...own.origin, catalogId: 9, choices: [] }]) {
    const higher = { ...own, id: other, level: 17, origin: parent };
    const mixed = [{ ...build, classes: [higher, own], features: [...copies, ...build.features] },
      { ...build, classes: [own, higher], features: [...build.features, ...copies] }];
    expect(mixed.map(row => winterWalker(row, printed, marks))).toEqual([{ level: 3, marks }, { level: 3, marks }]);
  }
});

test("a save marks a copy added by hand, which then neither hides the award nor stands in for it once withdrawn", () => {
  const { build } = winter(17);
  const award = (id: string) => ({ applied: ["award." + id] });
  const [{ id: classId }] = build.classes;
  const held = { ...build, features: build.features.map(row => row.source.catalogId === printed.rime || row.source.catalogId === printed.haunt
    ? { ...row, source: { ...row.source, ...award("subclass:" + classId) } } : row) };
  const added = held.features.filter(row => row.source.applied?.includes("award.subclass:" + classId))
    .map(({ poolIds: _, ...row }) => ({ ...row, id: ("copy-" + row.id) as PcFeatureId, source: { ...row.source, applied: undefined } }));
  const both = settleBeastAwards(held, { ...held, features: [...added, ...held.features] }, printed);
  expect(winterWalker(both, printed, marks)).toEqual({ level: 17, marks, haunt: own });
  const awarded = new Set(held.features.map(row => row.id));
  const left = settleBeastAwards(both, { ...both, features: both.features.filter(row => !awarded.has(row.id)) }, printed);
  expect(left.features.length).toBeGreaterThan(0);
  expect(winterWalker(left, printed, marks)).toBeUndefined();
  // A save from before the marks keeps working, also when it is saved again.
  expect(winterWalker(settleBeastAwards(build, build, printed), printed, marks)).toEqual({ level: 17, marks, haunt: own });
});

test("the form is paid beside the cast, from its own use first, and a payment can be offered before the roll", () => {
  const sheet = winter(17);
  expect(hauntPayments(sheet.calculated.pools, sheet.winterWalker!).map(pool => pool.id)).toEqual([own]);
  expect(previewPcSheetCommand(sheet, cast(sheet, {}))).toMatchObject({ ok: true });
  expect(applyPcSheetCommand(sheet, cast(sheet, {}))).toMatchObject({ ok: false });
  const spent = rebuilt(sheet, sheet.build, { ...sheet.play, spent: { [own]: 1 } });
  const later = { ...spent, winterWalker: sheet.winterWalker };
  expect(hauntPayments(later.calculated.pools, later.winterWalker!).map(pool => pool.id)).toEqual(["slot:4", "slot:5"]);
  const last = { ...later, ...rebuilt(later, later.build, { ...later.play, spent: { [own]: 1, "slot:4": 2 } }), winterWalker: later.winterWalker };
  const both = cast(last, { winter: { roll: 3, haunt: "slot:4" } });
  expect(previewPcSheetCommand(last, both)).toMatchObject({ ok: false });
  expect(applyPcSheetCommand(later, cast(later, { winter: { roll: 3, haunt: "slot:4" } })))
    .toMatchObject({ ok: true, change: { play: { tempHp: 20, spent: { [own]: 1, "slot:4": 2 } } } });
});
