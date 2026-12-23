import { reviewed } from "../../fixtures/lifecycle.js";
import { expect, test } from "vitest";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, damage, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const hidden = (targetId: number, value: boolean): DnD5eEncounterEvent => ({ type: "setHidden", values: { targetId, hidden: value } });
const SHADOW = "In shadow";

const MIRA = 0, SCOUT = 1, GUARD = 2, HOUND = 3, ORIN = 4;
type Account = Awaited<ReturnType<typeof createGm>>;
type Client = Awaited<ReturnType<typeof scriptedEncounterClient>>;
type Roll = { mode: string; expression: string };
type Answer = Partial<{ share: "full" | "half" | "zero"; settledAmount: number; finalAmount: number; rulings: { damageType: string; outcome: string }[] }>;

/** A running Ford with exact HP: Mira (one player's), a scout, a guard resisting fire, a hound whose cold
 * resistance needs a ruling, and Orin, outside the party and at first run by nobody. */
async function table() {
  const http = createHttpAgent();
  const host = await createGm();
  const member = await createPlayer();
  const viewer = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [member.user, viewer.user] });
  const scope = `?campaignId=${campaign.id}`;
  async function combatant(data: Partial<DnD5eEntityDetails>) {
    const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { role: "creature", hp: 40, ...data }, placement: { campaignIds: null, hidden: false } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  }
  const edit = (id: number, data: Partial<DnD5eEntityDetails>) =>
    asToken(http.put(`/api/dnd5e/entities/${id}${scope}`), host.token).send({ data }).expect(200);
  const mira = await combatant({ name: "Mira", role: "pc" });
  const scout = await combatant({ name: "Scout" });
  const guard = await combatant({ name: "Guard", hp: 36, resistances: [{ damageType: "fire" }] });
  const hound = await combatant({ name: "Hound", resistances: [{ damageType: "cold", conditionNote: SHADOW }] });
  const orin = await combatant({ name: "Orin", role: "pc" });
  await campaignService.addPartyMember(campaign.id, mira);
  const control = (userIds: number[], id = mira) => asToken(http.put(`/api/dnd5e/entities/${id}/controllers`), host.token)
    .send({ userIds }).expect(200);
  await control([member.user.id]);
  const systemId = await encounterService.getSystemId("dnd5e");
  const board = () => encounterService.insertEncounter("dnd5e", {
    system_id: systemId, campaign_id: campaign.id, name: "Ford", gm_notes: [],
  }, host.user);
  const id = await board();

  const server = await startSocketServer();
  const join = async (account: Account, encounterId = id) =>
    scriptedEncounterClient(await server.connect("/encounter", account.token), encounterId, account.user.username);
  const gm = await join(host);
  const opening: DnD5eEncounterEvent[] = [
    ...[mira, scout, guard, hound, orin].map(addEntity),
    { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" }, automation: { zeroHpTransfer: "auto" } } } },
    { type: "setTempHp", values: { targetId: GUARD, tempHp: 2 } }, start,
  ];
  await gm.send(opening);
  const player = await join(member);
  const broadcasts: EncounterOperation[] = [];
  gm.socket.on("encounter:operation", (operation: EncounterOperation) => broadcasts.push(operation));

  const preview = async (account: Account, targets: number[], source: number | "none" = "none") =>
    (await asToken(http.get(`/api/dnd5e/encounters/${id}/damage-preview`), account.token)
      .query({ campaignId: campaign.id, sourceId: source, targetIds: targets.join(",") }).expect(200)).body as DamagePreview;
  /** What the editor sends after a preview: a shared roll and one answer per recipient. */
  async function review(account: Account, source: number | "none", roll: Roll, answers: Record<number, Answer>, order = Object.keys(answers).map(Number)) {
    const facts = await preview(account, order, source);
    return {
      encounterId: facts.encounterId, runId: facts.runId, source: facts.source,
      actionSource: facts.source ? { kind: "combatant", instanceId: facts.source.instanceId } : { kind: "unknown" }, ...roll,
      recipients: facts.recipients.map(entry => ({ ...entry, share: "full", ...answers[entry.recipient.instanceId] })),
    } as unknown as DamageRequest;
  }
  const request = (values: DamageRequest, encounterId = id) => encounterRequest([{ type: "reviewDamage", values }], { encounterId });
  const submit = (client: Client, payload: unknown) => emitWithAck(client.socket, "encounter:request", payload);
  const hp = async () => (await snapshots.getSnapshot(id))!.entityStates.map(row => row.currentHp);
  const journal = async () => {
    const run = await actionModel.currentRun(id, dnd5ePool);
    return run ? actionModel.listAfter(run, 0, dnd5ePool) : [];
  };
  const stats = async () => (await asToken(http.get(`/api/dnd5e/encounters/${id}/stats`), host.token).expect(200)).body as EncounterCombatStats;
  const activity = async (account: Account) =>
    (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), account.token).expect(200)).body as EncounterHistory;
  const everything = async () => [await snapshots.getSnapshot(id), await journal(), await stats()];
  /** Refused with no write, no broadcast and nothing in the answer that names a target or a defense. */
  async function refused(client: Client, values: unknown, reason: RegExp) {
    const before = await everything();
    const sent = broadcasts.length;
    const ack = await submit(client, request(values as DamageRequest)) as { success: boolean; error: string };
    expect(ack).toEqual({ success: false, error: expect.stringMatching(reason) });
    expect(ack.error).not.toMatch(/Mira|Scout|Guard|Hound|Orin|fire|cold|resist|hidden|immun/i);
    expect(await everything()).toEqual(before);
    expect(broadcasts).toHaveLength(sent);
  }
  /** Both boards hold the stored version. */
  async function settled() {
    const { version } = (await snapshots.getSnapshot(id))!;
    await Promise.all([gm.waitForVersion(version), player.waitForVersion(version)]);
  }
  async function correct(client: Client, account: Account, version: number) {
    const correction = (await activity(account)).entries.find(entry => entry.version === version)?.correction;
    if (!correction?.ok) throw new Error(`Not offered: ${correction?.reason}`);
    await client.send({ type: "history", values: correction.preview });
    await settled();
  }
  return {
    http, host, member, viewer, campaign, id, board, gm, player, join, control, combatant, edit, preview, review, request, submit, refused, correct,
    broadcasts, hp, journal, stats, activity, everything, opening,
    templates: { mira, scout, guard, hound, orin },
  };
}

