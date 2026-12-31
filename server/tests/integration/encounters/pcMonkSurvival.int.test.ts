import { reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { expect, test } from "vitest";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { focusId, held } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { encounterRequest } from "../../fixtures/encounters.js";
import { CAPTAIN, COPY, LIN, ORIN, reactionTable } from "../../fixtures/reactionTable.js";
import { asToken } from "../../support/http.js";
import { emitWithAck } from "../../support/socket.js";

async function survivor() {
  const t = await reactionTable();
  const original = await t.sheet();
  const build = held(18, "death", ["masteryDeath", "superior"]);
  await withTransaction(dnd5ePool, connection => storePcBuild(connection, t.lin, build, original.revisions.build + 1));
  const player = await t.join(t.mira);
  const send = (body: object) => asToken(t.http.post(t.path("/commands")), t.mira.token).send(body);
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 4, correction: true } });
  await send({ kind: "monk", action: "superior", option: "resist", expected: (await t.sheet()).revisions }).expect(200);
  const preview = async (targetIds = [LIN], account = t.mira) =>
    (await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/damage-preview`), account.token)
      .query({ campaignId: t.campaign.id, sourceId: CAPTAIN, targetIds: targetIds.join(",") }).expect(200)).body as DamagePreview;
  const request = (draft: DamagePreview, amount: number, choice?: DamagePreview["recipients"][number]["masteryOffer"]) => {
    const { encounterId, runId, version, recipients, source } = draft;
    if (!source) throw new Error("Missing source");
    const values: DamageRequest = {
      encounterId, runId, source, actionSource: { kind: "combatant", instanceId: CAPTAIN },
      mode: "resolved", amount, expression: String(amount),
      recipients: recipients.map(({ recipient, facts, masteryOffer }) => {
        if (facts.status !== "known") throw new Error("Expected known defenses");
        const mastery = choice ?? masteryOffer;
        return { recipient, facts, share: "full", ...(mastery && { mastery }) };
      }),
    };
    return encounterRequest([{ type: "reviewDamage", values }], { encounterId, baseVersion: version });
  };
  const submit = (payload: unknown, client = player) => emitWithAck(client.socket, "encounter:request", payload);
  const change = async (id: string, kind: "rewind" | "redo") => {
    const { body } = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${id}/rewind-preview`), t.gm.token)
      .query({ kind }).expect(200);
    const review = body as RewindPreview;
    if (!review.ok) throw new Error(JSON.stringify(body));
    expect(await t.correct(t.table, review.preview)).toEqual({ success: true });
  };
  return { ...t, player, sendSheet: send, preview, request, submit, change };
}

