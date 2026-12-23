import { reviewed } from "../../fixtures/lifecycle.js";
import { expect, test } from "vitest";
import type { CampaignCombatStats, CombatEventRecord, CombatEventSource, EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { corePool } from "src/db.js";
import { addEntity, removeEntity } from "../../fixtures/encounters.js";
import { createCompendium } from "../../support/compendium.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { startSocketServer } from "../../support/socket.js";

const MIRA = 0, ORIN = 1, CAPTAIN = 2, GOBLIN_1 = 3, GOBLIN_2 = 4, GOBLIN_3 = 5;
const member = (instanceId: number): CombatEventSource => ({ kind: "combatant", instanceId });
const group = (groupId: number): CombatEventSource => ({ kind: "group", groupId });
const hit = (targetId: number, amount: number, source?: CombatEventSource): DnD5eEncounterEvent =>
  ({ type: "damage", values: { targetId, amount, ...(source ? { source } : {}) } });

/** A running fight with exact HP: two PCs and their Captain against three goblins that share one group,
 * unless they fight `apart`. */
async function fight({ apart = false } = {}) {
  const { gm: host, player, campaign, send, createEntity, joinParty } = await createCompendium();
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Mill", gm_notes: [],
  }, host.user);
  const template = async (name: string, patch: object = {}) => (await createEntity(name, patch)).templateId;
  const mira = await template("Mira", { role: "pc", hp: 24 });
  const orin = await template("Orin", { role: "pc", hp: 27 });
  const captain = await template("Captain", { hp: 18 });
  const goblin = await template("Goblin");
  for (const pc of [mira, orin]) await joinParty(pc);
  await send("put", `/entities/${mira}/controllers`, { userIds: [player.user.id] }).expect(200);
  const server = await startSocketServer();
  const gm = await scriptedEncounterClient(await server.connect("/encounter", host.token), id, "GM");
  const roster = (command: RosterRequest) =>
    gm.send({ type: "roster", values: { expectedVersion: gm.state.version, command } });
  await gm.send([mira, orin, captain, goblin, goblin, goblin].map(addEntity));
  await gm.send({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } });
  if (!apart) await roster({ type: "group", name: "Mill raiders", memberIds: [GOBLIN_1, GOBLIN_2, GOBLIN_3], rollerId: GOBLIN_1 });
  const raiders = gm.state.roster!.groups[0]?.id;
  await gm.send({ type: "startCombat", values: {} });

  const http = createHttpAgent();
  const path = `/encounters/${id}`;
  const stats = async (token = host.token) =>
    (await send("get", path + "/stats", undefined, token).expect(200)).body as EncounterCombatStats;
  const campaignStats = async (token = host.token) => (await asToken(
    http.get(`/api/campaigns/${campaign.id}/stats${token === host.token ? "?includeRunning=true" : ""}`), token).expect(200)).body as CampaignCombatStats;
  const activity = async (token = host.token) =>
    (await send("get", path + "/history", undefined, token).expect(200)).body as EncounterHistory;
  const credit = (eventId: number, source: CombatEventSource, token = host.token) =>
    asToken(http.patch(`/api/dnd5e${path}/combat-events/${eventId}`), token).send({ source });
  const corrected = async (eventId: number, source: CombatEventSource) =>
    (await credit(eventId, source).expect(200)).body as CombatEventRecord;
  const dealt = async () => Object.fromEntries((await stats()).combatants.filter(row => row.damageDealt)
    .map(row => [row.name, row.damageDealt]));
  const reverse = async (version: number) => {
    const correction = (await activity()).entries.find(entry => entry.version === version)?.correction;
    if (!correction?.ok) throw new Error(`Not offered: ${correction?.reason}`);
    await gm.send({ type: "history", values: correction.preview });
  };
  const hp = async () => (await snapshots.getSnapshot(id))!.entityStates.map(row => row.currentHp);
  const asPlayer = async () => scriptedEncounterClient(await server.connect("/encounter", player.token), id, "Player");
  return { id, host, player, asPlayer, campaign, gm, send, path, roster, raiders, captain, goblin, stats, campaignStats, activity, credit, corrected, dealt, reverse, hp };
}

