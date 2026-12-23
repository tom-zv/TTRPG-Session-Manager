import { expect, test } from "vitest";
import type { DamageDefense } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { prepareDamageRequest, settledOutcomes } from "./damageRequest.js";

const fire = { damageType: "fire", kind: "resistance" } as const;
const shadow = { ...fire, conditionNote: "In shadow" };
const source = { instanceId: 0, templateId: 12 };
const base = {
  encounterId: 3, runId: "123e4567-e89b-12d3-a456-426614174000", source, actionSource: { kind: "combatant", instanceId: 0 },
} as const;
const known = (targetId: number, defenses: DamageDefense[] = []) => ({
  recipient: { instanceId: targetId, templateId: 12 }, facts: { targetId, status: "known" as const, defenses },
});
const scout = known(0);
const guard = known(1, [fire]);
const preview: DamagePreview = { ...base, version: 4, recipients: [scout, guard] };
const split = {
  ...base, mode: "rolled", expression: "5 + 9",
  portions: [{ amount: 5, damageType: "fire" }, { amount: 9, damageType: null }],
  recipients: [{ ...scout, share: "full" }, { ...guard, share: "half" }],
} as const satisfies DamageRequest;
const damage = (targetId: number, amount: number) => ({ targetId, status: "damage", amount });

test("one split hit gives 14 and 5, preserves a final override and keeps prevented hits out of HP", () => {
  const hound = known(2, [{ ...fire, kind: "immunity" }]);
  const command = { ...split, recipients: [...split.recipients, { ...hound, share: "full", finalAmount: 7 }] } satisfies DamageRequest;
  const current = { ...preview, version: 5, recipients: [scout, guard, hound] };
  const hits = [damage(0, 14), damage(1, 5), damage(2, 7)];
  expect(prepareDamageRequest(JSON.parse(JSON.stringify(command)), current)).toEqual({ history: command, results: hits, hits });
  const tiny = { ...split, expression: "1+1", portions: [{ amount: 1 }, { amount: 1 }] };
  expect(prepareDamageRequest(tiny, preview)).toEqual({
    history: tiny, results: [damage(0, 2), { targetId: 1, status: "zero" }], hits: [damage(0, 2)],
  });
});

test("an entirely prevented batch keeps its ordered decisions with no HP work", () => {
  const immune = known(1, [{ ...fire, kind: "immunity" }]);
  const command = {
    ...split, portions: [{ amount: 14, damageType: "fire" }],
    recipients: [{ ...immune, share: "full" }, { ...scout, share: "zero" }],
  } satisfies DamageRequest;
  expect(prepareDamageRequest(command, { ...preview, recipients: [immune, scout] })).toEqual({
    history: command, results: [{ targetId: 1, status: "zero" }, { targetId: 0, status: "zero" }], hits: [],
  });
});

test("a different encounter, run, source, target, order or access refuses the whole batch", () => {
  for (const current of [
    { ...preview, encounterId: 4 }, { ...preview, runId: null }, { ...preview, runId: base.runId.replace("1", "2") },
    { ...preview, source: null }, { ...preview, source: { ...source, templateId: 2 } },
    { ...preview, source: { ...source, instanceId: 2 } }, { ...preview, recipients: [scout] },
    { ...preview, recipients: [guard, scout] }, { ...preview, recipients: [scout, known(2, [fire])] },
    { ...preview, recipients: [scout, { ...guard, recipient: { ...guard.recipient, templateId: 99 } }] },
    { ...preview, recipients: [scout, { ...guard, facts: { targetId: 1, status: "settled" as const } }] },
  ]) expect(prepareDamageRequest(split, current)).toBeNull();
  const legacy = { ...split, runId: null, source: null, actionSource: { kind: "environment" } } as const;
  const current = { ...preview, source: null };
  expect(prepareDamageRequest(legacy, current)).toBeNull();
  expect(prepareDamageRequest(legacy, { ...current, runId: null })?.hits).toEqual([damage(0, 14), damage(1, 5)]);
});

