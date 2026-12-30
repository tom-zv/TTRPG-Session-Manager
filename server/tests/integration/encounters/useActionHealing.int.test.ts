import { expect, test } from "vitest";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import { sheetIntent, windRecord } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import type { RowDataPacket } from "mysql2/promise";
import { dnd5ePool } from "src/db.js";
import { readPcCatalogOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { levelTo } from "../../support/pcAcquireSetup.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { CAPTAIN, COPY, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { damage, encounterRequest } from "../../fixtures/encounters.js";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { emitWithAck, waitForEvent } from "../../support/socket.js";
import { asToken } from "../../support/http.js";
import { pinned, upstream, cure, table, pinnedCast, classCantrip } from "./useActionFixtures.js";

// Restoring hit points and death saves through Use.

test("Cure Wounds cannot revive a character with three failed saves on the board", async () => {
  const t = await table();
  await t.send(damage(ORIN, await t.hp(ORIN)));
  await t.send({ type: "setDeathSaves", values: { targetId: ORIN, successes: 0, failures: 3 } });
  const before = await t.stored();
  expect(before.entityStates[ORIN]).toMatchObject({ currentHp: 0, deathSaveFailures: 3, inGrave: false });
  expect(await t.apply(t.draft(cure(await t.sheet())))).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect(await t.slots()).toBe(2);
});

test("Second Wind uses the bound Fighter's own counter and HP in a single correction", async () => {
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: "fighter.json", data: {
      class: [{ name: "Fighter", source: "XPHB", hd: { number: 1, faces: 10 }, classFeatures: ["Second Wind|Fighter|XPHB|1"],
        classTableGroups: [{ colLabels: ["Second Wind"], rows: Array.from({ length: 20 }, () => [2]) }] }],
      classFeature: [{ name: "Second Wind", className: "Fighter", classSource: "XPHB", source: "XPHB", level: 1,
        entries: windRecord().sections.map(section => upstream(section.text)) }],
    } }],
    races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter());
  const result = await import5eToolsPcCatalog(plan, { revision: "printed", mode: "upsert", continueOnError: false });
  expect(result.failed).toEqual([]);
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id FROM dnd5e.pc_catalog_options WHERE name = 'Fighter' AND kind = 'class'");
  const fighter = await readPcCatalogOption({ optionId: Number(rows[0].id), includeHidden: true, campaignId: null });
  const t = await table(sheet => levelTo(sheet, fighter!, 1));
  await t.send(damage(LIN, 6));
  const sheet = await t.sheet();
  const feature = sheet.build.features.find(entry => entry.name === "Second Wind")!;
  const poolId = feature.poolIds![0];
  const left = async () => (await t.sheet()).calculated.pools.find(pool => pool.id === poolId)!.current;
  const intent = sheetIntent(sheet, { kind: "pcFeature", featureId: feature.id },
    { kind: "pool", poolId, marked: false }, { kind: "heal", total: 5 });
  const before = await t.hp(LIN);
  expect(await t.apply(t.draft(intent, ORIN))).toMatchObject({ success: false });
  expect(await t.apply(t.draft(intent, LIN))).toEqual({ success: true });
  expect(await t.hp(LIN)).toBe(before + 5);
  expect(await left()).toBe(1);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect(await t.hp(LIN)).toBe(before);
  expect(await left()).toBe(2);
});

function stabilizer() {
  return classCantrip("Cleric", "Spare the Dying", { kind: "stabilize" });
}