test("Correcting one recipient of a shared hit moves only that credit, through Undo and Redo and back to the original", async () => {
  const t = await fight();
  await t.gm.send(hit(CAPTAIN, 4, member(MIRA)));
  await t.gm.send(hit(ORIN, 5, group(t.raiders)));
  await t.gm.send([hit(CAPTAIN, 6, member(GOBLIN_2)), hit(ORIN, 6, member(GOBLIN_2))]);
  const version = t.gm.state.version;
  const before = await t.stats();
  const raiders = (stats: EncounterCombatStats) => stats.combatants.find(row => row.groupId === t.raiders);
  expect(raiders(before)).toMatchObject({ side: "enemy", damageDealt: 17, hitsLanded: 3,
    members: [{ instanceId: GOBLIN_2, damageDealt: 12 }, { instanceId: null, damageDealt: 5 }] });
  expect(before.sideTotals.enemy.damageDealt).toBe(17);
  expect((await t.campaignStats()).enemySummary).toMatchObject({ totalDamageDealt: 17, topThreats: [{ damageDealt: 17 }] });
  const [toCaptain, toOrin] = before.events.slice(-2);

  expect(await t.corrected(toCaptain.id, member(MIRA))).toMatchObject({
    id: toCaptain.id, sourceName: "Mira", sourceRole: "pc", actor: { instanceId: GOBLIN_2 },
    correctedFrom: { kind: "group", instanceId: GOBLIN_2, group: { id: t.raiders } },
  });
  const after = await t.stats();
  expect(after.combatants.find(row => row.name === "Mira")?.damageDealt).toBe(10);
  expect(raiders(after)).toMatchObject({ damageDealt: 11, members: [{ instanceId: GOBLIN_2, damageDealt: 6 }, { instanceId: null, damageDealt: 5 }] });
  expect(after.events.find(event => event.id === toOrin.id)).toEqual(toOrin);
  expect(after.combatants.find(row => row.name === "Captain")?.damageTaken).toBe(10);
  expect((await t.hp()).slice(0, 3)).toEqual([24, 16, 8]);
  expect((await t.campaignStats()).partyStats.find(row => row.name === "Mira")?.damageDealt).toBe(10);
  const results = async () => (await t.activity()).entries.find(entry => entry.version === version)!.results.map(result => result.event);
  expect(await results()).toEqual(after.events.slice(-2));

  await t.reverse(version);
  expect(await t.dealt()).toEqual({ Mira: 4, "Mill raiders": 5 });
  await t.credit(toCaptain.id, member(ORIN)).expect(404);
  // The undone action still says what it did, and whose credit was corrected.
  expect(await results()).toEqual(after.events.slice(-2));
  await t.reverse(version);
  expect(await t.stats()).toEqual(after);
  expect(await t.corrected(toCaptain.id, member(GOBLIN_2))).toEqual(toCaptain);
  expect(await t.stats()).toEqual(before);
});

test("Later group edits, departures and side changes leave earlier credit alone, and corrections use the groups of that moment", async () => {
  const t = await fight();
  await t.gm.send([hit(ORIN, 5, member(GOBLIN_1)), hit(CAPTAIN, 2)]);
  const recorded = (await t.stats()).events;
  const [first, loose] = recorded;
  expect(first).toMatchObject({ sourceKind: "group", sourceSide: "enemy", sourceGroup: { name: "Mill raiders", pooled: true } });

  await t.roster({ type: "editGroup", groupId: t.raiders, name: "Deserters" });
  await t.roster({ type: "split", memberIds: [GOBLIN_2] });
  await t.roster({ type: "edit", instanceId: GOBLIN_1, affiliation: "ally" });
  await t.roster({ type: "group", name: "Mill raiders", memberIds: [GOBLIN_2], rollerId: GOBLIN_2 });
  const later = t.gm.state.roster!.groups.find(row => row.memberIds.includes(GOBLIN_2))!.id;
  await t.gm.send([hit(ORIN, 1, member(GOBLIN_1)), hit(CAPTAIN, 1, member(GOBLIN_2))]);
  expect((await t.stats()).events.slice(0, 2)).toEqual(recorded);
  // The same goblins on both sides, and two groups of one name, stay apart.
  expect((await t.stats()).combatants.filter(row => row.groupId !== undefined).map(row => [row.groupId, row.side, row.name, row.damageDealt]).sort())
    .toEqual([[t.raiders, "enemy", "Mill raiders", 5], [t.raiders, "ally", "Deserters", 1], [later, "enemy", "Mill raiders", 1]].sort());

  await t.gm.send(removeEntity(GOBLIN_2));
  await t.gm.send(addEntity(t.goblin));
  // Goblin 2 has since split, regrouped and left. At the hit it was one of the original raiders.
  expect(await t.corrected(loose.id, member(GOBLIN_2))).toMatchObject({
    sourceKind: "group", sourceInstanceId: GOBLIN_2, sourceSide: "enemy", actor: null, sourceGroup: { id: t.raiders, name: "Mill raiders" },
  });
  expect(await t.corrected(loose.id, group(t.raiders))).toMatchObject({ sourceInstanceId: null, sourceName: "Mill raiders", actor: null });
  await t.credit(loose.id, group(later)).expect(400);
  expect(await t.corrected(loose.id, member(GOBLIN_3 + 1))).toMatchObject({ sourceKind: "combatant", sourceSide: null, sourceGroup: null });
  // Naming only the group for a hit whose attacker is known keeps that attacker.
  await t.corrected(first.id, { kind: "environment" });
  expect(await t.corrected(first.id, group(t.raiders))).toEqual(first);
});

