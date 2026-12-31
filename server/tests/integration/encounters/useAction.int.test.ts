import { expect, test } from "vitest";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { CAPTAIN, LIN, ORIN, useTable } from "../../fixtures/useTable.js";

// Spells of our own on a real board, sheet and socket. One test for each promise of a use.

test("a heal pays, applies and is recorded once, and one Undo takes all of it back", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const heal = t.cast("mend", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 9 }] });
  const operation = await t.accept(heal);
  expect([(await t.member(ORIN)).currentHp, await t.left("slot:1")]).toEqual([14, 3]);
  // The answer was lost. The same request finds its operation, and another one under its ID is refused.
  const { version } = await t.stored();
  expect(await t.apply(heal)).toEqual({ success: true, recovered: true });
  expect(await t.apply({ ...heal, intent: { ...heal.intent, totals: [{ step: 0, result: 0, amount: 10 }] } })).toMatchObject({ success: false });
  expect([(await t.stored()).version, (await t.member(ORIN)).currentHp, await t.left("slot:1")]).toEqual([version, 14, 3]);
  expect(await t.receipt(heal.useId)).toMatchObject({ saved: true, operationId: operation, isEffective: true });
  expect(await t.receipt(heal.useId, t.sam)).toEqual({ saved: false });

  expect(await t.undo(operation)).toBe(true);
  expect([(await t.member(ORIN)).currentHp, await t.left("slot:1")]).toEqual([5, 4]);
  expect(await t.receipt(heal.useId)).toMatchObject({ saved: true, isEffective: false });
});

test("a cast that was marked before takes nothing, and its Undo gives nothing back", async () => {
  const t = await useTable();
  await t.command({ kind: "spendPool", poolId: "slot:2", amount: 1 } as never);
  const cast = t.cast("stride");
  cast.intent.payment = { ...cast.intent.payment, marked: true } as UseActionRequest["intent"]["payment"];
  const operation = await t.accept(cast);
  expect(await t.left("slot:2")).toBe(2);
  expect(await t.entry(operation)).toMatchObject({ summary: "stride · level 2, Already marked on sheet" });
  expect(await t.undo(operation)).toBe(true);
  expect(await t.left("slot:2")).toBe(2);
});

test("a feature with its own counter and a creature's action go the same way", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  await t.accept(t.request({ source: { kind: "feature", featureId: "breath" } as never, payment: { kind: "pool", poolId: "breath" as never },
    rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 11 }] }));
  expect([(await t.member(LIN)).currentHp, await t.left("breath")]).toEqual([16, 1]);

  const blade = t.request({ actor: t.copy(CAPTAIN), source: { kind: "creatureAction", section: "action", name: "Blade" }, payment: { kind: "none" },
    rows: [t.row(ORIN, "landed")], totals: [{ step: 0, result: 0, amount: 7 }] }, { defenses: t.plain([0, ORIN]) });
  expect(await t.apply(blade)).toMatchObject({ success: false });
  const operation = await t.accept(blade, t.table);
  expect((await t.member(ORIN)).currentHp).toBe(13);
  expect((await t.entry(operation, t.gm))!.summary).toBe("Blade, Hit, Damage 7");
  // The players see what it dealt. That it was a use of the GM's, and its name, stay with the GM.
  expect((await t.entry(operation, t.sam))!.summary).not.toMatch(/Blade|Hit/);
});