test.skipIf(!pinned)("Spare the Dying clears saves on the bound ally without healing, using slots or inventing statistics", async () => {
  const t = await stabilizer();
  const slots = await t.slots();
  const read = async () => (await t.sheet(t.sam, t.orin)).context.authority;
  const events = async () => ((await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/stats`), t.gm.token)
    .expect(200)).body as EncounterCombatStats).events.map(row => row.deathSaveOutcome ?? row.eventType);
  await t.send(damage(ORIN, await t.hp(ORIN)));
  await t.send({ type: "setDeathSaves", values: { targetId: ORIN, successes: 1, failures: 2 } });
  const { version, entityStates } = await t.stored();
  const before = entityStates[ORIN];
  const use = t.cast();
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  const stable = { stable: true, deathSaveSuccesses: 0, deathSaveFailures: 0 };
  // An earlier click from the GM cannot put saved failures back after the cantrip.
  const stale = encounterRequest([{ type: "setDeathSaves", values: { targetId: ORIN, successes: 0, failures: 2 } }],
    { encounterId: t.encounterId, baseVersion: version });
  expect(await emitWithAck(t.table.socket, "encounter:request", stale)).toMatchObject({ success: false, error: expect.stringContaining("The encounter changed") });
  expect((await t.stored()).entityStates[ORIN]).toEqual({ ...before, ...stable });
  expect(await read()).toMatchObject({ kind: "live", vitals: { currentHp: 0 }, combat: stable });
  expect(await events()).toEqual(["damage", "success", "failure", "failure"]);
  encounterEngineManager.discardEngine(t.encounterId);
  expect(await t.apply(use)).toEqual({ success: true, recovered: true });
  await t.reverse(operationId);
  expect((await t.stored()).entityStates[ORIN]).toEqual(before);
  expect(await read()).toMatchObject({ combat: { deathSaveSuccesses: 1, deathSaveFailures: 2 } });
  await t.reverse(operationId);
  expect(await read()).toMatchObject({ combat: stable });
  expect(await t.apply(t.cast())).toEqual({ success: true });
  const repeat = t.player.operations.at(-1)!.operationId;
  expect((await t.entry(operationId)).correction?.ok).toBe(false);
  await t.reverse(repeat);
  expect(await read()).toMatchObject({ combat: stable });
  await t.send(damage(ORIN, 1));
  expect((await t.stored()).entityStates[ORIN].stable).toBeUndefined();
  expect((await t.entry(operationId)).correction?.ok).toBe(false);
  expect(await events()).toEqual(["damage", "success", "failure", "failure", "damage"]);
  expect(await t.slots()).toBe(slots);
});

test.skipIf(!pinned)("Only the GM can retarget Spare the Dying privately, and the recipient must still qualify on Apply", async () => {
  const t = await stabilizer();
  const use = t.cast(CAPTAIN);
  await t.send(damage(CAPTAIN, await t.hp(CAPTAIN)));
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  await t.send({ type: "setHidden", values: { targetId: ORIN, hidden: true } });
  const approved = { ...use, intent: { ...intent, targets: [t.copy(ORIN)] }, proposalRevision: 1 };
  expect(await t.apply(approved, t.table)).toMatchObject({ success: false });
  await t.send(damage(ORIN, await t.hp(ORIN)));
  await t.send({ type: "setDeathSaves", values: { targetId: ORIN, successes: 0, failures: 3 } });
  expect(await t.apply(approved, t.table)).toMatchObject({ success: false });
  await t.send({ type: "setDeathSaves", values: { targetId: ORIN, successes: 0, failures: 2 } });
  expect(await t.apply(t.cast())).toMatchObject({ success: false });
  expect(await t.apply(approved, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect((await t.stored()).entityStates[ORIN]).toMatchObject({ stable: true, hidden: true });
  expect(await t.receipt(use)).toMatchObject({ saved: true, operationId });
  expect((await t.entries(t.mira, { mine: 0 })).some(entry => entry.operationId === operationId)).toBe(false);
  await t.reverse(operationId, true);
  expect((await t.stored()).entityStates[ORIN]).toMatchObject({ deathSaveFailures: 2 });
});

test("The third recorded success stabilizes in the same reversible operation and counts as just one more save", async () => {
  const t = await table();
  await t.send(damage(LIN, await t.hp(LIN)));
  await t.send({ type: "setDeathSaves", values: { targetId: LIN, successes: 2, failures: 1 } });
  const { version: baseVersion, entityStates } = await t.stored();
  const before = entityStates[LIN];
  await t.player.waitForVersion(baseVersion);
  const third = { type: "setDeathSaves", values: { targetId: LIN, successes: 3, failures: 1 } } as const;
  await t.player.send(third);
  // A second click gets a new request ID, even when the displayed counts haven't changed yet.
  const repeat = encounterRequest([third], { encounterId: t.encounterId, baseVersion });
  expect(await emitWithAck(t.player.socket, "encounter:request", repeat)).toMatchObject({ success: false, error: expect.stringContaining("The encounter changed") });
  const { operationId } = t.player.operations.at(-1)!;
  const after = (await t.stored()).entityStates[LIN];
  expect(after).toEqual({ ...before, stable: true, deathSaveSuccesses: 0, deathSaveFailures: 0 });
  const stats = (await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/stats`), t.gm.token).expect(200)).body as EncounterCombatStats;
  expect(stats.events.filter(row => row.deathSaveOutcome === "success")).toHaveLength(3);
  await t.reverse(operationId);
  expect((await t.stored()).entityStates[LIN]).toEqual(before);
  await t.reverse(operationId);
  expect((await t.stored()).entityStates[LIN]).toEqual(after);

  // A manual correction from Stable to dying can leave both counters and all HP unchanged.
  const socket = t.player.socket;
  expect(await emitWithAck(socket, PcSheetSocketEvents.WATCH, { watchId: "lin", campaignId: t.campaign.id, entityId: t.lin }))
    .toEqual({ success: true });
  const changed = waitForEvent(socket, PcSheetSocketEvents.CHANGED);
  await t.player.send({ type: "setDeathSaves", values: { targetId: LIN, successes: 0, failures: 0 } });
  expect(await changed).toEqual([{ reason: "live-vitals" }]);
  expect((await t.sheet()).context.authority).toMatchObject({ kind: "live", combat: { deathSaveSuccesses: 0, deathSaveFailures: 0 } });
  expect((await t.sheet()).context.authority).not.toHaveProperty("combat.stable");
});

