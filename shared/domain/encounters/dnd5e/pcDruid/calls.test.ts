import { expect, test } from "vitest";
import type { PcDruidCalledKind } from "shared/DTO/pcSheets/druid.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { calledCreature } from "./calledCreature.js";
import { cast, id, rest, run, src, summonerFixture, use } from "./fixture.testSupport.js";

const command = (sheet: PcSheet, key: PcDruidCalledKind, rank: number, druidChoice?: number) => ({
  kind: "cast" as const, sourceId: src, spellId: id(key), payment: { kind: "slot" as const, poolId: `slot:${rank}` as const },
  ...(druidChoice !== undefined && { druidChoice }), expected: sheet.revisions,
});

function summon(key: PcDruidCalledKind, rank: number, choice: number) {
  const sheet = summonerFixture();
  const result = applyPcSheetCommand(sheet, command(sheet, key, rank, choice));
  if (!result.ok || !result.change.play?.druid?.called) throw new Error(JSON.stringify(result));
  const { called } = result.change.play.druid;
  expect(called).toMatchObject({ kind: key, rank, attack: 10, dc: 18, proficiency: 6 });
  expect(result.change.play.spent[`slot:${rank}`]).toBe(1);
  return called;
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

test("a called body keeps its HP through Wild Shape and other spells, and ends at zero, on a rest or for the next one", () => {
  const ready = summonerFixture();
  const active = run(ready, command(ready, "insect", 5, 1));
  const hurt = use(active, { kind: "calledHp", hp: 14 });
  expect(use(hurt, { kind: "shape", form: 0 }).play.druid?.called).toMatchObject({ hp: 14, kind: "insect" });
  expect(run(hurt, cast("own")).play.druid?.called).toEqual(hurt.play.druid?.called);
  expect(use(hurt, { kind: "endCalled" }).play.druid?.called).toBeUndefined();
  expect(use(hurt, { kind: "calledHp", hp: 0 }).play.druid?.called).toBeUndefined();
  expect(run(hurt, rest("short")).play.druid?.called).toBeUndefined();
  const instead = run({ ...hurt, druidCalls: ready.druidCalls }, command(hurt, "plant", 6, 0));
  expect(instead.play.druid?.called).toMatchObject({ hp: 60, kind: "plant" });
});
