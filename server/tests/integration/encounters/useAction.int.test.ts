import { expect, test } from "vitest";
import { inThisTurn, isSpent, metKind, spendChoice, spendSeen, spendStatus, spentText, TURN_SLOT, type TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { RecipientDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { turnOccurrence } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import type { PcCondition } from "shared/DTO/pcSheets/types.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { withRider } from "../../fixtures/spellRiders.js";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { AddedResult, UseActionRequest } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { rebuild } from "../../support/markedHunt.js";
import { blade, CAPTAIN, LIN, ORIN, useTable } from "../../fixtures/useTable.js";
import { asToken } from "../../support/http.js";

// Spells of our own on a real board, sheet and socket. One test for each promise of a use.

test("only the GM sees who healed alongside two targets’ save results", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  const operation = await t.accept(t.cast("burst", {
    rows: [t.row(CAPTAIN, "resisted"), t.row(ORIN, "landed")], totals: [{ step: 0, result: 0, amount: 14 }],
    added: [{ kind: "heal", target: t.copy(LIN), amount: 6 }],
  }, { saveDc: 11, defenses: t.plain([0, CAPTAIN], [0, ORIN]) }), t.table);
  expect((await t.entry(operation, t.gm))!.summary).toContain("Captain: Saved, 7 · Orin: Failed, 14 · Lin 1: Healing 6");
  expect((await t.entry(operation))!.summary).toBe("Damage, Healing");
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  expect(await t.entry(operation)).toBeUndefined();
});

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

test("each use of a feature takes its own price from the counter, applies and is recorded, and Undo takes all of it back", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  const mend = await t.accept(t.use("mend", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 11 }] }));
  expect([(await t.member(LIN)).currentHp, await t.left("breath")]).toEqual([16, 3]);
  expect((await t.entry(mend, t.gm))!.summary).toBe("Second Wind, Healing 11");
  expect(await t.undo(mend)).toBe(true);
  expect([(await t.member(LIN)).currentHp, await t.left("breath")]).toEqual([5, 4]);

  // The die goes to the other one with the effect.
  const inspire = await t.accept(t.use("inspire", { rows: [t.row(ORIN)], effect: { kind: "own" } }));
  expect([await t.effects(), await t.left("breath")]).toEqual([[{ name: "Inspiration 1d10+5", on: [ORIN] }], 3]);
  expect((await t.stored()).effects!.applications[0].preset).toMatchObject({ kind: "feature", key: "inspire" });
  expect(await t.undo(inspire)).toBe(true);
  expect([await t.effects(), await t.left("breath")]).toEqual([[], 4]);

  const stun = t.use("stun", { rows: [t.row(CAPTAIN, "landed"), t.row(ORIN, "resisted")], effect: { kind: "own" } }, { saveDc: 11 });
  expect((await t.apply({ ...stun, intent: { ...stun.intent, payment: { kind: "none" } } }, t.table)).error).toBe("Choose Breath to pay for this.");
  const stunned = await t.accept({ ...stun, intent: { ...stun.intent, rows: [t.row(CAPTAIN, "landed")] } }, t.table);
  expect([await t.effects(), await t.left("breath")]).toEqual([[{ name: "Stunning Blow: Stunned", on: [CAPTAIN] }], 2]);
  const slowed = await t.accept(t.use("stun", { rows: [t.row(CAPTAIN, "resisted")], effect: { kind: "own" } }, { saveDc: 11 }), t.table);
  expect([(await t.effects()).at(-1), await t.left("breath")]).toEqual([{ name: "Stunning Blow: Slowed", on: [CAPTAIN] }, 0]);
  expect((await t.apply(t.use("inspire", { rows: [t.row(ORIN)], effect: { kind: "own" } }))).error).toBe("Lin has no use of Breath left.");
  expect([await t.undo(slowed, true), await t.undo(stunned, true)]).toEqual([true, true]);
  expect([await t.effects(), await t.left("breath")]).toEqual([[], 4]);
});

test("an amount by class level is saved in the Compendium, heals by the sheet's level, and stays as it was in the effect's later step", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  const { featureCatalog, build } = await t.sheet(), stored = Object.values(featureCatalog ?? {}).flatMap(entry => entry?.uses ?? []).find(({ key }) => key === "vigor");
  expect(stored?.steps[0].results[0]).toMatchObject({ amount: { plus: [{ of: "classLevel", times: 2 }] } });
  const { level } = build.classes[0];
  const vigor = await t.accept(t.use("vigor", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 2 * level }], effect: { kind: "own" } }));
  expect([level, (await t.member(LIN)).currentHp, await t.left("breath")]).toEqual([5, 15, 3]);
  const [{ id: applicationId, active }] = (await t.stored()).effects!.applications;
  expect(active!.rules.steps.map(({ results: [result] }) => "amount" in result && result.amount)).toEqual([{ flat: { base: 10 } }, { flat: { base: 3 } }]);
  await rebuild(t.lin, ({ classes }) => { classes[0].level = 4; });
  await t.accept(t.request({ source: { kind: "laterStep", applicationId, moment: "casterTurnStart" }, payment: { kind: "none" }, rows: [t.row(LIN, undefined, { step: 1 })], totals: [{ step: 1, result: 0, amount: 3 }] }));
  expect((await t.member(LIN)).tempHp).toBe(3);
  expect(await t.undo(vigor)).toMatchObject({ ok: false });
});

test("a player's request with a feature waits for the GM and is paid once, and one from an older edition of it is refused", async () => {
  const t = await useTable();
  const stun = t.use("stun", { rows: [t.row(CAPTAIN)], effect: { kind: "own" } });
  const { useId, controllerRevision, intent } = stun;
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent }).expect(200);
  expect(await t.pending(t.gm)).toMatchObject([{ useId, status: "pending", name: "Stunning Blow", dc: 11 }]);
  await rebuild(t.lin, ({ classes }) => { classes[0].level = 4; });
  const reviewed = { ...stun, proposalRevision: 1, intent: { ...intent, rows: [t.row(CAPTAIN, "landed")] } };
  expect((await t.apply({ ...reviewed, saveDc: 11 }, t.table)).error).toMatch(/save DC is 10/);
  const operation = await t.accept({ ...reviewed, saveDc: 10 }, t.table);
  expect([await t.pending(t.gm), await t.effects(), await t.left("breath")]).toEqual([[], [{ name: "Stunning Blow: Stunned", on: [CAPTAIN] }], 2]);
  expect((await t.entry(operation, t.gm))!.summary).toMatch(/^Stunning Blow, Captain: Failed/);
  expect(await t.undo(operation, true)).toBe(true);
  expect([await t.effects(), await t.left("breath")]).toEqual([[], 4]);

  await t.editUses("stun");
  expect(await t.apply(t.use("mend", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 11 }] })))
    .toEqual({ success: false, error: "This feature changed in the Compendium. Open it again." });
});

test("a use without a price can end the concentration of its user, and its effect ends as a spell's does", async () => {
  const t = await useTable();
  await t.accept(t.cast("courage", { rows: [t.row(ORIN)], effect: { kind: "own" } }));
  const settle = t.use("settle", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 9 }], effect: { kind: "own" } });
  expect((await t.apply(settle)).error).toMatch(/^Concentration changed/);
  const operation = await t.accept({ ...settle, intent: { ...settle.intent, replaces: await t.held() } });
  expect([await t.effects(), (await t.held()).applications, (await t.member(LIN)).tempHp]).toEqual([[{ name: "Settle", on: [LIN] }], [], 9]);
  const [{ id: applicationId, revision }] = (await t.stored()).effects!.applications;
  await t.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  // The table is told what goes and what follows.
  expect((await t.stored()).effects!.followUps).toMatchObject([{ active: { rules: { effect: { losesTempHp: true } }, owner: { kind: "feature", key: "settle", name: "Settle" } }, instanceIds: [LIN] }]);
  expect(await t.undo(operation, true)).toMatchObject({ ok: false });
});