test.skipIf(!pinned)("Mass Healing Word caps six allies separately and reloads, undoes and redoes them with one slot", async () => {
  const t = await pinnedCast("Mass Healing Word", 5);
  await t.send({ type: "roster", values: { expectedVersion: (await t.stored()).version,
    command: { type: "add", templateId: t.captain, quantity: 4, affiliation: "ally" } } });
  const allies = (await t.stored()).entityStates.filter(row => row.templateId === t.captain && row.affiliation === "ally");
  const ids = [ORIN, LIN, ...allies.map(row => row.instanceId)];
  await t.send([damage(ORIN, 12), damage(LIN, 2), ...allies.map((row, i) => damage(row.instanceId, 7 + i))]);
  const standing = async () => {
    const { entityStates } = await t.stored();
    return { hp: ids.map(id => entityStates.find(row => row.instanceId === id)!.currentHp), slots: await t.left(3) };
  };
  const before = await standing();
  expect(before).toEqual({ hp: [8, 18, 23, 22, 21, 20], slots: 2 });
  const use = await t.cast(3, [ORIN, LIN], { kind: "heal", total: 6 });
  use.intent.targets.push(...allies.map(({ instanceId, templateId }) => ({ instanceId, templateId })));
  const version = (await t.stored()).version;
  const { targets } = use.intent;
  for (const invalid of [[...targets, t.copy(COPY)], [targets[0], targets[0]]]) {
    expect(await t.apply({ ...use, intent: { ...use.intent, targets: invalid } })).toMatchObject({ success: false });
  }
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  encounterEngineManager.discardEngine(t.encounterId);
  expect(await t.apply(use, t.player, version)).toEqual({ success: true, recovered: true });
  const after = { hp: [14, 20, 29, 28, 27, 26], slots: 1 };
  expect(await standing()).toEqual(after);
  expect((await t.stored()).version).toBe(version + 1);
  const entries = (await t.entries(t.gm)).filter(row => row.version > version);
  expect(entries).toMatchObject([{ operationId }]);
  expect(entries[0].results.map(({ instanceId, event }) => [instanceId, event?.sourceInstanceId, event?.rawAmount]))
    .toEqual(ids.map(id => [id, LIN, 6]));
  expect((await t.entry(operationId)).results).toEqual([]);
  await t.reverse(operationId);
  expect(await standing()).toEqual(before);
  await t.reverse(operationId);
  expect(await standing()).toEqual(after);
});

