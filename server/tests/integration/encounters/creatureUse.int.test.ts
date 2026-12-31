import { expect, test } from "vitest";
import type { ActionUse } from "shared/domain/dnd5e/actionUse.js";
import { creatureSource } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { CAPTAIN, LIN, ORIN, useTable } from "../../fixtures/useTable.js";
import { asToken } from "../../support/http.js";

const some = { who: "creatures", count: { base: 1 } } as const, wis = { kind: "save", ability: "wis" } as const, con = { kind: "save", ability: "con" } as const;
const retry = [{ ability: "con", dc: { kind: "sourceDC" }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "manual" }] as const;
/** Two rays of one action. Only the second has a second stage, which takes the place of the first one. */
const RAYS: ActionUse = {
  steps: [
    { targets: some, test: wis, results: [{ on: "landed", kind: "effect", variant: "charm" }] },
    { targets: some, test: con, results: [{ on: "landed", kind: "effect", variant: "stiff" }] },
    { when: ["trigger"], part: "stiff", targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end", own: true }, { on: "always", kind: "effect", variant: "stone" }] },
  ],
  effect: { duration: { kind: "manual" }, variants: [
    { key: "charm", name: "Charm", rules: { conditions: [{ name: "charmed" }] } },
    { key: "stiff", name: "Stiff", rules: { conditions: [{ name: "restrained" }], saves: [...retry] } },
    { key: "stone", name: "Stone", rules: { conditions: [{ name: "petrified" }] } },
  ] },
};
const text = "Wisdom Saving Throw: DC 14. Failure: It is charmed. Constitution Saving Throw: DC 12. Failure: It stiffens.";
const row = (use: ActionUse) => ({ name: "Rays", actionType: "action" as const, description: text, use });

async function rays() {
  const t = await useTable();
  const edit = async (use: ActionUse) => {
    await asToken(t.http.put(`/api/dnd5e/entities/${t.captain}`), t.gm.token).send({ data: { actions: [row(use)] } }).expect(200);
  };
  await edit(RAYS);
  const pressed = (use: ActionUse, rows: UseActionRequest["intent"]["rows"]) => t.request({ actor: t.copy(CAPTAIN), payment: { kind: "none" }, rows, effect: { kind: "own" },
    source: creatureSource({ actions: [row(use)] }, { section: "action", name: "Rays" }) });
  const left = async () => (await t.stored()).effects!.applications.map(app => ({ name: app.snapshot.name, on: app.recipients.map(({ instanceId }) => instanceId),
    dc: app.snapshot.saves?.[0]?.dc, later: app.active?.rules.steps.filter(({ when }) => when).length }));
  return { ...t, edit, pressed, left };
}

test("each part of an action keeps its own later steps, and a second stage takes the place of that one effect on that one target", async () => {
  const t = await rays();
  // Somebody else holds one of them as well.
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }], preset: { name: "Net", conditions: [{ name: "restrained" }] } } });
  const net = { name: "Net", on: [ORIN], dc: undefined, later: undefined };
  await t.accept(t.pressed(RAYS, [t.row(LIN, "landed"), t.row(ORIN, "landed", { step: 1 }), t.row(LIN, "landed", { step: 1 })]), t.table);
  const charm = { name: "Rays: Charm", on: [LIN], dc: undefined, later: undefined };
  const stiff = { name: "Rays: Stiff", on: [ORIN, LIN], dc: 12, later: 1 };
  expect(await t.left()).toEqual([net, charm, stiff]);

  const first = (await t.stored()).effects!.applications.find(app => app.active)!;
  const stage = (id: number) => t.request({ actor: t.copy(CAPTAIN), source: { kind: "laterStep", applicationId: first.id, moment: "trigger" }, payment: { kind: "none" },
    rows: [t.row(id, undefined, { step: 2 })], effect: { kind: "own" } });
  const second = await t.accept(stage(ORIN), t.table);
  const stone = { name: "Rays: Stone", on: [ORIN], dc: undefined, later: undefined };
  expect(await t.left()).toEqual([net, charm, { ...stiff, on: [LIN] }, stone]);
  // It is off by now, so what follows it reaches them no more. The same for whoever never had it.
  for (const id of [ORIN, CAPTAIN]) expect(await t.apply(stage(id), t.table)).toMatchObject({ success: false, error: expect.stringContaining("under this effect") as string });
  expect(await t.undo(second, true)).toBe(true);
  expect(await t.left()).toEqual([net, charm, stiff]);
});

