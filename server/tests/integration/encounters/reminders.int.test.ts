import { reactionMark } from "shared/domain/encounters/dnd5e/testSupport.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CampaignCombatStats, EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import {
  forecastReminders, pendingReminders, scheduleOf, type ReminderPlan, type ScheduleCommand,
} from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent, TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { addEntity, damage, encounterRequest, turnRequest } from "../../fixtures/encounters.js";
import { confirmation } from "../../fixtures/lifecycle.js";
import { reversible, twoTurnTable } from "../../fixtures/twoTurnTable.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { closeSocketServers, emitWithAck, startSocketServer } from "../../support/socket.js";

afterEach(() => vi.restoreAllMocks());

const SECRET = "ZZ-private-prompt";
const refused = { success: false };
const plan = (count: number | null, side: "start" | "end", more: Partial<ReminderPlan> = {}): ReminderPlan =>
  ({ text: `${SECRET} ${count} ${side}`, round: 1, repeat: false, count, side, ...more });
const command = (values: ScheduleCommand): DnD5eEncounterEvent => ({ type: "schedule", values });
const create = (state: DnD5eEncounterState, value: ReminderPlan) => command({ type: "create", id: scheduleOf(state).nextId, plan: value });
const waiting = (state: DnD5eEncounterState) => pendingReminders(scheduleOf(state)).map(({ round, count, side }) => [round, count, side]);

/** Turns at 22, 17, 12 and 8. The player runs all of them. */
async function table() {
  const base = await twoTurnTable([22, 17, 8], 12);
  const { gm, host, player, advance } = base;
  const http = createHttpAgent();
  const id = gm.state.id;
  const remind = async (...plans: ReminderPlan[]) => {
    for (const value of plans) await gm.send(create(gm.state, value));
  };
  const forecast = () => forecastReminders(rosterState(gm.state));
  /** The GM's own advance, with an answer for each reminder the review shows. */
  const reviewed = (done: (index: number) => boolean = () => false): { type: "advanceTurn"; values: TurnAdvance } => {
    const request = advance();
    return { ...request, values: { ...request.values, reminders: forecast().map(({ reminderId, round, revision }, index) =>
      ({ reminderId, round, revision, ...(done(index) && { done: true as const }) })) } };
  };
  const history = async (account: typeof host = host) =>
    (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), account.token).expect(200)).body as EncounterHistory;
  const undoable = async (account: typeof host, version: number) => {
    const { correction } = (await history(account)).entries.find(entry => entry.version === version)!;
    if (!correction?.ok) throw new Error(`No correction: ${correction?.reason}`);
    return { type: "history", values: correction.preview } satisfies DnD5eEncounterEvent;
  };
  return { ...base, http, id, remind, forecast, reviewed, history, undoable, player };
}