test("A group set to individual credit counts its members apart from then on, and is no choice of its own", async () => {
  const t = await fight();
  await t.gm.send(hit(ORIN, 3, member(GOBLIN_1)));
  await t.roster({ type: "editGroup", groupId: t.raiders, credit: "individual" });
  await t.gm.send([hit(ORIN, 2, member(GOBLIN_1)), hit(CAPTAIN, 1, group(t.raiders))]);
  const { events } = await t.stats();
  expect(events.map(event => [event.sourceKind, event.sourceInstanceId])).toEqual([["group", GOBLIN_1], ["combatant", GOBLIN_1], ["unknown", null]]);
  await t.credit(events[2].id, group(t.raiders)).expect(400);
  await t.roster({ type: "editGroup", groupId: t.raiders, credit: null });
  await t.gm.send(hit(ORIN, 1, group(t.raiders)));
  expect((await t.stats()).events.at(-1)).toMatchObject({ sourceKind: "group", sourceInstanceId: null });
});

test("A revival and its healing are corrected apart, and a player cannot correct either", async () => {
  const t = await fight();
  await t.gm.send(hit(ORIN, 27, member(GOBLIN_1)));
  await t.gm.send({ type: "heal", values: { targetId: ORIN, amount: 7, source: member(MIRA) } });
  const [healing, revival] = (await t.stats()).events.slice(-2);
  expect([healing.eventType, revival.eventType]).toEqual(["heal", "revived"]);
  await t.credit(revival.id, member(CAPTAIN), t.player.token).expect(403);
  await t.corrected(revival.id, member(CAPTAIN));
  const { combatants, events } = await t.stats();
  expect(events.find(event => event.id === healing.id)).toEqual(healing);
  const row = (name: string) => combatants.find(item => item.name === name);
  expect(row("Mira")).toMatchObject({ healingDone: 7, revivesGiven: 0 });
  expect(row("Captain")).toMatchObject({ healingDone: 0, revivesGiven: 1 });
  expect((await t.hp())[ORIN]).toBe(7);
});