const roll = (expression: string, ...portions: object[]) => ({ mode: "rolled", expression, portions });
const resolved = (amount: number) => ({ mode: "resolved", expression: String(amount), amount });
const SPLIT = roll("5 + 9", { amount: 5, damageType: "fire" }, { amount: 9, damageType: null });
/** Private to the server: what was reviewed, never what happened. */
const PRIVATE = /reviewDamage|reviewedDamage|expression|settled|share|defenses|ruling|facts|resist|runId/i;

test("a player's hit takes half of a known 14 and an agreed 6 as it stands, and a repeated request applies it once", async () => {
  const t = await table();
  const command = await t.review(t.member, "none", resolved(14), {
    [MIRA]: { share: "half" }, [GUARD]: { share: "half", settledAmount: 6 }, [SCOUT]: { share: "zero", settledAmount: 0 },
  }, [MIRA, GUARD, SCOUT]);
  expect(command.recipients.map(({ facts }) => facts.status)).toEqual(["known", "settled", "settled"]);
  const request = t.request(command);
  expect(await t.submit(t.player, request)).toEqual({ success: true });
  await Promise.all([t.gm.waitForVersion(2), t.player.waitForVersion(2)]);

  expect(await t.hp()).toEqual([33, 40, 32, 40, 40]);
  expect(t.broadcasts).toHaveLength(1);
  expect(t.broadcasts[0]).toMatchObject({ version: 2, appliedEvents: [
    { type: "damage", values: { targetId: MIRA, amount: 7 } }, { type: "damage", values: { targetId: GUARD, amount: 6 } },
  ] });
  expect(JSON.stringify(t.broadcasts)).not.toMatch(PRIVATE);
  const [, action] = await t.journal();
  expect(action).toMatchObject({ kind: "damage", source: "player", actorUserId: t.member.user.id, reviewedDamage: { command, outcomes: [
    { targetId: MIRA, status: "damage", amount: 7 }, { targetId: GUARD, status: "damage", amount: 6 }, { targetId: SCOUT, status: "zero" },
  ] } });
  for (const account of [t.host, t.member, t.viewer]) {
    const page = await t.activity(account);
    expect(page.entries[0].summary.match(/\d+/g)).toEqual(["7", "6", "0"]);
    expect(page.entries[0].affected.map(row => row.name)).toEqual(["Mira", "Guard", "Scout"]);
    expect(JSON.stringify(page.entries)).not.toMatch(/expression|settled|share|defenses|outcomes/);
  }

  const before = await t.everything();
  expect(await t.submit(t.player, request)).toEqual({ success: true });
  expect(await t.everything()).toEqual(before);
  expect(t.player.state).toEqual(t.gm.state);
  expect(t.player.applied).toEqual([2]);
});