test("a player ends their turn without a word about the reminder it passed, and takes it back after the GM settled and edited it", async () => {
  const { gm, member, host, player, stored, advance, remind, history, undoable } = await table();
  await remind(plan(20, "start"), plan(20, "end", { repeat: true }), plan(17, "end"));
  await member.waitForVersion(gm.state.version);
  const before = await stored();
  await member.send(advance(member.state));
  const turn = member.state.version;
  const start = 3;
  await gm.waitForVersion(turn);
  expect(waiting(gm.state)).toEqual([[1, 20, "start"], [1, 20, "end"]]);

  // The row is there for the player, and says no more than for a turn that passed nothing.
  const seen = await history(player);
  expect(seen.entries[0]).toMatchObject({ version: turn, summary: "Turn advanced", correction: { ok: true } });
  expect(seen.entries.map(entry => entry.version)).toEqual([turn, start]);
  expect(JSON.stringify(seen)).not.toMatch(/ZZ-private|remind|schedule/i);
  expect((await history(host)).entries.map(entry => entry.summary).slice(0, 2)).toEqual(["Turn advanced", expect.stringMatching(/^Schedule updated · ZZ-private/)]);

  const [first, second] = pendingReminders(gm.state.schedule!);
  await gm.send(command({ type: "done", dueId: first.id }));
  await gm.send(command({ type: "edit", id: 2, revision: 1, plan: plan(5, "end", { round: 2, repeat: true }) }));
  expect(waiting(gm.state)).toEqual([[1, 20, "end"]]);
  await member.waitForVersion(gm.state.version);
  expect((await history(host)).entries.map(entry => entry.summary).slice(0, 2))
    .toEqual([expect.stringMatching(/^Schedule updated · ZZ-private/), expect.stringMatching(/^Reminder done · ZZ-private/)]);
  expect((await history(player)).entries.map(entry => entry.version)).toEqual([turn, start]);
  await member.send(await undoable(player, turn));
  const undone = await stored();
  expect(undone.schedule).toMatchObject({ due: [], reminders: [{ revision: 1 }, { revision: 2, count: 5 }, {}] });
  expect(reversible({ ...undone, schedule: undefined })).toEqual(reversible({ ...before, schedule: undefined }));

  // Redo asks nothing and still knows what the GM settled.
  await member.send(await undoable(player, turn));
  await gm.waitForVersion(member.state.version);
  expect(pendingReminders((await stored()).schedule!)).toEqual([second]);
  // A fresh advance is another turn, so it asks again. The one that moved is no longer on its way.
  await member.send(await undoable(player, turn));
  await gm.waitForVersion(member.state.version);
  await member.send(advance(member.state));
  expect(waiting(member.state)).toEqual([[1, 20, "start"]]);
  expect(await stored()).toEqual(member.state);
});

test("only the review the GM saw can settle a reminder, and nothing refused consumes one", async () => {
  const { gm, member, stored, advance, remind, forecast, reviewed, request, submit, connect, host, journal } = await table();
  await remind(plan(20, "start"), plan(20, "end"), plan(null, "start", { round: 2 }));
  const opening = await stored();
  const log = await journal();
  const review = reviewed(index => index === 0);
  const { reminders } = review.values;
  expect(reminders).toHaveLength(2);
  const { token, controllers, pendingIds, defer } = review.values;
  for (const answers of [undefined, [], reminders!.slice(0, 1), [...reminders!].reverse(), [{ ...reminders![0], revision: 9 }, reminders![1]]]) {
    expect(await submit(gm, request({ type: "advanceTurn", values: { token, controllers, pendingIds, defer, ...(answers && { reminders: answers }) } })))
      .toMatchObject({ success: false, error: expect.stringMatching(/reminders for this turn changed/) });
  }
  vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("Interrupted"));
  expect(await submit(gm, request(review))).toEqual({ success: false, error: "Interrupted" });
  expect(await stored()).toEqual(opening);
  expect(await journal()).toEqual(log);

  // Accepted once, however often it is sent, also by a server that has restarted since.
  const accepted = request(review);
  const { version } = gm.state;
  expect(await submit(gm, accepted)).toEqual({ success: true });
  expect(await submit(gm, accepted)).toEqual({ success: true });
  await Promise.all([gm.waitForVersion(version + 1), member.waitForVersion(version + 1)]);
  expect(waiting(gm.state)).toEqual([[1, 20, "end"]]);
  const settled = await stored();
  await closeSocketServers();
  const fresh = await (await connect())(host);
  expect(fresh.state).toEqual(settled);
  expect(await submit(fresh, accepted)).toMatchObject(refused);
  expect(await stored()).toEqual(settled);
  expect(forecast()).toEqual([]);
  await fresh.send(advance(fresh.state));
  expect(waiting(fresh.state)).toEqual([[1, 20, "end"]]);
});

