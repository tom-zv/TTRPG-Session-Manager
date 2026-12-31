import { expect, test } from "vitest";
import { druidFixture, id } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { INNERVATE_SLOT } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import { readPcSheetRow, storePcBuild, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { LIN, dice, reactionTable } from "../../fixtures/reactionTable.js";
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
  expect(cast.druid?.shape?.form).toBe("cat");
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

test("moving Prowl's slot keeps its form but reverses the same owner's later Shield and Parry", async () => {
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
  for (const kind of ["rewind", "redo"] as const) {
    const result = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`),
      t.gm.token).query({ kind }).expect(200);
    expect(result.text).not.toMatch(/keptFields|druid\/|prowl|countedRound/i);
    const review = result.body as RewindPreview;
    if (!review.ok) throw new Error(JSON.stringify(review));
    expect(review.preview.kept?.map(row => row.poolId)).toEqual(["slot:2"]);
    expect(await t.correct(t.table, review.preview)).toEqual({ success: true });
    const saved = await t.rawPlay();
    for (const pool of ["dice", "slot:1"]) expect(saved.spent[pool] ?? 0).toBe(kind === "rewind" ? 0 : 1);
    expect(saved.spent["slot:2"]).toBe(1);
    expect(saved.spentAt?.["slot:2"]).toBe(shielded.spentAt?.["slot:2"]);
    expect((await t.sheet()).play.druid?.shape).toEqual(current);
  }
});

async function legacyTable() {
  const t = await feralTable();
  const saved = () => readPcSheetRow(dnd5ePool, t.lin);
  // Recreate an existing board from before authority initialization.
  await dnd5ePool.execute("UPDATE dnd5e.pc_sheets SET bound_encounter_id = NULL, bound_instance_id = NULL, authority_initialized_at = NULL WHERE entity_id = ?", [t.lin]);
  return { ...t, saved };
}

test("first write on a running legacy board keeps the binding, payment and its Undo", async () => {
  const t = await legacyTable();
  const { saved } = t;
  const before = await t.sheet();
  expect(before.context.authority.kind).toBe("live");
  await t.prowl();
  const paid = await saved();
  expect(paid.binding).toEqual({ encounterId: t.encounterId, instanceId: LIN });
  expect(paid.playRevision).toBe(before.revisions.play + 1);
  expect(paid.play?.druid?.shape?.form).toBe("cat");
  expect(paid.play?.spent["slot:2"]).toBe(1);
  expect(paid.spentAt["slot:2"]).toBe(paid.playRevision);
  await t.reverse(false);
  const undo = await saved();
  expect(undo.play).toEqual(before.play);
  expect(undo.playRevision).toBe(paid.playRevision + 1);
  expect(undo.spentAt["slot:2"]).toBeUndefined();
  await t.reverse(false);
  expect((await saved()).play).toEqual(paid.play);
});

test("a correction that materializes the binding persists its stamped pool", async () => {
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
  expect(after.play?.spent["slot:1"]).toBe(1);
  expect(after.spentAt["slot:1"]).toBe(1);
});
