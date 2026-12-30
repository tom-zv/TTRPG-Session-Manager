import { expect, test } from "vitest";
import { changeEffects } from "../combat/applications.js";
import { afterDamage } from "../combat/triggers.js";
import { normalizeEffects } from "../combat/legacyConditions.js";
import { normalizeRoster } from "../combat/roster.js";
import { state } from "../testSupport.js";
import { actionBoardFacts } from "../useActionRequest.js";
import { pcUseEntries } from "./entries.js";
import { board, CLERIC, feature, mira, participant, sheetIntent, sheetSpell, spellRecord } from "./fixtures.testSupport.js";
import { parseUseIntent } from "./intent.js";
import { reviewUse } from "./review.js";
import type { UseStrike } from "./types.js";

const a = participant(2);
const b = participant(3);
const hit = { instanceId: 2, grade: "hit", attackTotal: 19, damage: 7 } as const;
const miss = { instanceId: 3, grade: "miss" } as const;
const critical = { instanceId: 2, grade: "critical", damage: 23 } as const;

function cast(key: "scorchingRay" | "eldritchBlast", attacks: UseStrike[], level: 2 | 3 = 2) {
  const spell = sheetSpell(key, key);
  const sheet = mira({ build: build => build.spellSources[0].spells.push(spell) });
  const intent = sheetIntent(sheet, { kind: "pcSpell", spellId: spell.id, sourceId: CLERIC },
    key === "scorchingRay" ? { kind: "slot", poolId: `slot:${level}`, marked: false } : { kind: "none" },
    { kind: "attacks", attacks }, [a, b]);
  return { intent, subject: { kind: "pc", sheet, evidence: { from: "record", spell: spellRecord(key) } } as const };
}

test("a higher slot adds one independent ray and retains repeat recipients in casting order", () => {
  const { intent, subject } = cast("scorchingRay", [hit, miss, critical, miss], 3);
  expect(parseUseIntent(intent)).toEqual({ ok: true, value: intent });
  expect(reviewUse(intent, subject, board("player", [a, b]))).toMatchObject({ ok: true, preview: {
    status: "ready", route: "gm", use: { targeting: { max: 4 }, resolution: { count: 4, damage: { roll: { text: "2d6" } } } },
    outcomes: [
      { strike: 0, instanceId: 2, effect: { portions: [{ damageType: "fire", amount: 7 }] } },
      { strike: 1, instanceId: 3, result: "miss" },
      { strike: 2, instanceId: 2, result: "critical", effect: { portions: [{ damageType: "fire", amount: 23 }] } },
      { strike: 3, instanceId: 3, effect: { kind: "none" } },
    ],
  } });
});

test.each<[string, UseStrike[], string]>([
  ["an unearned invocation bonus", [{ ...hit, agonizing: true }, miss, critical], "answer"],
  ["a missing ray", [hit, miss], "answer"],
  ["an unused recipient", [hit, critical, hit], "answer"],
  ["an unselected recipient", [hit, miss, { ...hit, instanceId: 4 }], "targetUnavailable"],
  ["a missing grade", [hit, miss, { instanceId: 2 }], "unanswered"],
  ["damage on a miss", [hit, { ...miss, damage: 5 }, critical], "answer"],
  ["a normal hit with a critical total", [hit, miss, { ...critical, grade: "hit" }], "range"],
  ["too few dice on a critical hit", [hit, miss, { ...critical, damage: 3 }], "range"],
])("the GM cannot apply %s", (_, attacks, code) => {
  const { intent, subject } = cast("scorchingRay", attacks);
  expect(reviewUse(intent, subject, board("gm", [a, b]))).toMatchObject({ ok: true, preview: { issues: [{ code }] } });
});

test("character level adds beams without changing the damage of a beam or spending a slot", () => {
  const { intent, subject } = cast("eldritchBlast", [hit, { ...miss, grade: "critical", damage: 20 }]);
  expect(reviewUse(intent, subject, board("gm", [a, b]))).toMatchObject({ ok: true, preview: { status: "ready", use: {
    castLevel: 0, targeting: { max: 2 }, sheet: { command: { payment: { kind: "atWill" } } },
    resolution: { count: 2, damage: { damageType: "force", roll: { text: "1d10" }, critical: { text: "2d10" } } },
  } } });
  const withSlot = { ...intent, payment: { kind: "slot", poolId: "slot:1", marked: true } } as const;
  expect(reviewUse(withSlot, subject, board("gm", [a, b]))).toMatchObject({ ok: false, refusal: { code: "resource" } });
});

test("an unclear invocation choice cannot silently omit its modifier", () => {
  const sheet = mira({ build: build => {
    build.spellSources[0].spells.push(sheetSpell("eldritchBlast", "beam"));
    build.features.push(feature("invocation", "Agonizing Blast", ""));
  } });
  expect(pcUseEntries(sheet).find(entry => entry.name === "Eldritch Blast")?.coverage).toMatchObject({
    status: "manual", reason: { code: "modified" },
  });
});

