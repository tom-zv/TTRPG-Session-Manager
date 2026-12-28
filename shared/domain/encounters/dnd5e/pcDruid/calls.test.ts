import { expect, test } from "vitest";
import type { PcDruidCallKind } from "shared/DTO/pcSheets/druid.js";
import type { PcCondition, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { calledCreature } from "./calledCreature.js";
import { afterDruidCommand } from "./recovery.js";
import { afterDruidCast, conjuredDamage, druidCalls, druidCastingConcentration } from "./calls.js";
import { cast, id, rest, run, src, summonerFixture, use } from "./fixture.testSupport.js";

const command = (sheet: PcSheet, key: PcDruidCallKind, rank: number, druidChoice?: number) => ({
  kind: "cast" as const, sourceId: src, spellId: id(key), payment: { kind: "slot" as const, poolId: `slot:${rank}` as const },
  ...(druidChoice !== undefined && { druidChoice }), expected: sheet.revisions,
});

function summon(key: PcDruidCallKind, rank: number, choice?: number) {
  const sheet = summonerFixture();
  const result = applyPcSheetCommand(sheet, command(sheet, key, rank, choice));
  if (!result.ok || !result.change.play?.druid?.call) throw new Error(JSON.stringify(result));
  const { call, clocks } = result.change.play.druid;
  expect(call).toMatchObject({ kind: key, rank, attack: 10, dc: 18, modifier: 4, proficiency: 6 });
  expect(clocks).toEqual([{ effect: "call", rounds: druidCalls[key].minutes * 10 }]);
  expect(result.change.play.spent[`slot:${rank}`]).toBe(1);
  return call;
}

test.each([
  ["beast", 0, 2, 13, 20, "1d8+6"], ["beast", 1, 5, 16, 45, "1d8+9"], ["beast", 2, 9, 20, 65, "1d8+13"],
  ["fey", 0, 3, 15, 30, "2d6+6"], ["fey", 1, 4, 16, 40, "2d6+7"], ["fey", 2, 6, 18, 60, "2d6+9"],
  ["insect", 0, 4, 15, 30, "1d6+7"], ["insect", 1, 5, 16, 40, "1d10+8"], ["insect", 2, 9, 20, 80, "1d6+12"],
  ["elemental", 0, 4, 15, 50, "1d10+8"], ["elemental", 1, 5, 16, 60, "1d10+9"],
  ["elemental", 2, 6, 17, 70, "1d10+10"], ["elemental", 3, 9, 20, 100, "1d10+13"],
  ["plant", 0, 5, 16, 50, "1d4+5"], ["plant", 1, 5, 18, 50, "1d10+8"], ["plant", 2, 9, 20, 90, "1d10+12"],
  ["dinosaur", 0, 6, 19, 60, "1d10+11"], ["dinosaur", 1, 6, 17, 60, "1d10+11"], ["dinosaur", 2, 9, 20, 90, "2d10+14"],
] as const)("%s choice %i at rank %i derives the printed stats and exact payment", (key, choice, rank, ac, max, damage) => {
  const call = summon(key, rank, choice);
  const body = calledCreature(call);
  expect(body).toMatchObject({ ac, max });
  expect(body?.attacks.at(-1)?.damage).toBe(damage);
  expect(call.hp).toBe(max);
  expect(body?.tough).toBe(key === "dinosaur" ? Math.floor(rank / 2) : undefined);
});

test("corrected higher-slot Conjure damage, including both stages of Conjure Elemental", () => {
  expect(conjuredDamage(summon("animals", 7))).toMatchObject({ damage: "7d10" });
  expect(conjuredDamage(summon("woodland", 5))).toMatchObject({ damage: "6d8" });
  expect(conjuredDamage(summon("minor", 9))).toEqual({ damage: "7d8" });
  expect(conjuredDamage(summon("element", 6, 1))).toEqual({ damage: "9d8", repeat: "5d8", type: "Thunder" });
  expect(conjuredDamage(summon("feySpirit", 8))).toEqual({ damage: "5d12+4", type: "Psychic" });
});

test("unsupported, stale, forged or underpaid casts cannot create a summon or spend a slot", () => {
  const sheet = summonerFixture();
  const ask = command(sheet, "insect", 4, 1);
  expect(validatePcSheetCommand(ask).ok).toBe(true);
  expect(validatePcSheetCommand({ ...ask, druidChoice: 4 }).ok).toBe(false);
  expect(validatePcSheetCommand({ ...ask, hp: 200 }).ok).toBe(false);
  for (const attempt of [command(sheet, "insect", 4, 3), command(sheet, "insect", 2, 1),
    { ...ask, spellId: id("own") }, { ...ask, expected: { ...sheet.revisions, play: 7 } }]) {
    expect(applyPcSheetCommand(sheet, attempt).ok).toBe(false);
  }
  expect(applyPcSheetCommand({ ...sheet, druidCalls: undefined }, ask).ok).toBe(false);
  expect(sheet.play.spent).toEqual({});
});

test("a spell summary stays alive through Wild Shape, ends on death, expiry, replacement or concentration loss", () => {
  const ready = summonerFixture();
  const active = run(ready, command(ready, "insect", 5, 1));
  const hurt = use(active, { kind: "callHp", hp: 14 });
  const shape = use(hurt, { kind: "shape", form: 0 });
  expect(shape.play.druid?.call).toMatchObject({ hp: 14, kind: "insect" });
  expect(use(shape, { kind: "passTime", rounds: 100 }).play.druid?.call).toBeUndefined();
  expect(use(hurt, { kind: "endCall" }).play.druid?.clocks).toBeUndefined();
  expect(use(hurt, { kind: "callHp", hp: 0 }).play.druid?.call).toBeUndefined();
  expect(run(hurt, rest("short")).play.druid?.call).toBeUndefined();
  expect(run(hurt, cast("own")).play.druid?.call).toEqual(hurt.play.druid?.call);
  expect(run(hurt, { kind: "setConditions", conditions: [{ id: "stun" as PcCondition["id"], name: "Stunned" }] }).play.druid?.call).toBeUndefined();
  const instead = run({ ...hurt, druidCalls: ready.druidCalls }, command(hurt, "plant", 6, 0));
  expect(instead.play.druid?.call).toMatchObject({ hp: 60, kind: "plant" });
  expect(instead.play.druid?.clocks).toEqual([{ effect: "call", rounds: 600 }]);
  expect(run(instead, command(instead, "beast", 2)).play.druid?.call).toBeUndefined();
});

test("a Ritual, a long casting time or another concentration spell displaces a spirit while an Action keeps it", () => {
  const ready = summonerFixture();
  const sheet = run(ready, command(ready, "beast", 2, 1));
  const spirit = sheet.play.druid?.call;
  expect(spirit).toMatchObject({ kind: "beast", choice: 1 });
  for (const key of ["own", "speak"]) expect(run(sheet, cast(key)).play.druid?.call).toEqual(spirit);
  for (const body of [cast("speak", { kind: "ritual" }), cast("reincarnate", { kind: "slot", poolId: "slot:5" }),
    cast("awaken", { kind: "slot", poolId: "slot:5" }), cast("entangle")]) {
    const after = run(sheet, body);
    expect(after.play.druid?.call).toBeUndefined();
    expect(after.play.druid?.clocks).toBeUndefined();
  }
  expect(run(sheet, cast("speak", { kind: "ritual" })).play.spent).toEqual(sheet.play.spent);
  const growth = { sourceId: src, spellId: id("growth"), castLevel: 3, payment: { kind: "slot", poolId: "slot:3" } } as const;
  expect(run(sheet, { kind: "cast", ...growth }).play.druid?.call).toEqual(spirit);
  const enrichment = { play: sheet.play };
  afterDruidCast(sheet, growth, undefined, enrichment, true);
  expect(enrichment.play.druid?.call).toBeUndefined();
});

test("an upcast which removes concentration leaves a summon, and minutes matter even for instantaneous duration", () => {
  const sheet = summonerFixture();
  const spell = sheet.calculated.spells.find(row => row.id === id("entangle"))!;
  const check = (name: string, castLevel: number, source = "XPHB") =>
    druidCastingConcentration({ ...spell, name, level: 3, source }, { castLevel, payment: { kind: "slot", poolId: "slot:5" } });
  expect(check("Bestow Curse", 4)).toBe(true);
  expect(check("Bestow Curse", 5)).toBe(false);
  expect(check("Major Image", 4)).toBe(false);
  expect(check("Major Image", 4, "PHB")).toBe(true);
  expect(check("Major Image", 6, "PHB")).toBe(false);
  const time = (castingTime: string) => druidCastingConcentration({ ...spell, details: { ...spell.details!, concentration: false, castingTime } },
    { payment: { kind: "atWill" }, castLevel: 1 });
  expect(time("1 minute")).toBe(true);
  expect(time("10 Minutes")).toBe(true);
  expect(time("1 Bonus Action")).toBe(false);
  expect(time("Reaction, which you take when an hour has passed")).toBe(false);
});
test("private saves follow the spell through temp-only hits, damage, checks and a failed or replaced effect", () => {
  const ready = summonerFixture();
  const castBeast = run(ready, command(ready, "beast", 2, 1));
  const grant = run(castBeast, { kind: "setTempHp", hp: 112 });
  const first = run(grant, { kind: "damage", amount: 25 });
  expect(first.vitals.currentHp).toBe(grant.vitals.currentHp);
  expect(first.play.druid?.call?.concentrationSaves).toEqual([12]);
  const hit = run(run(first, { kind: "damage", amount: 83 }), { kind: "damage", amount: 9 });
  expect(hit.vitals.currentHp).toBe(grant.vitals.currentHp - 5);
  expect(hit.play.druid?.call?.concentrationSaves).toEqual([12, 30, 10]);
  const held = use(hit, { kind: "maintain" });
  expect(held.play.druid?.call?.concentrationSaves).toEqual([30, 10]);
  expect(use(held, { kind: "endCall" }).play.druid?.call).toBeUndefined();
  expect(run({ ...held, druidCalls: ready.druidCalls }, command(held, "insect", 5, 1)).play.druid?.call?.concentrationSaves).toBeUndefined();
  expect(run(held, { kind: "damage", amount: held.vitals.currentHp }).play.druid?.call).toBeUndefined();
  expect(applyPcSheetCommand(grant, { kind: "druid", action: { kind: "maintain" }, expected: grant.revisions }).ok).toBe(false);
  expect(run(grant, { kind: "setTempHp", hp: 7 }).play.druid?.call?.concentrationSaves).toBeUndefined();
  expect(run(grant, { kind: "setHp", hp: 7 }).play.druid?.call?.concentrationSaves).toBeUndefined();
  expect(run(grant, { kind: "damage", amount: 0 }).play.druid?.call?.concentrationSaves).toBeUndefined();
});

test("a ward absorbs damage before the save DC, even when only temporary HP take the overflow", () => {
  const ready = summonerFixture();
  const sheet = run(run(ready, command(ready, "beast", 2, 1)), { kind: "setTempHp", hp: 50 });
  const afterWard = (amount: number, tempHp: number, lost = 0) => {
    // A 22 HP Arcane Ward has already reduced the incoming damage in the ordinary damage planner.
    const change = { currentHp: sheet.vitals.currentHp - lost, play: { ...sheet.play, tempHp } };
    afterDruidCommand(sheet, { kind: "damage", amount, expected: sheet.revisions }, change);
    return change.play.druid?.call?.concentrationSaves;
  };
  expect(afterWard(5, 50)).toBeUndefined();
  expect(afterWard(22, 50)).toBeUndefined();
  expect(afterWard(46, 26)).toEqual([12]);
  expect(afterWard(75, 0, 3)).toEqual([26]);
});
