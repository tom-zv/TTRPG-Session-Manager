import { expect, test } from "vitest";
import type { ProposalCommand, ProposalList, ProposalReview } from "shared/DTO/actionProposals.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { sheetIntent, sheetSpell, spellRecord } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { dnd5ePool } from "src/db.js";
import proposals from "src/api/encounters/history/proposalModel.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { CAPTAIN, LIN, ORIN, reactionTable } from "../../fixtures/reactionTable.js";
import { encounterRequest } from "../../fixtures/encounters.js";
import { emitWithAck, waitForEvent } from "../../support/socket.js";
import { asToken } from "../../support/http.js";

async function battle(key: "fireball" | "scorchingRay" = "fireball") {
  const record = spellRecord(key);
  const imported = await import5eToolsSpells([{
    name: record.name, source: record.source, level: record.level, school: "V", time: [{ number: 1, unit: "action" }],
    range: { type: "point", distance: { type: "feet", amount: parseInt(record.range, 10) } }, components: { v: true, s: true }, duration: [{ type: "instant" }],
    entries: record.description.split("\n\n"), entriesHigherLevel: [{ type: "entries", name: "Using a Higher-Level Spell Slot", entries: [record.higherLevels!] }],
  }]);
  const spellId = imported.results[0].spellId;
  const { results } = await import5eToolsEntities([{ name: "Captain", source: "XMM", hp: { average: 30, formula: "4d8 + 12" } }]);
  const character = ({ build, revisions }: PcSheet) => ({ expectedRevision: revisions.build, build: { ...build,
    startingClassId: "wizard", levels: Array.from({ length: 7 }, (_, i) => ({ level: i + 1, classId: "wizard", spells: [] })),
    classes: [{ id: "wizard", origin: { name: "Wizard" }, level: 7, hitDie: 6, spellcasting: "full" }],
    spellSources: [{ id: "wizard", origin: { name: "Wizard" }, classId: "wizard", ability: "int",
      spells: [sheetSpell(key, "fire", { spellId, magic: undefined })] }],
  } });
  const t = await reactionTable({ character, captain: results[0].entityId! });
  await t.advance();
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const player = await t.join(t.mira);
  const { encounterId } = t;
  const { runId } = JSON.parse(await t.historyText(t.gm)) as EncounterHistory;
  const state = await t.stored();
  const sheet = await t.sheet();
  const spell = sheet.calculated.spells[0];
  const origin = sheetIntent(sheet, { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id },
    { kind: "slot", poolId: "slot:3", marked: false }, { kind: "save", damage: 13, marks: [] });
  const ally = { instanceId: ORIN, templateId: t.orin };
  const hidden = { instanceId: CAPTAIN, templateId: t.captain };
  const intent = { ...origin, turn: turnToken(rosterState(state), runId!)!, actor: { instanceId: LIN, templateId: t.lin }, targets: [ally] };
  const controllerRevision = (await getCombatProfiles([t.lin]))[0].controllerRevision;
  const useId = crypto.randomUUID();
  const send = { kind: "send", useId, revision: 0, controllerRevision, intent } satisfies ProposalCommand;
  const review = { targets: [ally, hidden], rolls: { kind: "save", damage: 13,
    marks: [{ instanceId: ORIN, mark: "pass" }, { instanceId: CAPTAIN, mark: "fail" }] } } satisfies ProposalReview;
  const approval: UseActionRequest = { useId, controllerRevision, proposalRevision: 1, saveDc: spell.dc,
    intent: { ...intent, ...review }, saveDefenses: review.targets.map(row => ({ status: "known", targetId: row.instanceId, defenses: [] })) };
  const base = `/api/dnd5e/encounters/${encounterId}/history/${runId}`;
  const list = async (who = t.mira) => ((await asToken(t.http.get(base + "/proposals"), who.token).expect(200)).body as ProposalList).proposals;
  const post = (body: object, who = t.mira) => asToken(t.http.post(base + "/proposals"), who.token).send(body);
  const receipt = async (who = t.mira) => (await asToken(t.http.get(base + "/uses/" + useId), who.token).expect(200)).body as unknown;
  const apply = async (values = approval, client = t.table) => await emitWithAck(client.socket, "encounter:request",
    encounterRequest([{ type: "useAction", values }], { encounterId, baseVersion: state.version })) as { success: boolean };
  const slots = async () => (await t.sheet()).calculated.pools.find(row => row.id === "slot:3")!.current;
  const hp = async (target: number) => (await t.stored()).entityStates.find(row => row.instanceId === target)!.currentHp;
  return { ...t, state, player, post, send, review, list, apply, approval, receipt, slots, hp, useId, hidden };
}