test.each(["Hex", "Hunter's Mark"])("%s needs a GM ruling only when its caster hits the affected creature", name => {
  const { intent, subject } = cast("scorchingRay", [hit, miss, critical]);
  const roster = normalizeRoster(state(4));
  function check(gm: boolean, source: number, recipient: number) {
    const effects = changeEffects(normalizeEffects(roster), roster,
      { type: "apply", source, targets: [{ instanceId: recipient }], preset: { name, concentration: true } })!;
    const { participants } = actionBoardFacts({ ...roster, effects }, "run", gm, roster.entityStates[1], roster.entityStates, () => undefined);
    return reviewUse(intent, subject, board(gm ? "gm" : "player", [...participants]));
  }
  expect(check(false, 1, 2)).toMatchObject({ preview: { status: "ready", route: "gm" } });
  expect(check(true, 0, 2)).toMatchObject({ preview: { status: "ready" } });
  expect(check(true, 1, 3)).toMatchObject({ preview: { status: "ready" } });
  expect(check(true, 1, 2)).toMatchObject({ preview: { status: "blocked", issues: [{ code: "answer" }, { code: "answer" }] } });
});

test("a single spell hit also needs a ruling for Hex, while a miss can proceed", () => {
  const bolt = sheetSpell("fireBolt", "bolt");
  const sheet = mira({ build: build => build.spellSources[0].spells.push(bolt) });
  const intent = sheetIntent(sheet, { kind: "pcSpell", spellId: bolt.id, sourceId: CLERIC }, { kind: "none" },
    { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7] } }, [a]);
  const subject = { kind: "pc", sheet, evidence: { from: "record", spell: spellRecord("fireBolt") } } as const;
  const gm = board("gm", [{ ...a, hitRider: "Hex" }]);
  expect(reviewUse(intent, subject, gm)).toMatchObject({ preview: { status: "blocked", issues: [{ code: "answer" }] } });
  expect(reviewUse({ ...intent, rolls: { kind: "attack", grade: "miss" } }, subject, gm)).toMatchObject({ preview: { status: "ready" } });
});

test("each ray needs the current Blade Ward, and only a miss lets another ray use it without a ruling", () => {
  const roster = normalizeRoster(state(4));
  const effects = changeEffects(normalizeEffects(roster), roster, {
    type: "apply", source: 2, targets: [{ instanceId: 2 }], preset: { name: "Shield", concentration: true },
    cast: { name: "bladeWard", printing: "revised" },
  })!;
  const bladeWard = effects.applications[0].id;
  const wardedMiss = { ...miss, instanceId: 2, bladeWard };
  const wardedHit = { ...hit, bladeWard };
  for (const gm of [true, false]) {
    const { participants } = actionBoardFacts({ ...roster, effects }, "run", gm, roster.entityStates[1], roster.entityStates, () => undefined);
    const check = (attacks: UseStrike[]) => {
      const { intent, subject } = cast("scorchingRay", attacks);
      expect(parseUseIntent(intent)).toEqual({ ok: true, value: intent });
      return reviewUse(intent, subject, board(gm ? "gm" : "player", [...participants]));
    };
    expect(check([wardedMiss, miss, wardedHit])).toMatchObject({ preview: { status: "ready" } });
    expect(check([wardedHit, miss, wardedMiss])).toMatchObject({ preview: { status: "blocked", issues: [{ code: "concentration" }] } });
    expect(check([wardedMiss, miss, hit])).toMatchObject({ preview: { status: "blocked" } });
    expect(check([wardedMiss, { ...miss, bladeWard }, wardedHit])).toMatchObject({ preview: { status: "blocked" } });
  }
});

test("pending checks and source edits stop the attack without showing a private ruling to the player", () => {
  const roster = normalizeRoster(state(4));
  const ward = changeEffects(normalizeEffects(roster), roster, {
    type: "apply", source: 2, targets: [{ instanceId: 2 }], preset: { name: "Ward", concentration: true },
    cast: { name: "bladeWard", printing: "revised" },
  })!;
  const { id: bladeWard, revision } = ward.applications[0];
  const { intent, subject } = cast("scorchingRay", [{ ...miss, instanceId: 2, bladeWard }, miss, miss]);
  const pending = afterDamage(ward, 2, 3, false);
  const edited = changeEffects(ward, roster, { type: "edit", applicationId: bladeWard, revision, source: 3 })!;
  for (const effects of [pending, edited]) {
    const check = (gm: boolean) => {
      const { participants } = actionBoardFacts({ ...roster, effects }, "run", gm, roster.entityStates[1], roster.entityStates, () => undefined);
      return reviewUse(intent, subject, board(gm ? "gm" : "player", [...participants]));
    };
    expect(check(true)).toMatchObject({ preview: { status: "blocked", issues: [{ message: expect.stringMatching(/Blade Ward/) }] } });
    expect(check(false)).toMatchObject({ preview: { status: "blocked", issues: [{ message: expect.not.stringMatching(/concentration|edited/i) }] } });
  }
});