test("a creature's action goes the same way", async () => {
  const t = await useTable();
  const attack = t.request({ actor: t.copy(CAPTAIN), source: blade, payment: { kind: "none" },
    rows: [t.row(ORIN, "landed")], totals: [{ step: 0, result: 0, amount: 7 }] }, { defenses: t.plain([0, ORIN]) });
  expect(await t.apply(attack)).toMatchObject({ success: false });
  const operation = await t.accept(attack, t.table);
  expect((await t.member(ORIN)).currentHp).toBe(13);
  expect((await t.entry(operation, t.gm))!.summary).toBe("Blade, Orin: Hit, 7");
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
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent: { ...intent, rows: [t.row(CAPTAIN, "resisted")] } }).expect(400);
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent }).expect(200);
  // The same submission after a lost reply is no second one.
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent }).expect(200);
  expect(await t.pending(t.sam)).toEqual([]);
  expect(await t.pending(t.gm)).toMatchObject([{ useId, revision: 1, status: "pending", name: "burst", dc: 11, castLevel: 3 }]);

  const review = { rows: [t.row(CAPTAIN, "resisted"), t.row(ORIN, "landed")], totals: intent.totals, effect: null, added: [] };
  await t.propose({ kind: "return", useId, revision: 1, note: "Roll again.", review }, t.gm).expect(200);
  const [returned] = await t.pending();
  expect(returned).toMatchObject({ status: "returned", note: "Roll again." });
  expect(returned).not.toHaveProperty("review");
  const again = { ...intent, totals: [{ step: 0, result: 0, amount: 21 }] };
  // It comes back as the same spell, or as another request.
  if (intent.source.kind !== "spell" || !intent.source.spell) throw new Error("No spell");
  for (const spell of [null, { ...intent.source.spell, id: intent.source.spell.id + 1 }]) {
    const { body } = await t.propose({ kind: "send", useId, revision: 2, controllerRevision, turn: null, intent: { ...again, source: { ...intent.source, spell } } }).expect(409);
    expect(body.message).toMatch(/^This request changed/);
  }
  await t.propose({ kind: "send", useId, revision: 2, controllerRevision, turn: null, intent: again }).expect(200);
  const [waiting] = await t.pending(t.gm);
  expect(waiting).toMatchObject({ revision: 3, status: "pending", review: { ...review, totals: again.totals } });

  const approve = { useId, controllerRevision, proposalRevision: 3, saveDc: 11, intent: { ...again, rows: review.rows } };
  // The payment stays the player's own, and nobody else can use the ID.
  expect(await t.apply({ ...approve, defenses: t.plain([0, CAPTAIN], [0, ORIN]), intent: { ...approve.intent, payment: { kind: "none" } } }, t.table)).toMatchObject({ success: false });
  expect((await t.pending(t.gm))[0].status).toBe("pending");
  const operation = await t.accept({ ...approve, defenses: t.plain([0, CAPTAIN], [0, ORIN]) }, t.table);
  expect([(await t.member(CAPTAIN)).currentHp, (await t.member(ORIN)).currentHp, await t.left("slot:3")]).toEqual([20, 0, 1]);
  expect(await t.pending(t.gm)).toEqual([]);
  expect((await t.entry(operation, t.gm))!.summary).toMatch(/^burst · level 3, Captain: Saved, 10 · Orin: Failed, 21/);

  // The caster reads what they sent. The save, the extra target and the damage are not theirs to read, nor anybody else's.
  expect(await t.receipt(useId)).toMatchObject({ saved: true, operationId: operation });
  expect(await t.receipt(useId)).not.toHaveProperty("amountsChanged");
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
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent }).expect(200);
  // Orin takes nothing at all, and the heal is still what the GM judged the whole by.
  const operation = await t.accept({ ...burst, proposalRevision: 1, saveDc: 11, defenses: t.plain([0, CAPTAIN], [0, ORIN]),
    intent: { ...intent, totals: [{ step: 0, result: 0, amount: 6 }], rows: [t.row(CAPTAIN, "resisted"), t.row(ORIN, "resisted", { results: [{ result: 0, applies: false }] })] } }, t.table);
  expect(await t.receipt(useId)).toEqual({ saved: true, operationId: operation, version: expect.any(Number), isEffective: true, amountsChanged: true });
  expect((await t.entry(heal))!.correction).toEqual({ ok: false, reason: "unavailable" });
  expect((await t.entry(heal, t.gm))!.correction).toMatchObject({ ok: false, reason: "dependency", blockerId: operation });
});

test("a new concentration ends the earlier one though everybody resists, and the earlier one cannot be undone alone", async () => {
  const t = await useTable();
  const first = await t.accept(t.cast("courage", { rows: [t.row(ORIN), t.row(LIN)], effect: { kind: "own" } }));
  expect(await t.effects()).toEqual([{ name: "courage", on: [ORIN, LIN] }]);
  const grip = t.cast("grip", { rows: [t.row(CAPTAIN, "resisted")], effect: { kind: "own" } }, { saveDc: 11 });
  expect(await t.apply(grip, t.table)).toEqual({ success: false, error: "Concentration changed. Confirm what this ends." });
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
  expect((await t.entry(rays, t.gm))!).toMatchObject({ summary: "rays · level 1, Captain: Hit, 6 · Captain: Miss · Captain: Hit, 5", results: [{ event: { effectiveAmount: 6 } }, { event: { effectiveAmount: 5 } }] });

  // The first step fells the captain, so the second one has nobody left there. Orin still takes theirs.
  const shard = t.cast("shard", { totals: [{ step: 0, result: 0, amount: 19 }, { step: 1, result: 0, amount: 7 }],
    rows: [t.row(CAPTAIN, "landed"), t.row(CAPTAIN, "landed", { step: 1 }), t.row(ORIN, "landed", { step: 1, finalDamage: 3 })] },
  { saveDc: 11, defenses: t.plain([0, CAPTAIN], [1, CAPTAIN], [1, ORIN]) });
  const operation = await t.accept(shard, t.table);
  expect([await t.member(CAPTAIN), await t.member(ORIN)]).toMatchObject([{ currentHp: 0 }, { currentHp: 17 }]);
  expect(await t.undo(operation, true)).toBe(true);
  expect([await t.member(CAPTAIN), await t.member(ORIN)]).toMatchObject([{ currentHp: 19, inGrave: false }, { currentHp: 20 }]);
});

test("the GM reads the Armor Class that an attack was sent against, and the player who sent it does not", async () => {
  const t = await useTable();
  await t.send({ type: "setArmorClass", values: { targetId: CAPTAIN, ac: 17 } });
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: ORIN }], preset: { name: "Shield of Faith", changes: [{ kind: "add", to: "ac", amount: 2 }] } } });
  const { useId, controllerRevision, intent } = t.cast("rays", { rows: [t.row(CAPTAIN), t.row(CAPTAIN), t.row(ORIN)] });
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent }).expect(200);
  const [waiting] = await t.pending(t.gm), [own] = await t.pending();
  // Typed on the captain, and 12 with the spell on Orin.
  expect(waiting.seenAc).toEqual({ [CAPTAIN]: 17, [ORIN]: 14 });
  expect(own).not.toHaveProperty("seenAc");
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

test("a spell that leaves one thing on its caster and another on its targets ends the earlier concentration", async () => {
  const t = await useTable();
  await t.accept(t.cast("courage", { rows: [t.row(ORIN)], effect: { kind: "own" } }));
  const snare = t.cast("snare", { rows: [t.row(LIN), t.row(CAPTAIN, "landed", { step: 1 }), t.row(ORIN, "resisted", { step: 1 })],
    effect: { kind: "own" }, replaces: await t.held() }, { saveDc: 11 });
  const operation = await t.accept(snare, t.table);
  expect(await t.effects()).toEqual([{ name: "snare", on: [LIN] }, { name: "snare: Caught", on: [CAPTAIN] }]);
  // Both rest on the new one.
  expect((await t.held()).applications).toHaveLength(2);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await t.effects()).toEqual([{ name: "courage", on: [ORIN] }]);
});

/** The level 2 spell cast with the level 3 slot, and its later step on the captain. */
async function guarding(t: Awaited<ReturnType<typeof useTable>>) {
  const first = await t.accept(t.cast("guard", { payment: { kind: "cast", casting: { kind: "slot", poolId: "slot:3" as never } }, rows: [t.row(LIN)], effect: { kind: "own" } }));
  const [{ id: applicationId }] = (await t.stored()).effects!.applications;
  const step = (patch: Partial<UseActionRequest["intent"]> = {}) => t.request({ source: { kind: "laterStep", applicationId, moment: "enters" }, payment: { kind: "none" },
    rows: [t.row(CAPTAIN, "landed", { step: 1 })], totals: [{ step: 1, result: 0, amount: 12 }], ...patch }, { saveDc: 11, defenses: t.plain([1, CAPTAIN]) });
  return { first, applicationId, step };
}