test("an impossible, missing or stale last ruling yields no partial hits or private explanation", () => {
  const conditional = known(1, [shadow]);
  const current = { ...preview, recipients: [scout, conditional] };
  const last = { ...conditional, share: "half" } as const;
  const answer = (outcome: "resistance" | "immunity") => ({
    ...split, recipients: [split.recipients[0], { ...last, rulings: [{ damageType: "fire", outcome }] }],
  } satisfies DamageRequest);
  expect(prepareDamageRequest(answer("resistance"), current)?.hits).toEqual([damage(0, 14), damage(1, 5)]);
  expect(prepareDamageRequest(answer("immunity"), current)).toBeNull();
  expect(prepareDamageRequest({ ...split, recipients: [split.recipients[0], last] }, current)).toBeNull();
  const immune = known(1, [{ ...shadow, kind: "immunity" }]);
  const stale = { ...answer("immunity").recipients[1], ...immune };
  const request = { ...split, recipients: [split.recipients[0], stale] };
  expect(prepareDamageRequest(request, { ...preview, recipients: [scout, immune] })?.hits).toEqual([damage(0, 14), damage(1, 4)]);
  expect(prepareDamageRequest(request, current)).toBeNull();
  const changed = known(1, [{ ...shadow, conditionNote: "While raging" }]);
  expect(prepareDamageRequest(answer("resistance"), { ...preview, recipients: [scout, changed] })).toBeNull();
  const equivalent = known(1, [{ ...shadow, conditionNote: "IN SHADOW" }]);
  expect(prepareDamageRequest(answer("resistance"), { ...preview, recipients: [scout, equivalent] })
    ?.history.recipients[1].facts).toEqual(equivalent.facts);
});

test("only confirmed Other bypasses a type question and resolved damage skips defenses as one amount", () => {
  const one = { ...split, portions: [{ amount: 14 }] };
  expect(prepareDamageRequest(one, preview)).toBeNull();
  expect(prepareDamageRequest({ ...split, portions: [{ amount: 14, damageType: " " }] }, preview)).toBeNull();
  expect(prepareDamageRequest({ ...split, portions: [{ amount: 14, damageType: null }] }, preview)?.hits)
    .toEqual([damage(0, 14), damage(1, 7)]);
  const resolved = { ...base, mode: "resolved", amount: 14, expression: "14", recipients: split.recipients } satisfies DamageRequest;
  expect(prepareDamageRequest(resolved, preview)?.hits).toEqual([damage(0, 14), damage(1, 7)]);
});

test("mixed and table-only hits retain the Half choice but send exactly the agreed 6 without hidden facts", () => {
  for (const status of ["settled", "unknown"] as const) {
    const table = { recipient: guard.recipient, facts: { targetId: 1, status } };
    const last = { ...table, share: "half", settledAmount: 6 } as const;
    const mixed = { ...split, recipients: [split.recipients[0], last] } satisfies DamageRequest;
    const direct = { ...base, mode: "settled", recipients: [last] } satisfies DamageRequest;
    for (const defenses of [[], [shadow]]) {
      const fresh = { ...table, facts: { ...table.facts, defenses } };
      const hits = [damage(0, 14), damage(1, 6)];
      expect(prepareDamageRequest(mixed, { ...preview, recipients: [scout, fresh] })).toStrictEqual({ history: mixed, results: hits, hits });
      expect(prepareDamageRequest(direct, { ...preview, recipients: [fresh] })?.hits).toEqual([damage(1, 6)]);
    }
    expect(prepareDamageRequest(mixed, preview)).toBeNull();
  }
});

