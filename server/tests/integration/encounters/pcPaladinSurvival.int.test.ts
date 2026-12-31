import { reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { expect, test } from "vitest";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { knight, PALADIN_ID } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { storePcBuild, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { encounterRequest } from "../../fixtures/encounters.js";
import { CAPTAIN, COPY, LIN, reactionTable } from "../../fixtures/reactionTable.js";
import { withRider } from "../../fixtures/spellRiders.js";
import { asToken } from "../../support/http.js";
import { emitWithAck } from "../../support/socket.js";

async function ancients() {
  const t = await reactionTable();
  const original = await t.sheet();
  const { build } = knight(15, "ancients");
  const play = { ...original.play, paladin: { owner: PALADIN_ID, spells: [
    { name: "Aura of Life", detail: "Aura", rounds: 10, focus: true, revision: 1 },
  ] } };
  await withTransaction(dnd5ePool, async connection => {
    await storePcBuild(connection, t.lin, build, original.revisions.build + 1);
    await storePcPlay(connection, t.lin, play, { play: original.revisions.play + 1, carry: 0 });
  });
  const player = await t.join(t.mira);
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 4, correction: true } });
  const preview = async (targetId = LIN, account = t.mira) =>
    (await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/damage-preview`), account.token)
      .query({ campaignId: t.campaign.id, sourceId: CAPTAIN, targetIds: String(targetId) }).expect(200)).body as DamagePreview;
  const request = ({ encounterId, runId, version, recipients, source }: DamagePreview, amount: number) => {
    const { recipient, facts, masteryOffer } = recipients[0];
    if (facts.status !== "known" || !source || !masteryOffer) throw new Error("Expected a visible, payable Sentinel");
    const values: DamageRequest = { encounterId, runId, source, actionSource: { kind: "combatant", instanceId: CAPTAIN },
      mode: "resolved", amount, expression: String(amount), recipients: [{ recipient, facts, share: "full", mastery: masteryOffer }] };
    return encounterRequest([{ type: "reviewDamage", values }], { encounterId, baseVersion: version });
  };
  const submit = (payload: unknown) => emitWithAck(player.socket, "encounter:request", payload);
  return { ...t, player, preview, request, submit };
}

test("the bound Ancients Paladin survives one reviewed hit with one cost, one Concentration save and a reversible HP gain", async () => {
  const t = await ancients();
  const before = await t.sheet();
  const hit = await t.preview();
  expect(hit.recipients[0].masteryOffer).toEqual({ ...before.revisions, threshold: 9, sentinel: { maxHp: 20, regain: 19 } });
  expect((await t.preview(COPY, t.gm)).recipients[0]).not.toHaveProperty("masteryOffer");
  expect((await t.preview(LIN, t.sam)).recipients[0]).not.toHaveProperty("masteryOffer");
  const payload = t.request(hit, 24);
  expect(await t.submit(payload)).toEqual({ success: true });
  const alive = await t.sheet();
  expect(alive.vitals).toMatchObject({ currentHp: 20, tempHp: 0 });
  expect(alive.play.spent).toMatchObject({ sentinel: 1 });
  expect(alive.play.paladin?.spells?.[0].saves).toEqual([12]);
  expect(alive.revisions.play).toBe(before.revisions.play + 1);
  expect((await t.preview()).recipients[0]).not.toHaveProperty("masteryOffer");
  await t.player.waitForVersion(hit.version + 1);
  expect(t.player.state.entityStates[LIN]).toMatchObject({ currentHp: 20, inGrave: false });
  expect(reactionSpent(t.player.state, LIN)).toBe(false);
  expect(JSON.stringify(t.player.operations.at(-1))).not.toMatch(/sentinel|threshold|Aura of Life/i);
  expect(await t.historyText(t.sam)).not.toMatch(/sentinel|threshold|Aura of Life/i);
  expect(await t.submit(payload)).toEqual({ success: true });
  expect((await t.sheet()).revisions).toEqual(alive.revisions);
  const action = (await t.entries(t.mira))[0].operationId;
  for (const kind of ["undo", "redo"] as const) {
    const entry = (await t.entries(t.mira)).find(row => row.operationId === action)!;
    if (!entry.correction?.ok) throw new Error(JSON.stringify(entry.correction));
    expect(entry.correction.preview.kind).toBe(kind);
    expect(await t.correct(t.player, entry.correction.preview)).toEqual({ success: true });
    const seen = await t.sheet();
    const expected = kind === "undo" ? before : alive;
    expect(seen.play).toEqual(expected.play);
    expect(seen.vitals).toEqual(expected.vitals);
  }
});

test("Chill Touch invalidates an earlier Sentinel offer but still lets the Paladin drop to one without regaining HP", async () => {
  const t = await ancients();
  const stale = await t.preview();
  encounterEngineManager.discardEngine(t.encounterId);
  await snapshots.saveSnapshot(t.encounterId, withRider(await t.stored(), "chillTouch"));
  expect(await t.submit(t.request(stale, 9))).toMatchObject({ success: false });
  const hit = await t.preview();
  expect(hit.recipients[0].masteryOffer?.sentinel?.regain).toBe(0);
  expect(await t.submit(t.request(hit, 9))).toEqual({ success: true });
  const alive = await t.sheet();
  expect(alive.vitals).toMatchObject({ currentHp: 1, tempHp: 0 });
  expect(alive.play.spent).toMatchObject({ sentinel: 1 });
});

test("insufficient, outright lethal, forged and stale Sentinel decisions apply no part of the hit", async () => {
  const t = await ancients();
  const hit = await t.preview();
  const before = await t.sheet();
  for (const amount of [8, 29]) expect(await t.submit(t.request(hit, amount))).toMatchObject({ success: false });
  const forged = structuredClone(hit);
  forged.recipients[0].masteryOffer!.sentinel!.regain++;
  expect(await t.submit(t.request(forged, 9))).toMatchObject({ success: false });
  expect(await t.submit(encounterRequest([{ type: "damage", values: { targetId: LIN, amount: 9, stayAtOne: { regain: 19 } } }],
    { encounterId: hit.encounterId, baseVersion: hit.version }))).toMatchObject({ success: false });
  expect((await t.sheet()).revisions).toEqual(before.revisions);
  await asToken(t.http.post(t.path("/commands")), t.mira.token).send({
    kind: "spendPool", poolId: "sentinel", amount: 1, expected: before.revisions,
  }).expect(200);
  expect(await t.submit(t.request(hit, 9))).toMatchObject({ success: false });
  expect((await t.sheet()).vitals).toEqual(before.vitals);
});
