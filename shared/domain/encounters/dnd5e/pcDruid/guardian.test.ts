import { expect, test } from "vitest";
import type { PcCondition, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { projectPcSheet } from "../pcSheet.js";
import { resolvedDamageDefenses } from "../combat/damageDefenses.js";
import { recordTrait } from "../pcAcquire/traits.js";
import { cast, druidFixture, plan, rest, run, use, ws } from "./fixture.testSupport.js";
import { guardianBonus, guardianPool } from "./guardian.js";
import { guardianWolf, withHide } from "./guardian.testSupport.js";

function transform(sheet: PcSheet, keepTemp?: true) {
  const result = applyPcSheetCommand(sheet, {
    kind: "druid", expected: sheet.revisions,
    action: { kind: "guardian", beastId: 8, inventoryRevision: sheet.revisions.inventory, rowId: "hide", keepTemp },
  }, { druidBeasts: new Map([[8, guardianWolf]]) });
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  expect(result.change).toMatchObject({ castsSpell: true });
  return projectPcSheet({ ...sheet, revisions: result.revisions, inventory: sheet.inventory.items, play: result.change.play });
}

test.each([1, 2, 3] as const)("retained armor and melee while in Wild Shape, rank %i", rank => {
  const caster = withHide(rank, druidFixture(5, "land"));
  const active = (sheet: PcSheet) => [sheet.calculated.ac.total, guardianBonus(sheet.inventory.items, sheet.play.druid)];
  const shape = { kind: "shape", form: 0 } as const;
  expect(active(caster)[1]).toBe(0);
  const worn = use(caster, shape);
  expect(active(worn)).toEqual([15 + rank, rank]);
  expect(poolFor(worn).current).toBe(1);
  expect(active(use(worn, { kind: "leave" }))[1]).toBe(0);
  const dropped = use(caster, { ...shape, drop: ["hide"] });
  expect(active(dropped)).toEqual([12, 0]);
  expect(active(use(withHide(rank, caster, { copy: undefined }), shape))).toEqual([12, 0]);
  expect(active(use(withHide(rank, caster, { equipped: false }), shape))).toEqual([12, 0]);
  expect(active(use(withHide(rank, caster, { rules: undefined }), shape))).toEqual([12, 0]);
});

const poolFor = (sheet: PcSheet) => guardianPool(sheet.inventory.items[0], sheet.play);

test("reviewed defenses use the active body and worn gear, and never expose gear IDs or turn condition immunities into damage types", () => {
  const base = withHide(3, druidFixture(14, "spores"));
  const caster = projectPcSheet({ ...base, inventory: [...base.inventory.items, {
    rowId: "ring", name: "Ring", quantity: 1, equipped: true,
    rules: { effects: [{ kind: "defense", mode: "resist", value: "fire" }] },
  }] });
  const defenses = (sheet: PcSheet) => resolvedDamageDefenses(sheet.calculated.defenses);
  const resist = (damageType: string) => ({ damageType, kind: "resistance" });
  const shape = { kind: "shape", form: 0 } as const;
  expect(defenses(caster)).toEqual([resist("acid"), resist("fire")]);
  const worn = use(caster, { ...shape, worn: ["ring"] });
  expect(defenses(worn)).toEqual([resist("cold"), resist("fire")]);
  expect(worn.calculated.criticalProtection).toBe("fungalBody");
  expect(defenses(use(caster, shape))).toEqual([resist("cold")]);
  const dropped = use(caster, { ...shape, drop: ["ring"] });
  expect(defenses(use(dropped, { kind: "leave" }))).toEqual([resist("acid")]);
  const guardian = transform(caster);
  expect(guardian.calculated.criticalProtection).toBeUndefined();
  expect(defenses(guardian)).toEqual([resist("cold")]);
  expect(defenses(use(guardian, { kind: "leave" }))).toEqual(defenses(caster));
  const marked = recordTrait(base.build, `class:${base.build.classes[0].id}`, base.entity,
    { kind: "defense", value: "acid", category: "resistances", conditionNote: "While raging" });
  const retained = projectPcSheet({ ...base, build: marked, inventory: base.inventory.items });
  expect(defenses(use(retained, shape))).toEqual([resist("cold"), { ...resist("acid"), conditionNote: "While raging" }]);
  expect(defenses(transform(retained))).toEqual([resist("cold")]);
});

test("Polymorph keeps mental scores, uses the form's bonuses and blocks Moon casting until concentration ends", () => {
  const ready = withHide(3, druidFixture(19, "moon", { play: { tempHp: 80 } }));
  const wolf = transform(ready, true);
  expect(wolf.vitals).toMatchObject({ tempHp: 80, currentHp: 42, maxHp: 42 });
  expect(wolf.calculated).toMatchObject({ ac: { total: 17 }, proficiency: 2, size: "huge",
    abilities: { str: { score: 22 }, con: { score: 16 }, wis: { score: 18 }, int: { score: 13 }, cha: { score: 10 } },
    skills: { perception: { total: 8 }, nature: { rank: "none" } }, saves: { con: { total: 3 } } });
  expect(plan(wolf, cast("circle")).ok).toBe(false);
  expect(poolFor(wolf)).toMatchObject({ current: 0, spent: 1 });
  expect(wolf.play.spent[ws]).toBeUndefined();
  expect(run(wolf, rest("short")).calculated.druidForm).toBeUndefined();
  const back = use(wolf, { kind: "leave" });
  expect(back.vitals.tempHp).toBe(80);
  expect(plan(back, cast("circle")).ok).toBe(true);
  expect(poolFor(back).current).toBe(0);
  expect(() => transform(withHide(3, druidFixture(5, "land", { play: { spent: { "item:hide:polymorph": 1 } } })))).toThrow(/dawn/);
});

test("Beast Spells permits casting the vestige over a running shape and losing the last temporary HP uncovers it", () => {
  const active = (level: number) => use(withHide(3, druidFixture(level)), { kind: "shape", form: 0 });
  expect(() => transform(active(17))).toThrow(/Wild Shape/);
  const polymorph = transform(active(18));
  const afterHour = use(polymorph, { kind: "passTime", rounds: 600 });
  expect(afterHour.vitals.tempHp).toBe(0);
  expect(afterHour.play.druid?.shape).toMatchObject({ form: 0, hours: 8 });
  expect(afterHour.play.druid?.clocks).toEqual([{ effect: "shape", rounds: 4800 }]);
  expect(run(polymorph, { kind: "setTempHp", hp: 10 }).calculated.druidForm?.name).toBe("Guardian Wolf");
  const back = run(polymorph, { kind: "damage", amount: 66 });
  expect(back.calculated.druidForm?.name).toBe("Wolf");
  expect(back.vitals.tempHp).toBe(0);
  expect(back.play.spent[ws]).toBe(1);
  expect(run(polymorph, rest("short")).play.druid?.shape).toMatchObject({ form: 0, hours: 8 });
  expect(run(polymorph, { kind: "damage", amount: 110 }).calculated.druidForm).toBeUndefined();
});

test("Polymorph loses only its own remaining temporary HP at the end, including on rest and incapacity", () => {
  const caster = withHide(3, druidFixture(10, "spores", { play: { tempHp: 66 } }));
  const injury = run(transform(caster), { kind: "damage", amount: 5 });
  const end = (sheet: PcSheet) => use(sheet, { kind: "leave" }).vitals.tempHp;
  const stun = (sheet: PcSheet) => run(sheet, { kind: "setConditions",
    conditions: [{ id: "stun" as PcCondition["id"], name: "Stunned" }] });
  expect(injury.vitals.tempHp).toBe(61);
  expect(end(injury)).toBe(0);
  expect(run(injury, rest("short")).vitals.tempHp).toBe(0);
  expect(stun(injury).vitals.tempHp).toBe(0);
  expect(stun(injury).calculated.druidForm).toBeUndefined();
  const retained = transform(caster, true);
  expect(end(retained)).toBe(66);
  expect(run(retained, rest("short")).vitals.tempHp).toBe(66);
  expect(stun(retained).vitals.tempHp).toBe(66);
  const replacement = run(injury, { kind: "setTempHp", hp: 12 });
  expect(end(replacement)).toBe(12);
  const tie = run(injury, { kind: "setTempHp", hp: 61 });
  expect(tie.play.druid?.shape?.guardianTemp).toBeUndefined();
  expect(end(tie)).toBe(61);
  expect(injury.play.druid?.shape?.guardianTemp).toBe(true);
  const spores = use(caster, { kind: "symbiosis" });
  expect(transform(spores).play.druid?.shape?.guardianTemp).toBe(true);
  expect(transform(spores).play.druid?.symbiosis).toBeUndefined();
  expect(use(transform(spores, true), { kind: "leave" }).play.druid?.symbiosis).toBe("halo");
});
test("Guardian Polymorph can maintain a hit or end on failure with only the armor's own remaining HP", () => {
  const transformed = transform(withHide(3, druidFixture(8, "land")));
  const hit = run(transformed, { kind: "damage", amount: 35 });
  expect(hit.play.druid?.shape?.concentrationSaves).toEqual([17]);
  const held = use(hit, { kind: "maintain" });
  expect(held.play.druid?.shape?.concentrationSaves).toBeUndefined();
  expect(held.vitals.tempHp).toBe(31);
  expect(use(hit, { kind: "leave" }).vitals.tempHp).toBe(0);
  const other = run(hit, { kind: "setTempHp", hp: 45 });
  expect(use(other, { kind: "leave" }).vitals.tempHp).toBe(45);
});