test("one typed hit resolves each defense once, credits its source and is a single action", async () => {
  const t = await table();
  await t.gm.send({ type: "effect", values: { type: "apply", source: GUARD, targets: [{ instanceId: SCOUT }],
    preset: { name: "Ward", concentration: true } } });
  expect(await t.submit(t.gm, t.request(await t.review(t.host, MIRA, SPLIT, { [SCOUT]: {}, [GUARD]: { share: "half" } })))).toEqual({ success: true });
  // Fire 5 halves to 2, then resistance leaves 1. The other 9 halves to 4. Temporary HP takes 2 of the 5.
  expect(await t.hp()).toEqual([40, 26, 33, 40, 40]);
  expect((await snapshots.getSnapshot(t.id))!.effects!.pending).toHaveLength(1);
  expect((await t.stats()).events).toMatchObject([
    { targetName: "Scout", sourceName: "Mira", rawAmount: 14 },
    { targetName: "Guard", sourceName: "Mira", rawAmount: 5, tempHpAbsorbed: 2, effectiveAmount: 3 },
  ]);
  expect((await t.journal()).map(row => row.version)).toEqual([1, 2, 3]);

  const ruled = await t.review(t.host, "none", roll("9", { amount: 9, damageType: "cold" }), {
    [HOUND]: { rulings: [{ damageType: "cold", outcome: "resistance" }] }, [GUARD]: { finalAmount: 3 },
  }, [HOUND, GUARD]);
  expect(await t.submit(t.gm, t.request(ruled))).toEqual({ success: true });
  expect(await t.hp()).toEqual([40, 26, 30, 36, 40]);
});

test("a fully prevented hit is one empty operation, readable and reversible, that leaves the earlier hit correctable", async () => {
  const t = await table();
  await t.player.send(damage(SCOUT, 3));
  const prevented = await t.review(t.member, SCOUT, resolved(14), { [MIRA]: { share: "zero" }, [GUARD]: { settledAmount: 0 } }, [GUARD, MIRA]);
  const board = (await snapshots.getSnapshot(t.id))!;
  const recorded = await t.stats();
  expect(await t.submit(t.player, t.request(prevented))).toEqual({ success: true });
  await Promise.all([t.gm.waitForVersion(3), t.player.waitForVersion(3)]);
  expect(t.broadcasts.at(-1)).toMatchObject({ version: 3, appliedEvents: [] });
  expect(await snapshots.getSnapshot(t.id)).toEqual({ ...board, version: 3 });
  expect(t.player.state).toEqual({ ...board, version: 3 });
  expect(t.player.joins).toHaveLength(1);

  for (const account of [t.host, t.member, t.viewer]) {
    expect((await t.activity(account)).entries[0]).toMatchObject({
      version: 3, summary: "No damage", isEffective: true, affected: [{ name: "Guard" }, { name: "Mira" }],
      correction: account === t.viewer ? null : { ok: true, preview: { kind: "undo" } },
      // Neither recipient lost anything, so there is no result to credit or correct.
      results: [{ instanceId: GUARD, event: null }, { instanceId: MIRA, event: null }],
    });
  }
  const effective = async () => (await t.journal()).filter(row => !row.reversal).map(row => row.isEffective);
  await t.correct(t.player, t.member, 2);
  expect(await t.hp()).toEqual([40, 40, 36, 40, 40]);
  await t.correct(t.player, t.member, 2);
  await t.correct(t.player, t.member, 3);
  expect(await effective()).toEqual([true, true, false]);
  await t.correct(t.player, t.member, 3);
  expect(await effective()).toEqual([true, true, true]);
  expect((await snapshots.getSnapshot(t.id))!.entityStates).toEqual(board.entityStates);
  expect(await t.stats()).toEqual(recorded);
  await t.player.send(damage(SCOUT, 1));
  await Promise.all([t.gm.waitForVersion(8), t.player.waitForVersion(8)]);
  expect(t.player.state).toEqual(t.gm.state);
});