test("players cannot touch the schedule, and their open review survives the GM's private changes", async () => {
  const { gm, member, stored, advance, remind, request, submit, correct } = await table();
  await remind(plan(20, "start"));
  await member.waitForVersion(gm.state.version);
  const before = await stored();
  for (const event of [create(member.state, plan(5, "end")), command({ type: "stop", id: 1, revision: 1 }),
    { type: "remindersDue", values: { due: [] } } satisfies DnD5eEncounterEvent]) {
    expect(await submit(member, request(event))).toMatchObject(refused);
  }
  expect(await stored()).toEqual(before);

  await gm.send({ type: "effect", values: { type: "apply", source: 1, targets: [{ instanceId: 0 }], preset: {
    name: "Venom", saves: [{ ability: "con", dc: { kind: "fixed", value: 15 }, anchor: "target", boundary: "end",
      onSuccess: "endRecipient", onFailure: "continue" }] } } });
  await member.waitForVersion(gm.state.version);
  const shown = member.state;
  const answer = advance(shown, "failure");
  await remind(plan(5, "end"));
  await gm.send(command({ type: "stop", id: 2, revision: 1 }));
  expect(await correct(gm.state.version)).toBe("undo");
  await member.waitForVersion(gm.state.version);
  // Whatever a player says about reminders is not theirs to settle.
  const claims = { ...answer, values: { ...answer.values, reminders: [{ reminderId: 1, round: 1, revision: 1, done: true as const }] } };
  expect(await submit(member, request(claims, shown.version))).toEqual({ success: true });
  await vi.waitFor(async () => expect(waiting(await stored())).toEqual([[1, 20, "start"]]));

  // Anything that is not private still asks for another look.
  const old = member.state;
  await gm.send(damage(2, 1));
  const { values } = advance(old, "failure");
  expect(await submit(member, request({ type: "advanceTurn", values: { ...values, pendingIds: ["99"] } }, old.version))).toMatchObject(refused);
});

test("a turn does not come back over a reminder written behind it, and the player is told nothing of why", async () => {
  const { gm, member, host, player, stored, advance, remind, history, undoable, request, submit } = await table();
  await member.send(advance(member.state));
  const turn = member.state.version;
  await member.send(await undoable(player, turn));
  await gm.waitForVersion(member.state.version);
  const redo = (await undoable(host, turn)).values;
  await remind(plan(20, "end", { repeat: true }));
  const written = gm.state.version;
  await member.waitForVersion(written);
  const correction = async (account: typeof host) => (await history(account)).entries.find(entry => entry.version === turn)!.correction;
  expect(await correction(player)).toEqual({ ok: false, reason: "unavailable" });
  expect(await correction(host)).toEqual({ ok: false, reason: "reminder" });
  // The same check stands under the lock, for whoever sends what an open dialog had shown.
  const before = await stored();
  for (const client of [member, gm]) {
    const answer = await submit(client, request({ type: "history", values: { ...redo, version: written } }));
    expect(answer).toMatchObject(refused);
    expect(JSON.stringify(answer)).not.toMatch(/remind|schedule/i);
  }
  expect(await stored()).toEqual(before);
  await member.send(advance(member.state));
  expect(waiting(member.state)).toEqual([[1, 20, "end"]]);
});

test("a player's open Undo and Redo of their turn go through beside every private act, and anything else still ends them", async () => {
  const { gm, member, player, stored, advance, remind, undoable, request, submit, correct, journal } = await table();
  await remind(plan(20, "start"), plan(20, "end"));
  await member.waitForVersion(gm.state.version);
  const before = await stored();
  await member.send(advance(member.state));
  const turn = member.state.version;
  await gm.waitForVersion(turn);
  const send = async (kind: "undo" | "redo", ...work: (() => Promise<unknown>)[]) => {
    const opened = await undoable(player, turn);
    expect(opened.values.kind).toBe(kind);
    for (const act of work) await act();
    const { version } = gm.state;
    expect(version).toBe(opened.values.version + work.length);
    const answer = await submit(member, request(opened, version));
    if (answer && (answer as { success: boolean }).success) await Promise.all([gm.waitForVersion(version + 1), member.waitForVersion(version + 1)]);
    return answer;
  };
  const waitingId = () => pendingReminders(scheduleOf(gm.state))[0].id;
  // The one it passed is settled and moved, another is written, taken back and restored.
  expect(await send("undo", () => gm.send(command({ type: "done", dueId: waitingId() })),
    () => gm.send(command({ type: "edit", id: 1, revision: 1, plan: plan(5, "end", { round: 2 }) })),
    () => remind(plan(6, "end")), () => correct(gm.state.version), () => correct(gm.state.version - 1))).toEqual({ success: true });
  const undone = await stored();
  expect(reversible({ ...undone, schedule: undefined })).toEqual(reversible({ ...before, schedule: undefined }));
  expect(undone).toEqual(member.state);
  const rows = await journal();
  expect(rows.at(-1)).toMatchObject({ version: gm.state.version, source: "player", kind: "undo" });
  expect(await send("redo", () => remind(plan(4, "end")))).toEqual({ success: true });
  expect((await journal())).toHaveLength(rows.length + 2);

  const hit = () => gm.send(damage(2, 1));
  const refusals = [
    await send("undo", () => remind(plan(3, "end")), hit),
    await send("undo", () => correct(gm.state.version)),
    await send("undo", () => gm.send({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } }), () => remind(plan(2, "end"))),
  ];
  for (const answer of refusals) {
    expect(answer).toEqual({ success: false, error: "This correction is unavailable. Refresh activity and try again." });
  }
  expect((await stored()).version).toBe(gm.state.version);
});