test.skipIf(!pinned)("Mass Cure Wounds rejects an enemy after an ally and respects a prior mark for the whole cast", async () => {
  const t = await pinnedCast("Mass Cure Wounds", 9);
  await t.send([damage(ORIN, 16), damage(LIN, 8), damage(CAPTAIN, 10)]);
  const before = await t.stored();
  const invalid = await t.cast(5, [ORIN, CAPTAIN], { kind: "heal", total: 12 });
  expect(await t.apply(invalid)).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect(await t.left(5)).toBe(1);
  expect(await t.receipt(invalid)).toEqual({ saved: false });

  const spend = { kind: "spendPool", poolId: "slot:5", amount: 1 } as const;
  await t.command(spend);
  const use = await t.cast(5, [ORIN, LIN], { kind: "heal", total: 12 });
  if (use.intent.payment.kind !== "slot") throw new Error("Expected a slot");
  use.intent.payment.marked = true;
  expect(await t.apply(use)).toEqual({ success: true });
  expect([await t.hp(ORIN), await t.hp(LIN), await t.left(5)]).toEqual([16, 20, 0]);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.hp(ORIN), await t.hp(LIN), await t.left(5)]).toEqual([4, 12, 0]);
});

test.skipIf(!pinned)("Healing Word already marked at zero heals directly and Undo leaves the counter alone", async () => {
  const t = await pinnedCast("Healing Word", 5);
  await t.send(damage(ORIN, 6));
  await t.spend(4);
  const use = await t.cast(1, [ORIN], { kind: "heal", total: 5 });
  if (use.intent.payment.kind !== "slot") throw new Error("Expected a slot");
  use.intent.payment.marked = true;
  const before = await t.hp(ORIN);
  expect(await t.apply(use)).toEqual({ success: true });
  expect([await t.hp(ORIN), await t.left(1)]).toEqual([before + 5, 0]);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.hp(ORIN), await t.left(1)]).toEqual([before, 0]);
});

test.skipIf(!pinned)("a mixed Mass Healing Word waits for one GM decision and uses the player's corrected total", async () => {
  const t = await pinnedCast("Mass Healing Word", 5);
  await t.send(damage(CAPTAIN, 6));
  await t.send(damage(ORIN, 3));
  const use = await t.cast(3, [ORIN, CAPTAIN], { kind: "heal", total: 4 });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const send = { kind: "send", useId, revision: 0, controllerRevision, intent };
  const state = () => Promise.all([t.hp(ORIN), t.hp(CAPTAIN), t.left(3)]);
  const before = await state();
  expect(await t.apply(use)).toMatchObject({ success: false });
  await asToken(t.http.post(url), t.mira.token).send(send).expect(200);
  const review = { targets: [...intent.targets].reverse(), rolls: intent.rolls };
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check the total.", review }).expect(200);
  intent.rolls = { kind: "heal", total: 7 };
  await asToken(t.http.post(url), t.mira.token).send({ ...send, revision: 2 }).expect(200);
  expect(await state()).toEqual(before);
  const { body } = await asToken(t.http.get(url), t.gm.token).expect(200);
  expect(body).toMatchObject({ proposals: [{ review: { ...review, rolls: intent.rolls } }] });
  expect(await t.apply({ ...use, proposalRevision: 3, intent: { ...intent, targets: review.targets } }, t.table)).toEqual({ success: true });
  expect(await state()).toEqual([before[0] + 3, before[1] + 6, before[2] - 1]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await state()).toEqual(before);
});