test("Players read a group by its creatures' name, and not at all while one of its members is hidden", async () => {
  const t = await fight();
  const facts = (await t.send("get", `${t.path}/damage-preview?campaignId=${t.campaign.id}&sourceId=none&targetIds=${ORIN}`).expect(200)).body as DamagePreview;
  await t.gm.send({ type: "reviewDamage", values: {
    encounterId: facts.encounterId, runId: facts.runId, source: null, actionSource: group(t.raiders),
    mode: "resolved", expression: "5", amount: 5, recipients: facts.recipients.map(row => ({ ...row, share: "full" })),
  } as unknown as DamageRequest });
  await t.gm.send(hit(ORIN, 4, member(GOBLIN_1)));
  const reads = async () => [await t.stats(t.player.token), await t.campaignStats(t.player.token), await t.activity(t.player.token)] as const;

  const live = await t.activity(t.player.token);
  expect(live.entries[0].results).toMatchObject([{ event: { sourceKind: "group", sourceName: "Goblin 1", sourceGroup: { name: "Goblin", memberIds: [] }, actor: null } }]);
  expect(live.entries[1].results).toMatchObject([{ event: { sourceName: "Goblin", sourceInstanceId: null } }]);
  expect(JSON.stringify(live)).not.toMatch(/raiders/i);

  await t.gm.send({ type: "setHidden", values: { targetId: GOBLIN_3, hidden: true } });
  await t.gm.send(await reviewed(t.gm.state.id, "endCombat"));
  const [stats, campaign, activity] = await reads();
  expect(JSON.stringify([stats, campaign, activity])).not.toMatch(/raiders|Goblin 3/i);
  expect(stats.events).toMatchObject([
    { sourceKind: "unknown", sourceName: null, sourceSide: null, sourceGroup: null, effectiveAmount: 5 },
    { sourceKind: "combatant", sourceInstanceId: GOBLIN_1, sourceGroup: null, effectiveAmount: 4 },
  ]);
  expect(stats.combatants.every(row => row.groupId === undefined)).toBe(true);
  expect(stats.combatants.find(row => row.name === "Orin")?.damageTaken).toBe(9);
  expect(campaign.attribution).toMatchObject({ totalDamageEvents: 2, attributedDamageEvents: 1 });
  // The first hit may have been the hidden goblin's, so its action is withheld altogether.
  expect(activity.entries.flatMap(entry => entry.results)).toMatchObject([{ event: { sourceInstanceId: GOBLIN_1 } }]);
  expect((await t.stats()).combatants.find(row => row.groupId === t.raiders)?.damageDealt).toBe(9);
});

test("A PC the GM moves to the enemy counts there from then on, while one that is an enemy only by default stays with the party", async () => {
  const t = await fight({ apart: true });
  const side = (instanceId: number, affiliation: "party" | "enemy") =>
    t.roster({ type: "edit", instanceId, affiliation, privateLabel: "Watch them" });
  await side(MIRA, "party");
  await t.gm.send(hit(CAPTAIN, 4, member(MIRA)));
  await t.gm.send(hit(CAPTAIN, 1));
  // The member form resends the side it shows. Orin was added as everyone is, without a choice.
  await side(ORIN, "enemy");
  await side(MIRA, "enemy");
  const moved = t.gm.state.version;
  await t.gm.send([hit(CAPTAIN, 6, member(MIRA)), hit(MIRA, 3, member(ORIN))]);
  await t.gm.send(hit(CAPTAIN, 2));

  const rows = async () => (await t.stats()).combatants.filter(row => row.role === "pc")
    .map(row => [row.name, row.side, row.damageDealt, row.damageTaken]).sort();
  expect(await rows()).toEqual([["Mira", "enemy", 6, 3], ["Mira", "party", 4, 0], ["Orin", "party", 3, 0]]);
  // A correction uses the side of its own moment.
  const { events } = await t.stats();
  expect(await t.corrected(events[1].id, member(MIRA))).toMatchObject({ sourceSide: "party" });
  expect(await t.corrected(events[4].id, member(MIRA))).toMatchObject({ sourceSide: "enemy" });
  expect(await rows()).toEqual([["Mira", "enemy", 8, 3], ["Mira", "party", 5, 0], ["Orin", "party", 3, 0]]);
  expect((await t.stats()).sideTotals).toMatchObject({ party: { damageDealt: 8, damageTaken: 0 }, enemy: { damageDealt: 8 } });

  // Taking the move back returns her to the party for what follows, and changes nothing recorded.
  await t.reverse(moved);
  await t.gm.send(hit(CAPTAIN, 1, member(MIRA)));
  expect(await rows()).toEqual([["Mira", "enemy", 8, 3], ["Mira", "party", 6, 0], ["Orin", "party", 3, 0]]);
  await t.gm.send(await reviewed(t.gm.state.id, "endCombat"));
  const campaign = await t.campaignStats(t.player.token);
  expect(campaign.partyStats.map(row => [row.name, row.damageDealt]).sort()).toEqual([["Mira", 6], ["Orin", 3]]);
  expect(campaign.enemySummary).toMatchObject({ totalDamageDealt: 8, topThreats: [{ name: "Mira", damageDealt: 8 }] });
  expect(campaign.encounterTimeline).toMatchObject([{ partyDamageDealt: 9, partyDamageTaken: 0 }]);
});