test("a player takes back a turn that only asked for damage, and once the GM settled that it is unavailable without a word of why", async () => {
  const { gm, member, player, stored, advance, history, undoable, correct } = await table();
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 1 }],
    preset: { name: "Ember", damageTiming: { anchor: "source", boundary: "end" } } } });
  await member.waitForVersion(gm.state.version);
  const before = await stored();
  await member.send(advance(member.state));
  const turn = member.state.version;
  const after = await stored();
  expect(after.effects!.dueDamage).toHaveLength(1);
  await member.send(await undoable(player, turn));
  expect(reversible(await stored())).toEqual(reversible(before));
  await member.send(await undoable(player, turn));
  expect(reversible(await stored())).toEqual(reversible(after));
  await gm.waitForVersion(member.state.version);

  const [due] = gm.state.effects!.dueDamage!;
  await gm.send({ type: "effect", values: { type: "noDamage", dueId: due.id, recipientIds: due.recipients } });
  const settled = gm.state.version;
  const page = await history(player);
  expect(page.entries.find(entry => entry.version === turn)!.correction).toEqual({ ok: false, reason: "unavailable" });
  expect(JSON.stringify(page)).not.toMatch(/No damage this time|settle|due/i);
  await correct(settled);
  await member.waitForVersion(gm.state.version);
  await member.send(await undoable(player, turn));
  expect(reversible(await stored())).toEqual(reversible(before));
});

test("a private edit in between refuses no player's temporary HP, reaction or effect change, and a hit still does", async () => {
  const { gm, member, remind, request, submit, correct } = await table();
  await gm.send({ type: "effect", values: { type: "apply", source: 1, targets: [{ instanceId: 0 }], preset: { name: "Venom" } } });
  // With exact HP the player may set temporary HP on what they run.
  await gm.send({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } });
  await member.waitForVersion(gm.state.version);
  const sends: DnD5eEncounterEvent[] = [
    { type: "setTempHp", values: { targetId: 0, tempHp: 4, source: { kind: "unknown" } } },
    reactionMark(gm.state, 0),
    { type: "effect", values: { type: "remove", applicationId: 1, revision: 1 } },
  ];
  for (const event of sends) {
    const hit = member.state.version;
    await gm.send(damage(2, 1));
    expect(await submit(member, request(event, hit))).toMatchObject(refused);
    await member.waitForVersion(gm.state.version);
    // Nor is the Undo of that hit private work, though it is a restore too.
    expect(await correct(hit + 1)).toBe("undo");
    expect(await submit(member, request(event, hit + 1))).toMatchObject(refused);
    await member.waitForVersion(gm.state.version);
    const shown = member.state.version;
    await remind(plan(5, "end"));
    expect(await correct(gm.state.version)).toBe("undo");
    expect(await submit(member, request(event, shown))).toEqual({ success: true });
    await gm.waitForVersion(shown + 3);
    await member.waitForVersion(shown + 3);
  }
});