test("a later step keeps the level, the DC and the steps of its cast after the spell and the sheet changed", async () => {
  const t = await useTable();
  const { step } = await guarding(t);
  await t.editSpell("guard", { level: 4, cast: { steps: [] } });
  await rebuild(t.lin, build => { build.spellSources = []; });
  const before = await t.held();
  const later = await t.accept(step(), t.table);
  expect((await t.entry(later, t.gm))!.summary).toMatch(/^guard · level 3 · On entering the area, Captain: Failed, 12/);
  // It pays nothing and leaves the concentration as it is.
  expect([(await t.member(CAPTAIN)).currentHp, await t.held()]).toEqual([18, before]);
  // The steps of the cast itself, and another DC, are not what was frozen.
  expect(await t.apply(step({ rows: [t.row(LIN)], totals: [], effect: { kind: "own" } }), t.table)).toMatchObject({ success: false });
  expect(await t.apply({ ...step(), saveDc: 12 }, t.table)).toMatchObject({ success: false });
});

test("a player's harmful later step goes to the GM, and is void once the spell has ended", async () => {
  const t = await useTable();
  const { applicationId, step } = await guarding(t);
  const { useId, controllerRevision, intent } = step({ rows: [t.row(CAPTAIN, undefined, { step: 1 })] });
  expect(await t.apply(step())).toEqual({ success: false, error: "The GM resolves this action." });
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent }).expect(200);
  expect(await t.pending(t.gm)).toMatchObject([{ useId, name: "guard", dc: 11, castLevel: 3, intent: { source: { applicationId } } }]);
  const decision = { ...step(), useId, proposalRevision: 1 };
  const { version } = await t.stored();
  const [{ revision }] = (await t.stored()).effects!.applications;
  await t.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  expect(await t.apply(decision, t.table)).toEqual({ success: false, error: "This is no longer active." });
  expect((await t.stored()).version).toBe(version + 1);
  expect(await t.pending(t.gm)).toHaveLength(1);
});

