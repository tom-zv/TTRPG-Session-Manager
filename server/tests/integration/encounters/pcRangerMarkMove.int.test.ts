import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { addEntity } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { applied, hunt, mark, slot, spent, type Cast } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";

const NOTHING = "no mark to move";
const LATER = "later turn";
const TURN = "on the caster's turn";

type Hunt = Awaited<ReturnType<typeof hunt>>;

/** A board on which the caster has marked the goblin. */
async function marked(app: Hunt, older = false) {
  const t = await app.table();
  const { calculated, revisions } = await app.read();
  const spell = calculated.spells.find(row => row.id === "older");
  const command: Cast = older && spell ? { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: slot(1), expected: revisions } : await t.free();
  expect(await t.cast(command)).toEqual({ success: true });
  const [first] = await t.marks();
  const drops = async () => (await t.effects())?.markDrops ?? [];
  const move = async (quarryId = t.ogre, change: object = {}, version?: number, gm = false) =>
    t.send([{ type: "moveMark", values: { targetId: 0, applicationId: first.id, quarryId, spends: await t.takes(), ...change } }], version, gm);
  const gm = (event: DnD5eEncounterEvent | DnD5eEncounterEvent[]) => t.board.send(event);
  const hit = (targetId = t.goblin, amount = 50) => gm({ type: "damage", values: { targetId, amount } });
  const hp = (targetId: number, value: number) => gm({ type: "setCurrentHp", values: { targetId, hp: value } });
  const on = async () => (await t.marks()).filter(row => row.cast).flatMap(row => row.recipients.map(({ instanceId }) => instanceId));
  /** Moves nothing on the board or the sheet. */
  const stays = (error: string | RegExp, quarryId?: number, change?: object, version?: number, asGm?: boolean) =>
    t.refused(() => move(quarryId, change, version, asGm), error);
  const latest = async (asGm = false) => (await t.history(asGm)).find(row => row.reversal === null)!;
  return { ...t, first, drops, move, gm, hit, hp, on, stays, latest };
}

const older = async () => {
  const app = await hunt();
  await app.hold({ id: "older", name: "My quarry", spellId: app.printing(mark, "PHB") });
  return app;
};