test("a request waits for the GM, comes back without their answers, and is applied once with them", async () => {
  const t = await useTable();
  const burst = t.cast("burst", { rows: [t.row(CAPTAIN)], totals: [{ step: 0, result: 0, amount: 20 }] });
  const { useId, controllerRevision, intent } = burst;
  // Damage is the GM's to apply, and a save the GM's to record.
  expect(await t.apply({ ...burst, saveDc: 11, defenses: t.plain([0, CAPTAIN]), intent: { ...intent, rows: [t.row(CAPTAIN, "landed")] } }))
    .toEqual({ success: false, error: "The GM resolves this action." });
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, intent: { ...intent, rows: [t.row(CAPTAIN, "resisted")] } }).expect(400);
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  // The same submission after a lost reply is no second one.
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  expect(await t.pending(t.sam)).toEqual([]);
  expect(await t.pending(t.gm)).toMatchObject([{ useId, revision: 1, status: "pending", name: "burst", dc: 11, castLevel: 3 }]);

  const review = { rows: [t.row(CAPTAIN, "resisted"), t.row(ORIN, "landed")], totals: intent.totals, effect: null, added: [] };
  await t.propose({ kind: "return", useId, revision: 1, note: "Roll again.", review }, t.gm).expect(200);
  const [returned] = await t.pending();
  expect(returned).toMatchObject({ status: "returned", note: "Roll again." });
  expect(returned).not.toHaveProperty("review");
  const again = { ...intent, totals: [{ step: 0, result: 0, amount: 21 }] };
  await t.propose({ kind: "send", useId, revision: 2, controllerRevision, intent: again }).expect(200);
  const [waiting] = await t.pending(t.gm);
  expect(waiting).toMatchObject({ revision: 3, status: "pending", review: { ...review, totals: again.totals } });

  const approve = { useId, controllerRevision, proposalRevision: 3, saveDc: 11, intent: { ...again, rows: review.rows } };
  // The payment stays the player's own, and nobody else can use the ID.
  expect(await t.apply({ ...approve, defenses: t.plain([0, CAPTAIN], [0, ORIN]), intent: { ...approve.intent, payment: { kind: "continues", castLevel: 3 } } }, t.table)).toMatchObject({ success: false });
  expect((await t.pending(t.gm))[0].status).toBe("pending");
  const operation = await t.accept({ ...approve, defenses: t.plain([0, CAPTAIN], [0, ORIN]) }, t.table);
  expect([(await t.member(CAPTAIN)).currentHp, (await t.member(ORIN)).currentHp, await t.left("slot:3")]).toEqual([20, 0, 1]);
  expect(await t.pending(t.gm)).toEqual([]);
  expect((await t.entry(operation, t.gm))!.summary).toMatch(/^burst · level 3, Saved \/ Failed, Damage 10 \/ 21/);

  // The caster reads what they sent. The save, the extra target and the damage are not theirs to read, nor anybody else's.
  expect(await t.receipt(useId)).toMatchObject({ saved: true, operationId: operation });
  expect(await t.entry(operation)).toMatchObject({ summary: "burst · level 3", results: [], affected: [{ instanceId: CAPTAIN }], correction: null });
  expect(await t.entry(operation, t.sam)).toMatchObject({ summary: "Action", results: [], affected: [{ instanceId: CAPTAIN }] });
  expect(await t.undo(operation, true)).toBe(true);
  expect([(await t.member(CAPTAIN)).currentHp, (await t.member(ORIN)).currentHp, await t.left("slot:3")]).toEqual([30, 20, 2]);
});

test("an Undo that an answered request stands in the way of does not say so to the player", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const heal = await t.accept(t.cast("mend", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 9 }] }));
  const burst = t.cast("burst", { rows: [t.row(CAPTAIN)], totals: [{ step: 0, result: 0, amount: 4 }] });
  const { useId, controllerRevision, intent } = burst;
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  // Orin takes nothing at all, and the heal is still what the GM judged the whole by.
  const operation = await t.accept({ ...burst, proposalRevision: 1, saveDc: 11, defenses: t.plain([0, CAPTAIN], [0, ORIN]),
    intent: { ...intent, rows: [t.row(CAPTAIN, "resisted"), t.row(ORIN, "resisted", { results: [{ result: 0, applies: false }] })] } }, t.table);
  expect((await t.entry(heal))!.correction).toEqual({ ok: false, reason: "unavailable" });
  expect((await t.entry(heal, t.gm))!.correction).toMatchObject({ ok: false, reason: "dependency", blockerId: operation });
});

