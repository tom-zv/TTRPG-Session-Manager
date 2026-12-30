import { expect, test } from "vitest";
import type { ProposalList, ProposalReview } from "shared/DTO/actionProposals.js";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { UseRolls } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { CAPTAIN, COPY, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { damage, encounterRequest } from "../../fixtures/encounters.js";
import { readPcSheetRow, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { asToken } from "../../support/http.js";
import { emitWithAck } from "../../support/socket.js";
import { noDefense, pinned, preparedCaster } from "./useActionFixtures.js";

// A spell that goes by its target's current HP: the GM answers for one branch, and the locked row has to agree.

type Answer = Omit<Extract<UseRolls, { kind: "threshold" }>, "kind">;
const DIES: Answer = { branch: "atMost" }, LOW: Answer = { branch: "atMost" }, HIGH: Answer = { branch: "above" };
const hurt = (amount: number): Answer => ({ branch: "above", damage: amount });

async function speaker(word: "Kill" | "Stun", hp: number, monster: object = {}) {
  const rank = word === "Kill" ? 9 : 8;
  const { t, sheet, grant } = await preparedCaster("Wizard", `Power Word ${word}`, rank, 17, { hp: { average: hp, formula: `${hp}d1` }, ...monster });
  const pool = sheet.calculated.pools.find(row => row.slotLevel === rank)!;
  /** The GM's review of one target. */
  const cast = (answer: Answer, target = CAPTAIN): UseActionRequest => ({
    ...t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: pool.id, marked: false }, { kind: "threshold", ...answer }), target),
    ...(word === "Stun" && { saveDc: grant.dc }), ...(answer.damage !== undefined && { defenses: noDefense(target) }),
  });
  const standing = async () => {
    const { entityStates, effects } = await t.stored();
    const { currentHp, tempHp, inGrave } = entityStates.find(row => row.instanceId === CAPTAIN)!;
    return { currentHp, tempHp, inGrave, slots: (await t.sheet()).calculated.pools.find(row => row.id === pool.id)!.current,
      effects: effects?.applications ?? [], pending: effects?.pending ?? [] };
  };
  const last = () => t.table.operations.at(-1)!.operationId;
  const stats = async () => (await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/stats`), t.gm.token).expect(200)).body as EncounterCombatStats;
  /** The cast is refused and nothing of it stays. */
  const refuses = async (request: UseActionRequest, words: RegExp, client = t.table) => {
    const before = await t.stored(), slots = (await standing()).slots;
    expect(await t.apply(request, client)).toMatchObject({ success: false, error: expect.stringMatching(words) });
    expect(await t.stored()).toEqual(before);
    expect((await standing()).slots).toBe(slots);
  };
  return { ...t, cast, standing, last, stats, refuses, dc: grant.dc };
}

test.skipIf(!pinned)("Power Word Kill drops a creature through the board's own burial, credits the caster and reverses whole", async () => {
  const t = await speaker("Kill", 90, { immune: ["psychic"] });
  await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } });
  await t.send({ type: "setTempHp", values: { targetId: CAPTAIN, tempHp: 20 } });
  await t.send({ type: "effect", values: { type: "apply", source: CAPTAIN, targets: [{ instanceId: ORIN }], preset: { name: "Ward", concentration: true } } });
  const before = await t.standing(), { version } = await t.stored();
  expect(before).toMatchObject({ currentHp: 90, tempHp: 20, inGrave: false });
  expect(before.effects).toHaveLength(1);
  expect(await t.apply(t.cast(DIES), t.table)).toEqual({ success: true });
  const after = await t.standing();
  // No damage: temporary HP stay and an immunity plays no part.
  expect(after).toEqual({ currentHp: 0, tempHp: 20, inGrave: true, slots: before.slots - 1, effects: [], pending: [] });
  expect((await t.stored()).version).toBe(version + 1);
  const told = async () => {
    const { events, combatants } = await t.stats();
    const lin = combatants.find(row => row.instanceId === LIN);
    return { events: events.filter(row => row.eventType !== "temp_hp").map(row => [row.eventType, row.sourceInstanceId, row.effectiveAmount]), blows: lin?.finishingBlows, dealt: lin?.damageDealt };
  };
  const credited = { events: [["killed", LIN, 0]], blows: 1, dealt: 0 };
  expect(await told()).toEqual(credited);
  const operationId = t.last();
  expect((await t.entry(operationId, t.gm)).summary).toMatch(/^Power Word Kill · level 9 slot, HP set to 0, Moved to grave/);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(before);
  expect((await told()).events).toEqual([]);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(after);
  expect(await told()).toEqual(credited);
});

test.skipIf(!pinned)("above the limit Power Word Kill is reviewed damage with the target's defense and concentration", async () => {
  const t = await speaker("Kill", 120, { resist: ["psychic"] });
  await t.send({ type: "effect", values: { type: "apply", source: CAPTAIN, targets: [{ instanceId: ORIN }], preset: { name: "Ward", concentration: true } } });
  const before = await t.standing();
  await t.refuses(t.cast(hurt(78)), /The hit changed/);
  const known = { ...noDefense(CAPTAIN), defenses: [{ kind: "resistance", damageType: "psychic" }] } as ReturnType<typeof noDefense>;
  expect(await t.apply({ ...t.cast(hurt(78)), defenses: known }, t.table)).toEqual({ success: true });
  const after = await t.standing();
  expect(after).toMatchObject({ currentHp: 81, inGrave: false, slots: before.slots - 1, effects: before.effects,
    pending: [{ reason: "concentration", instanceId: CAPTAIN }] });
  const operationId = t.last();
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(after);
});

test.skipIf(!pinned)("a target that makes death saves, is warded or is already down is refused without a write", async () => {
  const t = await speaker("Kill", 90);
  await t.refuses(t.cast(DIES, ORIN), /three failed saves/);
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: CAPTAIN }], preset: { name: "Death Ward" } } });
  await t.refuses(t.cast(DIES), /Death Ward/);
  // The GM ends it by hand and the same request goes through. A ward given after an Undo keeps the death from coming back.
  const [{ id: applicationId, revision, recipients }] = (await t.standing()).effects;
  await t.send({ type: "effect", values: { type: "remove", applicationId, revision, recipientId: recipients[0].id } });
  expect(await t.apply(t.cast(DIES), t.table)).toEqual({ success: true });
  const operationId = t.last();
  await t.reverse(operationId, true);
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: CAPTAIN }], preset: { name: "Death Ward" } } });
  await expect(t.reverse(operationId, true)).rejects.toThrow(/dependency/);
  await t.send({ type: "setCurrentHp", values: { targetId: CAPTAIN, hp: 0 } });
  await t.refuses(t.cast(DIES), /already at 0 HP/);
});

test.skipIf(!pinned)("HP that cross the limit after the review refuse the cast, and any other change does not", async () => {
  const t = await speaker("Kill", 120);
  await t.send(damage(CAPTAIN, 20));
  const use = t.cast(DIES);
  await t.send({ type: "heal", values: { targetId: CAPTAIN, amount: 1 } });
  await t.refuses(use, /crossed the limit/);
  await t.send(damage(CAPTAIN, 1));
  await t.refuses(t.cast(hurt(78)), /crossed the limit/);
  await t.send(damage(CAPTAIN, 7));
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect((await t.standing()).currentHp).toBe(0);
});

test.skipIf(!pinned)("only the server may say who killed without damage", async () => {
  const t = await speaker("Kill", 90);
  const event: DnD5eEncounterEvent = { type: "setCurrentHp", values: { targetId: CAPTAIN, hp: 0, source: { kind: "combatant", instanceId: LIN } } };
  const { version: baseVersion } = await t.stored();
  expect(await emitWithAck(t.table.socket, "encounter:request", encounterRequest([event], { encounterId: t.encounterId, baseVersion })))
    .toMatchObject({ success: false });
  expect((await t.standing()).currentHp).toBe(90);
});

test.skipIf(!pinned).each([
  ["Stunned at 150 HP, with the caster's DC", 150, LOW, { conditions: [{ name: "stunned" }], duration: { kind: "manual" } }, true, /CON save/],
  ["slowed at 151 HP, without a save", 151, HIGH, { conditions: [], duration: { kind: "nextTurn", anchor: "source", boundary: "start" } }, false, /Speed is 0/],
] as const)("Power Word Stun leaves its target %s, and reverses", async (_, hp, answer, snapshot, repeats, reminder) => {
  const t = await speaker("Stun", hp);
  const before = await t.standing();
  await t.refuses({ ...t.cast(answer), saveDc: t.dc! + 1 }, /save DC/);
  await t.refuses(t.cast(answer === LOW ? HIGH : LOW), /crossed the limit/);
  expect(await t.apply(t.cast(answer), t.table)).toEqual({ success: true });
  const after = await t.standing();
  expect(after).toMatchObject({ currentHp: hp, slots: before.slots - 1, effects: [{ source: LIN, recipients: [{ instanceId: CAPTAIN }], snapshot }] });
  const { saves, concentration, reminders } = after.effects[0].snapshot;
  expect(saves.map(({ ability, dc, anchor, boundary, onSuccess }) => ({ ability, dc, anchor, boundary, onSuccess })))
    .toEqual(repeats ? [{ ability: "con", dc: t.dc, anchor: "target", boundary: "end", onSuccess: "endRecipient" }] : []);
  expect(concentration).toBe(false);
  expect(reminders).toEqual([expect.objectContaining({ text: expect.stringMatching(reminder) })]);
  const operationId = t.last();
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await t.standing()).toEqual(after);
  // Its branch was read from the HP it had, so other HP keep it from coming back.
  await t.reverse(operationId, true);
  await t.send(damage(CAPTAIN, 10));
  await expect(t.reverse(operationId, true)).rejects.toThrow(/dependency/);
});

test.skipIf(!pinned).each(["Kill", "Stun"] as const)("what let the caster speak Power Word %s stays while the cast stands", async word => {
  const t = await speaker(word, 90);
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 0 } });
  await t.send({ type: "heal", values: { targetId: LIN, amount: 1 } });
  const heal = t.last();
  expect(await t.apply(t.cast(word === "Kill" ? DIES : LOW), t.table)).toEqual({ success: true });
  const cast = t.last();
  await expect(t.reverse(heal, true)).rejects.toThrow(/dependency/);
  await t.reverse(cast, true);
  await t.reverse(heal, true);
  expect(await t.hp(LIN)).toBe(0);
});

test.skipIf(!pinned)("a caster who stuns themselves loses what their class ends then, and Undo gives it back", async () => {
  const t = await speaker("Stun", 90);
  const { entity: { templateId }, build } = await t.sheet();
  await withTransaction(dnd5ePool, async db => {
    const row = await readPcSheetRow(db, templateId, true);
    await storePcPlay(db, templateId, { ...row.play!, wizards: [{ classId: build.classes[0].id, singing: true }] },
      { play: row.playRevision + 1, carry: row.carryRevision });
  });
  const singing = async () => (await t.sheet()).play.wizards?.[0]?.singing;
  expect(await singing()).toBe(true);
  expect(await t.apply(t.cast(LOW, LIN), t.table)).toEqual({ success: true });
  const slots = (await t.standing()).slots;
  expect(await singing()).toBeUndefined();
  const cast = t.last();
  await t.reverse(cast, true);
  expect([await singing(), (await t.standing()).slots]).toEqual([true, slots + 1]);
  await t.reverse(cast, true);
  expect([await singing(), (await t.standing()).slots]).toEqual([undefined, slots]);
});

test.skipIf(!pinned)("a target immune to Stunned keeps nothing and the slot is still spent", async () => {
  const t = await speaker("Stun", 90, { conditionImmune: ["stunned"] });
  const before = await t.standing();
  expect(await t.apply(t.cast(LOW), t.table)).toEqual({ success: true });
  expect(await t.standing()).toEqual({ ...before, slots: before.slots - 1 });
  // The upper branch asks for no immunity.
  expect(await t.entry(t.last(), t.gm)).toMatchObject({ summary: "Power Word Stun · level 8 slot" });
});

test.skipIf(!pinned)("a Death Ward cast through Use is known by its cast, not by its name", async () => {
  const { t, sheet, grant } = await preparedCaster("Cleric", "Death Ward", 4, 7);
  const use = t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
    { kind: "slot", poolId: sheet.calculated.pools.find(row => row.slotLevel === 4)!.id, marked: false }, { kind: "buff" }), ORIN);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{ cast: { name: "deathWard", printing: "revised" } }]);
});

test.skipIf(!pinned).each(["Kill", "Stun"] as const)("a player's Power Word %s request says nothing of its target, before or after the GM returns it", async word => {
  const t = await speaker(word, 90);
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: CAPTAIN }], preset: { name: "Death Ward" } } });
  const { useId, controllerRevision, intent } = t.cast({});
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const post = (body: object, who = t.mira) => asToken(t.http.post(url), who.token).send({ useId, ...body });
  const send = (revision: number, changes: object = {}) => post({ kind: "send", controllerRevision, revision, intent: { ...intent, ...changes } });
  const read = async (who = t.mira) => ((await asToken(t.http.get(url), who.token).expect(200)).body as ProposalList).proposals[0];
  // Every guess gets one answer, whatever the target is.
  const guesses = [];
  for (const [target, answer] of [[CAPTAIN, DIES], [CAPTAIN, HIGH], [ORIN, DIES], [ORIN, hurt(78)]] as const) {
    guesses.push(JSON.stringify((await send(0, { targets: [t.copy(target)], rolls: { kind: "threshold", ...answer } }).expect(409)).body));
  }
  expect(new Set(guesses).size).toBe(1);
  expect(guesses[0]).not.toMatch(/HP|limit|ward|death|immun/i);
  // The player cannot apply it themselves either, on an enemy or on their own side.
  for (const target of [CAPTAIN, ORIN]) {
    const own = await t.apply({ ...t.cast(DIES, target) });
    expect(own).toMatchObject({ success: false });
    expect(JSON.stringify(own)).not.toMatch(/HP|limit|ward|death|immun/i);
  }
  await send(0).expect(200);
  const review: ProposalReview = { targets: [t.copy(CAPTAIN)], rolls: { kind: "threshold", ...LOW } };
  await post({ kind: "return", revision: 1, note: "Check the range.", review }, t.gm).expect(200);
  const returned = await read();
  expect(returned).toMatchObject({ status: "returned", intent });
  expect(JSON.stringify(returned)).not.toMatch(/"review"|"branch"|"damage"|atMost|above/);
  // The same target keeps the GM's answer. Another one drops it.
  await send(2).expect(200);
  expect((await read(t.gm)).review).toEqual(review);
  await post({ kind: "return", revision: 3, note: "Check the range.", review }, t.gm).expect(200);
  await send(4, { targets: [t.copy(ORIN)] }).expect(200);
  expect((await read(t.gm)).review).toEqual({ targets: [t.copy(ORIN)], rolls: { kind: "threshold" } });
});

test.skipIf(!pinned)("a hidden target stays out of the player's Activity after the GM applies the request", async () => {
  const t = await speaker("Kill", 90);
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const { useId, controllerRevision, intent } = t.cast({}, COPY);
  await asToken(t.http.post(`/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`), t.mira.token)
    .send({ kind: "send", useId, controllerRevision, revision: 0, intent }).expect(200);
  const approve = { ...t.cast(DIES), useId, proposalRevision: 1 };
  expect(await t.apply(approve, t.table)).toEqual({ success: true });
  expect((await t.standing()).currentHp).toBe(0);
  expect((await t.entries(t.mira, { mine: 0 })).map(row => row.operationId)).not.toContain(t.last());
  expect(await t.receipt(approve)).toMatchObject({ saved: true, isEffective: true });
});
