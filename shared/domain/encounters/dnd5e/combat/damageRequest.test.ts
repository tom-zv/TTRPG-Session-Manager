import { expect, test } from "vitest";
import { isDamageRequest, type DamageRequest } from "./damageRequest.js";

const source = { instanceId: 0, templateId: 3 };
const base = { encounterId: 1, runId: null, source, actionSource: { kind: "combatant", instanceId: 0 } } as const;
const known = (targetId: number) => ({
  recipient: { instanceId: targetId, templateId: 3 }, share: "full" as const,
  facts: { targetId, status: "known" as const, defenses: [] },
});
const self = known(0);
const table = {
  recipient: { instanceId: 1, templateId: 4 }, facts: { targetId: 1, status: "settled" },
  share: "half", settledAmount: 6, expression: "3 * 2",
} as const;
const rolled = {
  ...base, mode: "rolled", expression: "5 + 9",
  portions: [{ amount: 5, damageType: "fire" }, { amount: 9, damageType: null }], recipients: [self, table],
} as const satisfies DamageRequest;
const resolved = { ...base, mode: "resolved", expression: "1/3*3", amount: 1, recipients: [self] } as const satisfies DamageRequest;

test("a JSON round trip preserves instance zero, legacy runs, deliberate credit and table-only input", () => {
  const commands: DamageRequest[] = [
    rolled, { ...rolled, guardedDamageTargetId: 0 }, resolved,
    { ...resolved, recipients: [self, table] }, { ...resolved, recipients: [table] },
    { ...base, mode: "settled", recipients: [table] },
    { ...rolled, source: null, actionSource: { kind: "unknown" } },
    { ...rolled, source: null, actionSource: { kind: "environment" } },
    { ...rolled, source: null, actionSource: { kind: "group", groupId: 2 } },
  ];
  for (const command of commands) {
    const decoded: unknown = JSON.parse(JSON.stringify(command));
    expect(isDamageRequest(decoded)).toBe(true);
    expect(decoded).toStrictEqual(command);
  }
});

test("lost, contradictory or fabricated source and run fields cannot become an uncredited hit", () => {
  const missing: Partial<DamageRequest> = { ...rolled, source: null, actionSource: { kind: "unknown" } };
  delete missing.source;
  for (const input of [
    null, [], missing, { ...rolled, runId: undefined }, { ...rolled, runId: "" },
    { ...rolled, actionSource: undefined }, { ...rolled, source: null },
    { ...rolled, source: { ...source, templateId: 6 } }, { ...rolled, actionSource: { kind: "combatant", instanceId: 1 } },
    { ...rolled, guardedDamageTargetId: 1 }, { ...rolled, source: null, actionSource: { kind: "unknown", instanceId: 0 } },
    { ...rolled, actionSource: { kind: "group", groupId: 2 } }, { ...rolled, source: null, actionSource: { kind: "group" } },
    { ...rolled, source: null, actionSource: { kind: "group", groupId: 2 }, guardedDamageTargetId: 0 },
    { ...rolled, results: [] }, { ...rolled, source: { ...source, userId: 7 } },
  ]) expect(isDamageRequest(input)).toBe(false);
});

test("one to 500 distinct recipients must each match their own facts", () => {
  const recipients = Array.from({ length: 500 }, (_, i) => known(i));
  expect(isDamageRequest({ ...rolled, recipients })).toBe(true);
  for (const invalid of [
    [], [...recipients, known(500)], [self, self], [self, { ...table, facts: self.facts }],
    [known(-1)], [known(1.5)], [known(Number.MAX_SAFE_INTEGER + 1)], Array<unknown>(1),
  ]) expect(isDamageRequest({ ...rolled, recipients: invalid })).toBe(false);
});

test("missing type is allowed and only explicit null says Other", () => {
  const hit = (part: object) => isDamageRequest({ ...rolled, portions: [{ amount: 14, ...part }] });
  expect(hit({})).toBe(true);
  expect(hit({ damageType: null })).toBe(true);
  for (const damageType of ["", "  ", false, undefined]) expect(hit({ damageType })).toBe(false);
});