test("a later step stands or falls with the cast it belongs to", async () => {
  const t = await useTable();
  const { first, step } = await guarding(t);
  const later = await t.accept(step(), t.table);
  const stand = async () => [(await t.member(CAPTAIN)).currentHp, (await t.effects()).length, await t.left("slot:3")];
  expect(await stand()).toEqual([18, 1, 1]);
  expect(await t.undo(first, true)).toMatchObject({ ok: false, reason: "dependency", blockerId: later });
  expect(await t.undo(later, true)).toBe(true);
  expect(await t.undo(first, true)).toBe(true);
  expect(await stand()).toEqual([30, 0, 2]);
  expect(await t.undo(later, true)).toMatchObject({ ok: false, reason: "dependency", blockerId: first });
  expect(await t.undo(first, true)).toBe(true);
  expect(await t.undo(later, true)).toBe(true);
  expect(await stand()).toEqual([18, 1, 1]);

  // Together they go in one step.
  const { body } = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${first}/rewind-preview`), t.gm.token).query({ kind: "rewind" }).expect(200);
  const review = body as RewindPreview;
  if (!review.ok) throw new Error(JSON.stringify(body));
  expect(await t.correct(t.table, review.preview)).toEqual({ success: true });
  expect(await stand()).toEqual([30, 0, 2]);
});

test("two casts from one kind of slot are taken back newest first, and one that was corrected on the sheet since is refused for that", async () => {
  const t = await useTable();
  const stride = () => t.accept(t.cast("stride"));
  const first = await stride(), second = await stride();
  const full = await t.left("slot:2") + 2;
  for (const gm of [true, false]) expect(await t.undo(first, gm)).toMatchObject({ ok: false, reason: "dependency", blockerId: second });
  // One from another counter is in nobody's way.
  const other = await t.accept(t.cast("shell", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 8 }] }));
  expect(await t.undo(second)).toBe(true);
  expect(await t.undo(first)).toBe(true);
  expect(await t.left("slot:2")).toBe(full);
  expect(await t.undo(second)).toMatchObject({ ok: false, reason: "dependency", blockerId: first });
  expect([await t.undo(first), await t.undo(second), await t.undo(other)]).toEqual([true, true, true]);

  await t.command({ kind: "restorePool", poolId: "slot:2", amount: 1 } as never);
  const third = await stride();
  expect(await t.undo(second, true)).toMatchObject({ ok: false, reason: "resource" });
  expect(await t.undo(third, true)).toBe(true);
  expect(await t.undo(second, true)).toMatchObject({ ok: false, reason: "resource" });
});

test("what brought a target back from the edge cannot be undone under the heal that followed", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 0 } });
  await t.send({ type: "effect", values: { type: "exhaustion", instanceId: ORIN, level: 6, confirmed: true } });
  await t.send({ type: "effect", values: { type: "exhaustion", instanceId: ORIN, level: 5 } });
  const [{ operationId: lowered }] = await t.entries(t.gm);
  const heal = await t.accept(t.cast("mend", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 9 }] }), t.table);
  expect(await t.undo(lowered, true)).toMatchObject({ ok: false, reason: "dependency", blockerId: heal });
  expect(await t.undo(heal, true)).toBe(true);
  expect(await t.undo(lowered, true)).toBe(true);
  expect(await t.undo(heal, true)).toMatchObject({ ok: false, reason: "dependency", blockerId: lowered });
});

test("a player reads the form they asked for, and never the one the GM made of it", async () => {
  const t = await useTable();
  const bane = t.cast("bane", { rows: [t.row(CAPTAIN)], effect: { kind: "own", variant: "slow" } });
  const { useId, controllerRevision, intent } = bane;
  await t.propose({ kind: "send", useId, revision: 0, controllerRevision, turn: null, intent }).expect(200);
  const operation = await t.accept({ ...bane, proposalRevision: 1, saveDc: 11,
    intent: { ...intent, rows: [t.row(CAPTAIN, "resisted")], effect: { kind: "own", variant: "weak" } } }, t.table);
  expect(await t.entry(operation, t.gm)).toMatchObject({ summary: "bane · Weak · level 1, Captain: Saved", actionLabel: "bane · Weak · level 1" });
  expect(await t.entry(operation)).toMatchObject({ summary: "bane · Slow · level 1", actionLabel: "bane · Slow · level 1" });
  for (const who of [t.mira, t.sam]) expect(await t.historyText(who, { mine: 0 })).not.toMatch(/Weak|Saved/);
});

test("nothing reaches whom the same use killed, and nothing rests on a concentration it cost", async () => {
  const t = await useTable();
  const effect = (id: number): AddedResult => ({ kind: "effect", target: t.copy(id), effect: { kind: "conditions", conditions: ["prone"] } });
  await t.accept(t.cast("word", { rows: [t.row(ORIN, "landed")], added: [effect(ORIN), effect(CAPTAIN)] }), t.table);
  expect(await t.effects()).toEqual([{ name: "word", on: [CAPTAIN] }]);
  await t.accept(t.cast("courage", { rows: [t.row(CAPTAIN)], effect: { kind: "own" }, added: [
    { kind: "damage", target: t.copy(LIN), damageType: null, amount: 20 }, { kind: "effect", target: t.copy(CAPTAIN), effect: { kind: "own" } },
  ] }, { defenses: t.plain([1, LIN]) }), t.table);
  expect((await t.member(LIN)).currentHp).toBe(0);
  expect(await t.effects()).toEqual([{ name: "word", on: [CAPTAIN] }]);
});

test("a spell that ended leaves a notice until its last step is done, and Undo takes each of them back", async () => {
  const t = await useTable();
  await t.accept(t.cast("rush", { rows: [t.row(ORIN)], effect: { kind: "own" } }));
  const [{ id: applicationId, revision }] = (await t.stored()).effects!.applications;
  const notices = async () => ((await t.stored()).effects?.followUps ?? []).map(row => ({ spell: row.active.owner.name, on: row.instanceIds }));
  await t.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  const [{ operationId: ended }] = await t.entries(t.gm);
  expect([await t.effects(), await notices()]).toEqual([[], [{ spell: "rush", on: [ORIN] }]]);
  expect(await t.undo(ended, true)).toBe(true);
  expect([await t.effects(), await notices()]).toEqual([[{ name: "rush", on: [ORIN] }], []]);
  expect(await t.undo(ended, true)).toBe(true);

  const [{ id }] = (await t.stored()).effects!.followUps!;
  const tired = await t.accept(t.request({ source: { kind: "laterStep", applicationId: id, moment: "ends" }, payment: { kind: "none" },
    rows: [t.row(ORIN, undefined, { step: 1 })], effect: { kind: "own" } }), t.table);
  expect([await t.effects(), await notices()]).toEqual([[{ name: "rush: Tired", on: [ORIN] }], []]);
  // The end of the spell is what the step answers, so it cannot be taken back under it.
  expect(await t.undo(ended, true)).toMatchObject({ ok: false, reason: "dependency", blockerId: tired });
  expect(await t.undo(tired, true)).toBe(true);
  expect([await t.effects(), await notices()]).toEqual([[], [{ spell: "rush", on: [ORIN] }]]);
  await t.send({ type: "effect", values: { type: "followed", followUpId: id } });
  expect(await notices()).toEqual([]);
});

test("the last step of a spell reaches each creature on its notice once, and nobody else", async () => {
  const t = await useTable();
  await t.accept(t.cast("rush", { rows: [t.row(ORIN), t.row(LIN)], effect: { kind: "own" } }));
  const [{ id: applicationId, revision }] = (await t.stored()).effects!.applications;
  await t.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  const [{ id }] = (await t.stored()).effects!.followUps!;
  const tire = (...targets: number[]) => t.request({ source: { kind: "laterStep", applicationId: id, moment: "ends" }, payment: { kind: "none" },
    rows: targets.map(target => t.row(target, undefined, { step: 1 })), effect: { kind: "own" } });
  const waiting = async () => (await t.stored()).effects?.followUps?.map(row => row.instanceIds);
  await t.accept(tire(ORIN));
  expect([await t.effects(), await waiting()]).toEqual([[{ name: "rush: Tired", on: [ORIN] }], [[LIN]]]);
  for (const targets of [[ORIN], [LIN, ORIN]]) expect((await t.apply(tire(...targets))).error).toMatch(/Not every target is on this notice/);
  expect([await t.effects(), await waiting()]).toEqual([[{ name: "rush: Tired", on: [ORIN] }], [[LIN]]]);
});

test("a hit whose damage was ruled out leaves the next attack its own number", async () => {
  const t = await useTable();
  const rays = await t.accept(t.cast("rays", { rows: [t.row(CAPTAIN, "landed", { results: [{ result: 0, applies: false }] }),
    t.row(CAPTAIN, "landed", { results: [{ result: 0, amount: 7 }] })] }, { defenses: t.plain([0, CAPTAIN]) }), t.table);
  expect((await t.entry(rays, t.gm))!.summary).toBe("rays · level 1, Captain: Hit · Captain: Hit, 7");
});

test("a spell that ends with its caster's concentration leaves the same notice", async () => {
  const t = await useTable();
  await t.accept(t.cast("rush", { rows: [t.row(ORIN)], effect: { kind: "own" } }));
  await t.accept(t.cast("courage", { rows: [t.row(LIN)], effect: { kind: "own" }, replaces: await t.held() }));
  expect((await t.stored()).effects!.followUps).toMatchObject([{ active: { owner: { name: "rush" } }, instanceIds: [ORIN] }]);
});

test("an Incapacitated caster reads why a spell with concentration is not applied, and keeps the slot", async () => {
  const t = await useTable();
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: LIN }], preset: { name: "Dazed", conditions: [{ name: "incapacitated" }] } } });
  expect((await t.apply(t.cast("courage", { rows: [t.row(LIN)], effect: { kind: "own" } }))).error).toMatch(/Incapacitated caster cannot concentrate/);
  expect(await t.left("slot:1")).toBe(4);
});

type Table = Awaited<ReturnType<typeof useTable>>;
/** What a form open now would send for this kind. */
const taking = async (t: Table, kind: TurnKind, who = LIN) => spendChoice(await t.stored(), await t.member(who), kind);
const marks = async (t: Table) => Object.entries((await t.stored()).spends ?? {}).map(([key, { on }]) => [key.split(":")[2], on]);
const atWill = { kind: "cast", casting: { kind: "atWill" } } as const;

test("a bonus action spell and an action cantrip each mark their own in one turn, and one Undo takes HP, slot and mark back", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const heal = await t.accept(t.cast("swift", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 4 }], spends: await taking(t, "bonus") }));
  await t.accept(t.cast("spark", { payment: atWill, spends: await taking(t, "action") }));
  expect(await marks(t)).toEqual([["bonus", "swift"], ["action", "spark"]]);
  // Nothing in the row of the use, nor for another player.
  expect((await t.entry(heal))!.summary).not.toMatch(/bonus/i);
  expect(await t.undo(heal)).toBe(true);
  expect([await marks(t), (await t.member(ORIN)).currentHp, await t.left("slot:1")]).toEqual([[["action", "spark"]], 5, 4]);
  expect(await t.undo(heal)).toBe(true);
  expect([await marks(t), (await t.member(ORIN)).currentHp, await t.left("slot:1")]).toEqual([expect.arrayContaining([["bonus", "swift"], ["action", "spark"]]), 9, 3]);

  // Redo would take what something else has taken since.
  expect(await t.undo(heal)).toBe(true);
  await t.accept(t.cast("stride", { spends: await taking(t, "bonus") }));
  expect(await t.undo(heal)).toMatchObject({ ok: false });
});

test("a second spend is a warning and is recorded, and only one that did not know of the first is refused", async () => {
  const t = await useTable();
  const before = await taking(t, "bonus");
  await t.accept(t.use("mend", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 1 }], spends: before }));
  const swift = t.cast("swift", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 1 }], spends: before });
  expect(await t.apply(swift)).toEqual({ success: false, error: expect.stringMatching(/^Something else took the bonus action meanwhile/) });
  expect(await t.left("slot:1")).toBe(4);
  await t.accept({ ...swift, intent: { ...swift.intent, spends: await taking(t, "bonus") } });
  // The sender may say that it took something else, or nothing.
  await t.accept(t.cast("stride", { spends: await taking(t, "reaction") }));
  await t.accept(t.cast("stride"));
  expect(await marks(t)).toEqual([["bonus", "Second Wind"], ["bonus", "swift"], ["reaction", "stride"], ["met", undefined]]);
});

test("a feature's use marks its bonus action with its name, a second one is warned of and recorded, and Undo returns counter, effect and mark together", async () => {
  const t = await useTable();
  const inspire = async () => t.use("inspire", { rows: [t.row(ORIN)], effect: { kind: "own" }, spends: await taking(t, "bonus") });
  const told = async () => spentText(await t.stored(), await t.member(LIN), "bonus");
  expect(await told()).toBeUndefined();
  const blind = await inspire();
  const first = await t.accept(await inspire());
  expect([await marks(t), await t.left("breath"), (await t.effects()).length]).toEqual([[["bonus", "Inspiration"]], 3, 1]);
  expect(await told()).toBe("Bonus action already used: Inspiration");

  // Only the one that was opened before the first is refused, and it takes nothing.
  expect(await t.apply(blind)).toEqual({ success: false, error: expect.stringMatching(/^Something else took the bonus action meanwhile/) });
  expect(await t.left("breath")).toBe(3);
  const second = await t.accept(await inspire());
  expect([await marks(t), await t.left("breath")]).toEqual([[["bonus", "Inspiration"], ["bonus", "Inspiration"]], 2]);

  expect(await t.undo(second)).toBe(true);
  expect([await marks(t), await t.left("breath"), (await t.effects()).length]).toEqual([[["bonus", "Inspiration"]], 3, 1]);
  expect(await t.undo(first)).toBe(true);
  expect([await marks(t), await t.left("breath"), await t.effects(), await told()]).toEqual([[], 4, [], undefined]);
});

test("whoever cannot take Reactions casts none, whatever it is said to take", async () => {
  const t = await useTable();
  const state = withRider(await t.stored(), "armsOfHadar", CAPTAIN, LIN);
  await snapshots.saveSnapshot(t.encounterId, state);
  encounterEngineManager.discardEngine(t.encounterId);
  for (const spends of [await taking(t, "reaction"), await taking(t, "action"), undefined]) {
    expect(await t.apply(t.cast("ward", { spends }))).toEqual({ success: false, error: "This combatant cannot take Reactions right now." });
  }
  expect(await t.apply(t.cast("stride", { spends: await taking(t, "reaction") }))).toMatchObject({ success: false });
  expect([await t.left("slot:1"), await t.left("slot:2")]).toEqual([4, 3]);
});

test("a request names the turn it was sent in, comes back unspent, and is filed under the turn in which the GM applies it", async () => {
  const t = await useTable();
  const burst = t.cast("burst", { rows: [t.row(CAPTAIN)], totals: [{ step: 0, result: 0, amount: 4 }], spends: await taking(t, "action") });
  const { useId, controllerRevision, intent } = burst;
  const id = turnOccurrence(rosterState(await t.stored()))!.id!;
  const start = (await t.member(LIN)).lastStart;
  const send = (revision: number, turn = { id, start }) => t.propose({ kind: "send", useId, revision, controllerRevision, turn, intent }).expect(200);
  await send(0);
  await t.advance();
  await t.advance();
  const [{ turn }] = await t.pending(t.gm);
  expect(turn).toEqual({ id, start, memberIds: [CAPTAIN] });
  expect(await marks(t)).toEqual([]);
  const answers = { rows: [t.row(CAPTAIN, "resisted")], totals: intent.totals, effect: null, added: [] };
  await t.propose({ kind: "return", useId, revision: 1, note: "Too late.", review: answers }, t.gm).expect(200);
  expect(await marks(t)).toEqual([]);
  await send(2);
  // Lin's own turn began since: what the player saw is of the last one, what the GM sees is of this.
  const approve = { useId, controllerRevision, proposalRevision: 3, saveDc: 11, defenses: t.plain([0, CAPTAIN]), intent: { ...intent, rows: answers.rows } };
  expect(await t.apply(approve, t.table)).toMatchObject({ success: false });
  await t.accept({ ...approve, intent: { ...approve.intent, spends: await taking(t, "action") } }, t.table);
  expect(Object.keys((await t.stored()).spends!)).toEqual([`${LIN}:${(await t.member(LIN)).lastStart}:action:1`]);
  expect((await t.member(LIN)).lastStart).not.toBe(start);
});

test("a creature's action that misses still marks it, and the players read nothing of it", async () => {
  const t = await useTable();
  const operation = await t.accept(t.request({ actor: t.copy(CAPTAIN), source: blade, payment: { kind: "none" },
    rows: [t.row(ORIN, "resisted")], totals: [], spends: await taking(t, "action", CAPTAIN) }), t.table);
  expect(await marks(t)).toEqual([["action", "Blade"]]);
  expect((await t.entry(operation, t.gm))!.summary).toMatch(/^Blade/);
  expect((await t.entry(operation, t.sam))?.summary ?? "").not.toMatch(/Blade|Action used/);
  expect((await t.entry(operation, t.sam))?.affected ?? []).toEqual([]);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await marks(t)).toEqual([]);
});

test("a creature's hit names whom it reached to the players, and not whoever's action it took", async () => {
  const t = await useTable();
  const operation = await t.accept(t.request({ actor: t.copy(CAPTAIN), source: blade, payment: { kind: "none" },
    rows: [t.row(ORIN, "landed")], totals: [{ step: 0, result: 0, amount: 7 }], spends: await taking(t, "action", CAPTAIN) }, { defenses: t.plain([0, ORIN]) }), t.table);
  expect((await t.entry(operation, t.sam))!.affected.map(row => row.instanceId)).toEqual([ORIN]);
});

test("Hit Points and a condition are one price, one use and one Undo, and what else the effect does stays without that condition", async () => {
  const t = await useTable();
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  await t.accept(t.cast("venom", { rows: [t.row(ORIN, "landed")], effect: { kind: "own" } }, { saveDc: 11 }), t.table);
  const venom = async () => (await t.stored()).effects!.applications.find(app => app.snapshot.name === "venom")!;
  const [app] = (await t.stored()).effects!.applications;
  const end = { applicationId: app.id, recipientId: app.recipients[0].id, revision: app.revision };
  const touch = (amount?: number, conditions?: ("poisoned" | "stunned")[]) => t.use("touch", { rows: [t.row(ORIN, undefined, conditions && { results: [{ result: 1, ends: [{ ...end, conditions }] }] })],
    totals: amount === undefined ? [] : [{ step: 0, result: 0, amount }] });
  const stand = async () => [(await t.member(ORIN)).currentHp, await t.left("breath"), projectEffects((await t.stored()).effects!, ORIN).conditions.map(({ name }) => name), (await t.effects()).length];
  // One above the counter, nothing at all, a condition it does not impose, and the effect as a whole.
  expect((await t.apply(touch(3, ["poisoned"]), t.table)).error).toBe("Touch takes 5 of Breath, and Lin has 4.");
  expect((await t.apply(touch(), t.table)).error).toBe("Enter the Hit Points or a condition to end.");
  expect(await t.apply(touch(1, ["stunned"]), t.table)).toMatchObject({ success: false });
  expect(await t.apply(t.use("touch", { rows: [t.row(ORIN, undefined, { results: [{ result: 1, ends: [end] }] })] }), t.table)).toMatchObject({ success: false });
  expect(await stand()).toEqual([5, 4, ["poisoned"], 1]);

  const operation = await t.accept(touch(2, ["poisoned"]), t.table);
  expect(await stand()).toEqual([7, 0, [], 1]);
  // Its damage is still due, by whoever cast it.
  expect(await venom()).toMatchObject({ source: LIN, active: { owner: { name: "venom" } } });
  expect(await t.undo(operation, true)).toBe(true);
  expect(await stand()).toEqual([5, 4, ["poisoned"], 1]);

  // Nothing is left of an effect that only stunned.
  await t.accept(t.use("stun", { rows: [t.row(ORIN, "landed")], effect: { kind: "own" } }, { saveDc: 11 }), t.table);
  const stun = (await t.stored()).effects!.applications.at(-1)!;
  await t.accept(t.use("touch", { rows: [t.row(ORIN, undefined, { results: [{ result: 1, ends: [{ applicationId: stun.id, recipientId: stun.recipients[0].id, revision: stun.revision, conditions: ["stunned"] }] }] })] }), t.table);
  expect([await t.left("breath"), await t.effects()]).toEqual([0, [{ name: "venom", on: [ORIN] }]]);
});

test("an extra goes to whom the use landed on, is not paid again, shares its Undo and ends with its effect", async () => {
  const t = await useTable();
  const turn = (reached: number, extras = true) => {
    const made = t.use("turn", { rows: [t.row(CAPTAIN, "landed"), t.row(ORIN, "resisted"), ...extras ? [{ step: 1, target: t.copy(reached) }] : []], effect: { kind: "own" },
      totals: extras ? [{ step: 1, result: 0, amount: 9 }] : [] }, { saveDc: 11, defenses: extras ? t.plain([1, CAPTAIN]) : undefined });
    const { source } = made.intent;
    if (source.kind !== "feature") throw new Error("Not a feature.");
    return extras ? { ...made, intent: { ...made.intent, source: { ...source, with: [{ featureId: source.featureId, use: "sear", option: source.option }] } } } : made;
  };
  const stand = async () => [(await t.member(CAPTAIN)).currentHp, (await t.member(ORIN)).conditions, await t.left("breath"), await t.effects()];
  const before = await stand();
  expect(await t.apply(turn(ORIN), t.table)).toMatchObject({ success: false });
  const operation = await t.accept(turn(CAPTAIN), t.table);
  expect(await stand()).toEqual([21, [], 3, [{ name: "Turn", on: [CAPTAIN] }, { name: "Sear", on: [CAPTAIN] }]]);
  expect((await t.entry(operation, t.gm))!.summary).toMatch(/^Turn · Sear/);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await stand()).toEqual(before);

  await t.accept(turn(CAPTAIN), t.table);
  const [{ id: applicationId, revision }] = (await t.stored()).effects!.applications;
  await t.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  expect(await t.effects()).toEqual([]);
  await t.accept(turn(CAPTAIN, false), t.table);
  expect(await t.effects()).toEqual([{ name: "Turn", on: [CAPTAIN] }]);
  // By itself it is nothing.
  expect((await t.apply(t.use("sear", { rows: [], payment: { kind: "none" } }), t.table)).error).toBe("Sear goes with another use. Choose it there.");
});

test("what a turn allows once is free again on the next member's turn, and spent again once that turn is undone", async () => {
  const t = await useTable();
  const seen = async () => { const board = await t.stored(); return spendSeen(board, inThisTurn(rosterState(board), await t.member(LIN)), "Quick Strike"); };
  const strike = (limit?: Awaited<ReturnType<typeof seen>>) => t.use("strike", { rows: [t.row(LIN)], totals: [{ step: 0, result: 0, amount: 3 }], ...(limit && { limit }) });
  const first = await seen();
  expect(first.count).toBe(0);
  expect(await t.apply(strike())).toMatchObject({ success: false });
  await t.accept(strike(first));
  expect(await t.apply(strike(first))).toEqual({ success: false, error: expect.stringMatching(/^Quick Strike was used meanwhile/) });
  // The warning is known, so it goes through.
  const second = await t.accept(strike(await seen()));
  expect((await seen()).count).toBe(2);
  expect(await t.undo(second)).toBe(true);
  expect((await seen()).count).toBe(1);

  await t.advance();
  const [{ operationId: turn }] = await t.entries(t.gm);
  expect((await seen()).count).toBe(0);
  expect(await t.apply(strike({ ...first, count: 1 }))).toMatchObject({ success: false });
  expect(await t.undo(turn, true)).toBe(true);
  expect((await seen()).count).toBe(1);
});

test("a later step remembers whom it met this turn, and is never refused for it", async () => {
  const t = await useTable();
  const { applicationId, step } = await guarding(t);
  const met = async (step = 1) => { const board = await t.stored(); return isSpent(board, inThisTurn(rosterState(board), await t.member(LIN)), metKind(applicationId, step, CAPTAIN)); };
  expect(await met()).toBe(false);
  const later = await t.accept(step(), t.table);
  expect([await met(), await met(0)]).toEqual([true, false]);
  expect(await t.undo(later, true)).toBe(true);
  expect(await met()).toBe(false);
  await t.accept(step(), t.table);
  await t.accept(step(), t.table);
  await t.advance();
  expect(await met()).toBe(false);
});

test("an extra on two creatures hangs on the effect each of them has, and is not left where that one did not take hold", async () => {
  const t = await useTable();
  const lash = (held: boolean) => {
    const made = t.use("lash", { effect: { kind: "own" }, rows: [t.row(CAPTAIN), { ...t.row(ORIN, undefined, held ? {} : { results: [{ result: 1, applies: false }] }), step: 1 }, ...[CAPTAIN, ORIN].map(id => ({ ...t.row(id), step: 2 }))],
      totals: [{ step: 0, result: 0, amount: 1 }, { step: 1, result: 0, amount: 1 }] }, { defenses: t.plain([0, CAPTAIN], [1, ORIN]) });
    const { source } = made.intent;
    if (source.kind !== "feature") throw new Error("Not a feature.");
    return { ...made, intent: { ...made.intent, source: { ...source, with: [{ featureId: source.featureId, use: "brand", option: source.option }] } } };
  };
  const end = async (index: number) => {
    const { id: applicationId, revision } = (await t.stored()).effects!.applications[index];
    await t.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  };
  await t.accept(lash(true), t.table);
  expect(await t.effects()).toEqual([{ name: "Lash", on: [CAPTAIN] }, { name: "Lash", on: [ORIN] }, { name: "Brand", on: [CAPTAIN] }, { name: "Brand", on: [ORIN] }]);
  await end(1);
  expect(await t.effects()).toEqual([{ name: "Lash", on: [CAPTAIN] }, { name: "Brand", on: [CAPTAIN] }]);
  await end(0);
  await t.accept(lash(false), t.table);
  expect(await t.effects()).toEqual([{ name: "Lash", on: [CAPTAIN] }, { name: "Brand", on: [CAPTAIN] }]);
});

test("a condition kept on the sheet is cured for its price, comes back with Undo, and stays off the sheet after the fight", async () => {
  const t = await useTable();
  const poison = { id: "poison", name: "Poisoned" } as PcCondition;
  await t.send(await reviewed(t.encounterId, "resetEncounter"));
  await t.command({ kind: "setConditions", conditions: [poison] } as never);
  await t.send({ type: "startCombat", values: {} });
  const { runId } = JSON.parse(await t.historyText(t.gm)) as { runId: string };
  const [fact] = (await t.stored()).effects!.legacy, end = { applicationId: fact.id, recipientId: fact.id, revision: 1 };
  const touch = (conditions?: ("poisoned" | "stunned")[]) => t.use("touch", { runId, rows: [t.row(LIN, undefined, { results: [{ result: 1, ends: [{ ...end, ...(conditions && { conditions }) }] }] })] });
  const stand = async () => [(await t.member(LIN)).conditions?.map(({ name }) => name), (await t.sheet()).vitals.conditions, await t.left("breath")];
  const before = await stand();
  expect(before).toEqual([["Poisoned"], [poison], 4]);
  expect(await t.apply(touch(["stunned"]), t.table)).toMatchObject({ success: false });
  const operation = await t.accept(touch(["poisoned"]), t.table);
  expect(await stand()).toEqual([[], [], 2]);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await stand()).toEqual(before);
  await t.accept(touch(["poisoned"]), t.table);
  await t.send(await reviewed(t.encounterId, "endCombat"));
  expect((await t.sheet()).vitals.conditions).toEqual([]);
});

/** How many of the kind there are, and how many are gone. */
const has = async (t: Table, kind: string, who = LIN) => {
  const { count, allowance } = spendStatus(await t.stored(), await t.member(who), kind);
  return [count, allowance];
};

test("a use that gives one more action counts on its turn, only one of two devices takes it, and Undo leaves what it went on", async () => {
  const t = await useTable();
  await t.accept(t.cast("spark", { payment: atWill, spends: await taking(t, "action") }));
  const surge = await t.accept(t.use("surge", { rows: [t.row(LIN)] }));
  expect([await has(t, "action"), await t.left("breath")]).toEqual([[1, 2], 3]);
  expect((await t.entry(surge))!.summary).toBe("Surge");
  const seen = await taking(t, "action");
  await t.accept(t.cast("spark", { payment: atWill, spends: seen }));
  expect(await t.apply(t.cast("stride", { spends: seen }), t.table)).toEqual({ success: false, error: expect.stringMatching(/^Something else took the action meanwhile/) });
  expect(spentText(await t.stored(), await t.member(LIN), "action")).toBe("Action already used: spark");

  expect(await t.undo(surge)).toBe(true);
  expect([await has(t, "action"), await t.left("breath")]).toEqual([[2, 1], 4]);
  expect(await t.undo(surge)).toBe(true);
  expect(await has(t, "action")).toEqual([2, 2]);
  // Its next turn has one action, and nothing was cleared.
  const { spends } = await t.stored();
  for (let turn = 0; turn < 3; turn++) await t.advance();
  expect(await has(t, "action")).toEqual([0, 1]);
  expect((await t.stored()).spends).toEqual(spends);
});

test("a use gives its one more action once, whatever rows it is sent with", async () => {
  const t = await useTable();
  await t.accept(t.use("surge", { rows: [t.row(LIN), t.row(LIN)] }));
  expect([await has(t, "action"), await t.left("breath")]).toEqual([[0, 2], 3]);
});

/** Lin's class comes from this book, and with it the edition she plays by. */
const playsBy = (t: Table, book: string) => rebuild(t.lin, build => { build.classes[0].origin.book = book; });

test("a use that spends a slot marks the turn being played, a second one goes through, and a new turn or an Undo frees it", async () => {
  const t = await useTable();
  await playsBy(t, "XPHB");
  const slots = async () => { const board = await t.stored(); return spendStatus(board, inThisTurn(rosterState(board), await t.member(LIN)), TURN_SLOT).count; };
  await t.accept(t.cast("spark", { payment: atWill }));
  await t.accept(t.cast("stride", { payment: { kind: "cast", casting: { kind: "slot", poolId: "slot:2" as never }, marked: true } }));
  expect(await slots()).toBe(0);
  await t.accept(t.cast("stride"));
  expect([await slots(), await t.left("slot:2")]).toEqual([1, 2]);
  const second = await t.accept(t.cast("stride"));
  expect(await slots()).toBe(2);
  expect(await t.undo(second)).toBe(true);
  expect([await slots(), await t.left("slot:2")]).toEqual([1, 2]);
  await t.advance();
  expect(await slots()).toBe(0);
});

test("an effect gives one more action while it runs, not what follows it, and a spend past the rest stays", async () => {
  const t = await useTable();
  await t.accept(t.cast("rush", { rows: [t.row(LIN)], effect: { kind: "own" }, spends: await taking(t, "action") }));
  expect([await has(t, "action"), await has(t, "action", ORIN), await has(t, "bonus")]).toEqual([[1, 2], [0, 1], [0, 1]]);
  await t.accept(t.cast("spark", { payment: atWill, spends: await taking(t, "action") }));
  // A second one of the same name adds nothing.
  const [{ id: applicationId, revision, snapshot }] = (await t.stored()).effects!.applications;
  await t.send({ type: "effect", values: { type: "apply", source: ORIN, preset: { name: snapshot.name, extraAction: true }, targets: [{ instanceId: LIN }] } });
  expect(await has(t, "action")).toEqual([2, 2]);
  const twin = (await t.stored()).effects!.applications[1];
  await t.send({ type: "effect", values: { type: "remove", applicationId: twin.id, revision: twin.revision } });

  await t.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  expect(await has(t, "action")).toEqual([2, 1]);
  const [{ id }] = (await t.stored()).effects!.followUps!;
  await t.accept(t.request({ source: { kind: "laterStep", applicationId: id, moment: "ends" }, payment: { kind: "none" },
    rows: [t.row(LIN, undefined, { step: 1 })], effect: { kind: "own" } }), t.table);
  expect([(await t.effects()).map(row => row.name), await has(t, "action")]).toEqual([["rush: Tired"], [2, 1]]);
});

test("a creature with three reactions has them until its next turn, and its Undo says what is left", async () => {
  const t = await useTable();
  await asToken(t.http.patch(`/api/dnd5e/entities/${t.captain}/settings`), t.gm.token).send({ combat: { reactions: 10 } }).expect(400);
  await asToken(t.http.patch(`/api/dnd5e/entities/${t.captain}/settings`), t.gm.token).send({ combat: { reactions: 3 } }).expect(200);
  const { body } = await asToken(t.http.post("/api/dnd5e/entities/batch"), t.gm.token).send({ entityIds: [t.captain] }).expect(200);
  const [details] = (body as { entities: DnD5eEntityDetails[] }).entities;
  const status = async () => spendStatus(await t.stored(), { ...details, ...await t.member(CAPTAIN) }, "reaction");
  const react = async () => t.send({ type: "setSpend", values: { targetId: CAPTAIN, used: true, kind: "reaction", seen: spendSeen(await t.stored(), await t.member(CAPTAIN), "reaction") } });
  await react();
  await react();
  expect(await status()).toMatchObject({ count: 2, allowance: 3, spent: false });
  // One Undo of the second leaves a creature that still has some.
  const [{ correction }] = await t.entries(t.gm);
  expect(correction).toMatchObject({ ok: true, outcomes: [{ kind: "spend", before: false, after: false }] });
  await react();
  expect(await status()).toMatchObject({ count: 3, spent: true });
  for (let turn = 0; turn < 4; turn++) await t.advance();
  expect(await status()).toMatchObject({ count: 0, spent: false });
});

test("what a running effect defends against counts in a use, for the whole of that use, and keeps a condition off", async () => {
  const t = await useTable();
  const changes = [{ kind: "defense", mode: "resist", value: "fire" }, { kind: "defense", mode: "conditionImmune", value: "frightened" }] as const;
  await t.send({ type: "effect", values: { type: "apply", source: ORIN, targets: [{ instanceId: ORIN }], preset: { name: "Rage", changes: [...changes], endsWhen: ["sourceIncapacitated"] } } });
  const [{ operationId: rage }] = await t.entries(t.gm);
  const ray = (amount: number) => t.row(ORIN, "landed", { results: [{ result: 0, amount }] });
  // The first ray fells Orin and so ends the rage. The next one was still reviewed with it.
  const rays = t.cast("rays", { rows: [ray(40), ray(5)] });
  expect(await t.apply({ ...rays, defenses: t.plain([0, ORIN]) }, t.table)).toMatchObject({ success: false });
  const facts: RecipientDefenses = { targetId: ORIN, status: "known", defenses: [{ damageType: "fire", kind: "resistance", sources: ["Rage"] }] };
  const operation = await t.accept({ ...rays, defenses: [{ step: 0, facts }] }, t.table);
  expect([(await t.member(ORIN)).currentHp, await t.effects()]).toEqual([0, []]);
  expect(await t.undo(operation, true)).toBe(true);
  expect([(await t.member(ORIN)).currentHp, await t.effects()]).toEqual([20, [{ name: "Rage", on: [ORIN] }]]);

  await t.accept(t.use("turn", { rows: [t.row(ORIN, "landed"), t.row(CAPTAIN, "landed")], effect: { kind: "own" } }, { saveDc: 11 }), t.table);
  expect((await t.effects()).at(-1)).toEqual({ name: "Turn", on: [CAPTAIN] });
  // What it kept off rests on it as well.
  expect(await t.undo(rage, true)).toMatchObject({ ok: false, reason: "dependency" });
});

test("a feature that takes concentration ends what its user held, and is given up for the next one", async () => {
  const t = await useTable();
  await t.accept(t.cast("courage", { rows: [t.row(LIN)], effect: { kind: "own" } }));
  const mantle = t.use("mantle", { rows: [t.row(LIN)], effect: { kind: "own" } });
  expect((await t.apply(mantle)).error).toMatch(/^Concentration changed/);
  const names = async () => (await t.stored()).effects!.applications.map(({ snapshot }) => [snapshot.name, snapshot.concentration]);
  const mantled = await t.held();
  const operation = await t.accept({ ...mantle, intent: { ...mantle.intent, replaces: mantled } });
  expect(await names()).toEqual([["Mantle", true]]);
  expect(await t.undo(operation)).toBe(true);
  expect(await names()).toEqual([["courage", true]]);
  expect(await t.held()).toEqual(mantled);
  expect(await t.undo(operation)).toBe(true);
  expect(await names()).toEqual([["Mantle", true]]);
  await t.accept(t.cast("courage", { rows: [t.row(LIN)], effect: { kind: "own" }, replaces: await t.held() }));
  expect(await names()).toEqual([["courage", true]]);
});

function optionOn(t: Table, cast: UseActionRequest, use: "careful" | "heightened" | "subtle" | "sculpt" | "split") {
  const held = t.use(use).intent.source;
  if (held.kind !== "feature" || cast.intent.source.kind !== "spell") throw new Error("Expected a cast and a feature");
  cast.intent.source.with = [{ featureId: held.featureId, option: held.option, use }];
}

test("only a held, ticked target option can be sent, and only changed targets lose the GM's rulings", async () => {
  const t = await useTable();
  const cast = t.cast("burst", { rows: [t.row(CAPTAIN, undefined, { mark: "heightened" }), t.row(ORIN), t.row(LIN)] });
  const { useId, controllerRevision, intent } = cast;
  const send = (rows = intent.rows, revision = 0) => t.propose({ kind: "send", useId, controllerRevision, revision, turn: null, intent: { ...intent, rows } });
  await send().expect(409);
  optionOn(t, cast, "subtle");
  await send().expect(409);
  optionOn(t, cast, "heightened");
  const [chosen] = intent.rows;
  await send([{ ...chosen, outcome: "landed" }]).expect(400);
  await send([{ ...chosen, mode: "higher" }]).expect(400);
  await send([{ ...chosen, step: 1 }]).expect(409);
  await send([{ ...chosen, target: { ...chosen.target, instanceId: 99 } }]).expect(409);
  await send().expect(200);
  const kept = t.row(LIN, "landed", { mode: "higher", finalDamage: 5 });
  const review = { rows: [t.row(CAPTAIN, "landed", { mode: "higher" }), t.row(ORIN, "resisted"), kept], totals: [], effect: null, added: [] };
  await t.propose({ kind: "return", useId, revision: 1, note: "Check targets.", review }, t.gm).expect(200);
  const rows = [t.row(CAPTAIN), t.row(ORIN, undefined, { mark: "heightened" }), t.row(LIN)];
  await send(rows, 2).expect(200);
  expect((await t.pending(t.gm))[0].review?.rows).toEqual([rows[0], rows[1], kept]);
  expect((await t.pending())[0]).not.toHaveProperty("review");
  expect(await t.pending(t.sam)).toEqual([]);
  expect(await t.left("breath")).toBe(4);
});

test("a Heightened Hold Person keeps the choice for repeat saves, private through Undo and Redo", async () => {
  const t = await useTable();
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const other = await t.join(t.sam);
  const hold = t.cast("hold", { rows: [t.row(CAPTAIN, "landed", { mark: "heightened" }), t.row(ORIN, "landed")],
    effect: { kind: "own" }, spends: await taking(t, "action") }, { saveDc: 11 });
  optionOn(t, hold, "heightened");
  const operation = await t.accept(hold, t.table);
  const standing = async () => {
    const state = await t.stored(), due = pendingForTurn(rosterState(state));
    await other.waitForVersion(state.version);
    expect(JSON.stringify(other.state.effects)).not.toContain("heightened");
    return [await t.left("slot:2"), await t.left("breath"), (await marks(t)).length, due.map(row => row.instanceId),
      state.effects?.applications.flatMap(app => app.recipients.map(row => [row.instanceId, !!row.heightened]))];
  };
  const held = [2, 2, 1, [CAPTAIN], [[CAPTAIN, true], [ORIN, false]]];
  expect(await standing()).toEqual(held);
  expect(JSON.stringify(await t.entry(operation, t.sam)) ?? "").not.toMatch(/Captain|Heightened|hold/);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await standing()).toEqual([3, 4, 0, [], []]);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await standing()).toEqual(held);
  const first = await t.stored();
  for (let turn = 0; turn < first.initiativeOrder.length; turn++) {
    const due = pendingForTurn(rosterState(await t.stored()));
    await t.advance(due.map(({ id, revision }) => ({ pendingId: id, revision, outcome: "failure" })));
  }
  const again = await t.stored();
  const [second] = pendingForTurn(rosterState(again));
  expect(second.instanceId).toBe(CAPTAIN);
  expect(again.effects?.applications[0].recipients.find(row => row.id === second.recipientId)?.heightened).toBe(true);
});

test("Careful Fireball spares an ally while other saves take half or full, reversed with the price", async () => {
  const t = await useTable();
  const read = async () => [await t.left("slot:3"), await t.left("breath"), ...await Promise.all([ORIN, LIN, CAPTAIN].map(async id => (await t.member(id)).currentHp))];
  const before = await read();
  const burst = t.cast("burst", { rows: [t.row(ORIN, "resisted", { mark: "careful" }), t.row(LIN, "resisted"), t.row(CAPTAIN, "landed")],
    totals: [{ step: 0, result: 0, amount: 9 }] }, { saveDc: 11, defenses: t.plain([0, LIN], [0, CAPTAIN]) });
  optionOn(t, burst, "careful");
  const operation = await t.accept(burst, t.table);
  const after = [1, 3, before[2], before[3] - 4, before[4] - 9];
  expect(await read()).toEqual(after);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await read()).toEqual(before);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await read()).toEqual(after);
});

test("an area remembers the Heightened creature without applying the area to it or letting a later entrant claim the mark", async () => {
  const t = await useTable();
  const cast = t.cast("guard", { rows: [t.row(LIN), t.row(CAPTAIN, undefined, { step: 2, mark: "heightened" })], effect: { kind: "own" } });
  optionOn(t, cast, "heightened");
  await t.accept(cast, t.table);
  const [{ id: applicationId, recipients, active, snapshot }] = (await t.stored()).effects!.applications;
  expect(recipients.map(row => row.instanceId)).toEqual([LIN]);
  expect(active?.heightened).toEqual([CAPTAIN]);
  expect(snapshot.reminders?.some(row => row.text.includes("Heightened"))).toBe(true);
  const later = t.request({ source: { kind: "laterStep", applicationId, moment: "enters" }, payment: { kind: "none" },
    rows: [t.row(ORIN, undefined, { step: 1, mark: "heightened" })] });
  await t.propose({ kind: "send", revision: 0, turn: null, ...later }).expect(409);
  const player = await t.join(t.sam);
  expect(player.state.effects?.applications[0].active).not.toHaveProperty("heightened");
});

test("Sculpt Spells spares two allies on Fireball with no price, works on a save cantrip, and refuses another school", async () => {
  const t = await useTable();
  const read = async () => [await t.left("slot:3"), await t.left("breath"), ...await Promise.all([ORIN, LIN, CAPTAIN].map(async id => (await t.member(id)).currentHp))];
  const before = await read();
  const burst = t.cast("burst", { rows: [t.row(ORIN, "resisted", { mark: "careful" }), t.row(CAPTAIN, "resisted", { mark: "careful" }), t.row(LIN, "resisted")],
    totals: [{ step: 0, result: 0, amount: 9 }] }, { saveDc: 11, defenses: t.plain([0, LIN]) });
  optionOn(t, burst, "sculpt");
  const operation = await t.accept(burst, t.table);
  const after = [1, 4, before[2], before[3] - 4, before[4]];
  expect(await read()).toEqual(after);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await read()).toEqual(before);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await read()).toEqual(after);

  // Evocation cantrip with a save protects one target at no slot cost.
  const cantrip = t.cast("splash", { payment: { kind: "cast", casting: { kind: "atWill" } },
    rows: [t.row(ORIN, "resisted", { mark: "careful" }), t.row(CAPTAIN, "landed")], totals: [{ step: 0, result: 0, amount: 4 }] },
  { saveDc: 11, defenses: t.plain([0, CAPTAIN]) });
  optionOn(t, cantrip, "sculpt");
  const cantripOp = await t.accept(cantrip, t.table);
  expect([(await t.member(ORIN)).currentHp, (await t.member(CAPTAIN)).currentHp]).toEqual([after[2], after[4] - 4]);
  expect(await t.undo(cantripOp, true)).toBe(true);

  // Sculpt Spells is refused on an Enchantment spell.
  const wrongSchool = t.cast("charm", { rows: [t.row(ORIN, "resisted", { mark: "careful" })], effect: { kind: "own" } }, { saveDc: 11 });
  optionOn(t, wrongSchool, "sculpt");
  expect(await t.apply(wrongSchool, t.table)).toMatchObject({ success: false, error: /Sculpt Spells cannot be used/ });
});

test("Split Enchantment takes two targets on a level 2 slot, reverses slot, use and effects, and refuses at zero or wrong cast", async () => {
  const t = await useTable();
  const read = async () => [await t.left("slot:2"), await t.left("breath"),
    ((await t.stored()).effects?.applications ?? []).flatMap(app => app.recipients.map(row => row.instanceId))];
  const before = await read();
  const cast = t.cast("charm", { rows: [t.row(CAPTAIN, "landed"), t.row(ORIN, "landed")], effect: { kind: "own" }, spends: await taking(t, "action") }, { saveDc: 11 });
  optionOn(t, cast, "split");
  const operation = await t.accept(cast, t.table);
  const after = [2, 3, [CAPTAIN, ORIN]];
  expect(await read()).toEqual(after);
  expect((await t.entry(operation, t.gm))?.summary).toMatch(/Split Enchantment.*level 2/i);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await read()).toEqual(before);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await read()).toEqual(after);

  // Wrong school is refused with nothing paid.
  const wrongSchool = t.cast("burst", { rows: [t.row(CAPTAIN, "landed")], totals: [{ step: 0, result: 0, amount: 9 }] }, { saveDc: 11, defenses: t.plain([0, CAPTAIN]) });
  optionOn(t, wrongSchool, "split");
  expect(await t.apply(wrongSchool, t.table)).toMatchObject({ success: false, error: /Split Enchantment cannot be used/ });

  // Counter at 0 is refused with nothing paid (slot untouched).
  await t.command({ kind: "spendPool", poolId: "breath", amount: 3 } as never);
  const empty = t.cast("charm", { rows: [t.row(CAPTAIN, "landed")], effect: { kind: "own" } }, { saveDc: 11 });
  optionOn(t, empty, "split");
  expect(await t.apply(empty, t.table)).toMatchObject({ success: false, error: /Split Enchantment takes 1/ });
  expect([await t.left("slot:2"), await t.left("breath")]).toEqual([2, 0]);
});
