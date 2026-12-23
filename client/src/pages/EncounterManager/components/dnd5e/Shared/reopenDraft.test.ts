import { expect, test } from "vitest";
import type { RecordedInput } from "shared/DTO/encounterHistory.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { calculateHit } from "./damageDraft.js";
import { reopenInput } from "./reopenDraft.js";

const member = (instanceId: number) => ({ instanceId, templateId: 100 + instanceId });
const fire = { damageType: "fire", kind: "resistance" } as const;
const known = (id: number, defenses: { damageType: string; kind: "resistance" | "vulnerability"; conditionNote?: string }[] = []) =>
  ({ recipient: member(id), facts: { targetId: id, status: "known" as const, defenses } });
const table = (id: number, settledAmount: number, share: "full" | "half" | "zero" = "full") =>
  ({ recipient: member(id), facts: { targetId: id, status: "settled" as const }, share, settledAmount });
const unknown = (id: number, settledAmount: number) => ({ recipient: member(id), facts: { targetId: id, status: "unknown" as const }, share: "full" as const, settledAmount });
const base = { encounterId: 7, runId: "00000000-0000-4000-8000-000000000001", source: member(9), actionSource: { kind: "combatant", instanceId: 9 } } as const;
const roll = { ...base, mode: "rolled", expression: "9+5", portions: [{ amount: 9, damageType: "slashing" }, { amount: 5, damageType: "fire" }] } as const;

/** What the reopened draft would send for those defenses, without another look at them. */
function again(request: DamageRequest, now: Record<number, ReturnType<typeof known>["facts"]> = {}) {
  const draft = reopenInput({ type: "damage", request })!;
  const hit = calculateHit({ encounterId: 7, runId: base.runId, version: 9, source: request.source,
    recipients: request.recipients.map(({ recipient, facts }) => ({ recipient, facts: now[recipient.instanceId] ?? (facts.status === "settled" ? known(recipient.instanceId).facts : facts) })) },
    draft.input, draft.damage!, draft.source!, draft.guard);
  return { draft, hit };
}
const results = ({ hit }: ReturnType<typeof again>) => hit.rows.map(({ result }) => result.status === "damage" ? result.amount : result.status);

test.each<[string, DamageRequest, (number | string)[]]>([
  ["both portions at Half", { ...roll, recipients: [{ ...known(1), share: "half" }] }, [6]],
  ["a resistance to one portion, Zero and a final amount", { ...roll, recipients: [{ ...known(1, [fire]), share: "half" }, { ...known(2), share: "zero" }, { ...known(3, [fire]), share: "half", finalAmount: 5 }] }, [5, "zero", 5]],
  ["two portions of 1", { ...roll, expression: "1+1", portions: [{ amount: 1 }, { amount: 1 }], recipients: [{ ...known(1), share: "full" }, { ...known(2), share: "half" }] }, [2, "zero"]],
  ["rules that overlap, ruled on one copy only", { ...roll, recipients: [
    { ...known(1, [fire, { damageType: "fire", kind: "vulnerability" }]), share: "full", rulings: [{ damageType: "fire", outcome: "vulnerability" }] },
    { ...known(2, [{ ...fire, conditionNote: "While raging" }]), share: "full", rulings: [{ damageType: "fire", outcome: "none" }] }] }, [19, 14]],
  ["a remainder that is confirmed as Other, and one without a type", { ...roll, portions: [{ amount: 9 }, { amount: 5, damageType: null }], recipients: [{ ...known(1), share: "full" }] }, [14]],
  ["the guard on whoever acts, prevented in full", { ...roll, guardedDamageTargetId: 9, recipients: [{ ...known(9), share: "zero" }, { ...known(1), share: "full" }] }, ["zero", 14]],
  ["an amount resolved before, shared", { ...base, mode: "resolved", expression: "7*2", amount: 14, recipients: [{ ...known(1, [fire]), share: "half" }, { ...known(2), share: "full" }] }, [7, 14]],
  ["defenses nobody could read, with the amount agreed", { ...roll, recipients: [{ ...known(1), share: "full" }, unknown(2, 6)] }, [14, 6]],
  ["nobody's hit", { ...roll, source: null, actionSource: { kind: "environment" }, recipients: [{ ...known(1), share: "full" }] }, [14]],
  ["a group's hit", { ...roll, source: null, actionSource: { kind: "group", groupId: 4 }, recipients: [{ ...known(1), share: "full" }] }, [14]],
])("the draft of a recorded hit sends that hit again · %s", (_what, request, amounts) => {
  const sent = again(request);
  expect(sent.hit.request).toEqual(request);
  expect(results(sent)).toEqual(amounts);
});

