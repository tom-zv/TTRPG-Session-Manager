import { expect, test } from "vitest";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import type { UseSaveMark } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { CAPTAIN, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { asToken } from "../../support/http.js";
import { marks, pinned, preparedCaster } from "./useActionFixtures.js";

// A save that leaves one effect on a failure and another on a success.

const CASTS = {
  dance: { className: "Bard", name: "Otto's Irresistible Dance" },
  stone: { className: "Wizard", name: "Flesh to Stone" },
} as const;

async function caster(key: keyof typeof CASTS, monster: object = {}) {
  const { t, sheet, grant } = await preparedCaster(CASTS[key].className, CASTS[key].name, 6, 11, monster);
  const pool = sheet.calculated.pools.find(row => row.slotLevel === 6)!;
  const cast = (mark?: UseSaveMark, more: Partial<UseActionRequest["intent"]> = {}): UseActionRequest => {
    const request = t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: pool.id, marked: false }, mark ? marks([CAPTAIN, mark]) : { kind: "save", marks: [] }), CAPTAIN);
    return { ...request, intent: { ...request.intent, ...more }, saveDc: grant.dc };
  };
  const standing = async () => {
    const { effects } = await t.stored();
    return { slots: (await t.sheet()).calculated.pools.find(row => row.id === pool.id)!.current, effects: effects?.applications ?? [] };
  };
  /** Something else the caster concentrates on. */
  const ward = async () => {
    await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }], preset: { name: "Ward", concentration: true } } });
    return heldConcentration((await t.stored()).effects!, LIN);
  };
  return { ...t, cast, standing, ward, dc: grant.dc!, last: () => t.table.operations.at(-1)!.operationId };
}

const FAILED = {
  dance: { conditions: [{ name: "charmed" }], concentration: true, duration: { kind: "rounds", count: 10 }, saves: [] },
  stone: { conditions: [{ name: "restrained" }], concentration: true, duration: { kind: "rounds", count: 10 },
    saves: [{ ability: "con", anchor: "target", boundary: "end", onSuccess: "manual" }], reminders: [{ text: expect.stringMatching(/three failures/i) }] },
};
const PASSED = {
  dance: { conditions: [], concentration: false, duration: { kind: "nextTurn", anchor: "target", boundary: "end" }, saves: [] },
  stone: { conditions: [], concentration: false, duration: { kind: "nextTurn", anchor: "source", boundary: "start" }, saves: [], reminders: [{ text: "Speed is 0." }] },
};

test.skipIf(!pinned).each([["dance", "fail"], ["dance", "pass"], ["stone", "fail"], ["stone", "pass"]] as const)(
  "%s on a %s ends the earlier concentration, leaves its own effect, and reverses whole", async (key, mark) => {
    const t = await caster(key);
    const replaces = await t.ward();
    const before = await t.standing(), { version } = await t.stored();
    expect(before.effects).toHaveLength(1);
    expect(await t.apply(t.cast(mark), t.table)).toMatchObject({ success: false });
    expect(await t.standing()).toEqual(before);
    expect(await t.apply(t.cast(mark, { replaces }), t.table)).toEqual({ success: true });
    const after = await t.standing();
    expect(after).toMatchObject({ slots: before.slots - 1,
      effects: [{ source: LIN, recipients: [{ instanceId: CAPTAIN }], snapshot: (mark === "fail" ? FAILED : PASSED)[key] }] });
    expect((await t.stored()).version).toBe(version + 1);
    expect(heldConcentration((await t.stored()).effects!, LIN).applications).toHaveLength(mark === "fail" ? 1 : 0);
    const operationId = t.last();
    await t.reverse(operationId, true);
    expect(await t.standing()).toEqual(before);
    await t.reverse(operationId, true);
    expect(await t.standing()).toEqual(after);
  });

test.skipIf(!pinned)("a request carries the caster's DC to the repeat save, and a stale one is refused", async () => {
  const t = await caster("stone");
  const { useId, controllerRevision, intent } = t.cast();
  await asToken(t.http.post(`/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`), t.mira.token)
    .send({ kind: "send", useId, controllerRevision, revision: 0, intent }).expect(200)
    .expect(({ body }) => expect(body).toMatchObject({ proposals: [{ dc: t.dc }] }));
  const approve = { ...t.cast("fail"), useId, proposalRevision: 1 };
  expect(await t.apply({ ...approve, saveDc: t.dc + 1 }, t.table)).toMatchObject({ success: false });
  expect(await t.apply(approve, t.table)).toEqual({ success: true });
  expect((await t.standing()).effects).toMatchObject([{ snapshot: { saves: [{ ability: "con", dc: t.dc }] } }]);
});

test.skipIf(!pinned).each([["dance", "charmed"], ["stone", "restrained"]] as const)(
  "a target immune to what %s imposes keeps nothing on a failure, and what a success leaves all the same", async (key, condition) => {
    const t = await caster(key, { conditionImmune: [condition] });
    const replaces = await t.ward();
    const before = await t.standing();
    expect(await t.apply(t.cast("fail", { replaces }), t.table)).toEqual({ success: true });
    expect(await t.standing()).toEqual({ slots: before.slots - 1, effects: [] });
    await t.reverse(t.last(), true);
    expect(await t.apply(t.cast("pass", { replaces }), t.table)).toEqual({ success: true });
    expect((await t.standing()).effects).toMatchObject([{ snapshot: PASSED[key] }]);
  });

test.skipIf(!pinned)("a Construct cannot be marked as failing Flesh to Stone", async () => {
  const t = await caster("stone", { type: "construct" });
  const before = await t.stored();
  expect(await t.apply(t.cast("fail"), t.table)).toMatchObject({ success: false, error: expect.stringContaining("Constructs") });
  expect(await t.stored()).toEqual(before);
  expect(await t.apply(t.cast("pass"), t.table)).toEqual({ success: true });
});
