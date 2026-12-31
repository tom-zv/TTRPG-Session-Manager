import { describe, expect, test } from "vitest";
import type { CastStep, SpellCast } from "../../../dnd5e/spellCast.js";
import { diceOf, targetLimit, type CastScale } from "./amounts.js";
import { carryReview } from "./carry.js";
import { isUseIntent } from "./intent.js";
import { useNotes } from "./notes.js";
import { appliesDirectly, playerMaySend, resolveUse } from "./resolve.js";
import type { UseIntent, UseMember } from "./types.js";

const member = (instanceId: number): UseMember => ({ instanceId, templateId: 10 + instanceId });
const [caster, friend, foe] = [1, 2, 3].map(member);
const intent = (patch: Partial<UseIntent> = {}): UseIntent => ({
  runId: "11111111-1111-4111-8111-111111111111", actor: caster, source: { kind: "creatureAction", section: "action", name: "Claw" },
  payment: { kind: "none" }, rows: [], totals: [], effect: null, added: [], ...patch,
});
const area: CastStep = { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [
  { on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 8, sides: 6, perLevel: 1 } }, half: true },
  { on: "landed", kind: "effect" },
] };
const bolt: CastStep = { targets: { who: "creatures", count: { base: 1, perLevel: 1 }, repeat: true }, test: { kind: "attack", reach: "ranged" },
  results: [{ on: "landed", kind: "damage", damageTypes: ["force"], amount: { dice: { base: 1, sides: 10 } } }] };
const heal: CastStep = { targets: { who: "creatures", count: { base: 1 } }, test: null,
  results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 8, perLevel: 2 }, modifier: true } }] };
const effect: SpellCast["effect"] = { duration: { kind: "manual" }, conditions: [{ name: "prone" }] };
const scale = (patch: Partial<CastScale> = {}): CastScale => ({ level: 3, castLevel: 5, characterLevel: 9, modifier: 3, ...patch });