const settled = (...recipients: ReturnType<typeof table>[]): DamageRequest => ({ ...base, mode: "settled", recipients });
test.each<[string, DamageRequest, { input: string }, (number | string)[]]>([
  ["one amount for all", settled(table(1, 6), table(2, 6, "half"), table(3, 0, "zero")), { input: "6" }, [6, 6, "zero"]],
  ["a whole and its half", settled(table(1, 13), table(2, 6, "half")), { input: "13" }, [13, 6]],
  ["a roll beside the amounts, whatever the GM reads for them", { ...roll, recipients: [{ ...known(1, [fire]), share: "full" }, table(2, 3), table(3, 0, "zero")] }, { input: "9+5" }, [11, 3, "zero"]],
  ["an amount resolved before, of which they got their share", { ...base, mode: "resolved", expression: "14", amount: 14, recipients: [{ ...known(1), share: "full" }, table(2, 7, "half")] }, { input: "14" }, [14, 7]],
])("a player's hit from the table opens for the GM with the same amounts · %s", (_what, request, draft, amounts) => {
  const resistant = known(2, [{ damageType: "slashing", kind: "resistance" }, fire]).facts;
  const sent = again(request, { 2: resistant });
  expect(sent.draft).toMatchObject(draft);
  expect(sent.hit.request).toBeDefined();
  expect(results(sent)).toEqual(amounts);
});

test("the final amounts of a roll go with it when the roll changes, and stay their own once they were read", () => {
  const { draft, hit } = again({ ...roll, recipients: [{ ...known(1), share: "full" }, table(2, 3)] });
  expect(hit.rows[1].review).toMatchObject({ hit: { mode: "rolled" }, finalAmount: 3 });
  const other = calculateHit({ ...base, version: 9, recipients: [known(2)] }, "4", { ...draft.damage, parts: [], answers: { 2: hit.rows[1].review } }, base.actionSource);
  expect(other.rows[0].result).toMatchObject({ amount: 4 });
});

const value = (type: "damage" | "heal" | "setTempHp" | "correctTempHp" | "setCurrentHp", amount: number, sources: (number | "unknown" | null)[]): RecordedInput => ({
  type, amount, targets: sources.map((source, id) => ({ recipient: member(id), source: source === null ? null : source === "unknown" ? { kind: "unknown" } : { kind: "combatant", instanceId: source } })) });
test("one kind with one value opens with it, and anything a form could not hold does not open", () => {
  expect(reopenInput(value("heal", 7, [9, 9]))).toEqual({ action: "heal", input: "7", recipients: [member(0), member(1)], source: base.actionSource });
  expect(reopenInput(value("setTempHp", 0, [9]))).toMatchObject({ action: "setTempHp", input: "0" });
  expect(reopenInput(value("setCurrentHp", 0, [null]))).toEqual({ action: "setCurrentHp", input: "0", recipients: [member(0)] });
  expect(reopenInput(value("correctTempHp", 4, [null, null]))).toMatchObject({ action: "correctTempHp", input: "4" });
  // The one who acts is among those hit, and gets no credit for that.
  expect(reopenInput(value("damage", 8, ["unknown", 0]))).toMatchObject({ input: "8", source: { kind: "combatant", instanceId: 0 }, guard: 0, damage: { resolved: true } });
  expect(reopenInput(value("damage", 8, ["unknown", "unknown"]))).toMatchObject({ source: { kind: "unknown" } });
  expect(reopenInput(value("damage", 8, ["unknown"]))).not.toHaveProperty("guard");

  for (const lost of [value("heal", 7, [9, 8]), value("damage", 8, ["unknown", 9]), value("heal", 0, [9]), value("heal", 7, []), value("heal", 7, [9, null]),
    { type: "damage", request: settled(table(1, 9), table(2, 4), table(3, 0)) }, { type: "damage", request: settled(table(1, 0), table(2, 0)) },
    { type: "damage", request: { ...base, mode: "resolved", expression: "14", amount: 14, recipients: [{ ...known(1), share: "full" }, table(2, 3)] } },
    // Portions that do not make up the amount would be sent as others than were recorded.
    { type: "damage", request: { ...roll, portions: [{ amount: 9 }, { amount: 4 }], recipients: [{ ...known(1), share: "full" }] } },
  ] as RecordedInput[]) expect(reopenInput(lost)).toBeUndefined();
});

test("the draft remembers the defenses it was entered on, and none for whom the player could read none", () => {
  const { draft } = again({ ...roll, recipients: [{ ...known(1, [fire]), share: "full" }, table(2, 3)] });
  expect(Object.keys(draft.reviewedFacts!)).toEqual(["1"]);
});