test("only the player and GM see a submission, and a changed slot retains private GM targets and saves", async () => {
  const t = await battle();
  const { send, post, review, useId, gm, sam, list } = t;
  const { intent } = send;
  await post(send, sam).expect(409);
  await post({ ...send, intent: { ...intent, targets: [t.hidden] } }).expect(409);
  await post({ ...send, intent: { ...intent, rolls: review.rolls } }).expect(400);
  await post(send).expect(200);
  await post(send).expect(200);
  expect(await list(sam)).toEqual([]);
  expect(await list(gm)).toMatchObject([{ status: "pending", revision: 1, castLevel: 3 }]);
  const back = { kind: "return", useId, revision: 1, note: "Please check the slot.", review };
  await post(back, sam).expect(409);
  await post(back, gm).expect(200);
  const [returned] = await list();
  expect(returned).toEqual({ useId, intent, controllerRevision: send.controllerRevision, status: "returned", revision: 2, note: back.note, castLevel: 3, dc: t.approval.saveDc });
  await post({ kind: "withdraw", useId, revision: 1 }).expect(409);
  await post({ ...send, revision: 2, intent: { ...intent, payment: { kind: "slot", poolId: "slot:4", marked: false },
    rolls: { kind: "save", damage: 20, marks: [] } } }).expect(200);
  expect(await list(gm)).toMatchObject([{ status: "pending", revision: 3, castLevel: 4,
    review: { ...review, rolls: { ...review.rolls, damage: 20 } } }]);
  expect((await list())[0]).not.toHaveProperty("review");
  expect(await t.apply()).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(t.state);
  expect(await t.slots()).toBe(3);
  await post({ kind: "withdraw", useId, revision: 3 }).expect(200);
  expect(await list(gm)).toEqual([]);
  await post(send).expect(409);
});

test("a returned ray keeps the GM's hidden assignment while the player corrects a different ray and adds one", async () => {
  const { send, post, useId, gm, list, hidden, slots } = await battle("scorchingRay");
  const hit = { instanceId: ORIN, grade: "hit", damage: 8, attackTotal: 15 } as const;
  const miss = { instanceId: ORIN, grade: "miss" } as const;
  const attacks = [hit, miss, hit, hit];
  const intent = { ...send.intent, rolls: { kind: "attacks", attacks } } as const;
  const secret = { instanceId: CAPTAIN, grade: "critical", damage: 20 };
  const request = { ...send, intent };
  await post({ ...send, intent: { ...intent, rolls: { kind: "attacks", attacks: [hit, secret, hit, hit] } } }).expect(409);
  await post(request).expect(200);
  const review = { targets: [...intent.targets, hidden], rolls: { kind: "attacks", attacks: [hit, secret, hit, hit] } };
  await post({ kind: "return", useId, revision: 1, note: "Check your slot.", review }, gm).expect(200);
  const [returned] = await list();
  expect(returned).not.toHaveProperty("review");
  expect(returned.intent).toEqual(intent);
  const corrected = { ...hit, damage: 4 };
  await post({ ...request, revision: 2, intent: { ...intent, payment: { ...intent.payment, poolId: "slot:4" },
    rolls: { kind: "attacks", attacks: [corrected, miss, hit, hit, miss] } } }).expect(200);
  expect((await list(gm))[0].review).toEqual({ targets: review.targets,
    rolls: { kind: "attacks", attacks: [corrected, secret, hit, hit, miss] } });
  expect((await list())[0]).not.toHaveProperty("review");
  expect(await slots()).toBe(3);
});

