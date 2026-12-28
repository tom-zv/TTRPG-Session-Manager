import { expect, test } from "vitest";
import type { PcDruidAction, PcDruidActor, PcDruidBeast } from "shared/DTO/pcSheets/druid.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { beastLimit, currentBeastUse, familiarAction } from "./beastUses.js";
import { reconcileDruidPlay } from "./rules.js";
import { beast, druidAction, druidFixture, plan, rest, run, use } from "./fixture.testSupport.js";

const web = { name: "Web (Recharge 5-6)", actionType: "action", description: "DEX save." };
const ink = { name: "Ink Cloud (1/Day)", actionType: "reaction", description: "Release ink." };
const spider: PcDruidBeast = { ...beast, name: "Giant Spider", cr: 1, actions: [web] };
const octopus: PcDruidBeast = { ...beast, name: "Octopus", cr: 0, actions: [ink] };
const ready = () => druidFixture(8, "land", { known: [spider, octopus] });
const part = (actor: PcDruidActor = "form", recharge?: number): Extract<PcDruidAction, { kind: "beastUse" }> =>
  ({ kind: "beastUse", actor, part: "action", index: 0, ...(recharge !== undefined && { recharge }) });

test("only printed daily and rest or d6 limits get controls, and a familiar keeps its non-attacks", () => {
  expect(beastLimit("Rock (Recharge 6)")).toEqual({ max: 1, recharge: 6 });
  expect(beastLimit("Quickness (Recharge 5–6)")).toEqual({ max: 1, recharge: 5 });
  expect(beastLimit("Bite (Recharges when the target is released)")).toBeUndefined();
  expect(beastLimit("Action (2/Day)")).toMatchObject({ daily: true, max: 2 });
  expect(familiarAction(ink)).toBe(true);
  expect(familiarAction({ ...web, name: "Bubble Dash", description: "Move underwater." })).toBe(true);
  expect(familiarAction({ ...web, name: "Bite", description: "Melee Attack Roll: +4, reach 5 ft. Hit: 1 Piercing damage." })).toBe(false);
});

test("Web requires one eligible roll at each turn start and recharges on a Short Rest", () => {
  const active = use(ready(), { kind: "shape", form: 0 });
  expect(plan(active, druidAction(part("form", 6))).ok).toBe(false);
  const spent = use(active, part());
  expect(plan(spent, druidAction(part())).ok).toBe(false);
  expect(plan(spent, druidAction(part("form", 5))).ok).toBe(false);
  const next = use(spent, { kind: "newTurn" });
  expect(validatePcSheetCommand({ kind: "druid", action: part("form", 7), expected: next.revisions }).ok).toBe(false);
  const failed = use(next, part("form", 4));
  expect(plan(failed, druidAction(part("form", 5))).ok).toBe(false);
  const recharged = use(use(failed, { kind: "newTurn" }), part("form", 5));
  expect(recharged.play.druid?.beastUses).toBeUndefined();
  expect(plan(recharged, druidAction(part())).ok).toBe(true);
  expect(plan(run(failed, rest("short")), druidAction(part())).ok).toBe(true);
});

test("daily limits survive switching bodies and a Short Rest, release at a Long Rest and follow Undo’s reindexing", () => {
  const active = use(ready(), { kind: "shape", form: 1 });
  const spent = use(active, part());
  const again = use(use(spent, { kind: "leave" }), { kind: "shape", form: 1 });
  expect(plan(again, druidAction(part())).ok).toBe(false);
  expect(plan(run(again, rest("short")), druidAction(part())).ok).toBe(false);
  expect(plan(use(run(again, rest("long")), { kind: "shape", form: 1 }), druidAction(part())).ok).toBe(true);
  expect(plan(use(again, { kind: "shape", form: 0 }), druidAction(part())).ok).toBe(true);
  const undone = reconcileDruidPlay(druidFixture(3, "land").build, again.play).druid!;
  expect(undone.shape?.form).toBe(0);
  expect(currentBeastUse(undone, part())?.remaining).toBe(0);
});

test("the four summons use separate resources and turns even if their summoner is down", () => {
  const sheet = druidFixture(14, "shepherd", { hp: 0, play: {
    druid: { classId: ready().build.classes[0].id, known: [], summons: Array.from({ length: 4 }, () => ({ beast: spider, hp: 10 })) },
  } });
  const spent = use(sheet, part(0));
  expect(currentBeastUse(spent.play.druid!, part(1))?.remaining).toBe(1);
  expect(plan(use(spent, { kind: "newTurn" }), druidAction(part(0, 6))).ok).toBe(false);
  const turn = use(use(spent, part(1)), { kind: "summonTurn", index: 0 });
  expect(currentBeastUse(use(turn, part(0, 6)).play.druid!, part(0))?.remaining).toBe(1);
  expect(plan(turn, druidAction(part(1, 6))).ok).toBe(false);
  expect(plan(use(turn, { kind: "summonHp", index: 2, hp: 0 }), druidAction(part(2))).ok).toBe(false);
  expect(plan(use(turn, { kind: "endSummons" }), druidAction(part(3))).ok).toBe(false);
});