test("a player's reviewed hit reverses another owner's automatic Monk save without exposing or editing their sheet", async () => {
  const t = await reactionTable();
  const owner = await t.sheet(t.sam, t.orin);
  await withTransaction(dnd5ePool, connection => storePcBuild(connection, t.orin, held(3, "shadow", ["darkness"]), owner.revisions.build + 1));
  const read = () => t.sheet(t.sam, t.orin);
  await asToken(t.http.post(t.path("/commands", t.orin)), t.sam.token)
    .send({ kind: "monk", action: "darkness", option: "cast", expected: (await read()).revisions }).expect(200);
  const player = await t.join(t.mira);
  await t.advance();
  const draft = (await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/damage-preview`), t.mira.token)
    .query({ campaignId: t.campaign.id, sourceId: LIN, targetIds: String(ORIN) }).expect(200)).body as DamagePreview;
  const { recipient, facts } = draft.recipients[0];
  if (!draft.source || facts.status !== "settled") throw new Error("Expected table damage for someone else's character");
  const values: DamageRequest = {
    encounterId: t.encounterId, runId: draft.runId, source: draft.source, actionSource: { kind: "combatant", instanceId: LIN },
    mode: "rolled", portions: [{ damageType: "fire", amount: 4 }], expression: "4",
    recipients: [{ recipient, share: "full", facts, settledAmount: 4 }],
  };
  expect(await emitWithAck(player.socket, "encounter:request", encounterRequest([{ type: "reviewDamage", values }],
    { encounterId: t.encounterId, baseVersion: draft.version }))).toEqual({ success: true });
  const action = (await t.entries(t.mira))[0].operationId;
  for (const direction of ["undo", "redo"] as const) {
    const current = await read();
    expect(current.play.monk?.effects[0].concentrationSaves).toEqual(direction === "undo" ? [10] : undefined);
    expect(current.play.spent[focusId]).toBe(1);
    const entry = (await t.entries(t.mira)).find(row => row.operationId === action)!;
    expect(JSON.stringify(entry)).not.toMatch(/Darkness|monk|keptFields|concentrationSaves|castAt/i);
    if (!entry.correction?.ok) throw new Error(JSON.stringify(entry.correction));
    expect(entry.correction.preview.kind).toBe(direction);
    expect(await t.correct(player, entry.correction.preview)).toEqual({ success: true });
  }
  expect((await read()).play.monk?.effects[0].concentrationSaves).toEqual([10]);
});

test("5 HP and 4 temporary HP take exactly 9 in one private paid replacement with replay, Rewind and Redo", async () => {
  const t = await survivor();
  const before = await t.sheet();
  const hit = await t.preview();
  expect(hit.recipients[0].masteryOffer).toEqual({ ...before.revisions, threshold: 9 });
  const payload = t.request(hit, 9);
  expect(await t.submit(payload)).toEqual({ success: true });
  const alive = await t.sheet();
  expect(alive.vitals).toMatchObject({ currentHp: 1, tempHp: 0 });
  expect(alive.play.spent[focusId]).toBe(4);
  expect(alive.revisions.play).toBe(before.revisions.play + 1);
  expect(alive.calculated.defenses.resist).toHaveLength(12);
  expect(alive.play.monk?.last?.name).toBe("Mastery of Death");
  await t.player.waitForVersion(hit.version + 1);
  expect(t.player.state.entityStates[LIN]).toMatchObject({ currentHp: 1, tempHp: 0, inGrave: false });
  expect(reactionSpent(t.player.state, LIN)).toBe(false);
  expect(t.player.state.entityStates[COPY].currentHp).toBe(20);
  expect(JSON.stringify(t.player.operations.at(-1))).not.toMatch(/mastery|focus|threshold|superior/i);
  expect(await t.historyText(t.sam)).not.toMatch(/mastery|focus|threshold|superior/i);
  expect(await t.submit(payload)).toEqual({ success: true });
  expect((await t.sheet()).revisions).toEqual(alive.revisions);
  expect((await t.stored()).version).toBe(hit.version + 1);
  const entry = (await t.entries(t.gm, { mine: 0 }))[0];
  await t.change(entry.operationId, "rewind");
  const restored = await t.sheet();
  expect(restored.vitals).toMatchObject({ currentHp: 5, tempHp: 4 });
  expect(restored.play).toEqual(before.play);
  await t.change(entry.operationId, "redo");
  const redone = await t.sheet();
  expect(redone.vitals).toMatchObject({ currentHp: 1, tempHp: 0 });
  expect(redone.play).toEqual(alive.play);
});

test("at 1 HP an overkill hit can use Mastery again and Undo still restores Focus without inventing a heal", async () => {
  const t = await survivor();
  expect(await t.submit(t.request(await t.preview(), 9))).toEqual({ success: true });
  const alive = await t.sheet();
  expect(await t.submit(t.request(await t.preview(), 38))).toEqual({ success: true });
  const again = await t.sheet();
  expect(again.vitals).toEqual(alive.vitals);
  expect(again.play.spent[focusId]).toBe(5);
  const entry = (await t.entries(t.mira, { mine: 0 }))[0];
  if (!entry.correction?.ok) throw new Error(JSON.stringify(entry.correction));
  expect(await t.correct(t.player, entry.correction.preview)).toEqual({ success: true });
  expect((await t.sheet()).play).toEqual(alive.play);
  expect((await t.sheet()).vitals).toEqual(alive.vitals);
});

test("the GM can resolve two Monks in one hit, with independent costs and one Rewind", async () => {
  const t = await survivor();
  const orin = await t.sheet(t.gm, t.orin);
  await withTransaction(dnd5ePool, connection => storePcBuild(connection, t.orin,
    held(11, "death", ["masteryDeath"]), orin.revisions.build + 1));
  const both = await t.preview([LIN, ORIN], t.gm);
  expect(both.recipients.map(row => row.masteryOffer?.threshold)).toEqual([9, 20]);
  const changed = structuredClone(both);
  changed.recipients[1].masteryOffer!.play++;
  expect(await t.submit(t.request(changed, 20), t.table)).toMatchObject({ success: false });
  expect((await t.sheet()).vitals.currentHp).toBe(5);
  expect((await t.sheet()).play.spent[focusId]).toBe(3);
  expect(await t.submit(t.request(both, 20), t.table)).toEqual({ success: true });
  const lin = await t.sheet();
  const second = await t.sheet(t.gm, t.orin);
  expect([lin.vitals.currentHp, second.vitals.currentHp]).toEqual([1, 1]);
  expect([lin.play.spent[focusId], second.play.spent[focusId]]).toEqual([4, 1]);
  const entry = (await t.entries(t.gm, { mine: 0 }))[0];
  await t.change(entry.operationId, "rewind");
  expect((await t.sheet()).play.spent[focusId]).toBe(3);
  expect((await t.sheet(t.gm, t.orin)).play).toEqual(orin.play);
  await t.change(entry.operationId, "redo");
  expect((await t.sheet()).play).toEqual(lin.play);
  expect((await t.sheet(t.gm, t.orin)).play).toEqual(second.play);
});

test("neither a sheet command, a forged outcome, a copy, an outsider nor a nonlethal or stale hit may spend Focus", async () => {
  const t = await survivor();
  const other = await t.join(t.sam);
  const before = await t.sheet();
  const draft = await t.preview();
  const offer = draft.recipients[0].masteryOffer!;
  await t.sendSheet({ kind: "monk", action: "masteryDeath", option: "prevent", incoming: 9, expected: before.revisions }).expect(409);
  const raw = encounterRequest([{ type: "damage", values: { targetId: LIN, amount: 25, stayAtOne: true } }],
    { encounterId: t.encounterId, baseVersion: draft.version });
  expect(await t.submit(raw)).toMatchObject({ success: false });
  expect((await t.preview([LIN], t.sam)).recipients[0]).not.toHaveProperty("masteryOffer");
  expect(await t.submit(t.request(draft, 10), other)).toMatchObject({ success: false });
  const copy = await t.preview([COPY], t.gm);
  expect(copy.recipients[0]).not.toHaveProperty("masteryOffer");
  expect(await t.submit(t.request(copy, 40, offer), t.table)).toMatchObject({ success: false });
  expect(await t.submit(t.request(draft, 8))).toMatchObject({ success: false });
  expect(await t.submit(t.request(draft, 8, { ...offer, threshold: 8 }))).toMatchObject({ success: false });
  expect((await t.sheet()).play).toEqual(before.play);
  expect((await t.stored()).version).toBe(draft.version);
  await t.sendSheet({ kind: "spendPool", poolId: focusId, amount: 15, expected: before.revisions }).expect(200);
  expect(await t.submit(t.request(draft, 10))).toMatchObject({ success: false });
  const empty = await t.preview();
  expect(empty.recipients[0]).not.toHaveProperty("masteryOffer");
  expect(await t.submit(t.request(empty, 8))).toEqual({ success: true });
  const ordinary = await t.sheet();
  expect(ordinary.vitals).toMatchObject({ currentHp: 1, tempHp: 0 });
  expect(ordinary.play.spent[focusId]).toBe(18);
  expect(ordinary.play.monk?.last?.grant).toBe("superior");
});

test("a share below the threshold and a changed board both void consent, and an unselected offer never auto-spends", async () => {
  const t = await survivor();
  const draft = await t.preview();
  const partial = t.request(draft, 17);
  const event = partial.requestedEvents[0];
  if (event.type !== "reviewDamage") throw new Error("Missing private review");
  event.values.recipients[0].share = "half";
  expect(await t.submit(partial)).toMatchObject({ success: false });
  await t.send({ type: "setCurrentHp", values: { targetId: COPY, hp: 7 } });
  expect(await t.submit(t.request(draft, 9))).toMatchObject({ success: false });
  const declined = await t.preview();
  delete declined.recipients[0].masteryOffer;
  expect(await t.submit(t.request(declined, 9))).toEqual({ success: true });
  const down = await t.sheet();
  expect(down.vitals).toMatchObject({ currentHp: 0, tempHp: 0 });
  expect(down.play.spent[focusId]).toBe(3);
  expect(down.calculated.defenses.resist).toEqual([]);
  expect((await t.preview([LIN], t.gm)).recipients[0]).not.toHaveProperty("masteryOffer");
});
