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

test("a result without a part leaves the effect itself when others name theirs", () => {
  const variants = [{ key: "caught", name: "Caught", rules: {} }];
  const self: CastStep = { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] };
  const caught: CastStep = { ...area, results: [{ on: "landed", kind: "effect", variant: "caught" }] };
  const use = intent({ rows: [{ step: 0, target: caster }, { step: 1, target: foe, outcome: "landed" }, { step: 1, target: friend, outcome: "resisted" }],
    effect: { kind: "spell" } });
  const { steps, open } = rowsOf({ steps: [self, caught], effect: { ...effect, variants } }, use);
  expect(open).toEqual([]);
  expect(steps.map(step => step.rows.map(row => row.effects))).toEqual([[[{ kind: "spell" }]], [[{ kind: "spell", variant: "caught" }], []]]);
});

test("the effect itself can always be chosen over its variants, and is meant by default when it imposes a condition", () => {
  const variants = [{ key: "asleep", name: "Asleep", rules: { conditions: [{ name: "unconscious" as const }] } }];
  const steps: CastStep[] = [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }];
  const left = (kept: SpellCast["effect"], variant?: string | null) => {
    const { steps: resolved, open } = rowsOf({ steps, effect: kept }, intent({ rows: [{ step: 0, target: caster }], effect: { kind: "spell", ...(variant !== undefined && { variant }) } }));
    return { effects: resolved[0].rows[0].effects, open: open.map(({ kind }) => kind) };
  };
  const imposes = { duration: { kind: "manual" as const }, conditions: [{ name: "incapacitated" as const }], variants }, says = { duration: { kind: "manual" as const }, variants };
  expect(left(imposes)).toEqual({ effects: [{ kind: "spell" }], open: [] });
  expect(left(says)).toEqual({ effects: [{ kind: "spell" }], open: ["variant"] });
  for (const effect of [imposes, says]) {
    expect(left(effect, null)).toEqual({ effects: [{ kind: "spell" }], open: [] });
    expect(left(effect, "asleep")).toEqual({ effects: [{ kind: "spell", variant: "asleep" }], open: [] });
  }
});

test("added damage takes a final amount, which only the GM gives", () => {
  const use = intent({ added: [{ kind: "damage", target: foe, damageType: "fire", amount: 12, finalDamage: 6 }] });
  expect(rowsOf({ steps: [] }, use).steps[0].rows[0]).toMatchObject({ damage: [{ damageType: "fire", amount: 12 }], finalDamage: 6 });
  expect(isUseIntent(use)).toBe(true);
  expect([playerMaySend({ steps: [] }, use), playerMaySend({ steps: [] }, intent({ added: [{ ...use.added[0], finalDamage: undefined } as never] }))]).toEqual([false, true]);
});

test("only healing, temporary HP and the effect an untested step leaves on friends go without the GM", () => {
  const direct = (cast: SpellCast, use: Partial<UseIntent>) =>
    appliesDirectly(cast, rowsOf(cast, intent(use)).steps, ({ instanceId }) => instanceId !== foe.instanceId, ({ instanceId }) => instanceId === caster.instanceId);
  const leaves: CastStep = { ...heal, results: [{ on: "always", kind: "effect" }] };
  const row = { step: 0, target: friend }, spell = { kind: "spell" } as const;
  expect(direct({ steps: [leaves], effect }, { rows: [row], effect: spell })).toBe(true);
  // Without the save it asks for, against an immunity, or beside damage it is the GM's.
  expect(direct({ steps: [area], effect }, { added: [{ kind: "effect", target: friend, effect: spell }] })).toBe(false);
  expect(direct({ steps: [leaves], effect }, { rows: [{ ...row, results: [{ result: 0, applies: true }] }], effect: spell })).toBe(false);
  expect(direct({ steps: [{ ...leaves, results: [...leaves.results, { on: "always", kind: "damage", damageTypes: ["fire"], amount: {} }] }], effect },
    { rows: [{ ...row, results: [{ result: 1, applies: false }] }], effect: spell })).toBe(false);
  // Temporary HP keep the higher, unless the table says otherwise. Over somebody else's that is the GM's word.
  const shell: SpellCast = { steps: [{ ...heal, results: [{ on: "always", kind: "tempHp", amount: { flat: { base: 5 } } }] }] };
  const grant = (target: UseMember, own: object) => ({ rows: [{ step: 0, target, results: [{ result: 0, amount: 0, ...own }] }] });
  expect(rowsOf(shell, intent(grant(friend, { applies: true }))).steps[0].rows[0].tempHp).toEqual({ amount: 0, replace: false });
  expect(direct(shell, grant(friend, { applies: true }))).toBe(true);
  expect(direct(shell, grant(friend, { replace: true }))).toBe(false);
  expect(direct(shell, grant(caster, { replace: true }))).toBe(true);
  const totals = [{ step: 0, result: 0, amount: 9 }];
  expect(direct({ steps: [heal] }, { rows: [{ step: 0, target: friend }], totals })).toBe(true);
  expect(direct({ steps: [] }, {})).toBe(true);
  expect(direct({ steps: [heal] }, { rows: [{ step: 0, target: foe }], totals })).toBe(false);
  expect(direct({ steps: [area] }, { rows: [{ step: 0, target: friend, outcome: "resisted" }] , totals })).toBe(false);
  expect(direct({ steps: [] }, { added: [{ kind: "damage", target: friend, damageType: null, amount: 1 }] })).toBe(false);
  expect(playerMaySend({ steps: [area] }, intent({ rows: [{ step: 0, target: foe, outcome: "landed" }] }))).toBe(false);
  expect(playerMaySend({ steps: [bolt] }, intent({ rows: [{ step: 0, target: foe, outcome: "landed" }] }))).toBe(true);
});