test("a new concentration ends the earlier one though everybody resists, and the earlier one cannot be undone alone", async () => {
  const t = await useTable();
  const first = await t.accept(t.cast("courage", { rows: [t.row(ORIN), t.row(LIN)], effect: { kind: "spell" } }));
  expect(await t.effects()).toEqual([{ name: "courage", on: [ORIN, LIN] }]);
  const grip = t.cast("grip", { rows: [t.row(CAPTAIN, "resisted")], effect: { kind: "spell" } }, { saveDc: 11 });
  expect(await t.apply(grip, t.table)).toEqual({ success: false, error: "Concentration changed. Confirm what this cast ends." });
  grip.intent.replaces = await t.held();
  const second = await t.accept(grip, t.table);
  expect([await t.effects(), await t.left("slot:2")]).toEqual([[], 2]);
  expect(await t.undo(first, true)).toMatchObject({ ok: false, reason: "dependency", blockerId: second });
  expect(await t.undo(second, true)).toBe(true);
  expect([await t.effects(), await t.left("slot:2")]).toEqual([[{ name: "courage", on: [ORIN, LIN] }], 3]);
});

test("temporary HP that was kept binds what gave it as much as if it had been replaced", async () => {
  const t = await useTable();
  await t.send({ type: "setTempHp", values: { targetId: ORIN, tempHp: 10 } });
  const [{ operationId: given }] = await t.entries(t.gm);
  const shell = await t.accept(t.cast("shell", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 8 }] }));
  expect([(await t.member(ORIN)).tempHp, await t.left("slot:1")]).toEqual([10, 3]);
  expect(await t.undo(given, true)).toMatchObject({ ok: false, reason: "dependency", blockerId: shell });
});

test("attacks land one after another, and a second step finds the board the first one left", async () => {
  const t = await useTable();
  const ray = (amount: number) => t.row(CAPTAIN, "landed", { results: [{ result: 0, amount }] });
  const rays = await t.accept(t.cast("rays", { rows: [ray(6), t.row(CAPTAIN, "resisted"), ray(5)] }, { defenses: t.plain([0, CAPTAIN]) }), t.table);
  expect((await t.member(CAPTAIN)).currentHp).toBe(19);
  expect((await t.entry(rays, t.gm))!).toMatchObject({ summary: "rays · level 1, Hit / Miss / Hit, Damage 6 / 5", results: [{ event: { effectiveAmount: 6 } }, { event: { effectiveAmount: 5 } }] });

  // The first step fells the captain, so the second one has nobody left there. Orin still takes theirs.
  const shard = t.cast("shard", { totals: [{ step: 0, result: 0, amount: 19 }, { step: 1, result: 0, amount: 7 }],
    rows: [t.row(CAPTAIN, "landed"), t.row(CAPTAIN, "landed", { step: 1 }), t.row(ORIN, "landed", { step: 1, finalDamage: 3 })] },
  { saveDc: 11, defenses: t.plain([0, CAPTAIN], [1, CAPTAIN], [1, ORIN]) });
  const operation = await t.accept(shard, t.table);
  expect([await t.member(CAPTAIN), await t.member(ORIN)]).toMatchObject([{ currentHp: 0 }, { currentHp: 17 }]);
  expect(await t.undo(operation, true)).toBe(true);
  expect([await t.member(CAPTAIN), await t.member(ORIN)]).toMatchObject([{ currentHp: 19, inGrave: false }, { currentHp: 20 }]);
});

test("death follows the table: a Death Ward has to be ended first, and healing does not raise the dead", async () => {
  const t = await useTable();
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: ORIN }], preset: { name: "Death Ward" } } });
  const word = () => t.cast("word", { rows: [t.row(ORIN, "landed")] });
  const refused = await t.apply(word(), t.table);
  expect(refused.error).toMatch(/Death Ward/);
  // Refused as a whole, so the slot is still there.
  expect([(await t.member(ORIN)).currentHp, await t.left("slot:3")]).toEqual([20, 2]);
  const { effects } = await t.stored();
  const [ward] = effects!.applications;
  await t.send({ type: "effect", values: { type: "remove", applicationId: ward.id, revision: ward.revision } });
  await t.accept(word(), t.table);
  expect(await t.member(ORIN)).toMatchObject({ currentHp: 0, deathSaveFailures: 3 });
  const heal = t.cast("mend", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 9 }] });
  expect((await t.apply(heal, t.table)).error).toMatch(/dead/);
  expect(await t.left("slot:1")).toBe(4);
});