test("an answer that no longer fits, or never did, refuses the whole hit even when the other recipients are settled", async () => {
  const t = await table();
  const cold = roll("9", { amount: 9, damageType: "cold" });
  const answer = (outcome: string, damageType = "cold"): Answer => ({ rulings: [{ damageType, outcome }] });
  const hit = (answers: Record<number, Answer>, shared: Roll = cold) => t.review(t.host, "none", shared, answers);
  const changed = /^The hit changed/;

  await t.refused(t.gm, await hit({ [SCOUT]: {}, [HOUND]: {} }), changed);
  // 03-R1: the only rule is a resistance, and nothing here asks about fire.
  await t.refused(t.gm, await hit({ [SCOUT]: {}, [HOUND]: answer("immunity") }), changed);
  await t.refused(t.gm, await hit({ [HOUND]: answer("resistance", "fire") }), changed);
  await t.refused(t.gm, await hit({ [SCOUT]: answer("resistance") }), changed);
  // 03-R2: an unstated type can match the guard's fire resistance. Only a stated Other cannot.
  await t.refused(t.gm, await hit({ [SCOUT]: {}, [GUARD]: {} }, roll("9", { amount: 9 })), changed);
  await t.refused(t.gm, await hit({ [GUARD]: {} }, roll("9", { amount: 9, damageType: "" })), /^Invalid DnD5e event/);

  const ruled = await hit({ [SCOUT]: {}, [HOUND]: answer("resistance") });
  await t.edit(t.templates.hound, { resistances: [{ damageType: "cold" }] });
  await t.refused(t.gm, ruled, changed);
  await t.edit(t.templates.hound, { resistances: [{ damageType: "cold", conditionNote: SHADOW }] });
  expect(await t.submit(t.gm, t.request(ruled))).toEqual({ success: true });
  expect(await t.hp()).toEqual([40, 31, 36, 36, 40]);
  expect(await t.submit(t.gm, t.request(await hit({ [GUARD]: {} }, roll("9", { amount: 9, damageType: null }))))).toEqual({ success: true });
  expect(await t.hp()).toEqual([40, 31, 29, 36, 40]);
});

test("gear put on after the preview makes a player's own answer stale", async () => {
  const t = await table();
  const { body } = await asToken(t.http.post("/api/dnd5e/items"), t.host.token).send({
    name: "Ring of Fire Resistance", source: "HB", category: "ring", rarity: "rare", requiresAttunement: false, aliases: [],
    details: { effects: [{ kind: "defense", mode: "resist", value: "fire" }] }, placement: { campaignIds: null, hidden: false },
  }).expect(201) as { body: { item: { id: number } } };
  const wear = (equipped: boolean) => asToken(t.http.put(`/api/dnd5e/entities/${t.templates.mira}/inventory?campaignId=${t.campaign.id}`), t.member.token)
    .send({ items: [{ name: "Ring", quantity: 1, itemId: body.item.id, equipped }] }).expect(200);
  await wear(false);
  const command = await t.review(t.member, "none", SPLIT, { [MIRA]: {} });
  await wear(true);
  await t.refused(t.player, command, /^The hit changed/);
  expect(await t.submit(t.player, t.request(await t.review(t.member, "none", SPLIT, { [MIRA]: {} })))).toEqual({ success: true });
  expect(await t.hp()).toEqual([29, 40, 36, 40, 40]);
});