test("already-resolved damage retains the PC's share and the guard's agreed amount for editing", () => {
  const pc = known(0, [shadow]);
  const concealed = { recipient: guard.recipient, facts: { targetId: 1, status: "settled" } } as const;
  const table = { ...concealed, share: "half", expression: "3 * 2", settledAmount: 6 } as const;
  const command = {
    ...base, mode: "resolved", expression: "5 + 9", amount: 14,
    recipients: [{ ...pc, share: "half" }, table],
  } satisfies DamageRequest;
  const hits = [damage(0, 7), damage(1, 6)];
  for (const defenses of [[], [shadow]]) {
    const fresh = { ...concealed, facts: { ...concealed.facts, defenses } };
    const current = { ...preview, recipients: [pc, fresh] };
    const prepared = prepareDamageRequest(JSON.parse(JSON.stringify(command)), current);
    expect(prepared).toStrictEqual({ history: command, results: hits, hits });
  }
  expect(prepareDamageRequest(command, { ...preview, recipients: [pc, guard] })).toBeNull();
});

test("an entirely table-settled group can keep already-resolved input even when one share is zero", () => {
  const first = { recipient: scout.recipient, facts: { targetId: 0, status: "unknown" } } as const;
  const last = { recipient: guard.recipient, facts: { targetId: 1, status: "settled" } } as const;
  const command = {
    ...base, mode: "resolved", expression: "14", amount: 14,
    recipients: [{ ...first, share: "zero", settledAmount: 0 }, { ...last, share: "half", settledAmount: 6 }],
  } satisfies DamageRequest;
  expect(prepareDamageRequest(command, { ...preview, recipients: [first, last] })).toStrictEqual({
    history: command, results: [{ targetId: 0, status: "zero" }, damage(1, 6)], hits: [damage(1, 6)],
  });
});

test("vulnerability cannot overflow the last hit even when the submitted roll fits", () => {
  const vulnerable = known(1, [{ ...fire, kind: "vulnerability" }]);
  const current = { ...preview, recipients: [scout, vulnerable] };
  const hit = (amount: number) => ({
    ...split, expression: String(amount), portions: [{ amount, damageType: "fire" }],
    recipients: [split.recipients[0], { ...vulnerable, share: "full" }],
  } satisfies DamageRequest);
  expect(prepareDamageRequest(hit(1_073_741_823), current)?.hits[1]).toEqual(damage(1, 2_147_483_646));
  expect(prepareDamageRequest(hit(1_073_741_824), current)).toBeNull();
});

test("a linked hit settles real and prevented damage, never a typed, chosen or rounded zero", () => {
  const rolled = (amount: number, recipients: DamageRequest["recipients"]) => {
    const command = { ...base, mode: "rolled", expression: String(amount), portions: [{ amount, damageType: "fire" }], recipients } as DamageRequest;
    return [...settledOutcomes(prepareDamageRequest(command, { ...preview, recipients: recipients.map(({ recipient, facts }) => ({ recipient, facts })) })!)];
  };
  const immune = known(2, [{ ...fire, kind: "immunity" }]);
  const hit = (amount: number) => ({ kind: "hit", amount, source: base.actionSource });
  expect(rolled(6, [{ ...scout, share: "full" }, { ...guard, share: "half" }, { ...immune, share: "full" }]))
    .toEqual([[0, hit(6)], [1, hit(1)], [2, { kind: "prevented" }]]);
  // Resistance takes the only point. Half of one point is nothing to begin with.
  expect(rolled(1, [{ ...guard, share: "full" }, { ...scout, share: "half" }])).toEqual([[1, { kind: "prevented" }]]);
  expect(rolled(6, [{ ...scout, share: "zero" }, { ...immune, share: "full", finalAmount: 0 }, { ...guard, share: "full", finalAmount: 2 }]))
    .toEqual([[1, hit(2)]]);
  expect(rolled(0, [{ ...immune, share: "full" }])).toEqual([]);
  const guarded = prepareDamageRequest({ ...split, guardedDamageTargetId: 0 }, preview)!;
  expect(settledOutcomes(guarded).get(0)).toEqual({ kind: "hit", amount: 14, source: { kind: "unknown" } });
});