test("the expression, each portion, total and final answers must agree with stored whole amounts", () => {
  const limit = 2_147_483_647;
  expect(isDamageRequest({ ...resolved, amount: limit, expression: String(limit) })).toBe(true);
  for (const amount of [-1, 1.5, NaN, Infinity, limit + 1, "14", null]) {
    expect(isDamageRequest({ ...rolled, portions: [{ amount }] })).toBe(false);
    expect(isDamageRequest({ ...rolled, recipients: [{ ...self, finalAmount: amount }] })).toBe(false);
    expect(isDamageRequest({ ...rolled, recipients: [{ ...table, settledAmount: amount }] })).toBe(false);
  }
  for (const expression of ["", "5 + 10", "14/0", "1 4", "7+".repeat(64) + "7", "2147483647+1-2147483634"]) {
    expect(isDamageRequest({ ...rolled, expression })).toBe(false);
  }
  expect(isDamageRequest({ ...rolled, expression: "2147483647+1", portions: [{ amount: limit }, { amount: 1 }] })).toBe(false);
  expect(isDamageRequest({ ...resolved, amount: 2 })).toBe(false);
  expect(isDamageRequest({ ...rolled, recipients: [{ ...table, settledAmount: 5 }] })).toBe(false);
});

test("reviewed expressions may floor to zero for rolled, resolved and agreed amounts", () => {
  const expression = "1/2";
  const zero = { ...table, expression, settledAmount: 0 };
  expect(isDamageRequest({ ...rolled, expression, portions: [{ amount: 0 }] })).toBe(true);
  expect(isDamageRequest({ ...resolved, expression, amount: 0 })).toBe(true);
  expect(isDamageRequest({ ...base, mode: "settled", recipients: [zero] })).toBe(true);
});

test("one mode and one answer per decision exclude replay data, conflicting amounts and invented rules", () => {
  const ruling = { damageType: "Fire", outcome: "none" };
  const rule = { damageType: "fire", kind: "resistance", conditionNote: "In shadow" };
  const target = { ...self, facts: { ...self.facts, defenses: [rule] }, rulings: [ruling] };
  expect(isDamageRequest({ ...rolled, recipients: [target] })).toBe(true);
  for (const entry of [
    { ...target, finalAmount: 4 }, { ...target, rulings: [ruling, { ...ruling, damageType: " fire " }] },
    { ...target, rulings: [{ ...ruling, outcome: "halve" }] }, { ...self, share: "double" },
    { ...self, portions: rolled.portions }, { ...self, settledAmount: 3 }, { ...table, finalAmount: 4 },
    { ...table, share: "zero" }, { ...table, facts: { ...table.facts, defenses: [] } },
    { ...self, facts: { ...self.facts, defenses: [{ ...rule, conditionNote: 1 }] } },
    { ...self, facts: { ...self.facts, defenses: [{ ...rule, kind: "none" }] } },
  ]) expect(isDamageRequest({ ...rolled, recipients: [entry] })).toBe(false);
  for (const input of [
    { ...rolled, amount: 14 }, { ...rolled, portions: [] }, { ...rolled, mode: "settled" },
    { ...resolved, portions: rolled.portions }, { ...resolved, recipients: [target] },
    { ...resolved, recipients: [{ ...self, finalAmount: 1 }, table] },
    { ...resolved, recipients: [self, { ...table, rulings: [] }] },
    { ...resolved, recipients: [self, { ...table, settledAmount: 5 }] },
    { ...resolved, recipients: [self, { ...table, share: "zero" }] },
    { ...resolved, recipients: [self, { ...table, facts: { ...table.facts, defenses: [] } }] },
    { ...base, mode: "settled", recipients: [self, table] },
  ]) expect(isDamageRequest(input)).toBe(false);
});