test("Players read every combatant under the number their own board shows, in Activity and after End", async () => {
  const t = await fight();
  await t.gm.send({ type: "setHidden", values: { targetId: GOBLIN_2, hidden: true } });
  await t.gm.send([hit(GOBLIN_3, 2, member(MIRA)), hit(ORIN, 3, member(GOBLIN_3)), hit(CAPTAIN, 1)]);
  const loose = (await t.stats()).events[2];
  await t.corrected(loose.id, member(GOBLIN_3));

  const [entry] = (await t.activity(t.player.token)).entries;
  // Hiding the second goblin leaves no gap: the third is "Goblin 2" in the label and inside the result.
  expect(entry.results.map(({ name, event }) => [name, event?.targetName, event?.sourceName])).toEqual([
    ["Goblin 2", "Goblin 2", "Mira"], ["Orin", "Orin", "Goblin 2"], ["Captain", "Captain", "Goblin 2"],
  ]);
  const gm = (await t.activity()).entries[0].results;
  expect(gm.map(({ name, event }) => [name, event?.targetName, event?.sourceName])).toEqual([
    ["Goblin 3", "Goblin 3", "Mira"], ["Orin", "Orin", "Goblin 3"], ["Captain", "Captain", "Goblin 3"],
  ]);

  await t.gm.send(await reviewed(t.gm.state.id, "endCombat"));
  const [stats, campaign] = [await t.stats(t.player.token), await t.campaignStats(t.player.token)];
  expect(stats.events.map(event => [event.targetName, event.sourceName])).toEqual([["Goblin 2", "Mira"], ["Orin", "Goblin 2"], ["Captain", "Goblin 2"]]);
  expect(stats.combatants.map(row => row.name).sort()).toEqual(["Captain", "Goblin 2", "Mira", "Orin"]);
  expect(campaign.enemySummary.topThreats).toMatchObject([{ name: "Goblin 2", damageDealt: 4 }]);
  expect(JSON.stringify([stats, campaign, await t.activity(t.player.token)])).not.toMatch(/Goblin 3|raiders/);
  expect(await t.dealt()).toEqual({ Mira: 2, "Mill raiders": 4 });
});

test("A combatant that has left keeps the number players last saw", async () => {
  const t = await fight({ apart: true });
  await t.gm.send({ type: "setHidden", values: { targetId: GOBLIN_1, hidden: true } });
  await t.gm.send(hit(ORIN, 3, member(GOBLIN_3)));
  await t.gm.send(removeEntity(GOBLIN_3));
  await t.gm.send(await reviewed(t.gm.state.id, "endCombat"));
  expect((await t.activity(t.player.token)).entries.flatMap(entry => entry.results)).toMatchObject([{ event: { sourceName: "Goblin 2" } }]);
  expect((await t.stats(t.player.token)).events).toMatchObject([{ sourceName: "Goblin 2" }]);
  expect((await t.campaignStats(t.player.token)).enemySummary.topThreats).toMatchObject([{ name: "Goblin 2" }]);
  expect((await t.stats()).events).toMatchObject([{ sourceName: "Goblin 3" }]);
});

test("Editing a template after the fight changes neither who can be credited nor under which name and role", async () => {
  for (const apart of [false, true]) {
    const t = await fight({ apart });
    // Neither the Captain nor a goblin takes part, so only the recorded board can tell who they were.
    await t.gm.send(hit(ORIN, 5));
    await t.gm.send(await reviewed(t.gm.state.id, "endCombat"));
    const [loose] = (await t.stats()).events;
    await t.send("put", `/entities/${t.captain}`, { data: { name: "Commander", role: "pc" } }).expect(200);
    await t.send("put", `/entities/${t.goblin}`, { data: { name: "Turncoat", role: "pc" } }).expect(200);

    expect(await t.corrected(loose.id, member(CAPTAIN))).toMatchObject({
      sourceKind: "combatant", sourceName: "Captain", sourceRole: "creature", sourceSide: "enemy",
    });
    expect(await t.corrected(loose.id, member(GOBLIN_2))).toMatchObject({
      sourceKind: apart ? "combatant" : "group", sourceInstanceId: GOBLIN_2, sourceName: "Goblin 2", sourceRole: "creature", sourceSide: "enemy",
    });
    if (apart) continue;
    expect(await t.corrected(loose.id, group(t.raiders))).toMatchObject({
      sourceKind: "group", sourceName: "Mill raiders", sourceRole: "creature", sourceGroup: { pooled: true, publicName: "Goblin", memberIds: [GOBLIN_1, GOBLIN_2, GOBLIN_3] },
    });
    expect((await t.stats()).sideTotals).toMatchObject({ enemy: { damageDealt: 5 }, party: { damageDealt: 0, damageTaken: 5 } });
  }
});