test("an action that was changed since the form was filled in is refused, whatever changed in it", async () => {
  const t = await rays();
  const filled = t.pressed(RAYS, [t.row(ORIN, "landed", { step: 1 })]);
  const longer: ActionUse = { ...RAYS, effect: { ...RAYS.effect!, duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" } } };
  await t.edit(longer);
  const now = t.pressed(longer, filled.intent.rows);
  expect(await t.apply({ ...now, intent: { ...now.intent, source: filled.intent.source } }, t.table)).toMatchObject({ success: false, error: expect.stringContaining("was changed") as string });
  expect(await t.left()).toEqual([]);
  expect(await t.apply(now, t.table)).toEqual({ success: true });
});

test("what goes for a whole action stays with a part of it that is left, apart from the same action used again, and Undo puts it back", async () => {
  const t = await rays();
  const shaken: ActionUse = { ...RAYS, steps: [...RAYS.steps, { when: ["targetTurnStart"], targets: { who: "affected" }, test: wis, results: [{ on: "landed", kind: "effect", variant: "stone" }] }] };
  await t.edit(shaken);
  const both = () => t.pressed(shaken, [t.row(LIN, "landed"), t.row(ORIN, "landed", { step: 1 })]);
  await t.accept(both(), t.table);
  await t.accept(both(), t.table);
  const common = async () => (await t.stored()).effects!.applications.map(app => !!app.active?.rules.steps.some(({ when }) => when?.includes("targetTurnStart")));
  expect(await common()).toEqual([true, false, true, false]);
  const [{ id: applicationId, revision }, { id: stiff }] = (await t.stored()).effects!.applications;
  await t.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  const [{ operationId: ended }] = await t.entries(t.gm);
  expect(await common()).toEqual([true, true, false]);
  // The part that is left does it, and what it leaves belongs to the first use.
  const step = (await t.stored()).effects!.applications[0].active!.rules.steps.findIndex(({ when }) => when?.includes("targetTurnStart"));
  const later = await t.accept(t.request({ actor: t.copy(CAPTAIN), source: { kind: "laterStep", applicationId: stiff, moment: "targetTurnStart" }, payment: { kind: "none" },
    rows: [t.row(ORIN, "landed", { step })], effect: { kind: "own" } }), t.table);
  expect((await t.stored()).effects!.applications.map(({ useId }) => useId)).toEqual([applicationId, undefined, expect.any(Number), applicationId]);
  expect([await t.undo(later, true), await t.undo(ended, true), await common()]).toEqual([true, true, [true, false, true, false]]);
});

test("a spell applied by hand from a creature says nothing of what follows its end, and from a character it does", async () => {
  const t = await useTable();
  const { spell } = t.cast("rush").intent.source as { spell: { id: number; revision: number } };
  for (const from of [CAPTAIN, LIN]) await t.send({ type: "effect", values: { type: "preset", source: from, effect: { kind: "spell", ...spell }, targets: [{ instanceId: ORIN }] } });
  expect((await t.stored()).effects!.applications.map(({ source: by, snapshot }) => [by, (snapshot.reminders ?? []).map(({ text: said }) => said)])).toEqual([[CAPTAIN, []], [LIN, ["At the end: Weary."]]]);
});

test("a save failed again at the end of a turn asks the GM alone for the second stage, which settles it, and Undo asks again", async () => {
  const t = await rays();
  const petrifying: ActionUse = { ...RAYS, steps: RAYS.steps.map(step => step.when ? { ...step, when: ["saveFails"] } : step) };
  await t.edit(petrifying);
  await t.accept(t.pressed(petrifying, [t.row(LIN, "landed", { step: 1 }), t.row(ORIN, "landed", { step: 1 })]), t.table);
  const [{ id: applicationId }] = (await t.stored()).effects!.applications;
  const turnOf = async () => { const board = await t.stored(); return board.initiativeOrder[board.currentTurn]; };
  while (await turnOf() !== ORIN) await t.advance();
  const [check] = pendingForTurn(rosterState(await t.stored()));
  await t.advance([{ pendingId: check.id, revision: check.revision, outcome: "failure" }]);
  const [{ operationId: failed }] = await t.entries(t.gm);
  const asked = async () => (await t.stored()).effects!.followUps?.map(row => [row.applicationId, row.instanceIds]);
  expect(await asked()).toEqual([[applicationId, [ORIN]]]);
  expect((await t.join(t.mira)).state.effects!.followUps).toBeUndefined();

  const noticeId = (await t.stored()).effects!.followUps![0].id;
  const again = (target: number, notice?: number) => t.request({ actor: t.copy(CAPTAIN), source: { kind: "laterStep", applicationId, moment: "saveFails", ...(notice !== undefined && { noticeId: notice }) },
    payment: { kind: "none" }, rows: [t.row(target, undefined, { step: 2 })], effect: { kind: "own" } });
  expect((await t.apply(again(LIN, noticeId), t.table)).error).toMatch(/Not every target is on this notice/);
  const stage = await t.accept(again(ORIN, noticeId), t.table);
  expect(await t.left()).toMatchObject([{ name: "Rays: Stiff", on: [LIN] }, { name: "Rays: Stone", on: [ORIN] }]);
  expect(await asked()).toBeUndefined();
  expect((await t.apply(again(LIN, noticeId), t.table)).error).toMatch(/no longer active/);
  expect(await t.undo(stage, true)).toBe(true);
  expect(await asked()).toEqual([[applicationId, [ORIN]]]);

  // The failure itself is taken back, so nothing is left to apply from its notice. Whom the GM names by hand is theirs to say.
  expect(await t.undo(failed, true)).toBe(true);
  expect(await asked()).toBeUndefined();
  expect((await t.apply(again(ORIN, noticeId), t.table)).error).toMatch(/no longer active/);
  await t.accept(again(LIN), t.table);
  expect(await t.left()).toMatchObject([{ name: "Rays: Stiff", on: [ORIN] }, { name: "Rays: Stone", on: [LIN] }]);
});
