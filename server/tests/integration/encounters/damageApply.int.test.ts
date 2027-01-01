import { reviewed } from "../../fixtures/lifecycle.js";
import { describe, expect, test } from "vitest";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory, HistoryAction, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import { leftPreset } from "shared/domain/dnd5e/leftEffect.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { linkedDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { addSharedEffect } from "../../fixtures/libraryEffects.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { featureUseGrants } from "src/imports/5etools/convert/featureUses/index.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, damage, encounterRequest, removeEntity, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { closeSocketServers, emitWithAck, startSocketServer } from "../../support/socket.js";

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
    http, host, member, viewer, campaign, id, board, gm, player, join, control, combatant, edit, preview, review, request, submit, refused, settled, correct,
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
    // The GM alone reads what a correction would change, which is on the board already.
    expect(JSON.stringify(page.entries)).not.toMatch(account === t.host ? /expression|settled|share|defenses/ : /expression|settled|share|defenses|outcomes/);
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

test("a buried recipient stops a player's new hit but a GM can still target the grave", async () => {
  const t = await table();
  const gm = await t.review(t.host, "none", resolved(5), { [SCOUT]: {}, [GUARD]: {} });
  const player = await t.review(t.member, "none", resolved(5), { [SCOUT]: { settledAmount: 5 }, [GUARD]: { settledAmount: 5 } });
  await t.gm.send({ type: "moveToGrave", values: { targetId: SCOUT } });
  await t.refused(t.player, player, /^A target is no longer available. Review the targets and try again\.$/);
  const request = t.request(gm);
  expect(await t.submit(t.gm, request)).toEqual({ success: true });
  const applied = await t.hp();
  expect(applied[GUARD]).toBe(33);
  expect(await t.submit(t.gm, request)).toEqual({ success: true });
  expect(await t.hp()).toEqual(applied);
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

describe("Damage a turn asked for", () => {
  const plainRoll = (amount: number) => roll(String(amount), { amount, damageType: null });
  const noLonger = /^This damage is no longer due as shown/;

  /** The scout burns Guard and Orin at the end of its turns, and has just had one. */
  async function burned(damageTiming: object | null = { anchor: "source", boundary: "end" }, source = SCOUT) {
    const t = await table();
    await t.gm.send({ type: "effect", values: { type: "apply", source, targets: [{ instanceId: GUARD }, { instanceId: ORIN }],
      preset: { name: "Ember", ...(damageTiming && { damageTiming }) } } as never });
    const run = (await actionModel.currentRun(t.id, dnd5ePool))!.runId;
    const advance = async (controllerUserIds: number[], controllerRevision: number) => {
      await t.gm.send(turnRequest(t.gm.state, run, [{ controllerUserIds, controllerRevision }]));
      await t.gm.waitForVersion((await snapshots.getSnapshot(t.id))!.version);
    };
    await advance([t.member.user.id], 1);
    await advance([], 0);
    const effects = t.gm.state.effects!;
    const [app] = effects.applications;
    const link = { applicationId: app.id, dueId: effects.dueDamage?.[0].id ?? null };
    const hit = async (answers: Record<number, Answer>, amount = 6) =>
      ({ ...await t.review(t.host, SCOUT, plainRoll(amount), answers), link }) as DamageRequest;
    const open = async () => {
      const board = (await snapshots.getSnapshot(t.id))!;
      return linkedDamage(board.effects, board, link)?.open.map(row => row.instanceId);
    };
    const skip = (...ids: number[]) => encounterRequest([{ type: "effect", values: { type: "noDamage", dueId: link.dueId!,
      recipientIds: app.recipients.filter(row => ids.includes(row.instanceId)).map(row => row.id) } }], { encounterId: t.id });
    /** The server stops and another takes over from what is stored. */
    async function restart(account = t.host) {
      await closeSocketServers();
      const server = await startSocketServer();
      return scriptedEncounterClient(await server.connect("/encounter", account.token), t.id, account.user.username);
    }
    const credits = async () => (await t.stats()).events.map(row => [row.sourceName, row.targetName, row.rawAmount]);
    return { ...t, app, link, hit, open, skip, restart, credits, run };
  }

  test("is refused whole once a second tab has answered for one of two, and goes through for the other on its own", async () => {
    const t = await burned();
    expect(await t.open()).toEqual([GUARD, ORIN]);
    const held = await t.hit({ [ORIN]: { share: "half" }, [GUARD]: {} });
    const tab = await t.join(t.host);
    expect(await t.submit(tab, t.request(await t.hit({ [GUARD]: {} }, 4)))).toEqual({ success: true });
    await t.settled();
    expect(await t.hp()).toEqual([40, 40, 34, 40, 40]);
    await t.refused(t.gm, held, noLonger);

    expect(await t.submit(t.gm, t.request(await t.hit({ [ORIN]: { share: "half" } })))).toEqual({ success: true });
    await t.settled();
    expect(await t.hp()).toEqual([40, 40, 34, 40, 37]);
    expect(await t.open()).toEqual([]);
    expect(await t.credits()).toEqual([["Scout", "Guard", 4], ["Scout", "Orin", 3]]);
    // Only a hit that names the turn answers it. Any other hit is as it always was.
    const ordinary = await t.review(t.host, SCOUT, plainRoll(5), { [GUARD]: {} });
    expect(await t.submit(t.gm, t.request(ordinary))).toEqual({ success: true });
    expect(await t.hp()).toEqual([40, 40, 29, 40, 37]);
    await t.settled();
    expect(t.player.state).toEqual(t.gm.state);
    expect(t.gm.state).toEqual(await snapshots.getSnapshot(t.id));
  });

  test("lands once when its reply is lost, whoever asks again and however, with one concentration check", async () => {
    const t = await burned();
    await t.gm.send({ type: "effect", values: { type: "apply", source: GUARD, targets: [{ instanceId: HOUND }], preset: { name: "Ward", concentration: true } } });
    const command = await t.hit({ [GUARD]: {}, [ORIN]: { share: "half" } });
    const request = t.request(command);
    expect(await t.submit(t.gm, request)).toEqual({ success: true });
    const [board, , stats] = await t.everything();
    expect(await t.submit(t.gm, request)).toEqual({ success: true });
    await t.refused(t.gm, command, noLonger);

    const fresh = await t.restart();
    // The new server does not know the request, only what is recorded.
    expect(await t.submit(fresh, request)).toEqual({ success: false, error: expect.stringMatching(noLonger) });
    expect(await t.submit(fresh, t.request(command))).toEqual({ success: false, error: expect.stringMatching(noLonger) });
    expect(await snapshots.getSnapshot(t.id)).toEqual(board);
    expect(await t.stats()).toEqual(stats);
    expect(fresh.state.effects!.pending).toHaveLength(1);
    expect(fresh.state.effects!.settlements).toMatchObject([
      { instanceId: GUARD, outcome: { kind: "hit", amount: 6, source: { kind: "combatant", instanceId: SCOUT } } },
      { instanceId: ORIN, outcome: { kind: "hit", amount: 3 } },
    ]);
    expect(await t.credits()).toEqual([["Scout", "Guard", 6], ["Scout", "Orin", 3]]);
    await fresh.send(damage(GUARD, 1));
    expect(await t.hp()).toEqual([40, 40, 31, 40, 37]);
  });

  test("1582 · every turn is settled once by its own link through a lost reply, a restart, a missed turn and a buried caster, and a rewind takes it all back", async () => {
    const t = await burned();
    const state = async () => (await snapshots.getSnapshot(t.id))!;
    const opening = { hp: await t.hp(), credits: await t.credits() };
    // The second one has the same name and words, and another caster.
    await t.gm.send({ type: "effect", values: { type: "apply", source: HOUND, targets: [{ instanceId: GUARD }],
      preset: { name: "Ember", damageTiming: { anchor: "source", boundary: "end" } } } });
    const first = t.gm.state.version;
    // Another tab answers for one of two. Its reply is lost and it asks again, also after a restart.
    const held = await t.hit({ [GUARD]: {}, [ORIN]: { share: "half" } });
    const request = t.request(await t.hit({ [GUARD]: {} }, 4));
    expect(await t.submit(await t.join(t.host), request)).toEqual({ success: true });
    await t.settled();
    const gm = await t.restart();
    expect(await t.submit(gm, request)).toEqual({ success: false, error: expect.stringMatching(noLonger) });
    expect(await t.submit(gm, t.request(held))).toEqual({ success: false, error: expect.stringMatching(noLonger) });
    expect(await t.open()).toEqual([ORIN]);

    const advance = async () => {
      const [acting] = currentSlot(rosterState(gm.state))!.memberIds;
      const controllers = acting === MIRA ? { controllerUserIds: [t.member.user.id], controllerRevision: 1 } : { controllerUserIds: [], controllerRevision: 0 };
      await gm.send(turnRequest(gm.state, t.run, [controllers]));
    };
    // A whole round goes by with Orin still owed the first time.
    for (let turn = 0; turn < 5; turn++) await advance();
    const owed = async () => (await state()).effects!.dueDamage!.map(({ id, applicationId }) => ({ applicationId, dueId: id }));
    const [missed, hounds, again] = await owed();
    expect(missed).toEqual(t.link);
    const openOf = async (link: typeof missed) => {
      const board = await state();
      return linkedDamage(board.effects, board, link)?.open.map(row => row.instanceId);
    };
    const openings = async () => [await openOf(missed), await openOf(hounds), await openOf(again)];
    expect(await openings()).toEqual([[ORIN], [GUARD], [GUARD, ORIN]]);

    await gm.send({ type: "moveToGrave", values: { targetId: SCOUT } });
    const settle = async (link: typeof missed, source: number, amount: number, answers: Record<number, Answer>) =>
      t.submit(gm, t.request({ ...await t.review(t.host, source, plainRoll(amount), answers), link } as DamageRequest));
    expect(await settle(missed, SCOUT, 6, { [ORIN]: { share: "half" } })).toEqual({ success: true });
    expect(await settle(again, SCOUT, 5, { [GUARD]: { share: "zero" }, [ORIN]: {} })).toEqual({ success: true });
    // An ordinary hit of the same caster answers no turn.
    expect(await t.submit(gm, t.request(await t.review(t.host, HOUND, plainRoll(2), { [GUARD]: {} })))).toEqual({ success: true });
    expect(await openings()).toEqual([[], [GUARD], [GUARD]]);
    const [, , recipientOfAgain] = await owed();
    const ember = (await state()).effects!.applications.find(app => app.id === recipientOfAgain.applicationId)!;
    await gm.send({ type: "effect", values: { type: "noDamage", dueId: again.dueId!, recipientIds: ember.recipients.filter(row => row.instanceId === GUARD).map(row => row.id) } });
    await gm.send(hidden(HOUND, true));
    expect(await settle(hounds, HOUND, 7, { [GUARD]: {} })).toEqual({ success: true });
    expect(await openings()).toEqual([[], [], []]);

    const credits = [["Scout", "Guard", 4], ["Scout", "Orin", 3], ["Scout", "Orin", 5], ["Hound", "Guard", 2], ["Hound", "Guard", 7]];
    const end = { hp: await t.hp(), credits: await t.credits(), effects: (await state()).effects!.settlements };
    expect(end.credits).toEqual(credits);
    // 2 temporary HP took the first of it.
    expect(end.hp).toEqual([40, 40, opening.hp[GUARD] - 11, 40, 32]);
    // Players read nothing of a hidden source, nor of what a turn asked for.
    expect(JSON.stringify(await t.activity(t.member))).not.toMatch(/Hound|settle|due|No damage this time/i);

    const entry = (await t.activity(t.host)).entries.find(row => row.version === first + 1)!;
    const group = async (kind: "rewind" | "redo") => {
      const plan = (await asToken(t.http.get(`/api/dnd5e/encounters/${t.id}/history/${entry.operationId}/rewind-preview`).query({ kind }), t.host.token).expect(200)).body as RewindPreview;
      if (!plan.ok) throw new Error(plan.reason);
      await gm.send({ type: "history", values: plan.preview });
    };
    await group("rewind");
    expect({ hp: await t.hp(), credits: await t.credits() }).toEqual(opening);
    expect(await t.open()).toEqual([GUARD, ORIN]);
    expect((await state()).effects!.dueDamage).toHaveLength(1);
    await group("redo");
    expect({ hp: await t.hp(), credits: await t.credits(), effects: (await state()).effects!.settlements }).toEqual(end);
    expect(gm.state).toEqual(await state());
  });

  test("leaves a chosen zero owed, and refuses a hit that reaches nobody", async () => {
    const t = await burned();
    await t.refused(t.gm, await t.hit({ [GUARD]: { share: "zero" }, [ORIN]: { finalAmount: 0 } }), /^Nobody takes damage/);
    expect(await t.submit(t.gm, t.request(await t.hit({ [GUARD]: { share: "zero" }, [ORIN]: {} })))).toEqual({ success: true });
    expect(await t.open()).toEqual([GUARD]);
    // One point of fire is all resisted. With nobody else hit there is no hit, and the turn stays open.
    const fire = { ...await t.review(t.host, SCOUT, roll("1", { amount: 1, damageType: "fire" }), { [GUARD]: {} }), link: t.link };
    await t.refused(t.gm, fire, /^Nobody takes damage/);
    expect(await t.submit(t.gm, t.skip(GUARD))).toEqual({ success: true });
    expect(await t.submit(t.gm, t.skip(GUARD))).toMatchObject({ success: false, error: expect.stringMatching(noLonger) });
    expect(await t.open()).toEqual([]);
    expect(await t.credits()).toEqual([["Scout", "Orin", 6]]);
  });

  test("records what defenses took in full beside a hit, and Undo and Redo take and bring back both", async () => {
    const t = await burned();
    const fire = { ...await t.review(t.host, SCOUT, roll("1", { amount: 1, damageType: "fire" }), { [GUARD]: {}, [ORIN]: {} }), link: t.link };
    expect(await t.submit(t.gm, t.request(fire))).toEqual({ success: true });
    await t.settled();
    const { version, effects } = (await snapshots.getSnapshot(t.id))!;
    expect(effects!.settlements).toMatchObject([
      { instanceId: GUARD, outcome: { kind: "prevented" } }, { instanceId: ORIN, outcome: { kind: "hit", amount: 1 } }]);
    expect(await t.open()).toEqual([]);
    expect(await t.credits()).toEqual([["Scout", "Orin", 1]]);
    await t.correct(t.gm, t.host, version);
    expect(await t.open()).toEqual([GUARD, ORIN]);
    await t.correct(t.gm, t.host, version);
    expect(await t.open()).toEqual([]);
  });

  test("cannot be answered once the fight has ended", async () => {
    const t = await burned();
    await t.gm.send(await reviewed(t.id, "endCombat"));
    const before = await t.everything();
    expect(await t.submit(t.gm, t.skip(GUARD))).toMatchObject({ success: false });
    expect(await t.everything()).toEqual(before);
  });

  test("is the GM's alone: a player's link, skip and timing are refused in words that tell nothing", async () => {
    const t = await burned();
    const before = await t.everything();
    const { source, actionSource, link } = await t.hit({ [GUARD]: {} });
    const own = await t.review(t.member, SCOUT, resolved(6), { [GUARD]: { settledAmount: 6 } });
    expect([own.source, own.actionSource]).toEqual([source, actionSource]);
    for (const dueId of [link!.dueId, 999, null]) {
      await t.refused(t.player, { ...own, link: { ...link, dueId } }, /^The hit changed\. Review it and try again\.$/);
    }
    const answers = [];
    for (const dueId of [t.link.dueId!, 999]) {
      answers.push(await t.submit(t.player, encounterRequest([{ type: "effect", values: { type: "noDamage", dueId, recipientIds: [1] } }], { encounterId: t.id })));
    }
    expect(answers[0]).toMatchObject({ success: false });
    expect(answers[0]).toEqual(answers[1]);
    expect(await t.submit(t.player, encounterRequest([{ type: "effect", values: { type: "edit", applicationId: t.app.id, revision: t.app.revision,
      overrides: { damageTiming: null } } }], { encounterId: t.id, baseVersion: t.player.state.version }))).toMatchObject({ success: false });
    expect(await t.everything()).toEqual(before);
  });

  test.each([
    ["Set manual tracking", { source: "manual", overrides: { duration: { kind: "manual" }, saves: [], concentration: false } }],
    ["Manual", { source: "manual", overrides: {} }],
    ["Environment", { source: "environment", overrides: {} }],
  ])("lets a player take the source off their effect with %s, which ends its timing, and Undo brings both back", async (_, values) => {
    const t = await burned({ anchor: "source", boundary: "end" }, MIRA);
    const effects = async () => (await snapshots.getSnapshot(t.id))!.effects!;
    const before = await effects();
    const edit = async (change: object) => {
      const { applications: [{ id, revision }] } = await effects();
      const { version } = (await snapshots.getSnapshot(t.id))!;
      return t.submit(t.player, encounterRequest([{ type: "effect", values: { type: "edit", applicationId: id, revision, ...change } as never }],
        { encounterId: t.id, baseVersion: version }));
    };
    // Anything else a player changes leaves the timing alone.
    expect(await edit({ overrides: { reference: "page 9" } })).toEqual({ success: true });
    const noted = await effects();
    expect(noted.applications[0].snapshot).toMatchObject({ reference: "page 9", damageTiming: { anchor: "source", boundary: "end" } });

    expect(await edit(values)).toEqual({ success: true });
    await t.settled();
    const taken = (await snapshots.getSnapshot(t.id))!.version;
    const loose = await effects();
    expect(loose.applications[0].source).toBe(values.source);
    expect(loose.applications[0].snapshot).not.toHaveProperty("damageTiming");
    expect(loose.dueDamage).toEqual(before.dueDamage);
    await t.correct(t.player, t.member, taken);
    expect((await effects()).applications).toEqual(noted.applications);
    await t.correct(t.player, t.member, taken);
    expect((await effects()).applications).toEqual(loose.applications);
    // A timing on a source it does not have is still no edit.
    expect(await t.submit(t.gm, encounterRequest([{ type: "effect", values: { type: "edit", applicationId: t.app.id, revision: loose.applications[0].revision,
      overrides: { damageTiming: { anchor: "source", boundary: "end" } } } }], { encounterId: t.id }))).toMatchObject({ success: false });
  });

  test("applies a player's saved effect without its timing on the source's turn when no combatant is its source", async () => {
    const t = await table();
    const presetId = await addSharedEffect({ name: "Ember", damageTiming: { anchor: "source", boundary: "end" } });
    const versions = [];
    for (const source of ["manual", "environment", MIRA] as const) {
      expect(await t.submit(t.player, encounterRequest([{ type: "effect", values: { type: "preset", source, effect: { kind: "library", id: presetId, revision: 1 },
        targets: [{ instanceId: GUARD }] } }], { encounterId: t.id, baseVersion: (await snapshots.getSnapshot(t.id))!.version }))).toEqual({ success: true });
      versions.push((await snapshots.getSnapshot(t.id))!.effects!.applications.at(-1)!.snapshot.damageTiming);
    }
    expect(versions).toEqual([undefined, undefined, { anchor: "source", boundary: "end" }]);
  });

  test("shows players an ordinary hit and nothing of a turn without damage, and the GM can take both back", async () => {
    const t = await burned();
    const asked = t.gm.state.version;
    expect(await t.submit(t.gm, t.skip(ORIN))).toEqual({ success: true });
    const skipped = (await snapshots.getSnapshot(t.id))!.version;
    expect(await t.submit(t.gm, t.request(await t.hit({ [GUARD]: {} })))).toEqual({ success: true });
    await t.settled();
    const row = async (account: Account, version: number) => (await t.activity(account)).entries.find(entry => entry.version === version);
    // The turn that asked for it reads as any other.
    for (const account of [t.host, t.member, t.viewer]) expect((await row(account, asked))!.summary).toBe("Turn advanced");
    expect(await row(t.host, skipped)).toMatchObject({ summary: "No damage this time", affected: [{ name: "Orin" }] });
    for (const account of [t.member, t.viewer]) {
      expect(await row(account, skipped)).toBeUndefined();
      expect(JSON.stringify(await t.activity(account))).not.toMatch(/No damage this time|dueId|settlement|damageTiming/);
    }
    const [mine, theirs] = [await row(t.host, skipped + 1), await row(t.member, skipped + 1)];
    expect(theirs!.summary).toBe(mine!.summary);
    expect(mine!.summary).not.toMatch(/Effects/);
    expect(mine!.affected.map(entry => entry.name)).toEqual(["Guard"]);

    await t.correct(t.gm, t.host, skipped + 1);
    expect(await t.open()).toEqual([GUARD]);
    await t.gm.send(damage(HOUND, 2));
    await t.correct(t.gm, t.host, skipped + 1);
    expect([await t.open(), await t.hp()]).toEqual([[], [40, 40, 32, 38, 40]]);
    expect(await t.credits()).toEqual(expect.arrayContaining([["Scout", "Guard", 6]]));
    await t.correct(t.gm, t.host, skipped);
    expect(await t.open()).toEqual([ORIN]);
  });

  test("of an effect without timing can be recorded again and again, and is forgotten with the fight", async () => {
    const t = await burned(null);
    expect(t.link.dueId).toBeNull();
    for (const amount of [3, 5]) expect(await t.submit(t.gm, t.request(await t.hit({ [ORIN]: {} }, amount)))).toEqual({ success: true });
    expect(await t.hp()).toEqual([40, 40, 36, 40, 32]);
    expect((await snapshots.getSnapshot(t.id))!.effects!.settlements).toMatchObject([
      { dueId: null, outcome: { amount: 3 } }, { dueId: null, outcome: { amount: 5 } }]);
    await t.settled();
    await t.gm.send({ type: "effect", values: { type: "edit", applicationId: t.app.id, revision: t.app.revision,
      overrides: { damageTiming: { anchor: "source", boundary: "end" } } } });
    // With a timing, only a turn can ask.
    await t.refused(t.gm, await t.hit({ [ORIN]: {} }), noLonger);
    await t.gm.send(await reviewed(t.id, "resetEncounter"));
    expect((await snapshots.getSnapshot(t.id))!.effects ?? {}).not.toHaveProperty("settlements");
  });
});

test("1579 · Undo and edit reads back exactly what was entered for 9 and 5 at Half, and the replacement asks for one check on the HP it really takes", async () => {
  const t = await table();
  await t.gm.send({ type: "effect", values: { type: "apply", source: GUARD, targets: [{ instanceId: SCOUT }], preset: { name: "Ward", concentration: true } } });
  const nine = roll("9 + 5", { amount: 9, damageType: "slashing" }, { amount: 5, damageType: "fire" });
  const sent = await t.review(t.host, MIRA, nine, { [HOUND]: { share: "half" }, [GUARD]: { share: "half" }, [SCOUT]: { share: "zero" } }, [HOUND, GUARD, SCOUT]);
  expect(await t.submit(t.gm, t.request(sent))).toEqual({ success: true });
  await t.settled();
  const { version } = t.gm.state;
  // 4 and 2 for the hound. The guard resists the fire, so 4 and 1, of which 2 temporary HP take their part.
  expect(await t.hp()).toEqual([40, 40, 33, 34, 40]);
  const checks = async () => (await snapshots.getSnapshot(t.id))!.effects!.pending.length;
  expect(await checks()).toBe(1);

  const { operationId } = (await t.activity(t.host)).entries.find(entry => entry.version === version)!;
  const read = async () => (await asToken(t.http.get(`/api/dnd5e/encounters/${t.id}/history/${operationId}`), t.host.token).expect(200)).body as HistoryAction;
  expect((await read()).input).toEqual({ type: "damage", request: sent });
  await t.correct(t.gm, t.host, version);
  expect(await t.hp()).toEqual([40, 40, 36, 40, 40]);
  expect(await checks()).toBe(0);
  // The same request is good once more on the board after the Undo, and counts as one hit.
  expect(await read()).toMatchObject({ entry: { isEffective: false }, input: { request: sent } });
  expect(await t.submit(t.gm, t.request(sent))).toEqual({ success: true });
  expect(await t.hp()).toEqual([40, 40, 33, 34, 40]);
  expect(await checks()).toBe(1);
  expect((await t.stats()).events).toMatchObject([{ targetName: "Hound", effectiveAmount: 6 }, { targetName: "Guard", rawAmount: 5, tempHpAbsorbed: 2, effectiveAmount: 3 }]);

  // The check that was passed since stands in the way of its hit, and comes back after it, never before.
  await t.settled();
  const again = t.gm.state.version;
  const [due] = (await snapshots.getSnapshot(t.id))!.effects!.pending;
  await t.gm.send({ type: "effect", values: { type: "resolve", pendingId: due.id, revision: due.revision, outcome: "success" } } as DnD5eEncounterEvent);
  await t.settled();
  const passed = t.gm.state.version;
  const offer = async (at: number) => (await asToken(t.http.get(`/api/dnd5e/encounters/${t.id}/history?undone=show`), t.host.token).expect(200)).body.entries
    .find((entry: { version: number }) => entry.version === at).correction as { ok: boolean; reason?: string; preview: never };
  const reverse = async (at: number) => { await t.gm.send({ type: "history", values: (await offer(at)).preview }); await t.settled(); };
  expect(await offer(again)).toMatchObject({ ok: false, reason: "dependency" });
  await reverse(passed);
  expect(await checks()).toBe(1);
  await reverse(again);
  expect(await offer(passed)).toMatchObject({ ok: false, reason: "dependency" });
  await reverse(again);
  expect(await checks()).toBe(1);
  await reverse(passed);
  expect(await checks()).toBe(0);
  await reverse(passed);
  await reverse(again);

  // Gear that changed after the draft was opened refuses it, and nothing is applied.
  await t.edit(t.templates.hound, { resistances: [{ damageType: "slashing" }] });
  await t.refused(t.gm, sent, /./);
});

test("an effect that lessened a hit, or took all of it, is not undone from under it, and one that had no say is", async () => {
  const t = await table();
  const give = async (name: string, mode: "resist" | "immune", value: string) => {
    await t.gm.send({ type: "effect", values: { type: "apply", source: MIRA, targets: [{ instanceId: MIRA }], preset: { name, changes: [{ kind: "defense", mode, value }] } } });
    return t.gm.state.version;
  };
  const rage = await give("Rage", "resist", "slashing"), ward = await give("Ward", "immune", "cold"), idle = await give("Idle", "resist", "fire");
  const hits: number[] = [];
  for (const [amount, damageType] of [[9, "slashing"], [5, "cold"]] as const) {
    const sent = await t.review(t.host, SCOUT, roll(String(amount), { amount, damageType }), { [MIRA]: {} });
    expect(await t.submit(t.gm, t.request(sent))).toEqual({ success: true });
    await t.settled();
    hits.push((await snapshots.getSnapshot(t.id))!.version);
  }
  expect((await t.hp())[0]).toBe(36);
  const offer = async (version: number) => (await t.activity(t.host)).entries.find(row => row.version === version)!.correction;
  for (const [effect, hit] of [[rage, hits[0]], [ward, hits[1]]]) {
    expect(await offer(effect)).toMatchObject({ ok: false, reason: "dependency" });
    await t.correct(t.gm, t.host, hit);
    expect(await offer(effect)).toMatchObject({ ok: true });
  }
  expect(await offer(idle)).toMatchObject({ ok: true });
});

test("a resistance from effects halves once, is refused when it ended after the preview, and leaves its damage correctable after that", async () => {
  const t = await table();
  const changes = [{ kind: "defense", mode: "resist", value: "slashing" }] as const;
  for (const name of ["Rage", "Stoneskin"]) {
    await t.gm.send({ type: "effect", values: { type: "apply", source: MIRA, targets: [{ instanceId: MIRA }], preset: { name, changes: [...changes] } } });
  }
  const slash = roll("9", { amount: 9, damageType: "slashing" });
  const [mine] = (await t.preview(t.member, [MIRA])).recipients, [theirs] = (await t.preview(t.host, [MIRA])).recipients;
  expect(theirs.facts).toMatchObject({ defenses: [{ damageType: "slashing", kind: "resistance", sources: ["Rage", "Stoneskin"] }] });
  // Which creature is behind an effect is not for its bearer to read here.
  expect(mine.facts).toEqual({ targetId: MIRA, status: "known", defenses: [{ damageType: "slashing", kind: "resistance" }] });

  const hit = () => t.review(t.host, SCOUT, slash, { [MIRA]: {} });
  expect(await t.submit(t.gm, t.request(await hit()))).toEqual({ success: true });
  expect(await t.hp()).toEqual([36, 40, 36, 40, 40]);
  await t.settled();
  const { version } = (await snapshots.getSnapshot(t.id))!;

  const early = await hit();
  for (const { id, revision, recipients } of t.gm.state.effects!.applications) {
    await t.gm.send({ type: "effect", values: { type: "remove", applicationId: id, revision, recipientId: recipients[0].id } });
  }
  await t.settled();
  await t.refused(t.gm, early, /^The hit changed/);
  await t.correct(t.gm, t.host, version);
  expect(await t.hp()).toEqual([40, 40, 36, 40, 40]);
  await t.correct(t.gm, t.host, version);
  expect(await t.hp()).toEqual([36, 40, 36, 40, 40]);
  expect(await t.submit(t.gm, t.request(await hit()))).toEqual({ success: true });
  expect(await t.hp()).toEqual([27, 40, 36, 40, 40]);

  const entry = (await t.activity(t.host)).entries.find(row => row.version === version)!;
  const plan = (await asToken(t.http.get(`/api/dnd5e/encounters/${t.id}/history/${entry.operationId}/rewind-preview`).query({ kind: "rewind" }), t.host.token).expect(200)).body as RewindPreview;
  if (!plan.ok) throw new Error(plan.reason);
  await t.gm.send({ type: "history", values: plan.preview });
  await t.settled();
  expect(await t.hp()).toEqual([40, 40, 36, 40, 40]);
  expect(t.gm.state.effects!.applications.map(app => app.snapshot.name)).toEqual(["Rage", "Stoneskin"]);
});

test("a surge of Wild Magic halves or doubles what its Sorcerer takes, and Undo gives back just that", async () => {
  const t = await table(), metadata: PcCatalogMetadata = {};
  featureUseGrants("subclassFeature:wild magic surge|sorcerer|xphb|wild magic|xphb|3|xphb", metadata);
  for (const [variant, damageType, taken] of [["33-36", "poison", 5], ["37-40", "poison", 20], ["93-96", "piercing", 20], ["93-96", "poison", 10]] as const) {
    // What a row leaves on others too is a use of its own.
    const surge = metadata.uses!.find(({ effect }) => effect?.variants?.some(({ key }) => key === variant))!;
    const preset = leftPreset({ name: surge.name, category: "Feature", concentration: false }, surge.effect, variant)!;
    await t.gm.send({ type: "effect", values: { type: "apply", source: MIRA, targets: [{ instanceId: MIRA }], preset } });
    expect(await t.submit(t.gm, t.request(await t.review(t.host, SCOUT, roll("10", { amount: 10, damageType }), { [MIRA]: {} })))).toEqual({ success: true });
    await t.settled();
    expect((await t.hp())[MIRA]).toBe(40 - taken);
    await t.correct(t.gm, t.host, (await snapshots.getSnapshot(t.id))!.version);
    expect((await t.hp())[MIRA]).toBe(40);
    const [{ id: applicationId, revision }] = t.gm.state.effects!.applications;
    await t.gm.send({ type: "effect", values: { type: "remove", applicationId, revision } });
  }
});
