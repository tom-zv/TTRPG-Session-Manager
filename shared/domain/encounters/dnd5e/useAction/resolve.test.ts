import { describe, expect, test } from "vitest";
import type { UseRules, UseStep } from "../../../dnd5e/useRules.js";
import { diceOf, targetLimit, type UseScale } from "./amounts.js";
import { carryReview } from "./carry.js";
import { isUseAnswers, isUseIntent } from "./intent.js";
import { useNotes } from "./notes.js";
import { priceOf, priceText } from "./price.js";
import { appliesDirectly, isUnchosen, playerMaySend, resolveUse, variantsOf, type WholeRules } from "./resolve.js";
import type { UseEffect, UseIntent, UseMember } from "./types.js";

const member = (instanceId: number): UseMember => ({ instanceId, templateId: 10 + instanceId });
const [caster, friend, foe] = [1, 2, 3].map(member);
const intent = (patch: Partial<UseIntent> = {}): UseIntent => ({
  runId: "11111111-1111-4111-8111-111111111111", actor: caster, source: { kind: "creatureAction", section: "action", name: "Claw", state: 0 },
  payment: { kind: "none" }, rows: [], totals: [], effect: null, added: [], ...patch,
});
const area: UseStep = { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [
  { on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 8, sides: 6, perLevel: 1 } }, half: true },
  { on: "landed", kind: "effect" },
] };
const bolt: UseStep = { targets: { who: "creatures", count: { base: 1, perLevel: 1 }, repeat: true }, test: { kind: "attack", reach: "ranged" },
  results: [{ on: "landed", kind: "damage", damageTypes: ["force"], amount: { dice: { base: 1, sides: 10 } } }] };
const heal: UseStep = { targets: { who: "creatures", count: { base: 1 } }, test: null,
  results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 8, perLevel: 2 }, modifier: true } }] };
const effect: UseRules["effect"] = { duration: { kind: "manual" }, conditions: [{ name: "prone" }] };
const scale = (patch: Partial<UseScale> = {}): UseScale => ({ level: 3, castLevel: 5, characterLevel: 9, modifier: 3, ...patch });