function rowsOf(cast: SpellCast, use: UseIntent) {
  const result = resolveUse(cast, use);
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe("resolveUse", () => {
  test("one total reaches every row, halved for who resisted, and only who failed gets the effect", () => {
    const { steps, open } = rowsOf({ steps: [area], effect }, intent({
      rows: [{ step: 0, target: friend, outcome: "resisted" }, { step: 0, target: foe, outcome: "landed" }],
      totals: [{ step: 0, result: 0, amount: 29 }], effect: { kind: "spell" },
    }));
    expect(open).toEqual([]);
    expect(steps[0].rows).toMatchObject([
      { damage: [{ damageType: "fire", amount: 14 }], effects: [] },
      { damage: [{ damageType: "fire", amount: 29 }], effects: [{ kind: "spell" }] },
    ]);
  });

  test("each attack keeps its own roll in order, a miss deals nothing and added damage comes along", () => {
    const { steps } = rowsOf({ steps: [bolt] }, intent({ rows: [
      { step: 0, target: foe, outcome: "critical", results: [{ result: 0, amount: 14 }], extra: [{ damageType: "necrotic", amount: 5 }] },
      { step: 0, target: foe, outcome: "resisted", results: [{ result: 0, amount: 9 }] },
    ] }));
    expect(steps[0].rows.map(row => row.damage)).toEqual([[{ damageType: "necrotic", amount: 5 }, { damageType: "force", amount: 14 }], []]);
  });

  test("the table can overrule a result for one target and add any other", () => {
    const { steps } = rowsOf({ steps: [area], effect }, intent({
      rows: [{ step: 0, target: friend, outcome: "landed", results: [{ result: 0, applies: false }, { result: 1, applies: false }] },
        { step: 0, target: foe, outcome: "resisted", results: [{ result: 1, applies: true }] }],
      totals: [{ step: 0, result: 0, amount: 20 }], effect: { kind: "conditions", conditions: ["stunned"] },
      added: [{ kind: "life", becomes: "stable", target: friend }],
    }));
    expect(steps[0].rows).toMatchObject([{ damage: [], effects: [] }, { damage: [{ amount: 10 }], effects: [{ conditions: ["stunned"], forced: true }] }]);
    expect(steps[1]).toMatchObject({ step: 1, test: null, rows: [{ target: friend, life: "stable" }] });
  });

  test("what nobody answered stays open, and a use that does not fit its cast is refused", () => {
    expect(rowsOf({ steps: [area] }, intent({ rows: [{ step: 0, target: foe }] })).open).toEqual([{ kind: "outcome", step: 0, row: 0 }]);
    expect(rowsOf({ steps: [heal] }, intent({ rows: [{ step: 0, target: friend }] })).open).toEqual([{ kind: "amount", step: 0, row: 0, result: 0 }]);
    for (const patch of [
      { rows: [{ step: 1, target: foe }] },
      { rows: [{ step: 0, target: foe, outcome: "critical" as const }] },
      { totals: [{ step: 0, result: 1, amount: 3 }] },
      { effect: { kind: "spell" as const } },
    ]) expect(resolveUse({ steps: [area] }, intent(patch)).ok).toBe(false);
  });
});

test("only healing, temporary HP and the spell's own effect on friends go without the GM", () => {
  const direct = (cast: SpellCast, use: Partial<UseIntent>) =>
    appliesDirectly(rowsOf(cast, intent(use)).steps, ({ instanceId }) => instanceId !== foe.instanceId);
  const totals = [{ step: 0, result: 0, amount: 9 }];
  expect(direct({ steps: [heal] }, { rows: [{ step: 0, target: friend }], totals })).toBe(true);
  expect(direct({ steps: [] }, {})).toBe(true);
  expect(direct({ steps: [heal] }, { rows: [{ step: 0, target: foe }], totals })).toBe(false);
  expect(direct({ steps: [area] }, { rows: [{ step: 0, target: friend, outcome: "resisted" }] , totals })).toBe(false);
  expect(direct({ steps: [] }, { added: [{ kind: "damage", target: friend, damageType: null, amount: 1 }] })).toBe(false);
  expect(playerMaySend({ steps: [area] }, intent({ rows: [{ step: 0, target: foe, outcome: "landed" }] }))).toBe(false);
  expect(playerMaySend({ steps: [bolt] }, intent({ rows: [{ step: 0, target: foe, outcome: "landed" }] }))).toBe(true);
});

test("dice and targets grow with the slot, and a cantrip with its caster", () => {
  expect(diceOf(heal.results[0].kind === "heal" && typeof heal.results[0].amount === "object" ? heal.results[0].amount : {}, scale({ level: 1, castLevel: 2 })))
    .toMatchObject({ text: "4d8+3", min: 7, max: 35 });
  expect(diceOf({ dice: { base: 1, sides: 10, perLevel: 1 } }, scale({ level: 0, castLevel: 0, characterLevel: 11 }), true).text).toBe("6d10");
  expect(targetLimit(bolt, scale({ level: 0, castLevel: 0, characterLevel: 5 }))).toBe(2);
  expect(targetLimit(area, scale())).toBeNull();
});

test("notes name what the table should look at and refuse nothing", () => {
  const cast: SpellCast = { steps: [{ ...bolt, targets: { who: "creatures", count: { base: 1 }, creatureTypes: ["humanoid"] } }] };
  const use = intent({ rows: [friend, foe].map(target => ({ step: 0, target, outcome: "landed" as const })), totals: [{ step: 0, result: 0, amount: 40 }] });
  const notes = useNotes({ ...scale(), name: "Bolt", cast, concentration: false, command: null }, use, rowsOf(cast, use).steps, [
    { instanceId: 1, name: "Mira", effects: [] }, { instanceId: 3, name: "Ooze", creatureType: "Ooze", effects: ["Blade Ward"] }], ["Empowered Evocation"]);
  expect(notes.map(note => note.text)).toEqual([
    "May change this: Empowered Evocation.", "2 of 1 targets.", "Ooze is Ooze, and this is for humanoid.",
    "Ooze: Blade Ward. Count what changes this roll or damage.", "40 is outside 1d10.",
  ]);
});

test("a corrected request keeps the GM's answers wherever the player left theirs alone", () => {
  const before = { rows: [{ step: 0, target: friend }, { step: 0, target: foe }], totals: [{ step: 0, result: 0, amount: 20 }], effect: null, added: [] };
  const review = { ...before, rows: [{ step: 0, target: foe, outcome: "landed" as const }, { step: 0, target: member(4), outcome: "resisted" as const }] };
  const next = { ...before, rows: [...before.rows, { step: 0, target: member(5) }], totals: [{ step: 0, result: 0, amount: 22 }] };
  expect(carryReview(before, review, next)).toEqual({ ...before, totals: next.totals, rows: [review.rows[0], { step: 0, target: member(5) }, review.rows[1]] });
});

test("the wire takes exactly this shape", () => {
  const use = intent({ rows: [{ step: 0, target: foe, outcome: "landed" }], replaces: { source: 1, manual: false, applications: [{ id: 4, recipients: [5] }] } });
  expect(isUseIntent(use)).toBe(true);
  for (const bad of [{ ...use, fingerprint: "x" }, { ...use, rows: [{ step: 0, target: foe, outcome: "hit" }] },
    { ...use, totals: [{ step: 0, result: 0, amount: -1 }] }, { ...use, rows: undefined }]) expect(isUseIntent(bad)).toBe(false);
});
