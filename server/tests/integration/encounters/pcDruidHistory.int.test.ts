import { expect, test } from "vitest";
import { beast, druidFixture, id } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { INNERVATE_SLOT } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { enterDruidRound } from "shared/domain/encounters/dnd5e/pcDruid/timing.js";
import { readPcSheetRow, storePcBuild, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { LIN, ORIN, dice, reactionTable } from "../../fixtures/reactionTable.js";
import { encounterRequest, turnRequest } from "../../fixtures/encounters.js";
import { emitWithAck } from "../../support/socket.js";
import { asToken } from "../../support/http.js";

async function feralTable() {
  const t = await reactionTable();
  const before = await t.sheet();
  const { build, play } = druidFixture(18, "moon", { warcraft: true });
  build.classes.push(...before.build.classes);
  build.features.push(...before.build.features);
  build.pools.push(...before.build.pools);
  build.spellSources.push(...before.build.spellSources);
  await withTransaction(dnd5ePool, async connection => {
    await storePcBuild(connection, t.lin, build, before.revisions.build + 1);
    await storePcPlay(connection, t.lin, play, { play: before.revisions.play + 1, carry: 0 });
  });
  const mira = await t.join(t.mira);
  const prowl = async (slot: "slot:2" | typeof INNERVATE_SLOT = "slot:2") => t.send({ type: "useDruid", values: { targetId: LIN, command: {
    kind: "druid", action: { kind: "shape", form: "cat", spell: { spellId: id("prowl"), slot } },
    expected: (await t.sheet()).revisions,
  } } });
  const reverse = async (reaction: boolean) => {
    const viewer = reaction ? t.mira : t.gm;
    const entry = (await t.entries(viewer, { mine: 0, undone: "show" })).find(row => !row.reversal);
    if (!entry?.correction?.ok) throw new Error(JSON.stringify(entry?.correction));
    expect(await t.correct(reaction ? mira : t.table, entry.correction.preview)).toEqual({ success: true });
  };
  return { ...t, player: mira, prowl, reverse };
}

test("Prowl restores its last Innervate payment, but a withdrawn grant can no longer be spent by Redo", async () => {
  const t = await feralTable();
  const receive = { kind: "druid", action: { kind: "receiveInnervate", confirmed: true } } as const;
  await t.command(receive);
  const before = (await t.sheet()).play;
  await t.prowl(INNERVATE_SLOT);
  const cast = (await t.sheet()).play;
  expect(cast.spent).toEqual({ ...before.spent, [INNERVATE_SLOT]: 1 });
  expect(cast.druid?.shape?.spell).toBe("prowl");
  await t.reverse(false);
  expect((await t.sheet()).play).toEqual(before);
  await t.reverse(false);
  expect((await t.sheet()).play).toEqual(cast);
  await t.reverse(false);
  const redo = async () => (await t.entries(t.gm, { mine: 0, undone: "show" })).find(row => !row.reversal)?.correction;
  const offer = await redo();
  if (!offer?.ok) throw new Error(JSON.stringify(offer));
  const release = { kind: "druid", action: { kind: "releaseInnervate", at: before.innervate![0].at, confirmed: true } } as const;
  await t.command(release);
  expect(await redo()).toEqual({ ok: false, reason: "resource" });
  expect(await t.correct(t.table, offer.preview)).toMatchObject({ success: false });
  expect((await t.stored()).version).toBe(offer.preview.version);
  expect((await t.sheet()).play.druid?.shape).toBeUndefined();
});

test("a named reaction journals the Prowl it ended beside the slot, with one Undo and Redo", async () => {
  const t = await feralTable();
  await t.prowl();
  const prowling = (await t.sheet()).play;
  expect(prowling.druid?.shape?.spell).toBe("prowl");
  expect(await t.use(t.player)).toEqual({ success: true });
  const shielded = (await t.sheet()).play;
  expect(shielded.druid?.shape?.spell).toBeUndefined();
  expect(shielded.spent["slot:1"]).toBe(1);
  expect(await t.historyText(t.mira)).not.toMatch(/prowl|countedRound|druidChanges/i);
  await t.reverse(true);
  expect((await t.sheet()).play).toEqual(prowling);
  await t.reverse(true);
  expect((await t.sheet()).play).toEqual(shielded);
});

test("moving Prowl's slot keeps its linked Shield and form but reverses the same owner's later Parry", async () => {
  const t = await feralTable();
  await t.prowl();
  const anchor = (await t.entries(t.gm))[0].operationId;
  expect(await t.use(t.player)).toEqual({ success: true });
  await t.advance();
  expect(await t.use(t.player, { key: "parry", payment: dice })).toEqual({ success: true });
  await t.command({ kind: "restorePool", poolId: "slot:2", amount: 1 } as never);
  await t.command({ kind: "spendPool", poolId: "slot:2", amount: 1 } as never);
  const shielded = await t.rawPlay();
  const current = (await t.sheet()).play.druid?.shape;
  expect(current?.form).toBe("cat");
  expect(current?.spell).toBeUndefined();
  for (const kind of ["rewind", "redo"] as const) {
    const result = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`),
      t.gm.token).query({ kind }).expect(200);
    expect(result.text).not.toMatch(/keptFields|druid\/|prowl|countedRound/i);
    const review = result.body as RewindPreview;
    if (!review.ok) throw new Error(JSON.stringify(review));
    expect(review.preview.kept?.map(row => row.poolId)).toEqual(expect.arrayContaining(["slot:1", "slot:2"]));
    expect(await t.correct(t.table, review.preview)).toEqual({ success: true });
    const saved = await t.rawPlay();
    expect(saved.spent.dice ?? 0).toBe(kind === "rewind" ? 0 : 1);
    for (const pool of ["slot:1", "slot:2"]) {
      expect(saved.spent[pool]).toBe(1);
      expect(saved.spentAt?.[pool]).toBe(shielded.spentAt?.[pool]);
    }
    expect((await t.sheet()).play.druid?.shape).toEqual(current);
  }
});

async function legacyTable() {
  const t = await feralTable();
  const saved = () => readPcSheetRow(dnd5ePool, t.lin);
  // Recreate an existing board from before authority initialization with an unanchored private clock.
  const initial = await saved();
  await withTransaction(dnd5ePool, async connection => {
    const play = initial.play!;
    await storePcPlay(connection, t.lin, { ...play, druid: { ...play.druid!, sanctuary: true, clocks: [{ effect: "sanctuary", rounds: 9 }] } },
      { play: initial.playRevision, carry: initial.carryRevision });
    await connection.execute("UPDATE dnd5e.pc_sheets SET bound_encounter_id = NULL, bound_instance_id = NULL, authority_initialized_at = NULL WHERE entity_id = ?", [t.lin]);
  });
  return { ...t, saved };
}

test("first write on a running legacy board keeps the binding, clock anchor, payment and its Undo", async () => {
  const t = await legacyTable();
  const { saved } = t;
  const before = await t.sheet();
  expect(before.context.authority.kind).toBe("live");
  await t.prowl();
  const paid = await saved();
  expect(paid.binding).toEqual({ encounterId: t.encounterId, instanceId: LIN });
  expect(paid.playRevision).toBe(before.revisions.play + 1);
  expect(paid.play?.druid?.clocks).toContainEqual({ effect: "sanctuary", rounds: 9, countedRound: 1 });
  expect(paid.play?.druid?.shape?.spell).toBe("prowl");
  expect(paid.play?.spent["slot:2"]).toBe(1);
  expect(paid.spentAt["slot:2"]).toBe(paid.playRevision);
  await t.reverse(false);
  const undo = await saved();
  expect(undo.play).toEqual(enterDruidRound(before.play, 1));
  expect(undo.playRevision).toBe(paid.playRevision + 1);
  expect(undo.spentAt["slot:2"]).toBeUndefined();
  await t.reverse(false);
  expect((await saved()).play).toEqual(paid.play);
});

test("a correction that materializes the binding persists its stamped pool and anchored clock together", async () => {
  const t = await legacyTable();
  const before = await t.saved();
  const board = await t.stored();
  await withTransaction(dnd5ePool, async db => {
    const authority = await PcEncounterAuthority.open(db, t.campaign.id, { active: true, selected: t.encounterId }, board, [], false);
    authority.restorePools(t.lin, new Map([["slot:1", { spent: 1, at: 1 }]]));
    await authority.persist(db, board);
  });
  const after = await t.saved();
  expect(after.binding).toEqual({ encounterId: t.encounterId, instanceId: LIN });
  expect(after.playRevision).toBe(before.playRevision + 1);
  expect(after.play?.druid?.clocks).toContainEqual({ effect: "sanctuary", rounds: 9, countedRound: 1 });
  expect(after.play?.spent["slot:1"]).toBe(1);
  expect(after.spentAt["slot:1"]).toBe(1);
});

async function guardedTable() {
  const t = await reactionTable();
  const player = await t.join(t.mira);
  await t.advance();
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([t.lin]);
  const { runId } = JSON.parse(await t.historyText(t.gm)) as EncounterHistory;
  await t.send({ type: "setTempHp", values: { targetId: ORIN, tempHp: 17 } });
  const read = () => readPcSheetRow(dnd5ePool, t.orin);
  const row = await read();
  const { play } = druidFixture();
  const at = row.playRevision + 1;
  await storePcPlay(dnd5ePool, t.orin, { ...play, druid: {
    ...play.druid!, guardian: { at, beast }, shape: { form: "guardian", guardianAt: at, guardianTemp: true, hours: 1, worn: [] },
    clocks: [{ effect: "guardian", rounds: 1, countedRound: 0 }],
  } }, { play: at, carry: row.carryRevision });
  const turn = async (extra = false) => {
    const state = await t.stored();
    const advance = turnRequest(state, runId, [{ controllerUserIds, controllerRevision }]);
    return emitWithAck(player.socket, "encounter:request", encounterRequest(extra
      ? [advance, { type: "setTempHp", values: { targetId: ORIN, tempHp: 0 } }] : [advance],
    { encounterId: t.encounterId, baseVersion: state.version }));
  };
  const history = async () => {
    const text = await t.historyText(t.mira, { mine: 1, undone: "show" });
    expect(text).not.toMatch(/guardian|concentrationSaves|countedRound|buriedTurn|keptFields|druidChanges|beast/i);
    return (JSON.parse(text) as EncounterHistory).entries.find(entry => !entry.reversal)?.correction;
  };
  const change = async () => {
    const correction = await history();
    if (!correction?.ok) throw new Error(JSON.stringify(correction));
    expect(await t.correct(player, correction.preview)).toEqual({ success: true });
  };
  return { ...t, read, player, turn, change, history };
}

test("a player can undo the single save on another owner's sheet after a reviewed hit", async () => {
  const t = await guardedTable();
  const preview = (await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/damage-preview`), t.mira.token)
    .query({ campaignId: t.campaign.id, sourceId: LIN, targetIds: String(ORIN) }).expect(200)).body as DamagePreview;
  const { recipient, facts } = preview.recipients[0];
  if (!preview.source || facts.status === "known") throw new Error("The player's hit must use the other owner's table amount.");
  const values: DamageRequest = {
    encounterId: t.encounterId, runId: preview.runId, source: preview.source, actionSource: { kind: "combatant", instanceId: LIN },
    mode: "rolled", portions: [{ damageType: "fire", amount: 4 }], expression: "4",
    recipients: [{ recipient, share: "full", facts, settledAmount: 4 }],
  };
  expect(await emitWithAck(t.player.socket, "encounter:request", encounterRequest([{ type: "reviewDamage", values }],
    { encounterId: t.encounterId }))).toEqual({ success: true });
  const shape = async () => (await t.read()).play?.druid?.shape;
  expect((await shape())?.concentrationSaves).toEqual([10]);
  await t.change();
  expect((await shape())?.concentrationSaves).toBeUndefined();
  await t.change();
  expect((await shape())?.concentrationSaves).toEqual([10]);
});

test("the next owner's automatic Guardian expiry belongs to the triggering player's turn through Undo and Redo", async () => {
  const t = await guardedTable();
  // Enter round two. Orin's next start should then spend the last full round.
  await t.advance();
  await t.advance();
  await t.advance();
  await t.advance();
  const check = async (active: boolean) => {
    expect((await t.stored()).entityStates.find(row => row.instanceId === ORIN)?.tempHp).toBe(active ? 17 : 0);
    expect((await t.read()).play?.druid?.shape?.guardianTemp).toBe(active ? true : undefined);
  };
  await check(true);
  expect(await t.turn(true)).toMatchObject({ success: false });
  await check(true);
  expect(await t.turn()).toEqual({ success: true });
  await check(false);
  await t.change();
  await check(true);
  await t.change();
  await check(false);
  const offered = await t.history();
  if (!offered?.ok) throw new Error(JSON.stringify(offered));
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/controllers`), t.gm.token).send({ userIds: [t.sam.user.id] }).expect(200);
  expect(await t.history()).toMatchObject({ ok: false, reason: "unavailable" });
  expect(await t.correct(t.player, offered.preview)).toMatchObject({ success: false });
  await check(false);
});