test("a player needs their own combatant, every recipient in play and a visible source, also when a recipient takes nothing", async () => {
  const t = await table();
  const zero = { share: "zero", settledAmount: 0 } as const;
  const six = { settledAmount: 6 };
  const command = await t.review(t.member, HOUND, SPLIT, { [GUARD]: six, [SCOUT]: zero }, [GUARD, SCOUT]);
  const target = /^A target is no longer available/, source = /^The source is no longer available/, denied = /^Not authorized/;

  await t.control([]);
  await t.refused(t.player, command, denied);
  await t.control([t.member.user.id]);
  await t.gm.send(hidden(MIRA, true));
  await t.refused(t.player, command, denied);
  await t.gm.send([hidden(MIRA, false), hidden(SCOUT, true)]);
  await t.refused(t.player, command, target);
  const { templateId } = command.recipients[1].recipient;
  await t.refused(t.player, { ...command, recipients: [command.recipients[0], {
    recipient: { instanceId: 99, templateId }, facts: { targetId: 99, status: "settled" }, ...zero }] }, target);
  await t.gm.send([hidden(SCOUT, false), hidden(HOUND, true)]);
  await t.refused(t.player, command, source);
  await t.gm.send(hidden(HOUND, false));

  // Mira's defenses stop being her player's to use, so an answer worked out from them is refused.
  const own = await t.review(t.member, "none", SPLIT, { [MIRA]: {} });
  await campaignService.removePartyMember(t.campaign.id, t.templates.mira);
  await t.refused(t.player, own, /^The hit changed/);
  // Nor may a player claim to know a defense that is not theirs.
  await t.refused(t.player, { ...command, recipients: [{ recipient: command.recipients[0].recipient, share: "full",
    facts: { targetId: GUARD, status: "known", defenses: [] } }] }, /^The hit changed/);

  await t.gm.send({ type: "moveToGrave", values: { targetId: HOUND } });
  expect(await t.submit(t.player, t.request(command))).toEqual({ success: true });
  expect(await t.hp()).toEqual([40, 40, 32, 40, 40]);
  // A visible source can be named without being the player's to credit, as with an amount-only hit.
  expect((await t.journal()).at(-1)!.reviewedDamage!.command.source).toEqual({ instanceId: HOUND, templateId: t.templates.hound });
  expect((await t.stats()).events).toMatchObject([{ sourceKind: "unknown", targetName: "Guard", rawAmount: 6, actor: { instanceId: HOUND } }]);
  expect((await t.activity(t.member)).entries[0].results).toMatchObject([
    { instanceId: GUARD, event: { sourceKind: "unknown", actor: null } }, { instanceId: SCOUT, event: null },
  ]);
  await t.gm.send(removeEntity(HOUND));
  await t.refused(t.player, command, source);
});

test("a hit that buries the player's last combatant must take it last, so that the player can also undo what they sent", async () => {
  const t = await table();
  await t.control([]);
  await t.control([t.member.user.id], t.templates.scout);
  const answers = { [SCOUT]: { settledAmount: 40 }, [GUARD]: { settledAmount: 6 } };
  await t.refused(t.player, await t.review(t.member, "none", resolved(40), answers, [SCOUT, GUARD]), /^Not authorized/);
  expect(await t.submit(t.player, t.request(await t.review(t.member, "none", resolved(40), answers, [GUARD, SCOUT])))).toEqual({ success: true });
  expect(await t.hp()).toEqual([40, 0, 32, 40, 40]);
  await t.correct(t.player, t.member, 2);
  expect(await t.hp()).toEqual([40, 40, 36, 40, 40]);
});