function rowsOf(rules: UseRules, use: UseIntent) {
  const result = resolveUse(rules, use);
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe("resolveUse", () => {
  test("a minimum total also covers a low roll entered by hand", () => {
    const step: UseStep = { ...heal, results: [{ on: "always", kind: "tempHp", amount: { dice: { base: 1, sides: 8 }, flat: { base: -2 }, minimumTotal: 1 } }] };
    const total = (amount: number) => rowsOf({ steps: [step] }, intent({ rows: [{ step: 0, target: caster }],
      totals: [{ step: 0, result: 0, amount }] })).steps[0].rows[0].tempHp?.amount;
    expect([0, 6].map(total)).toEqual([1, 6]);
  });

  test("one total reaches every row, halved for who resisted, and only who failed gets the effect", () => {
    const { steps, open } = rowsOf({ steps: [area], effect }, intent({
      rows: [{ step: 0, target: friend, outcome: "resisted" }, { step: 0, target: foe, outcome: "landed" }],
      totals: [{ step: 0, result: 0, amount: 29 }], effect: { kind: "own" },
    }));
    expect(open).toEqual([]);
    expect(steps[0].rows).toMatchObject([
      { damage: [{ damageType: "fire", amount: 14 }], effects: [] },
      { damage: [{ damageType: "fire", amount: 29 }], effects: [{ kind: "own" }] },
    ]);
  });

  test("each attack keeps its own roll in order, a miss deals nothing and added damage comes along", () => {
    const { steps } = rowsOf({ steps: [bolt] }, intent({ rows: [
      { step: 0, target: foe, outcome: "critical", results: [{ result: 0, amount: 14 }], extra: [{ damageType: "necrotic", amount: 5 }] },
      { step: 0, target: foe, outcome: "resisted", results: [{ result: 0, amount: 9 }] },
    ] }));
    expect(steps[0].rows.map(row => row.damage)).toEqual([[{ damageType: "necrotic", amount: 5 }, { damageType: "force", amount: 14 }], []]);
  });

  test("what a reason adds is part of the damage it adds to, and what the table adds by hand is not", () => {
    const from = "Affinity#0.0", hand = { damageType: "radiant", amount: 5 };
    const extra = [{ damageType: null, amount: 4, from, result: 0 }, { damageType: "cold", amount: 3, from: "Chill#0.0", result: 0 }, hand];
    const rows = (["landed", "resisted"] as const).map(outcome => ({ step: 0, target: foe, outcome, extra }));
    const use = intent({ rows, totals: [{ step: 0, result: 0, amount: 29 }] });
    const dealt = (half: boolean) => rowsOf({ steps: [{ ...area, results: [{ ...area.results[0], half } as UseStep["results"][number]] }] }, use).steps[0].rows.map(row => row.damage);
    const whole = [hand, { damageType: "fire", amount: 33 }, { damageType: "cold", amount: 3 }];
    expect(dealt(true)).toEqual([whole, [hand, { damageType: "fire", amount: 16 }, { damageType: "cold", amount: 1 }]]);
    // A save that negates leaves nothing of it behind.
    expect(dealt(false)).toEqual([whole, [hand]]);
    expect(isUseIntent(use)).toBe(true);
    expect(resolveUse({ steps: [area], effect }, intent({ rows: [{ step: 0, target: foe, extra: [{ damageType: null, amount: 4, result: 1 }] }] }))).toMatchObject({ ok: false });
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

  test("a result with a condition waits for the table's word, and the outcome has to allow it too", () => {
    const rules: UseRules = { steps: [{ ...area, results: [area.results[0], { on: "landed", kind: "effect", if: "it is Large or smaller" }] }], effect };
    const told = [{ result: 1, applies: true }];
    const { steps } = rowsOf(rules, intent({ totals: [{ step: 0, result: 0, amount: 20 }], effect: { kind: "own" },
      rows: [{ step: 0, target: friend, outcome: "landed" }, { step: 0, target: foe, outcome: "landed", results: told }, { step: 0, target: caster, outcome: "resisted", results: told }] }));
    expect(steps[0].rows.map(row => row.effects)).toEqual([[], [{ kind: "own" }], []]);
  });

  test("what nobody answered stays open, and a use that does not fit its rules is refused", () => {
    expect(rowsOf({ steps: [area] }, intent({ rows: [{ step: 0, target: foe }] })).open).toEqual([{ kind: "outcome", step: 0, row: 0 }]);
    expect(rowsOf({ steps: [heal] }, intent({ rows: [{ step: 0, target: friend }] })).open).toEqual([{ kind: "amount", step: 0, row: 0, result: 0 }]);
    for (const patch of [
      { rows: [{ step: 1, target: foe }] },
      { rows: [{ step: 0, target: foe, outcome: "critical" as const }] },
      { totals: [{ step: 0, result: 1, amount: 3 }] },
      { effect: { kind: "own" as const } },
    ]) expect(resolveUse({ steps: [area] }, intent(patch)).ok).toBe(false);
  });
});

test("a result without a part leaves the effect itself when others name theirs", () => {
  const variants = [{ key: "caught", name: "Caught", rules: {} }];
  const self: UseStep = { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] };
  const caught: UseStep = { ...area, results: [{ on: "landed", kind: "effect", variant: "caught" }] };
  const use = intent({ rows: [{ step: 0, target: caster }, { step: 1, target: foe, outcome: "landed" }, { step: 1, target: friend, outcome: "resisted" }],
    effect: { kind: "own" } });
  const { steps, open } = rowsOf({ steps: [self, caught], effect: { ...effect, variants } }, use);
  expect(open).toEqual([]);
  expect(steps.map(step => step.rows.map(row => row.effects))).toEqual([[[{ kind: "own" }]], [[{ kind: "own", variant: "caught" }], []]]);
});

test("an effect that says something can be chosen over its variants, and is meant by default when it imposes a condition", () => {
  const variants = [{ key: "asleep", name: "Asleep", rules: { conditions: [{ name: "unconscious" as const }] } }];
  const steps: UseStep[] = [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }];
  const left = (kept: UseRules["effect"], variant?: string | null) => {
    const { steps: resolved, open } = rowsOf({ steps, effect: kept }, intent({ rows: [{ step: 0, target: caster }], effect: { kind: "own", ...(variant !== undefined && { variant }) } }));
    return { effects: resolved[0].rows[0].effects, open: open.map(({ kind }) => kind) };
  };
  const imposes = { duration: { kind: "manual" as const }, conditions: [{ name: "incapacitated" as const }], variants }, says = { duration: { kind: "manual" as const }, reminders: [{ context: "active" as const, text: "Drowsy." }], variants };
  expect(left(imposes)).toEqual({ effects: [{ kind: "own" }], open: [] });
  expect(left(says)).toEqual({ effects: [{ kind: "own" }], open: ["variant"] });
  for (const effect of [imposes, says]) {
    expect(left(effect, null)).toEqual({ effects: [{ kind: "own" }], open: [] });
    expect(left(effect, "asleep")).toEqual({ effects: [{ kind: "own", variant: "asleep" }], open: [] });
  }
});

test("added damage takes a final amount, which only the GM gives", () => {
  const use = intent({ added: [{ kind: "damage", target: foe, damageType: "fire", amount: 12, finalDamage: 6 }] });
  expect(rowsOf({ steps: [] }, use).steps[0].rows[0]).toMatchObject({ damage: [{ damageType: "fire", amount: 12 }], finalDamage: 6 });
  expect(isUseIntent(use)).toBe(true);
  expect([playerMaySend({ steps: [] }, use), playerMaySend({ steps: [] }, intent({ added: [{ ...use.added[0], finalDamage: undefined } as never] }))]).toEqual([false, true]);
});

test("only healing, temporary HP and the effect an untested step leaves on friends go without the GM", () => {
  const direct = (rules: UseRules, use: Partial<UseIntent>) =>
    appliesDirectly(rules, rowsOf(rules, intent(use)).steps, caster, ({ instanceId }) => instanceId !== foe.instanceId, ({ instanceId }) => instanceId === caster.instanceId);
  const leaves: UseStep = { ...heal, results: [{ on: "always", kind: "effect" }] };
  const row = { step: 0, target: friend }, spell = { kind: "own" } as const;
  expect(direct({ steps: [leaves], effect }, { rows: [row], effect: spell })).toBe(true);
  // Without the save it asks for, against an immunity, or beside damage it is the GM's.
  expect(direct({ steps: [area], effect }, { added: [{ kind: "effect", target: friend, effect: spell }] })).toBe(false);
  expect(direct({ steps: [leaves], effect }, { rows: [{ ...row, results: [{ result: 0, applies: true }] }], effect: spell })).toBe(false);
  expect(direct({ steps: [{ ...leaves, results: [...leaves.results, { on: "always", kind: "damage", damageTypes: ["fire"], amount: {} }] }], effect },
    { rows: [{ ...row, results: [{ result: 1, applies: false }] }], effect: spell })).toBe(false);
  // Temporary HP keep the higher, unless the table says otherwise. Over somebody else's that is the GM's word.
  const shell: UseRules = { steps: [{ ...heal, results: [{ on: "always", kind: "tempHp", amount: { flat: { base: 5 } } }] }] };
  const grant = (target: UseMember, own: object) => ({ rows: [{ step: 0, target, results: [{ result: 0, amount: 0, ...own }] }] });
  expect(rowsOf(shell, intent(grant(friend, { applies: true }))).steps[0].rows[0].tempHp).toEqual({ amount: 0, replace: false });
  expect(direct(shell, grant(friend, { applies: true }))).toBe(true);
  expect(direct(shell, grant(friend, { replace: true }))).toBe(false);
  expect(direct(shell, grant(caster, { replace: true }))).toBe(true);
  const totals = [{ step: 0, result: 0, amount: 9 }];
  expect(direct({ steps: [heal] }, { rows: [{ step: 0, target: friend }], totals })).toBe(true);
  // A later step ends its own effect on its user alone. On anybody else that is an ending like any other.
  const over: UseRules = { steps: [{ when: ["trigger"], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end", own: true }] }], effect };
  const source = { kind: "laterStep", applicationId: 1, moment: "trigger" } as const;
  expect([caster, friend].map(target => direct(over, { source, rows: [{ step: 0, target }], effect: spell }))).toEqual([true, false]);
  expect(direct({ steps: [] }, {})).toBe(true);
  expect(direct({ steps: [heal] }, { rows: [{ step: 0, target: foe }], totals })).toBe(false);
  expect(direct({ steps: [area] }, { rows: [{ step: 0, target: friend, outcome: "resisted" }] , totals })).toBe(false);
  expect(direct({ steps: [] }, { added: [{ kind: "damage", target: friend, damageType: null, amount: 1 }] })).toBe(false);
  expect(playerMaySend({ steps: [area] }, intent({ rows: [{ step: 0, target: foe, outcome: "landed" }] }))).toBe(false);
  expect(playerMaySend({ steps: [bolt] }, intent({ rows: [{ step: 0, target: foe, outcome: "landed" }] }))).toBe(true);
});

test("a player cannot answer a save or an HP test through a single result", () => {
  const results = [{ result: 0, amount: 12, applies: true }];
  const sends = (step: UseStep, own: object[] = results) => playerMaySend({ steps: [step] }, intent({ rows: [{ step: 0, target: foe, results: own as typeof results }] }));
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

test("a healing feature can raise the roll above the printed dice", () => {
  const rules = { steps: [heal] };
  const use = intent({ rows: [{ step: 0, target: friend }], totals: [{ step: 0, result: 0, amount: 22 }] });
  const notes = (features: string[]) => useNotes({ ...scale({ castLevel: 3 }), name: "Cure Wounds", rules, concentration: false,
    command: null, spends: null }, use, rowsOf(rules, use).steps, [], features).map(note => note.text);
  expect(notes([])).toContain("22 is outside 2d8+3.");
  expect(notes(["Disciple of Life"])).toEqual(["May change this: Disciple of Life."]);
  expect(notes(["Supreme Healing"])).toEqual(["May change this: Supreme Healing."]);
});

test("notes name what the table should look at and refuse nothing", () => {
  const rules: UseRules = { steps: [{ ...bolt, targets: { who: "creatures", count: { base: 1 }, creatureTypes: ["humanoid"] } }] };
  const use = intent({ rows: [friend, foe].map(target => ({ step: 0, target, outcome: "landed" as const })), totals: [{ step: 0, result: 0, amount: 40 }] });
  const notes = useNotes({ ...scale(), name: "Bolt", rules, concentration: false, command: null, spends: null }, use, rowsOf(rules, use).steps, [
    { instanceId: 1, name: "Mira", effects: [] }, { instanceId: 3, name: "Ooze", creatureType: "Ooze", effects: ["Blade Ward"] }], ["Empowered Evocation"]);
  expect(notes.map(note => note.text)).toEqual([
    "May change this: Empowered Evocation.", "Ooze is an Ooze, and this is for Humanoids.",
    "May change this: Blade Ward on Ooze.", "40 is outside 1d10.",
  ]);
});

test("notes name a step without targets and somebody who is not dead, and an effect once for each creature", () => {
  const raise: UseStep = { ...heal, results: [{ on: "always", kind: "life", becomes: "alive" }] };
  const told = (rules: UseRules, use: UseIntent) => useNotes({ ...scale(), name: "Bolt", rules, concentration: false, command: null, spends: null }, use, rowsOf(rules, use).steps, [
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

test("a number that the GM corrected stays with the request until the player changes that number", () => {
  const sent = { rows: [], totals: [], effect: null, added: [], typed: { "the die": 3, "the other die": 2 } };
  const review = { ...sent, typed: { "the die": 5, "the other die": 2 } };
  expect(isUseAnswers(review)).toBe(true);
  expect(carryReview(sent, review, sent).typed).toEqual(review.typed);
  expect(carryReview(sent, review, { ...sent, typed: { "the die": 4, "the other die": 2 } }).typed).toEqual({ "the die": 4, "the other die": 2 });
  expect(carryReview(sent, review, { ...sent, typed: { "the die": 3, "the other die": 6 } }).typed).toEqual({ "the die": 5, "the other die": 6 });
});

test("the wire takes exactly this shape", () => {
  const use = intent({ rows: [{ step: 0, target: foe, outcome: "landed" }], replaces: { source: 1, manual: false, applications: [{ id: 4, recipients: [5] }] } });
  expect(isUseIntent(use)).toBe(true);
  for (const bad of [{ ...use, fingerprint: "x" }, { ...use, rows: [{ step: 0, target: foe, outcome: "hit" }] },
    { ...use, totals: [{ step: 0, result: 0, amount: -1 }] }, { ...use, rows: undefined }]) expect(isUseIntent(bad)).toBe(false);
});

describe("an extra and a price", () => {
  const owner = { kind: "feature", id: 1, revision: 1, key: "sear", name: "Sear", concentration: false } as const;
  const main: UseStep = { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] };
  const sear: UseStep = { targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 1, sides: 8 } } }, { on: "always", kind: "effect" }] };
  const rules: WholeRules = { steps: [main, sear], effect, extras: [{ name: "Sear", first: 1, owner, effect: { duration: { kind: "manual" } } }] };
  const use = (reached: UseMember, applies?: boolean) => intent({ effect: { kind: "own" }, totals: [{ step: 1, result: 0, amount: 7 }], rows: [
    { step: 0, target: friend, outcome: "resisted", ...(applies && { results: [{ result: 0, applies }] }) }, { step: 0, target: foe, outcome: "landed" }, { step: 1, target: reached }] });

  test("an extra for those affected takes whom the use landed on, whoever the table says it did, and nobody else", () => {
    const { steps } = rowsOf(rules, use(foe));
    expect(steps[1].rows).toMatchObject([{ target: foe, damage: [{ amount: 7 }], effects: [{ kind: "own", extra: 0 }] }]);
    expect(resolveUse(rules, use(friend)).ok).toBe(false);
    expect(resolveUse(rules, use(friend, true)).ok).toBe(true);
  });

  test("a price counts Hit Points and each condition once on each creature, and an amount left empty is none", () => {
    const touch: WholeRules = { paidByContent: true, steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null,
      results: [{ on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions: ["poisoned", "blinded"] }] }] };
    const end = (applicationId: number, ...conditions: ("poisoned" | "blinded" | "stunned")[]) => ({ applicationId, recipientId: 1, revision: 1, conditions });
    const cost = { pool: "hands", per: { hp: 1, condition: 5 } };
    const priced = (ends: ReturnType<typeof end>[], amount?: number) => {
      const { steps, open } = rowsOf(touch, intent({ rows: [{ step: 0, target: friend, results: [{ result: 1, ends }] }], ...(amount !== undefined && { totals: [{ step: 0, result: 0, amount }] }) }));
      expect(open).toEqual([]);
      const price = priceOf(cost, steps);
      return price.amount ? priceText(price) : null;
    };
    expect(priced([end(1, "poisoned")], 7)).toBe("7 HP and Poisoned: 12 points");
    // Two effects that poison are one condition.
    expect(priced([end(1, "poisoned", "blinded"), end(2, "poisoned")])).toBe("Poisoned and Blinded: 10 points");
    expect(priced([], 1)).toBe("1 HP: 1 point");
    expect(priced([], 0)).toBeNull();
    expect(resolveUse(touch, intent({ rows: [{ step: 0, target: friend, results: [{ result: 1, ends: [end(1, "stunned")] }] }] })).ok).toBe(false);
  });
});

test("only the healing that is paid for can be left out", () => {
  const steps: UseStep[] = [{ ...heal, results: [{ on: "always", kind: "heal", amount: "byHand" }] }, { targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "heal", amount: "full" }] },
    { targets: { who: "affected" }, test: null, results: heal.results }];
  const owner = { kind: "feature", id: 1, revision: 1, key: "more", name: "More", concentration: false } as const;
  const { steps: done, open } = rowsOf({ steps, paidByContent: true, extras: [{ name: "More", first: 1, owner }] } as WholeRules, intent({ rows: [0, 1, 2].map(step => ({ step, target: friend })) }));
  expect(done.map(({ rows }) => rows[0].heal)).toEqual([undefined, "full", undefined]);
  expect(open).toEqual([{ kind: "amount", step: 2, row: 2, result: 0 }]);
});

test("a creature met by one step of an effect is not noted at another, and its user is noted too", () => {
  const rules: UseRules = { steps: [heal, { ...heal, when: ["enters"] }] }, met = intent({ rows: [{ step: 1, target: caster }, { step: 1, target: foe }], source: { kind: "laterStep", applicationId: 1, moment: "enters" } });
  const noted = (steps: number[]) => useNotes({ ...scale(), name: "Glow", rules, concentration: false, command: null, spends: null }, met, rowsOf(rules, met).steps,
    [caster, friend, foe].map(({ instanceId }) => ({ instanceId, name: `C${instanceId}`, effects: [], met: steps })), []).flatMap(({ text }) => text.includes("already met") ? [text] : []);
  expect([noted([0]), noted([1])]).toEqual([[], ["C1 already met this in this turn.", "C3 already met this in this turn."]]);
});

test("an effect that says nothing itself is only a choice between its variants, and one that says something is a choice too", () => {
  const steps: UseStep[] = [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }];
  const variants = [{ key: "archer", name: "Archer", rules: {} }, { key: "dragon", name: "Dragon", rules: {} }];
  const bare = { duration: { kind: "manual" }, endsWhen: ["sourceIncapacitated"], variants } satisfies UseRules["effect"];
  const speaks = { ...bare, reminders: [{ context: "active", text: "Glows." }] } satisfies UseRules["effect"];
  const openFor = (left: UseRules["effect"], variant?: string | null) => rowsOf({ steps, effect: left }, intent({ rows: [{ step: 0, target: caster }], effect: { kind: "own", variant } })).open;
  expect([variantsOf({ steps, effect: bare })?.itself, variantsOf({ steps, effect: speaks })?.itself]).toEqual([false, true]);
  expect([openFor(bare), openFor(bare, null), openFor(speaks)]).toEqual(Array(3).fill([{ kind: "variant", step: 0 }]));
  expect([openFor(bare, "archer"), openFor(speaks, null)]).toEqual([[], []]);
  expect(isUnchosen(variantsOf({ steps, effect: { ...bare, conditions: [{ name: "prone" }] } }), undefined)).toBe(false);
});