describe.skipIf(!existsSync(pinnedData))("moving Hunter's Mark to a new quarry", () => {
  test("after the quarry drops the same spell moves at once, with its clock and focus and without a payment", async () => {
    // From level 13 damage would ask for no check, and one has to be due here.
    const app = await hunt({ level: 12 });
    const t = await marked(app);
    await t.stays(NOTHING);
    await t.hit(t.ogre, 9);
    await t.stays(NOTHING);
    // Missing HP on the quarry is no drop, and neither is a hit on someone else.
    await t.hit(t.goblin, 9);
    await t.stays(NOTHING);
    await t.gm({ type: "damage", values: { targetId: 0, amount: 1 } });
    const [check] = (await t.effects())!.pending;
    expect(check).toMatchObject({ reason: "concentration", applicationId: t.first.id });
    await t.hit(t.goblin, 1);
    const sheet = await app.read();
    const other = await createPlayer();
    await campaignService.addMember(app.campaign.id, other.user.id);
    const viewer = await scriptedEncounterClient(await t.connect("/encounter", other.token), t.encounterId, "other");
    const seen: EncounterOperation[] = [];
    viewer.socket.on("encounter:operation", (operation: EncounterOperation) => seen.push(operation));
    const { version } = await t.stored();
    expect(await t.move()).toEqual({ success: true });
    const [now] = await t.marks();
    expect(now).toEqual({ ...t.first, revision: now.revision, recipients: [{ ...t.first.recipients[0], instanceId: t.ogre }] });
    expect((await t.stored()).entityStates[0].isConcentrating).toBe(true);
    expect((await t.effects())!.pending).toEqual([check]);
    expect(await t.drops()).toEqual([]);
    // Nothing is paid. The mark's die on the sheet is for the new quarry.
    const hits = sheet.calculated.hits?.map(row => row.on ? { ...row, on: { id: t.ogre, name: "Ogre" } } : row);
    expect(hits).toContainEqual(expect.objectContaining({ on: { id: t.ogre, name: "Ogre" } }));
    expect({ ...await app.read(), context: null }).toEqual({ ...sheet, context: null, calculated: { ...sheet.calculated, hits } });
    // The same request again, and another one on the new board.
    await t.stays("Review the current board", undefined, {}, version);
    await t.stays(NOTHING, t.goblin);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].appliedEvents.map(event => event.type)).toEqual(["setSpend", "effectChange"]);
    expect(JSON.stringify(seen)).not.toMatch(/"type":"moveMark"|"command"|poolId|payment|spellId|sourceId|Favored|Ranger|slot:/);
    expect(await t.latest()).toMatchObject({ summary: "Hunter's Mark moved (Bonus Action)", affected: [{ name: "Ogre" }] });
  });

  test("a move takes the bonus action of its turn with it, and one Undo gives both back", async () => {
    const t = await marked(await hunt());
    const bonus = async () => Object.entries((await t.stored()).spends ?? {}).filter(([key]) => key.includes(":bonus:")).map(([, { on }]) => on);
    await t.hit();
    const stale = await t.takes();
    await t.gm({ type: "setSpend", values: { targetId: 0, used: true, kind: stale.kind, seen: stale.seen } });
    await t.stays("Something else took the bonus action meanwhile", undefined, { spends: stale });
    await t.stays("Something else took", undefined, { spends: await t.takes("action") });
    const before = await bonus();
    expect(await t.move()).toEqual({ success: true });
    expect(await bonus()).toEqual([...before, mark]);
    await t.correct();
    expect([await t.on(), await bonus()]).toEqual([[t.goblin], before]);
  });

  test("the older printing waits for a later turn of its caster, also after a missed one", async () => {
    const app = await older();
    const t = await marked(app, true);
    expect(await t.marks()).toMatchObject([applied(t.goblin, 60, "older")]);
    await t.hit();
    await t.stays(LATER);
    await t.stays(LATER, undefined, {}, undefined, true);
    await t.advance();
    await t.stays(TURN);
    // The round comes round to the caster, who lets that turn go by.
    for (let turn = 0; turn < 2; turn++) await t.advance();
    await t.advance();
    await t.stays(TURN);
    await t.advance();
    await t.advance();
    const [{ clock }] = await t.marks();
    expect(clock!.remaining).toBe(598);
    expect(await t.move()).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([{ id: t.first.id, clock: { ...clock }, recipients: [{ instanceId: t.ogre }] }]);
  });

  test("a fall keeps its turn until the hit is undone, so the older mark cannot move on the restored turn", async () => {
    const t = await marked(await older(), true);
    await t.advance();
    const turn = (await t.latest(true)).operationId;
    const undoTurn = async () => (await t.history(true)).find(row => row.operationId === turn)!.correction;
    await t.hit();
    expect(await t.drops()).toHaveLength(1);
    expect(await undoTurn()).toMatchObject({ ok: false, reason: "dependency" });
    await t.correct(true);
    expect(await t.drops()).toEqual([]);
    expect(await undoTurn()).toMatchObject({ ok: true });
  });

  test("an extra turn is a later one, and a shared turn is the same one for everyone in it", async () => {
    const app = await older();
    const t = await marked(app, true);
    const roster = async (command: object) =>
      t.gm({ type: "roster", values: { expectedVersion: (await t.stored()).version, command } } as DnD5eEncounterEvent);
    await roster({ type: "addTurn", instanceId: 0, initiative: null });
    await t.hit();
    await t.stays(LATER);
    for (let turn = 0; turn < 3; turn++) await t.advance();
    expect((await t.stored()).currentRound).toBe(1);
    expect(await t.move()).toEqual({ success: true });
    await t.correct();
    for (let turn = 0; turn < 3; turn++) await t.advance();
    await roster({ type: "removeTurn", instanceId: 0 });
    await roster({ type: "group", memberIds: [0, t.goblin], name: "Hunters", rollerId: 0 });
    await t.advance();
    expect(await t.move()).toEqual({ success: true });
    // It fell on the turn that the caster shares.
    await t.hit(t.ogre);
    await t.hp(t.goblin, 5);
    await t.stays(LATER, t.goblin);
    await t.advance();
    await t.advance();
    expect(await t.move(t.goblin)).toEqual({ success: true });
  });

  test("the revised printing still needs the caster's own turn", async () => {
    const t = await marked(await hunt());
    await t.advance();
    await t.hit();
    await t.stays(TURN);
    await t.advance();
    await t.advance();
    expect(await t.move()).toEqual({ success: true });
  });

  test("only an actual fall of the marked creature to 0 HP counts, and healing does not take it back", async () => {
    const app = await hunt();
    const t = await marked(app);
    // Out of sight, in the Grave alive, or in reserve is not at 0 HP.
    await t.gm({ type: "setHidden", values: { targetId: t.goblin, hidden: true } });
    await t.stays(NOTHING);
    await t.gm({ type: "setHidden", values: { targetId: t.goblin, hidden: false } });
    await t.gm({ type: "moveToGrave", values: { targetId: t.goblin } });
    await t.stays(NOTHING);
    await t.gm({ type: "restoreFromGrave", values: { targetId: t.goblin, hp: 10 } });
    // Another goblin of the same kind falls.
    const { templateId } = (await t.stored()).entityStates.find(row => row.instanceId === t.goblin)!;
    const twin = (await t.stored()).nextInstanceId;
    await t.gm(addEntity(templateId));
    await t.hit(twin);
    await t.stays(NOTHING);
    // A correction by the GM is a fall too.
    await t.hp(t.goblin, 0);
    await t.gm({ type: "heal", values: { targetId: t.goblin, amount: 4 } });
    await t.stays(NOTHING, t.goblin);
    expect(await t.move()).toEqual({ success: true });
    // Healed, it is a creature like any other when the new quarry falls.
    await t.hit(t.ogre);
    expect(await t.move(t.goblin)).toEqual({ success: true });
    // Taken off the board, the quarry takes the spell with it, as every effect on it. A newcomer is nobody's quarry.
    await t.hit(t.goblin);
    await t.gm({ type: "removeEntity", values: { instanceId: t.goblin } });
    expect(await t.drops()).toEqual([]);
    await t.gm(addEntity(templateId));
    await t.stays(NOTHING);
  });

  test("an automatic burial keeps the spell to move, and the player gets no say over the Grave", async () => {
    const t = await marked(await hunt());
    await t.gm({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" }, visibility: { monsterHp: "hidden" } } } });
    await t.owner.send({ type: "damage", values: { targetId: t.goblin, amount: 10 } });
    expect((await t.stored()).entityStates.find(row => row.instanceId === t.goblin)).toMatchObject({ inGrave: true, currentHp: 0 });
    expect((await t.latest()).summary).toBe("Damage, Moved to grave");
    expect(await t.move()).toEqual({ success: true });
    // The old quarry is in the Grave on both sides of the player's own Undo.
    const after = await t.marks();
    await t.correct();
    expect(await t.on()).toEqual([t.goblin]);
    await t.correct();
    expect(await t.marks()).toEqual(after);
    await t.refused(() => t.send([{ type: "restoreFromGrave", values: { targetId: t.goblin, hp: 1 } }]), "Not authorized");
    await t.correct();
    await t.correct(true); // Nothing else is left to redo, so the GM takes the hit back.
  });

  test("a hidden quarry, or one whose HP players do not see, tells the player nothing", async () => {
    const t = await marked(await hunt());
    await t.gm({ type: "setHidden", values: { targetId: t.goblin, hidden: true } });
    const quiet = await t.move();
    await t.hit();
    expect(await t.move()).toEqual(quiet);
    await t.gm({ type: "setHidden", values: { targetId: t.goblin, hidden: false } });
    await t.gm({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "hidden" } } } });
    expect(await t.move()).toEqual(quiet);
    expect(await t.move(t.ogre, {}, undefined, true)).toEqual({ success: true });
    expect(await t.on()).toEqual([t.ogre]);
    const run = await actionModel.currentRun(t.encounterId, dnd5ePool);
    const move = (await actionModel.listAfter(run!, 0, dnd5ePool)).at(-1)!;
    expect(move.participants).toEqual(expect.arrayContaining([
      expect.objectContaining({ instanceId: t.goblin, publicName: "Goblin", role: "creature" }),
      expect.objectContaining({ instanceId: t.ogre, publicName: "Ogre", role: "creature" }),
    ]));
  });

  test("a wrong mark, copy, caster or quarry and lost control move nothing", async () => {
    const app = await hunt({ second: true });
    const t = await marked(app);
    await t.hit();
    await t.gm({ type: "effect", values: { type: "apply", source: 1, preset: { name: mark, concentration: true }, targets: [{ instanceId: t.goblin }] } });
    const namesake = (await t.marks()).find(row => !row.cast)!;
    await t.stays(NOTHING, undefined, { applicationId: namesake.id });
    await t.stays(/bound copy/, undefined, { targetId: 1 });
    await t.stays(/bound copy/, undefined, { targetId: 1, applicationId: namesake.id });
    for (const quarryId of [0, 99]) await t.stays("Not authorized", quarryId);
    await t.stays("Not authorized", t.ogre, { targetId: t.goblin });
    for (const forged of [{ command: {} }, { quarryId: undefined }, { free: true }, { spends: undefined }]) await t.stays("Invalid DnD5e event", t.ogre, forged);
    await t.stays("Invalid DnD5e event", t.ogre, { applicationId: "1" });
    await t.gm({ type: "setHidden", values: { targetId: t.ogre, hidden: true } });
    await t.stays("Not authorized");
    await t.gm({ type: "setHidden", values: { targetId: t.ogre, hidden: false } });
    // Two of them in one request, or one beside another change.
    const both: DnD5eEncounterEvent = { type: "moveMark", values: { targetId: 0, applicationId: t.first.id, quarryId: t.ogre, spends: await t.takes() } };
    await t.refused(() => t.send([both, both]), "Review the current board");
    await t.refused(() => t.send([both, { type: "damage", values: { targetId: t.ogre, amount: 1 } }]), "Review the current board");
    expect(await t.move()).toEqual({ success: true });
    const entry = (await t.latest()).correction;
    if (!entry?.ok) throw new Error(JSON.stringify(entry));
    await asToken(app.http.put(`/api/dnd5e/entities/${app.id}/controllers`), app.gm.token).send({ userIds: [] }).expect(200);
    const now = await t.stored();
    expect(await t.move(t.goblin)).toMatchObject({ success: false });
    expect(await t.send([{ type: "history", values: entry.preview }], entry.preview.version)).toMatchObject({ success: false });
    expect(await t.stored()).toEqual(now);
  });

  test("the GM's edits of the focus decide: no focus or another caster cannot move it, the first caster again can", async () => {
    const t = await marked(await hunt());
    await t.hit();
    const edit = async (values: object) => {
      const app = (await t.marks()).find(row => row.id === t.first.id)!;
      await t.gm({ type: "effect", values: { type: "edit", applicationId: app.id, revision: app.revision, ...values } } as DnD5eEncounterEvent);
    };
    await edit({ overrides: { concentration: false } });
    await t.stays(NOTHING);
    await edit({ overrides: { concentration: true } });
    await edit({ source: t.ogre });
    await t.stays(NOTHING);
    await t.stays(/bound copy/, t.goblin, { targetId: t.ogre }, undefined, true);
    await edit({ source: 0 });
    // Its own words and length are the GM's, and move along.
    await edit({ overrides: { reminders: [{ context: "active", text: "Once more." }], duration: { kind: "rounds", count: 7, anchor: "target", boundary: "end" } } });
    expect(await t.move()).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([{ cast: { name: "huntersMark" }, snapshot: { reminders: [{ text: "Once more." }] },
      recipients: [{ instanceId: t.ogre, clock: { instanceId: t.ogre, remaining: 7 } }] }]);
  });

  test("a new cast, lost focus and the end of its time leave nothing to move, and a new cast needs a fall of its own", async () => {
    const t = await marked(await hunt());
    await t.hit();
    expect(await t.cast(await t.paying(1), t.ogre)).toEqual({ success: true });
    expect(await t.drops()).toEqual([]);
    await t.stays(NOTHING, t.goblin);
    const [second] = await t.marks();
    await t.hp(t.goblin, 5);
    await t.stays(NOTHING, t.goblin, { applicationId: second.id });
    await t.hit(t.ogre);
    await t.stays(NOTHING, t.goblin);
    await t.gm({ type: "effect", values: { type: "edit", applicationId: second.id, revision: second.revision,
      overrides: { duration: { kind: "rounds", count: 1, anchor: "source", boundary: "start" } } } } as DnD5eEncounterEvent);
    for (let turn = 0; turn < 3; turn++) await t.advance();
    expect(await t.marks()).toEqual([]);
    await t.stays(NOTHING, t.goblin, { applicationId: second.id });
    await t.correct(true);
    // Back before that turn began, the mark is still there. A fall of the caster ends it.
    expect(await t.on()).toEqual([t.ogre]);
    await t.gm({ type: "damage", values: { targetId: 0, amount: 999 } });
    expect([await t.marks(), await t.drops()]).toEqual([[], []]);
  });

  test("Undo of the hit restores the HP and closes the move, but never from under a move that was made", async () => {
    const t = await marked(await hunt());
    const undo = async (operationId: string) => (await t.history(true)).find(row => row.operationId === operationId)!.correction;
    await t.hit();
    const hit = (await t.latest(true)).operationId;
    await t.correct(true);
    expect((await t.stored()).entityStates.find(row => row.instanceId === t.goblin)!.currentHp).toBe(10);
    await t.stays(NOTHING);
    await t.correct(true);
    expect(await t.move()).toEqual({ success: true });
    expect(await undo(hit)).toMatchObject({ ok: false, reason: "dependency" });
    await t.correct();
    // Turns that pass and hits on the caster do not bind the hit. The clock is not its business.
    await t.advance();
    await t.advance();
    await t.advance();
    await t.gm({ type: "damage", values: { targetId: 0, amount: 1 } });
    const left = await t.marks();
    expect(await undo(hit)).toMatchObject({ ok: true });
    const correction = await undo(hit);
    if (!correction?.ok) throw new Error("refused");
    expect(await t.send([{ type: "history", values: correction.preview }], correction.preview.version, true)).toEqual({ success: true });
    expect([await t.marks(), await t.drops()]).toEqual([left, []]);
  });

  test("one Rewind and its Redo agree with the single steps back, and the cast's own payment follows the cast", async () => {
    const app = await hunt();
    const t = await marked(app);
    const start = (await t.latest(true)).operationId;
    const boards = [await t.effects()];
    await t.hit();
    boards.push(await t.effects());
    expect(await t.move()).toEqual({ success: true });
    boards.push(await t.effects());
    await t.hit(t.ogre);
    const last = await t.effects();
    for (const board of boards.reverse()) {
      const ids = (await t.history(true)).filter(row => row.reversal === null && row.isEffective).map(row => row.operationId);
      const { correction } = (await t.history(true)).find(row => row.operationId === ids[0])!;
      if (!correction?.ok) throw new Error(JSON.stringify(correction));
      expect(await t.send([{ type: "history", values: correction.preview }], correction.preview.version, true)).toEqual({ success: true });
      expect(await t.effects()).toEqual({ ...board, nextId: last!.nextId });
    }
    for (let step = 0; step < 3; step++) {
      const next = (await t.history(true)).filter(row => row.reversal === null && !row.isEffective).at(-1)!;
      if (!next.correction?.ok) throw new Error(JSON.stringify(next));
      expect(await t.send([{ type: "history", values: next.correction.preview }], next.correction.preview.version, true)).toEqual({ success: true });
    }
    expect(await t.effects()).toEqual(last);
    for (const kind of ["rewind", "redo"] as const) {
      const { body } = await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${start}/rewind-preview`), app.gm.token).query({ kind }).expect(200);
      const review = body as RewindPreview;
      if (!review.ok) throw new Error(JSON.stringify(review));
      expect(await t.send([{ type: "history", values: review.preview }], review.preview.version, true)).toEqual({ success: true });
      expect(await t.on()).toEqual(kind === "redo" ? [t.ogre] : []);
      expect(spent(await app.read())).toEqual(kind === "redo" ? [["Favored Enemy", 1]] : []);
    }
    expect(await t.effects()).toEqual(last);
  });

  test("a lost reply is read back on rejoin and the move stands once", async () => {
    const t = await marked(await hunt());
    await t.hit();
    const { version } = await t.stored();
    expect(await t.move(t.ogre, {}, version)).toEqual({ success: true });
    t.owner.socket.disconnect();
    await t.owner.reconnect();
    expect(t.owner.state.effects).toEqual(await t.effects());
    await t.stays("Review the current board", t.ogre, {}, version);
  });

  test.each([["endCombat", 1], ["resetEncounter", 0]] as const)("%s leaves nothing to move and nothing on the sheet", async (ending, recorded) => {
    const app = await hunt();
    const t = await marked(app);
    await t.hit();
    await t.gm(await reviewed(t.encounterId, ending) as DnD5eEncounterEvent);
    expect(await t.move()).toMatchObject({ success: false });
    const sheet = await app.read();
    expect(sheet.context.authority.kind).toBe("persistent");
    expect(spent(sheet)).toEqual([["Favored Enemy", 1]]);
    expect(JSON.stringify(sheet.play)).not.toMatch(/quarry|huntersMark|markDrop/);
    expect(await t.drops()).toHaveLength(recorded);
  });
});