test("a depleted slot keeps the proposal open, and an earlier mark stays at zero through a private GM cast and Undo", async () => {
  const t = await battle();
  const { send, post, review, useId, gm, approval, apply } = t;
  const before = [await t.hp(ORIN), await t.hp(CAPTAIN)];
  await post(send).expect(200);
  const last = { kind: "spendPool", poolId: "slot:3", amount: 3 } as const;
  await t.command(last);
  const payment = { kind: "slot", poolId: "slot:3", marked: true } as const;
  const marked = { ...approval, intent: { ...approval.intent, payment } };
  expect(await apply(marked)).toMatchObject({ success: false });
  expect(await apply()).toMatchObject({ success: false });
  expect(await t.list()).toMatchObject([{ revision: 1, status: "pending" }]);
  await post({ kind: "return", useId, revision: 1, note: "Check slot", review }, gm).expect(200);
  await post({ ...send, revision: 2, intent: { ...send.intent, payment } }).expect(200);
  const request = { ...marked, proposalRevision: 3 };
  expect(await apply(request, t.player)).toMatchObject({ success: false });
  encounterEngineManager.discardEngine(t.encounterId);
  const notice = waitForEvent(t.player.socket, "encounter:proposalsChanged");
  expect(await apply(request)).toEqual({ success: true });
  expect(await notice).toEqual([]);
  expect(await t.list()).toEqual([]);
  expect(await t.slots()).toBe(0);
  expect([await t.hp(ORIN), await t.hp(CAPTAIN)]).toEqual([before[0] - 6, before[1] - 13]);
  const [action] = await t.entries(gm);
  expect(await t.receipt()).toEqual({ saved: true, version: t.state.version + 1, operationId: action.operationId, isEffective: true });
  expect(await t.receipt(t.sam)).toEqual({ saved: false });
  expect(await t.entries(t.mira, { mine: 0 })).not.toContainEqual(expect.objectContaining({ operationId: action.operationId }));
  if (!action.correction?.ok) throw new Error(JSON.stringify(action.correction));
  expect(await t.correct(t.table, action.correction.preview)).toEqual({ success: true });
  expect(await t.slots()).toBe(0);
  expect([await t.hp(ORIN), await t.hp(CAPTAIN)]).toEqual(before);
  expect(await apply(request)).toEqual({ success: true, recovered: true });
  expect(await t.receipt()).toMatchObject({ saved: true, isEffective: false });
});

test("a slot whose level changed under the same pool ID needs the player's decision again", async () => {
  const t = await battle();
  await t.post(t.send).expect(200);
  const run = { encounterId: t.encounterId, runId: t.send.intent.turn.runId };
  // Model an earlier cast level on the stored request without changing its pool or DC.
  const row = await proposals.find(dnd5ePool, run, t.useId);
  await proposals.save(dnd5ePool, run, { ...row!, castLevel: 4, revision: 2 });
  const before = [await t.slots(), await t.hp(ORIN)];
  expect(await t.apply({ ...t.approval, proposalRevision: 2 })).toMatchObject({ success: false });
  expect(await t.list()).toMatchObject([{ status: "pending", revision: 2 }]);
  expect([await t.slots(), await t.hp(ORIN)]).toEqual(before);
});

test("a simultaneous Withdraw and Apply settle the same revision once", async () => {
  const t = await battle();
  await t.post(t.send).expect(200);
  const [withdraw, apply] = await Promise.all([t.post({ kind: "withdraw", revision: 1, useId: t.useId }), t.apply()]);
  expect([withdraw.status, apply.success]).toEqual(apply.success ? [409, true] : [200, false]);
  expect(await t.slots()).toBe(apply.success ? 2 : 3);
  expect((await t.stored()).version).toBe(t.state.version + Number(apply.success));
  expect(await t.list(t.gm)).toEqual([]);
  expect(await t.receipt()).toMatchObject({ saved: apply.success });
});

test("a co-controller edit invalidates approval but the original controller can resend with the new grant", async () => {
  const t = await battle();
  const { post, send, review, useId, gm, sam, mira } = t;
  await post(send).expect(200);
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/controllers`), gm.token)
    .send({ userIds: [mira.user.id, sam.user.id] }).expect(200);
  expect(await t.apply()).toMatchObject({ success: false });
  expect(await t.list(sam)).toEqual([]);
  await post({ kind: "return", useId, revision: 1, note: "Check the caster", review }, gm).expect(200);
  const controllerRevision = (await getCombatProfiles([t.lin]))[0].controllerRevision;
  const updated = { ...send, revision: 2, controllerRevision };
  await post({ ...send, revision: 2 }).expect(409);
  await post(updated, sam).expect(409);
  await post(updated).expect(200);
  expect(await t.list(gm)).toMatchObject([{ controllerRevision, revision: 3, review }]);
  const { intent, saveDefenses } = t.approval;
  const visible = { ...intent, targets: send.intent.targets, rolls: { ...review.rolls, marks: review.rolls.marks.slice(0, 1) } };
  expect(await t.apply({ ...t.approval, intent: visible, saveDefenses: saveDefenses?.slice(0, 1),
    controllerRevision, proposalRevision: 3 })).toEqual({ success: true });
  const [entry] = await t.entries(mira, { mine: 1 });
  expect(entry.summary).toContain("Fireball · level 3 slot");
  expect(entry.actionLabel).toBe("Fireball · level 3 slot");
  expect(entry.correction).toBeNull();
  expect(await t.entries(sam, { mine: 1 })).toEqual([]);
  expect(await t.slots()).toBe(2);
});