test("a hit belongs to one fight on the board its players are shown", async () => {
  const t = await table();
  const command = await t.review(t.member, "none", SPLIT, { [SCOUT]: { settledAmount: 6 } });
  const stale = /^Combat changed/;
  await t.refused(t.gm, { ...command, encounterId: t.id + 1 }, stale);
  await t.refused(t.gm, { ...command, runId: null }, stale);
  await t.gm.send(await reviewed(t.gm.state.id, "resetEncounter"));
  await t.gm.send(start);
  await t.refused(t.player, command, stale);

  // A fight from before runs were recorded starts its run with this hit.
  await dnd5ePool.execute("DELETE FROM encounter_action_runs WHERE encounter_id = ?", [t.id]);
  const legacy = await t.review(t.member, "none", SPLIT, { [SCOUT]: { settledAmount: 6 } });
  expect(legacy.runId).toBeNull();
  expect(await t.submit(t.player, t.request(legacy))).toEqual({ success: true });
  expect(await t.hp()).toEqual([40, 34, 36, 40, 40]);
  expect(await t.journal()).toMatchObject([{ reviewedDamage: { command: { runId: null } } }]);
  await t.refused(t.player, legacy, stale);

  const latest = await t.review(t.member, "none", SPLIT, { [SCOUT]: { settledAmount: 6 } });
  const other = await t.board();
  await (await loadEncounterEngine(other)).dispatch(encounterRequest([addEntity(t.templates.scout), start], { encounterId: other }), t.host.user);
  await t.refused(t.player, latest, /no longer the campaign's current encounter/);
  await t.gm.send(await reviewed(t.gm.state.id, "endCombat"));
  await t.refused(t.gm, latest, /^Combat is not running/);
});

test("a source that hits itself keeps its credit and place in Activity through Undo and Redo, unlike the combatant that let the player act", async () => {
  const t = await table();
  // Mira comes first, so she is the one recorded as letting the player act.
  await t.control([t.member.user.id], t.templates.orin);
  const own = await t.review(t.member, ORIN, SPLIT, { [ORIN]: { settledAmount: 4 }, [GUARD]: { settledAmount: 5 } }, [ORIN, GUARD]);
  expect(await t.submit(t.player, t.request(own))).toEqual({ success: true });
  const names = async (account: Account) => (await t.activity(account)).entries.filter(row => !row.reversal && row.version > 1)
    .map(row => row.affected.map(target => target.name));
  const all = async () => Promise.all([t.host, t.member, t.viewer].map(names));
  const hit = await t.stats();
  expect(hit.events).toMatchObject([
    { sourceName: "Orin", targetName: "Orin", rawAmount: 4 }, { sourceName: "Orin", targetName: "Guard", rawAmount: 5 },
  ]);
  expect(await all()).toEqual(Array(3).fill([["Orin", "Guard"]]));
  await t.correct(t.player, t.member, 2);
  expect(await t.hp()).toEqual([40, 40, 36, 40, 40]);
  expect((await t.stats()).events).toEqual([]);
  expect(await all()).toEqual(Array(3).fill([["Orin", "Guard"]]));
  await t.correct(t.player, t.member, 2);
  expect(await t.hp()).toEqual([40, 40, 33, 40, 36]);
  expect(await t.stats()).toEqual(hit);
  expect(await all()).toEqual(Array(3).fill([["Orin", "Guard"]]));

  // An automatic source earns no credit for hitting itself, as with an amount-only hit.
  const guarded = await t.review(t.host, SCOUT, resolved(2), { [SCOUT]: {}, [GUARD]: {} });
  expect(await t.submit(t.gm, t.request({ ...guarded, guardedDamageTargetId: SCOUT } as DamageRequest))).toEqual({ success: true });
  expect((await t.stats()).events.slice(2)).toMatchObject([{ sourceKind: "unknown", targetName: "Scout" }, { sourceName: "Scout", targetName: "Guard" }]);
});

test("a reviewed hit replays as the same events, board and statistics as the amounts sent directly, burial and concentration included", async () => {
  const t = await table();
  await t.gm.send({ type: "effect", values: { type: "apply", source: GUARD, targets: [{ instanceId: HOUND }],
    preset: { name: "Ward", concentration: true } } });
  const before = (await snapshots.getSnapshot(t.id))!;
  const source = { kind: "combatant", instanceId: MIRA } as const;
  const amounts = [[SCOUT, 40], [GUARD, 40], [MIRA, 3]] as const;
  // A burial names its own operation, which is another one each time.
  const plain = (event: DnD5eEncounterEvent) => event.type === "moveToGrave" && event.values.burial
    ? { ...event, values: { ...event.values, burial: { ...event.values.burial, version: 0 } } } : event;
  const saved = async () => {
    const board = (await snapshots.getSnapshot(t.id))!;
    return { ...board, entityStates: board.entityStates.map(row => row.burial ? { ...row, burial: { ...row.burial, version: 0 } } : row) };
  };
  const outcome = async () => ({
    events: t.broadcasts.at(-1)!.appliedEvents.map(plain), board: await saved(),
    stats: (await t.stats()).events.map(({ targetName, sourceName, rawAmount, effectiveAmount, causedKill }) =>
      ({ targetName, sourceName, rawAmount, effectiveAmount, causedKill })),
  });
  await t.gm.send(amounts.map(([targetId, amount]) => ({ type: "damage", values: { targetId, amount, source } })));
  await t.gm.waitForVersion(before.version + 1);
  const direct = await outcome();
  expect(direct.events.map(event => event.type)).toEqual(["damage", "moveToGrave", "damage", "moveToGrave", "effectChange", "damage"]);
  await t.correct(t.gm, t.host, before.version + 1);

  const answers = Object.fromEntries(amounts.map(([id, finalAmount]) => [id, { finalAmount }]));
  const command = await t.review(t.host, MIRA, roll("40", { amount: 40, damageType: null }), answers, amounts.map(([id]) => id));
  expect(await t.submit(t.gm, t.request(command))).toEqual({ success: true });
  await t.gm.waitForVersion(before.version + 3);
  const reviewed = await outcome();
  expect(reviewed.events).toEqual(direct.events);
  expect(reviewed.stats).toEqual(direct.stats);
  expect(reviewed.board).toEqual({ ...direct.board, version: reviewed.board.version, turnGeneration: reviewed.board.turnGeneration });
  expect(t.gm.state).toEqual(await snapshots.getSnapshot(t.id));
  const actions = await t.journal();
  expect(actions[2]).not.toHaveProperty("reviewedDamage");
  expect(actions.at(-1)).toHaveProperty("reviewedDamage");
});
