import { expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { druidHealing } from "./calls.js";
import { cast, druidAction, druidFixture, id, plan, rest, run, src, summonerFixture, use } from "./fixture.testSupport.js";

const prep = () => summonerFixture(druidFixture(18, "moon", { warcraft: true, hp: 3 }));
const spell = (key: string, rank: number, druidChoice = 0) => ({
  kind: "cast" as const, sourceId: src, spellId: id(key), payment: { kind: "slot" as const, poolId: `slot:${rank}` as const }, druidChoice,
});
const heal = (healing: number) => ({ kind: "regrowth" as const, healing });
const next = (sheet: PcSheet) => use(sheet, { kind: "newTurn" });

test("Regrowth counts actual HP, restores the full final roll and ends, without restoring the slot", () => {
  const initial = run(prep(), spell("regrowth", 4, 1));
  expect(initial.play.druid?.call).toMatchObject({ kind: "regrowth", choice: 1, rank: 4 });
  expect(initial.play.druid?.clocks).toEqual([{ effect: "call", rounds: 10 }]);
  expect(plan(initial, druidAction(heal(25))).ok).toBe(false);
  const first = use(initial, heal(18));
  expect(first.vitals.currentHp).toBe(21);
  expect(first.play.druid?.call?.restored).toBe(18);
  expect(plan(first, druidAction(heal(2))).ok).toBe(false);
  const start = next(first);
  expect(plan(start, druidAction(heal(9))).ok).toBe(false);
  const ended = use(start, heal(8));
  expect(ended.vitals.currentHp).toBe(29);
  expect(ended.play.druid?.call).toBeUndefined();
  expect(ended.play.druid?.clocks).toBeUndefined();
  expect(ended.play.spent["slot:4"]).toBe(1);
  const full = use(run(initial, { kind: "setHp", hp: initial.vitals.maxHp - 2 }), heal(24));
  expect(full.vitals.currentHp).toBe(full.vitals.maxHp);
  expect(full.play.druid?.call?.restored).toBe(2);
  expect(use(next(full), heal(8)).play.druid?.call?.restored).toBe(2);
});

test("another target's Regrowth accepts zero, ignores invented choices, never edits the caster and expires normally", () => {
  const sheet = prep();
  expect(plan(sheet, spell("regrowth", 3, 2)).ok).toBe(false);
  expect(plan({ ...sheet, druidCalls: [] }, spell("regrowth", 3)).ok).toBe(false);
  const other = run(sheet, spell("regrowth", 3));
  const full = use(other, heal(0));
  expect(full.play.druid?.call?.restored).toBe(0);
  expect(use(next(full), heal(7)).vitals.currentHp).toBe(sheet.vitals.currentHp);
  expect(plan(next(other), druidAction(heal(9))).ok).toBe(false);
  expect(use(other, { kind: "passTime", rounds: 10 }).play.druid?.call).toBeUndefined();
  expect(use(other, heal(24)).play.druid?.call).toBeUndefined();
  expect(validatePcSheetCommand({ ...druidAction(heal(45)), expected: sheet.revisions }).ok).toBe(false);
});

test("Tranquility uses the paid rank, self inclusion is optional and concentration ends the chosen resistance", () => {
  const check = (sheet: PcSheet) => sheet.calculated.defenses.resist.map(row => row.value);
  const others = run(prep(), spell("tranquility", 6));
  expect(check(others)).toEqual(["acid"]);
  expect(druidHealing(others.play.druid!.call!).dice).toBe(2);
  const me = run(prep(), spell("tranquility", 9, 1));
  expect(druidHealing(me.play.druid!.call!).dice).toBe(5);
  const physical = ["bludgeoning", "piercing", "slashing"];
  expect(check(me)).toEqual(expect.arrayContaining(physical));
  expect(check(use(me, { kind: "shape", form: 0 }))).toEqual(expect.arrayContaining(physical));
  const bonus = use(me, { kind: "tranquility" });
  expect(plan(bonus, druidAction({ kind: "tranquility" })).ok).toBe(false);
  expect(plan(next(bonus), druidAction({ kind: "tranquility" })).ok).toBe(true);
  expect(check(use(bonus, { kind: "endCall" }))).toEqual(["acid"]);
  expect(check(run(me, rest("short")))).toEqual(["acid"]);
  expect(check(run(me, { kind: "setHp", hp: 0 }))).toEqual(["acid"]);
});

test("Tree of Life, a held Sickle and a single Enhanced Bond add only their own eligible dice", () => {
  const ready = summonerFixture(druidFixture(18, "wildfire", { warcraft: true }));
  const tree = use(use(ready, { kind: "wildfire" }), { kind: "tree", spellId: id("tree"), slot: "slot:8" });
  const held = run({ ...tree, druidCalls: ready.druidCalls }, spell("regrowth", 5));
  const call = held.play.druid!.call!;
  expect(druidHealing(call)).toEqual({ dice: 4, max: 32 });
  expect(druidHealing({ ...call, sickleHealing: true }, true)).toEqual({ dice: 5, max: 44 });
  const later = next(use(held, heal(4)));
  expect(druidHealing(later.play.druid!.call!, true)).toEqual({ dice: 2, max: 16 });
  const bond = { ...heal(11), bond: true as const };
  const spent = next(use(later, bond));
  expect(plan(spent, druidAction(bond)).ok).toBe(false);
  expect(druidHealing(spent.play.druid!.call!, true)).toEqual({ dice: 1, max: 8 });
});
test.each([
  [1, 1, 0, 60], [5, 2, 0, 60], [7, 2, 4, 60], [11, 3, 4, 60], [15, 3, 4, 360], [17, 4, 4, 360],
])("Wrath scales at level %i and only Potent Spellcasting changes damage and range", (level, dice, damage, range) => {
  const ready = summonerFixture(druidFixture(level, "moon", { warcraft: true, potent: true }));
  const first = run(ready, cast("wrath", { kind: "atWill" }));
  expect(first.play.druid?.strikes?.wrath).toMatchObject({ dice, damage, range });
  expect(first.play.spent).toEqual(ready.play.spent);
  expect(next(first).play.druid?.strikes?.wrath?.lastTurn).toBe(true);
  expect(next(next(first)).play.druid?.strikes).toBeUndefined();
  expect(run(first, rest("short")).play.druid?.strikes).toBeUndefined();
  expect(use(first, { kind: "finishStrike", spell: "wrath" }).play.druid?.strikes).toBeUndefined();
  expect(run({ ...ready, druidCalls: [] }, cast("wrath", { kind: "atWill" })).play.druid?.strikes).toBeUndefined();
  expect(plan(ready, { kind: "cast", sourceId: src, spellId: id("wrath"), payment: { kind: "atWill" }, druidChoice: 0 }).ok).toBe(false);
});

test("Wrath uses character level while Starfall uses class level, with the effective spell DC and Advantage", () => {
  const caster = druidFixture(15, "moon", { warcraft: true, potent: true });
  const entry = caster.build.classes[0];
  const other: typeof entry = { id: "fighter" as typeof entry.id, level: 2, hitDie: 10, origin: { name: "Fighter", choices: [] } };
  const ready = summonerFixture({ ...caster, build: { ...caster.build, classes: [entry, other] } });
  const transformed = use(ready, { kind: "tree", spellId: id("tree"), slot: "slot:8" });
  const first = run({ ...transformed, druidCalls: ready.druidCalls }, cast("wrath", { kind: "atWill" }));
  expect(first.play.druid?.strikes?.wrath).toMatchObject({ dice: 4, damage: 4, range: 360, advantage: true });
  const falling = run({ ...first, druidCalls: ready.druidCalls }, cast("starfall", { kind: "slot", poolId: "slot:7" }));
  expect(falling.play.druid?.strikes?.starfall).toEqual({ dc: 19, level: 15 });
  expect(next(falling).play.druid?.strikes?.starfall).toBeUndefined();
  expect(falling.play.druid?.strikes?.wrath?.lastTurn).toBeUndefined();
});

test("Moonfire remains through a caster turn and resolves at the target's turn without another payment", () => {
  const ready = prep();
  const first = run(ready, cast("moonfire", { kind: "slot", poolId: "slot:5" }));
  const second = next(first);
  expect(second.play.druid?.strikes?.moonfire).toEqual({ dc: 18, rank: 5 });
  const resolved = use(second, { kind: "finishStrike", spell: "moonfire" });
  expect(resolved.play.spent["slot:5"]).toBe(1);
  expect(resolved.play.druid?.strikes).toBeUndefined();
  expect(plan(resolved, druidAction({ kind: "finishStrike", spell: "moonfire" })).ok).toBe(false);
});