test("On a record from before templates were kept, a correction claims no role or side that its own event did not record", async () => {
  const t = await fight();
  await t.gm.send(hit(ORIN, 5));
  const [loose] = (await t.stats()).events;
  const unsupported = async (enemy: number) => {
    expect(await t.corrected(loose.id, member(CAPTAIN))).toMatchObject({ sourceKind: "combatant", sourceRole: null, sourceSide: null });
    expect((await t.stats()).sideTotals).toMatchObject({
      party: { damageDealt: 0 }, enemy: { damageDealt: enemy }, unknown: { damageDealt: 5 },
    });
    await t.credit(loose.id, group(t.raiders)).expect(400);
    expect(await t.corrected(loose.id, member(GOBLIN_2))).toMatchObject({ sourceKind: "combatant", sourceRole: null, sourceSide: null });
    // The target's own role was recorded, so a PC stays a known PC.
    expect(await t.corrected(loose.id, member(ORIN))).toMatchObject({ sourceRole: "pc", sourceSide: null });
  };
  const forget = () => corePool.execute(
    "UPDATE dnd5e.encounter_actions SET payload = JSON_REMOVE(payload, '$.templates') WHERE encounter_id = ? AND operation_version = ?",
    [t.id, loose.operationVersion]);
  await forget();
  await unsupported(0);

  // What a later hit records about edited templates says nothing about this one.
  await t.send("put", `/entities/${t.captain}`, { data: { name: "Commander", role: "pc" } }).expect(200);
  await t.gm.send(hit(CAPTAIN, 1, member(GOBLIN_1)));
  expect((await t.stats()).events[1]).toMatchObject({ targetRole: "pc", sourceKind: "group", sourceRole: "creature" });
  await t.gm.send(await reviewed(t.gm.state.id, "endCombat"));
  await unsupported(1);
});

test("1557 · A player's shared hit is credited only as they chose, themselves included, in Activity and statistics for both sides", async () => {
  const t = await fight();
  const share = async (source: number | null) => {
    const facts = (await t.send("get", `${t.path}/damage-preview?campaignId=${t.campaign.id}&sourceId=${source ?? "none"}&targetIds=${MIRA},${CAPTAIN}`,
      undefined, t.player.token).expect(200)).body as DamagePreview;
    await (await t.asPlayer()).send({ type: "reviewDamage", values: {
      encounterId: facts.encounterId, runId: facts.runId, source: facts.source, actionSource: source === null ? { kind: "unknown" } : member(source),
      mode: "rolled", expression: "6", portions: [{ amount: 6 }],
      recipients: facts.recipients.map(row => ({ ...row, share: "full", ...(row.facts.status === "settled" && { settledAmount: 6 }) })),
    } as unknown as DamageRequest });
  };
  await share(null);
  expect(await t.hp()).toEqual([18, 27, 12, 20, 20, 20]);
  await share(MIRA);
  expect(await t.hp()).toEqual([12, 27, 6, 20, 20, 20]);
  for (const token of [t.host.token, t.player.token]) {
    expect((await t.activity(token)).entries.slice(0, 2).map(entry => entry.results.map(({ event }) => [event?.targetInstanceId, event?.sourceInstanceId ?? null])))
      .toEqual([[[MIRA, MIRA], [CAPTAIN, MIRA]], [[MIRA, null], [CAPTAIN, null]]]);
  }
  await t.gm.send(await reviewed(t.id, "endCombat"));
  for (const token of [t.host.token, t.player.token]) {
    const { events, combatants } = await t.stats(token);
    expect(events.map(event => [event.targetInstanceId, event.effectiveAmount, event.sourceKind, event.sourceInstanceId]))
      .toEqual([[MIRA, 6, "unknown", null], [CAPTAIN, 6, "unknown", null], [MIRA, 6, "combatant", MIRA], [CAPTAIN, 6, "combatant", MIRA]]);
    expect(combatants.filter(row => row.damageDealt).map(row => [row.name, row.damageDealt])).toEqual([["Mira", 12]]);
  }
});