test("an added effect that says nothing itself asks for its variant, and one that says something or is named does not", () => {
  const variants = [{ key: "archer", name: "Archer", rules: {} }], bare = { duration: { kind: "manual" }, variants } satisfies UseRules["effect"];
  const speaks = { ...bare, reminders: [{ context: "active", text: "Glows." }] } satisfies UseRules["effect"];
  const openFor = (left: UseRules["effect"], added: UseEffect) => rowsOf({ steps: [heal], effect: left }, intent({ added: [{ kind: "effect", target: friend, effect: added }] })).open;
  expect([openFor(bare, { kind: "own" }), openFor(bare, { kind: "own", variant: null })]).toEqual(Array(2).fill([{ kind: "variant", step: 1 }]));
  expect([openFor(bare, { kind: "own", variant: "archer" }), openFor(bare, { kind: "conditions", conditions: ["prone"] }), openFor(speaks, { kind: "own" }), openFor(effect, { kind: "own" })]).toEqual([[], [], [], []]);
});

test("Careful changes neither an ordinary save for no damage nor the GM's override", () => {
  const rules: WholeRules = { steps: [{ ...area, results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 2, sides: 6 } } }] }],
    marks: [{ mark: "careful", name: "Careful Spell", limit: 1 }] };
  const use = intent({ rows: [friend, foe].map(target => ({ step: 0, target, mark: "careful", outcome: "resisted" })),
    totals: [{ step: 0, result: 0, amount: 7 }] });
  use.rows[1].results = [{ result: 0, applies: true }];
  const { steps } = rowsOf(rules, use);
  expect(steps[0].rows.map(row => row.damage)).toEqual([[], [{ damageType: "cold", amount: 7 }]]);
  expect(useNotes({ ...scale(), name: "Frost", rules, concentration: false, command: null, spends: null }, use, steps, []))
    .toContainEqual({ text: expect.stringMatching(/Careful Spell.*2.*1/) });
  expect(resolveUse(rules, { ...use, actor: friend }).ok).toBe(false);
});

test("only the enabled target mark travels, and the GM still has to answer a Careful save", () => {
  const rules: WholeRules = { steps: [area], effect, marks: [{ mark: "careful", name: "Careful Spell", limit: 1 }] };
  const use = intent({ rows: [{ step: 0, target: friend, mark: "careful" }], totals: [{ step: 0, result: 0, amount: 17 }] });
  expect(resolveUse({ ...rules, marks: undefined }, use).ok).toBe(false);
  expect(playerMaySend(rules, use)).toBe(true);
  expect(rowsOf(rules, use).open).toContainEqual({ kind: "outcome", step: 0, row: 0 });
  use.rows[0].outcome = "resisted";
  expect(playerMaySend(rules, use)).toBe(false);
  expect(rowsOf(rules, use).steps[0].rows[0].damage).toEqual([]);
});