describe("a player's own action after the GM's rewind and its Redo", () => {
  /** What the player reads after each step, without what no two fights share. */
  async function told(kind: "hit" | "turn", work: "none" | "private" | "hidden") {
    const { http, id, gm, member, host, player, stored, advance, remind, undoable } = await table();
    await gm.send({ type: "setHidden", values: { targetId: 2, hidden: true } });
    if (kind === "turn" && work === "private") await remind(plan(20, "end"));
    await member.waitForVersion(gm.state.version);
    await member.send(kind === "hit" ? damage(1, 3) : advance(member.state));
    const { version } = member.state;
    await gm.waitForVersion(version);
    if (work === "hidden") await gm.send(damage(2, 1));
    if (work === "private") {
      if (kind === "hit") await remind(plan(5, "end"));
      else await gm.send(command({ type: "done", dueId: pendingReminders(scheduleOf(gm.state))[0].id }));
    }
    const { operationId } = (await actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool)).find(row => row.version === version)!;
    const reads: { undone: number; last?: string; entries: { summary: string; correction?: boolean; reason?: string }[] }[] = [];
    const read = async () => {
      const page = (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), player.token).query({ undone: "show" }).expect(200)).body as EncounterHistory;
      expect(JSON.stringify(page)).not.toMatch(/ZZ-private|remind|schedule/i);
      reads.push({ undone: page.undone!.count, last: page.undone!.last?.summary, entries: page.entries.map(({ summary, isEffective, affected, results, reversal, correction }) =>
        ({ summary, isEffective, affected, results: results.map(({ name, event }) => [name, event?.rawAmount]), reversal, correction: correction?.ok, ...(correction?.ok === false && { reason: correction.reason }) })) });
    };
    await read();
    for (const group of ["rewind", "redo"] as const) {
      const shown = (await asToken(http.get(`/api/dnd5e/encounters/${id}/history/${operationId}/rewind-preview`), host.token).query({ kind: group }).expect(200)).body as RewindPreview;
      if (!shown.ok) throw new Error(shown.reason);
      expect(shown.actions).toHaveLength(work === "none" ? 1 : 2);
      await gm.send({ type: "history", values: shown.preview });
      await read();
    }
    return { reads, member, stored, undo: () => undoable(player, version), version: gm.state.version };
  }

  test.each(["hit", "turn"] as const)("a %s can be taken back, and with a private act in the group every row reads as without it", async kind => {
    const [plain, secret] = [await told(kind, "none"), await told(kind, "private")];
    expect(secret.reads).toEqual(plain.reads);
    expect(secret.reads.at(-1)!.entries.map(({ summary, correction }) => [summary, correction]).slice(0, 3)).toEqual([
      ["Redid action", undefined], ["Rewound actions", undefined], [kind === "hit" ? "Damage" : "Turn advanced", true]]);
    await secret.member.waitForVersion(secret.version);
    await secret.member.send(await secret.undo());
    expect((await secret.stored()).version).toBe(secret.version + 1);
  });

  test("stays out of their hands and unexplained when the group held an act on someone out of their sight", async () => {
    const { reads } = await told("hit", "hidden");
    expect(reads.at(-1)!.entries[0].reason).toBe("unavailable");
    expect(reads.at(-1)!.entries.map(({ summary, correction }) => [summary, correction]).slice(0, 2)).toEqual([["Damage", false], ["Combat started", undefined]]);
  });
});

test("the Undo and the Redo of a reminder are no rows for a player, alone or as a group", async () => {
  const { http, id, gm, player, host, remind, history, correct } = await table();
  const rows = async () => (await history(player)).entries.map(({ version, summary }) => [version, summary]);
  const before = await rows();
  await remind(plan(5, "end"), plan(6, "end"));
  const { operationId, version } = (await history(host)).entries[1];
  expect(await correct(version + 1)).toBe("undo");
  expect(await correct(version + 1)).toBe("redo");
  const shown = (await asToken(http.get(`/api/dnd5e/encounters/${id}/history/${operationId}/rewind-preview`), host.token).query({ kind: "rewind" }).expect(200)).body as RewindPreview;
  if (!shown.ok) throw new Error(shown.reason);
  expect(shown.actions).toHaveLength(2);
  await gm.send({ type: "history", values: shown.preview });
  expect((await history(host)).entries[0].summary).toBe("Rewound actions");
  expect(await rows()).toEqual(before);
});