test("1586 · A credit correction leaves HP alone, an Undo leaves a later heal of somebody else, and only a confirmed rewind takes back both", async () => {
  const t = await fight({ apart: true });
  const heal = (targetId: number, amount: number): DnD5eEncounterEvent => ({ type: "heal", values: { targetId, amount, source: member(ORIN) } });
  const page = async () => (await t.activity()).entries;
  const at = async (version: number) => (await page()).find(entry => entry.version === version)!;
  await t.gm.send(hit(ORIN, 9, member(GOBLIN_1)));
  const early = t.gm.state.version;
  await t.gm.send(hit(CAPTAIN, 5, member(GOBLIN_1)));
  const rook = t.gm.state.version;
  await t.gm.send(heal(ORIN, 4));
  const later = t.gm.state.version;
  const before = await t.hp();
  expect(await t.corrected((await at(rook)).results[0].event!.id, member(MIRA))).toMatchObject({ sourceName: "Mira" });
  expect(await t.hp()).toEqual(before);

  // One press, for that hit alone.
  expect(await at(rook)).toMatchObject({ correction: { ok: true, review: false, outcomes: [{ kind: "hp", instanceId: CAPTAIN, before: 13, after: 18 }] } });
  await t.reverse(rook);
  expect((await t.hp()).slice(ORIN, GOBLIN_1)).toEqual([22, 18]);
  expect((await at(later)).isEffective).toBe(true);

  // The heal rests on the earlier hit. It is named, and nothing is taken back until both are agreed to.
  expect((await at(early)).correction).toEqual({ ok: false, reason: "dependency", blockerId: (await at(later)).operationId });
  const { body } = await t.send("get", `${t.path}/history/${(await at(early)).operationId}/rewind-preview`, undefined, t.host.token).expect(200);
  const plan = body as { ok: true; preview: object; actions: { version: number }[]; outcomes: object[] };
  expect(plan.actions.map(action => action.version)).toEqual([early, later]);
  expect(plan.outcomes).toMatchObject([{ kind: "hp", instanceId: ORIN, before: 22, after: 27 }]);
  const version = t.gm.state.version;
  await t.gm.send({ type: "history", values: plan.preview as never });
  expect(t.gm.state.version).toBe(version + 1);
  expect((await t.hp()).slice(ORIN, GOBLIN_1)).toEqual([27, 18]);
});

test("1595 · A replacement counts once and anew, and the original comes back with the credit and exclusion it had, in either order of two Redos", async () => {
  const t = await fight({ apart: true });
  await t.gm.send(hit(CAPTAIN, 8, member(GOBLIN_1)));
  const original = t.gm.state.version;
  const [{ id }] = (await t.stats()).events;
  const patch = (body: object) => asToken(createHttpAgent().patch(`/api/dnd5e${t.path}/combat-events/${id}`), t.host.token).send(body);
  await patch({ source: member(MIRA), isVoided: true }).expect(200);
  const excluded = await t.stats();
  await t.reverse(original);
  await patch({ source: member(ORIN) }).expect(404);
  // What the GM's draft sends: another amount, for whoever it names, without the exclusion.
  await t.gm.send(hit(CAPTAIN, 5, member(ORIN)));
  const replacement = t.gm.state.version;
  expect(await t.dealt()).toEqual({ Orin: 5 });
  expect((await t.stats()).combatants.find(row => row.name === "Captain")?.damageTaken).toBe(5);
  expect((await t.hp())[CAPTAIN]).toBe(13);
  const offer = async (version: number) => (await t.activity()).entries.find(entry => entry.version === version)!.correction;
  expect(await offer(original)).toMatchObject({ ok: false, reason: "dependency" });

  await t.reverse(replacement);
  await t.reverse(original);
  expect((await t.stats()).events).toEqual(excluded.events);
  expect(await t.dealt()).toEqual({});
  expect((await t.hp())[CAPTAIN]).toBe(10);
  expect(await offer(replacement)).toMatchObject({ ok: false, reason: "dependency" });

  // A second hit on somebody else rests on neither.
  await t.gm.send(hit(ORIN, 3, member(GOBLIN_2)));
  const apart = t.gm.state.version;
  const both = await t.stats();
  for (const order of [[original, apart], [apart, original]]) {
    for (const version of order) await t.reverse(version);
    expect((await t.hp()).slice(ORIN, GOBLIN_1)).toEqual([27, 18]);
    for (const version of order) await t.reverse(version);
    expect(await t.stats()).toEqual(both);
    expect((await t.hp()).slice(ORIN, GOBLIN_1)).toEqual([24, 10]);
  }
});