test("a player cannot answer a save or an HP test through a single result", () => {
  const results = [{ result: 0, amount: 12, applies: true }];
  const sends = (step: CastStep, own: object[] = results) => playerMaySend({ steps: [step] }, intent({ rows: [{ step: 0, target: foe, results: own as typeof results }] }));
  expect([sends(area), sends({ ...area, test: { kind: "hp", atMost: 50 } })]).toEqual([false, false]);
  expect([sends(area, [{ result: 0, amount: 12 }]), sends(bolt), sends(heal)]).toEqual([true, true, true]);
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
  const notes = useNotes({ ...scale(), name: "Bolt", cast, concentration: false, command: null, spends: null }, use, rowsOf(cast, use).steps, [
    { instanceId: 1, name: "Mira", effects: [] }, { instanceId: 3, name: "Ooze", creatureType: "Ooze", effects: ["Blade Ward"] }], ["Empowered Evocation"]);
  expect(notes.map(note => note.text)).toEqual([
    "May change this: Empowered Evocation.", "Ooze is an Ooze, and this is for Humanoids.",
    "May change this: Blade Ward on Ooze.", "40 is outside 1d10.",
  ]);
});

test("notes name a step without targets and somebody who is not dead, and an effect once for each creature", () => {
  const raise: CastStep = { ...heal, results: [{ on: "always", kind: "life", becomes: "alive" }] };
  const told = (cast: SpellCast, use: UseIntent) => useNotes({ ...scale(), name: "Bolt", cast, concentration: false, command: null, spends: null }, use, rowsOf(cast, use).steps, [
    { instanceId: 2, name: "Mira", effects: [], vitals: "up" }, { instanceId: 3, name: "Ooze", effects: ["Blade Ward"] }]).map(note => note.text);
  const hits = [foe, foe].map(target => ({ step: 0, target, outcome: "resisted" as const }));
  expect(told({ steps: [bolt, area] }, intent({ rows: hits }))).toEqual(["No targets for the Dexterity save.", "May change this: Blade Ward on Ooze."]);
  expect(told({ steps: [bolt] }, intent())).toEqual([]);
  expect(told({ steps: [raise] }, intent({ rows: [friend, foe].map(target => ({ step: 0, target })) }))).toEqual(["Mira is not dead."]);
});

test("a corrected request keeps the GM's answers wherever the player left theirs alone", () => {
  const before = { rows: [{ step: 0, target: friend }, { step: 0, target: foe }], totals: [{ step: 0, result: 0, amount: 20 }], effect: null, added: [] };
  const review = { ...before, rows: [{ step: 0, target: foe, outcome: "landed" as const }, { step: 0, target: member(4), outcome: "resisted" as const }] };
  const next = { ...before, rows: [...before.rows, { step: 0, target: member(5) }], totals: [{ step: 0, result: 0, amount: 22 }] };
  expect(carryReview(before, review, next)).toEqual({ ...before, totals: next.totals, rows: [review.rows[0], { step: 0, target: member(5) }, review.rows[1]] });
  // A ruling on the damage was about that roll. Who saved was not.
  const ruled = { ...review, rows: review.rows.map(row => ({ ...row, finalDamage: 10 })) };
  expect(carryReview(before, ruled, next).rows).toEqual([review.rows[0], { step: 0, target: member(5) }, review.rows[1]]);
  expect(carryReview(before, ruled, { ...next, totals: before.totals }).rows).toEqual([ruled.rows[0], { step: 0, target: member(5) }, ruled.rows[1]]);
});

test("the wire takes exactly this shape", () => {
  const use = intent({ rows: [{ step: 0, target: foe, outcome: "landed" }], replaces: { source: 1, manual: false, applications: [{ id: 4, recipients: [5] }] } });
  expect(isUseIntent(use)).toBe(true);
  for (const bad of [{ ...use, fingerprint: "x" }, { ...use, rows: [{ step: 0, target: foe, outcome: "hit" }] },
    { ...use, totals: [{ step: 0, result: 0, amount: -1 }] }, { ...use, rows: undefined }]) expect(isUseIntent(bad)).toBe(false);
});