test("a send whose answer was lost adds one reminder and clears one occurrence", async () => {
  const { gm, stored, remind, reviewed, request, submit } = await table();
  const lost = create(gm.state, plan(20, "end"));
  await gm.send(lost);
  expect(await submit(gm, request(lost))).toMatchObject({ success: false, error: expect.stringMatching(/schedule changed/) });
  await remind(plan(22, "end", { repeat: true }));
  expect(await submit(gm, request(create(gm.state, plan(22, "start"))))).toMatchObject({ error: expect.stringMatching(/time has passed/) });
  await gm.send(reviewed());
  const [{ id }] = pendingReminders(gm.state.schedule!);
  await gm.send(command({ type: "done", dueId: id }));
  expect(await submit(gm, request(command({ type: "done", dueId: id })))).toMatchObject({ error: expect.stringMatching(/no longer pending/) });
  expect((await stored()).schedule).toMatchObject({ nextId: 3, reminders: [{ id: 1 }, { id: 2 }], done: [id] });
});

test("the fight on the bridge: Start, an arrival, a fall and End carry the reminders and leave the results alone", async () => {
  const http = createHttpAgent();
  const host = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [player.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Bridge Patrol", gm_notes: [],
  }, host.user);
  const combatant = async (name: string, role: "pc" | "creature", hp: number) =>
    ((await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { name, role, hp }, placement: { campaignIds: null, hidden: false } }).expect(201))
      .body as { entity: DnD5eEntityDetails }).entity.templateId;
  const mira = await combatant("Mira", "pc", 24);
  await campaignService.addPartyMember(campaign.id, mira);
  await asToken(http.put(`/api/dnd5e/entities/${mira}/controllers`), host.token).send({ userIds: [player.user.id] }).expect(200);
  const guard = await combatant("Guard", "creature", 14);
  const scout = await combatant("Scout", "creature", 9);
  const server = await startSocketServer();
  const gm = await scriptedEncounterClient(await server.connect("/encounter", host.token), id, "gm");
  const roster = (value: Extract<DnD5eEncounterEvent, { type: "roster" }>["values"]["command"]): DnD5eEncounterEvent =>
    ({ type: "roster", values: { expectedVersion: gm.state.version, command: value } });
  const score = (targetId: number, initiative: number): DnD5eEncounterEvent => ({ type: "setInitiative", values: { targetId, initiative } });
  await gm.send([addEntity(guard), addEntity(mira), addEntity(scout), score(0, 18), score(1, 14), score(2, 9)]);
  await gm.send(roster({ type: "park", memberIds: [2] }));
  for (const value of [plan(null, "start"), plan(20, "end"), plan(16, "start"), plan(12, "end"), plan(5, "start"), plan(null, "start", { round: 2 })]) {
    await gm.send(create(gm.state, value));
  }

  // A Start that failed has passed nothing.
  const prepared = (await snapshots.getSnapshot(id))!;
  vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("Interrupted"));
  const start = encounterRequest([{ type: "startCombat", values: {} }], { encounterId: id, baseVersion: gm.state.version });
  expect(await emitWithAck(gm.socket, "encounter:request", start)).toEqual({ success: false, error: "Interrupted" });
  expect(await snapshots.getSnapshot(id)).toEqual(prepared);
  expect(await emitWithAck(gm.socket, "encounter:request", start)).toEqual({ success: true });
  await gm.waitForVersion(prepared.version + 1);
  expect(waiting(gm.state)).toEqual([[1, null, "start"], [1, 20, "end"]]);

  const member = await scriptedEncounterClient(await server.connect("/encounter", player.token), id, "mira");
  const operations: EncounterOperation[] = [];
  gm.socket.on("encounter:operation", (operation: EncounterOperation) => operations.push(operation));
  await gm.send(roster({ type: "deploy", memberIds: [2], timing: "actNext" }));
  expect(waiting(gm.state)).toHaveLength(2);
  // The Guard falls on its own turn. The Scout was called in next, so the count stays at 18.
  await gm.send({ type: "damage", values: { targetId: 0, amount: 14, source: { kind: "combatant", instanceId: 1 } } });
  await gm.send({ type: "moveToGrave", values: { targetId: 0 } });
  expect(gm.state).toMatchObject({ currentRound: 1, roster: { schedule: { occurrence: { position: "actor:2", reached: 18 } } } });
  expect(waiting(gm.state)).toHaveLength(2);
  await gm.send({ type: "damage", values: { targetId: 2, amount: 3, source: { kind: "combatant", instanceId: 1 } } });
  const run = (await actionModel.currentRun(id, dnd5ePool))!.runId;
  const answers = () => forecastReminders(rosterState(gm.state)).map(({ reminderId, round, revision }) => ({ reminderId, round, revision }));
  const toMira = turnRequest(gm.state, run);
  await gm.send({ ...toMira, values: { ...toMira.values, reminders: answers() } });
  expect(waiting(gm.state)).toEqual([[1, null, "start"], [1, 20, "end"], [1, 16, "start"]]);
  await member.waitForVersion(gm.state.version);
  await member.send(turnRequest(member.state, run, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  expect(waiting(member.state)).toEqual([[1, null, "start"], [1, 20, "end"], [1, 16, "start"], [1, 12, "end"], [1, 5, "start"], [2, null, "start"]]);
  await member.send(damage(1, 8));
  await gm.waitForVersion(member.state.version);
  // A crossing always travels with the turn that caused it.
  expect(operations.filter(({ appliedEvents }) => appliedEvents.some(event => event.type === "remindersDue"))
    .map(({ appliedEvents }) => (appliedEvents as DnD5eEncounterEvent[])[0].type)).toEqual(["nextTurn", "nextTurn"]);

  // End never asks about reminders, and a change to them does not reopen its review.
  const { review } = await confirmation(id, "endCombat");
  const [first] = pendingReminders(gm.state.schedule!);
  await gm.send(command({ type: "done", dueId: first.id }));
  expect((await confirmation(id, "endCombat")).review).toBe(review);
  const { schedule, currentRound } = gm.state;
  await gm.send({ type: "endCombat", values: { review } });
  expect(gm.state).toMatchObject({ phase: "ended", currentRound, schedule });
  const last = pendingReminders(gm.state.schedule!)[0];
  await expect(gm.send(command({ type: "done", dueId: last.id }))).rejects.toThrow();

  const sheet = (await asToken(http.get(`/api/dnd5e/entities/${mira}/pc-sheet?campaignId=${campaign.id}`), player.token).expect(200)).body as PcSheet;
  expect(sheet.vitals.currentHp).toBe(16);
  const path = `/api/dnd5e/encounters/${id}`;
  for (const { token } of [host, player]) {
    const stats = (await asToken(http.get(`${path}/stats`), token).expect(200)).body as EncounterCombatStats;
    expect(stats.combatants.find(row => row.instanceId === 1)).toMatchObject({ damageDealt: 17, damageTaken: 8, healingDone: 0 });
    expect(stats.events.map(event => event.effectiveAmount)).toEqual([14, 3, 8]);
    const total = (await asToken(http.get(`/api/campaigns/${campaign.id}/stats`), token).expect(200)).body as CampaignCombatStats;
    const log = (await asToken(http.get(`${path}/history`), token).expect(200)).body as EncounterHistory;
    expect(JSON.stringify([stats, total])).not.toContain(SECRET);
    // Only the GM's own schedule rows name a reminder.
    expect(JSON.stringify(log).includes(SECRET)).toBe(token === host.token);
    expect(log.entries.filter(entry => entry.summary === "Turn advanced")).toHaveLength(2);
  }
  const shown = (await asToken(http.get(`${path}/history`), player.token).expect(200)).body as EncounterHistory;
  expect(JSON.stringify(shown)).not.toMatch(/remind|schedule/i);

  const reset = await confirmation(id, "resetEncounter");
  await gm.send({ type: "resetEncounter", values: { review: reset.review } });
  expect(gm.state.schedule).toMatchObject({ due: [], done: [], reminders: [{}, {}, {}, {}, {}, {}] });
});
