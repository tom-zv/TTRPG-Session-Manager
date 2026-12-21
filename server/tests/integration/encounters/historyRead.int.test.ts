import { confirmation } from "../../fixtures/lifecycle.js";
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import type { EncounterHistory, HistoryCursor, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool, withTransaction } from "src/db.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { turnRequest, addEntity, damage, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

afterEach(() => vi.restoreAllMocks());

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const reset: DnD5eEncounterEvent = { type: "resetEncounter", values: {} };
const hidden = (targetId: number, value: boolean): DnD5eEncounterEvent =>
  ({ type: "setHidden", values: { targetId, hidden: value } });
const visibility = (monsterHp: "hidden" | "exact"): DnD5eEncounterEvent =>
  ({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp } } } });

async function setup() {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  async function board(campaignId = campaign.id) {
    return encounterService.insertEncounter("dnd5e", {
      system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaignId, name: "Ambush", gm_notes: [],
    }, gm.user);
  }
  async function combatant(name: string, role: "pc" | "creature") {
    const response = await asToken(agent.post("/api/dnd5e/entities"), gm.token)
      .send({ data: { name, role, hp: 30 }, placement: { campaignIds: null, hidden: false } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  }
  const id = await board();
  const pc = await combatant("Tess", "pc");
  const goblin = await combatant("Guard", "creature");
  const controllers = (userIds: number[]) => asToken(agent.put(`/api/dnd5e/entities/${pc}/controllers`), gm.token)
    .send({ userIds }).expect(200);
  await controllers([player.user.id]);
  async function apply(encounterId: number, user: typeof gm.user, ...events: DnD5eEncounterEvent[]) {
    const engine = await loadEncounterEngine(encounterId);
    return engine.dispatch(encounterRequest(events, { encounterId }), user);
  }
  const act = (...events: DnD5eEncounterEvent[]) => apply(id, gm.user, ...events);
  await act(addEntity(pc), addEntity(goblin));
  const base = (target: number) => `/api/dnd5e/encounters/${target}`;
  const history = (token: string, target = id) => asToken(agent.get(`${base(target)}/history`), token);
  const page = async (token: string, limit = 30, cursor?: HistoryCursor) =>
    (await history(token).query({ limit, ...cursor }).expect(200)).body as EncounterHistory;
  const preview = (operationId: string, token = gm.token) =>
    asToken(agent.get(`${base(id)}/history/${operationId}/rewind-preview`), token);
  const stats = () => asToken(agent.get(`${base(id)}/stats`), player.token);
  return { agent, id, pc, goblin, gm, player, campaign, board, combatant, controllers, act, apply, history, page, preview, stats };
}

async function reviewedBoard() {
  const table = await setup();
  const { id, campaign, combatant, act, apply, pc, goblin } = table;
  const viewer = await createPlayer();
  await campaignService.addMember(campaign.id, viewer.user.id);
  // Tess's player may use her defenses only while she is in the party.
  await campaignService.addPartyMember(campaign.id, pc);
  const scout = await combatant("Scout", "creature");
  await act(addEntity(scout), visibility("exact"), start);
  const run = (await actionModel.currentRun(id, corePool))!;
  const base = { ...run, source: null, actionSource: { kind: "unknown" } } as const;
  const tess = { recipient: { instanceId: 0, templateId: pc },
    facts: { targetId: 0, status: "known" as const, defenses: [] }, share: "half" as const };
  const guard = { recipient: { instanceId: 1, templateId: goblin },
    facts: { targetId: 1, status: "settled" }, share: "half", expression: "3 * 2", settledAmount: 6 } as const;
  const zero = { recipient: { instanceId: 2, templateId: scout },
    facts: { targetId: 2, status: "settled" }, share: "zero", settledAmount: 0 } as const;

  const record = async (user: typeof viewer.user, command: DamageRequest) =>
    (await apply(id, user, { type: "reviewDamage", values: command })).operationId;
  return { ...table, viewer, base, tess, guard, zero, record };
}

function expectPublicHistory(response: unknown) {
  expect(JSON.stringify(response)).not.toMatch(
    /reviewedDamage|command|outcomes|recipient|expression|"amount"|settled|share|defenses|immunity|rulings|lava|3 \* 2|fire|appliedEvents|changes|readKeys|writeKeys|pcAuthority|Private guard/i,
  );
}

test("Activity and GM rewind keep the reviewed amounts, Zero recipient and concentration consequence together", async () => {
  const { id, act, gm, player, viewer, page, preview, base, tess, guard, zero, record } = await reviewedBoard();
  const state = (await snapshots.getSnapshot(id))!;
  state.entityStates[1].privateLabel = "Private guard";
  await snapshots.saveSnapshot(id, state);
  await act({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 1 }],
    preset: { name: "Ward", concentration: true } } });
  const hit = await record(player.user, {
    ...base, mode: "resolved", amount: 14, expression: "14", recipients: [tess, zero, guard],
  });
  for (const reader of [gm, player, viewer]) {
    const response = await page(reader.token);
    const entry = response.entries[0];
    expect(entry.operationId).toBe(hit);
    expect(entry.summary.match(/\d+/g)).toEqual(["7", "0", "6"]);
    expect(entry.summary).toMatch(/damage.*effect/i);
    expect(entry.affected.map(row => row.name)).toEqual(["Tess", "Scout", reader === gm ? "Private guard" : "Guard"]);
    if (reader !== gm) expectPublicHistory(response);
    expect(entry).toMatchObject({ correction: reader === viewer ? null : { ok: true, preview: { kind: "undo" } } });
  }
  const rewind = (await preview(hit).expect(200)).body as RewindPreview;
  if (!rewind.ok) throw new Error(rewind.reason);
  const { summary, affected } = (await page(gm.token)).entries[0];
  expect(rewind.actions).toMatchObject([{ operationId: hit, summary, affected }]);
  expect(JSON.stringify(rewind)).not.toMatch(/reviewedDamage|expression|settled|outcomes/);
  await act(visibility("hidden"));
  for (const reader of [player, viewer]) {
    const response = await page(reader.token);
    expect(response.entries.find(row => row.operationId === hit)?.summary).toMatch(/^Damage, Effects updated$/);
    expectPublicHistory(response);
  }
});

test("A fully prevented hit stays visible without a reason or witness, and revealing HP cannot expose earlier outcomes", async () => {
  const { agent, campaign, goblin, act, gm, player, viewer, page, base, guard, zero, record } = await reviewedBoard();
  await asToken(agent.put(`/api/dnd5e/entities/${goblin}?campaignId=${campaign.id}`), gm.token)
    .send({ data: { immunities: [{ damageType: "fire", conditionNote: "While in lava" }] } }).expect(200);
  await act(visibility("hidden"));
  const hit = await record(player.user, { ...base, mode: "settled", recipients: [guard, zero] });
  const prevented = await record(player.user, { ...base, mode: "settled", recipients: [zero] });
  const immune = await record(gm.user, {
    ...base, mode: "rolled", expression: "14", portions: [{ amount: 14, damageType: "fire" }],
    recipients: [{ recipient: guard.recipient, share: "full", facts: { targetId: 1, status: "known",
      defenses: [{ damageType: "fire", kind: "immunity", conditionNote: "While in lava" }] },
      rulings: [{ damageType: "fire", outcome: "immunity" }] }],
  });
  const exact = await page(gm.token);
  expect(exact.entries.slice(0, 2).map(row => row.operationId)).toEqual([immune, prevented]);
  for (const row of exact.entries.slice(0, 2)) expect(row.summary).toMatch(/no damage|damage 0/i);
  await act(visibility("exact"));
  const visibleZero = await record(player.user, { ...base, mode: "settled", recipients: [zero] });
  for (const reader of [player, viewer]) {
    const response = await page(reader.token);
    expectPublicHistory(response);
    expect(response.entries[0]).toMatchObject({ operationId: visibleZero, summary: expect.stringMatching(/no damage|damage 0/i) });
    const rows = response.entries.slice(1, 4);
    expect(rows.map(row => row.operationId)).toEqual([immune, prevented, hit]);
    expect(rows.map(row => row.affected.map(target => target.name))).toEqual([["Guard"], ["Scout"], ["Guard", "Scout"]]);
    for (const row of rows) expect(row.summary).toBe("Damage");
  }
  await act({ type: "endCombat", values: {} });
  for (const reader of [gm, player, viewer]) {
    const ended = await page(reader.token);
    expect(ended.entries.map(row => row.operationId)).toContain(prevented);
    expect(ended.entries.every(row => row.correction === null)).toBe(true);
    if (reader !== gm) expectPublicHistory(ended);
  }
});

test("A hidden Zero recipient removes the entire hit before paging and conceals its dependency on a legacy hit", async () => {
  const { id, act, apply, gm, player, viewer, page, base, guard, zero, record } = await reviewedBoard();
  const legacy = await apply(id, player.user, damage(1, 4));
  const hit = await record(player.user, { ...base, mode: "settled", recipients: [guard, zero] });
  await act(hidden(2, true));
  const later = await act(damage(0, 1));
  const gmRows = (await page(gm.token)).entries;
  expect(gmRows.find(row => row.operationId === legacy.operationId)?.correction)
    .toEqual({ ok: false, reason: "dependency", blockerId: hit });
  for (const reader of [player, viewer]) {
    const first = await page(reader.token, 1);
    const older = await page(reader.token, 1, first.nextCursor!);
    expect(first.entries[0].operationId).toBe(later.operationId);
    expect(older.entries[0]).toMatchObject({ operationId: legacy.operationId, summary: "Damage 4",
      correction: reader === player ? { ok: false, reason: "unavailable" } : null });
    const responses = [first, older, await page(reader.token)];
    expectPublicHistory(responses);
    expect(JSON.stringify(responses)).not.toContain(hit);
    expect(JSON.stringify(responses)).not.toMatch(/Scout|blockerId/);
  }
  const hiddenAtHit = await record(gm.user, {
    ...base, mode: "resolved", amount: 8, expression: "8",
    recipients: [
      { recipient: guard.recipient, facts: { targetId: 1, status: "known", defenses: [] }, share: "full" },
      { recipient: zero.recipient, facts: { targetId: 2, status: "known", defenses: [] }, share: "zero" },
    ],
  });
  await act(hidden(2, false));
  for (const reader of [player, viewer]) {
    const response = await page(reader.token);
    expect(response.entries.map(row => row.operationId)).toContain(hit);
    expect(JSON.stringify(response)).not.toContain(hiddenAtHit);
    expectPublicHistory(response);
  }
});

test("Only active members see their selected running board and ended fights, with stats still ended-only", async () => {
  const { gm, player, campaign, board, goblin, apply, act, history, page, stats, preview } = await setup();
  await history(player.token).expect(404);
  expect(await page(gm.token)).toMatchObject({ entries: [], runId: null });
  const other = await board((await createCampaign(gm.user)).id);
  await apply(other, gm.user, addEntity(goblin), start);
  await history(player.token, other).expect(404);
  await act(start);
  const hit = await act(damage(1, 2));
  await stats().expect(403);
  await preview(hit.operationId, player.token).expect(403);
  expect((await page(player.token)).entries[0]).toMatchObject({ operationId: hit.operationId, correction: null });
  await act({ type: "endCombat", values: {} });
  await apply(await board(), gm.user, addEntity(goblin), start);
  const ended = await page(player.token);
  expect(ended.phase).toBe("ended");
  expect(ended.entries.every(entry => entry.correction === null)).toBe(true);
  expect((await preview(hit.operationId).expect(200)).body).toEqual({ ok: false, reason: "boundary" });
  expect((await stats().expect(200)).body).toMatchObject({ runId: ended.runId, phase: "ended" });
  await campaignService.archiveCampaign(campaign.id);
  await history(player.token).expect(404);
  await history(gm.token).expect(404);
  await preview(hit.operationId).expect(404);
});

/** Run `during` while the next history read has its snapshot open, after its access check. */
function interruptRead(during: () => Promise<unknown>) {
  const listAfter = actionModel.listAfter;
  vi.spyOn(actionModel, "listAfter").mockImplementationOnce(async (...args) => {
    await during();
    return listAfter(...args);
  });
}

test("A read that loses selection is refused and the GM sees a PC handoff even without a new board version", async () => {
  const { pc, gm, player, board, apply, act, history, page, preview } = await setup();
  await act(start);
  const hit = await act(damage(0, 4));
  expect((await preview(hit.operationId).expect(200)).body).toMatchObject({ ok: true });
  const other = await board();
  interruptRead(() => apply(other, gm.user, addEntity(pc), start));
  await history(player.token).expect(404);
  expect((await preview(hit.operationId).expect(200)).body).toMatchObject({ ok: false, reason: "handoff" });
  const read = await page(gm.token);
  expect(read.version).toBe(hit.version);
  expect(read.entries[0].correction).toMatchObject({ ok: false, reason: "handoff" });
});

test.each(["membership", "campaign"])("A read is refused when the %s ends before it finishes", async ended => {
  const { player, campaign, act, history } = await setup();
  await act(start);
  interruptRead(() => ended === "campaign" ? campaignService.archiveCampaign(campaign.id)
    : corePool.execute("DELETE FROM core.campaign_members WHERE campaign_id = ? AND user_id = ?", [campaign.id, player.user.id]));
  expect((await history(player.token)).status).toBe(404);
});

test.each(["reset to private setup", "deleted"])("A past fight %s during a player's read is refused like a fresh read", async change => {
  const { id, gm, player, goblin, board, apply, act, history } = await setup();
  await act(start);
  await act(damage(1, 2));
  await act({ type: "endCombat", values: {} });
  await apply(await board(), gm.user, addEntity(goblin), start);
  await history(player.token).expect(200);
  interruptRead(async () => change === "deleted" ? encounterService.deleteEncounter(id, await confirmation(id, "deleteEncounter")) : act(reset));
  expect((await history(player.token)).status).toBe(404);
  await history(player.token).expect(404);
});

test("A history page waits neither for a commit holding the campaign and its sheets nor for the request queue", async () => {
  const { id, gm, player, campaign, act, page } = await setup();
  await act(start);
  const hit = await act(damage(0, 4));
  await encounterRequestQueue.enqueue(id, () => withTransaction(corePool, async db => {
    await lockCampaignAndCurrentEncounter(db, campaign.id);
    await db.execute("SELECT 1 FROM core.campaign_members WHERE campaign_id = ? FOR UPDATE", [campaign.id]);
    await db.execute("SELECT 1 FROM dnd5e.pc_sheets WHERE bound_encounter_id = ? FOR UPDATE", [id]);
    for (const { token } of [gm, player]) expect((await page(token)).version).toBe(hit.version);
  }));
});

test("A page read during a commit shows the run and version from before it, and the next page shows both after", async () => {
  const { act, gm, page } = await setup();
  await act(start);
  const before = await act(damage(1, 2));
  let during!: Awaited<ReturnType<typeof act>>;
  interruptRead(async () => { during = await act(damage(1, 3)); });
  const old = await page(gm.token);
  expect([old.version, old.entries[0].operationId]).toEqual([before.version, before.operationId]);
  // The undo it offers belongs to the version it names, so the server can refuse it as stale.
  expect(old.entries[0].correction).toMatchObject({ ok: true, preview: { version: before.version } });
  const next = await page(gm.token);
  expect([next.version, next.entries[0].operationId]).toEqual([during.version, during.operationId]);

  interruptRead(() => act(reset, start));
  const ended = await page(gm.token);
  expect([ended.runId, ended.version]).toEqual([next.runId, next.version]);
  expect((await page(gm.token)).runId).not.toBe(next.runId);
});

test("A hidden source cannot leak through paging or the blocker of a player's own hit", async () => {
  const { id, gm, player, combatant, controllers, act, apply, page, history } = await setup();
  await act(addEntity(await combatant("Mimic", "creature")), hidden(2, true));
  await act(start);
  const hit = await apply(id, player.user, damage(1, 2));
  const own = (await page(player.token)).entries[0];
  expect(own).toMatchObject({ actorUserId: player.user.id, correction: { ok: true, preview: { kind: "undo" } } });
  expect(own.affected).toEqual([{ instanceId: 1, name: "Guard" }]);
  await controllers([]);
  expect((await page(player.token)).entries[0].correction).toEqual({ ok: false, reason: "unavailable" });
  await controllers([player.user.id]);
  const secret = await act({ type: "damage", values: { targetId: 1, amount: 3, source: { kind: "combatant", instanceId: 2 } } });
  const later = await act(damage(0, 1));
  const first = await page(player.token, 1);
  expect(first.entries.map(entry => entry.operationId)).toEqual([later.operationId]);
  const older = await page(player.token, 1, first.nextCursor!);
  expect(older.entries[0]).toMatchObject({ operationId: hit.operationId, correction: { ok: false, reason: "unavailable" } });
  expect(JSON.stringify(older)).not.toContain(secret.operationId);
  expect((await page(gm.token)).entries.find(row => row.operationId === hit.operationId)?.correction)
    .toEqual({ ok: false, reason: "dependency", blockerId: secret.operationId });
  await act(removeEntity(2));
  const full = await page(player.token, 2);
  expect(full.entries.map(row => row.operationId)).toEqual([later.operationId, hit.operationId]);
  expect(JSON.stringify(full)).not.toContain("Mimic");
  await act(reset, start);
  await history(player.token).query(first.nextCursor!).expect(409);
  expect((await page(player.token)).runId).not.toBe(first.runId);
});

test("A mixed action keeps the strictest visibility after removal and never publishes private board data", async () => {
  const { id, gm, player, act, page } = await setup();
  const state = (await snapshots.getSnapshot(id))!;
  Object.assign(state.entityStates[1], { privateLabel: "Private lieutenant" });
  await snapshots.saveSnapshot(id, state);
  await act(visibility("exact"), start);
  const exact = await act(damage(1, 7));
  const mixed = await act(damage(1, 4), visibility("hidden"), { type: "heal", values: { targetId: 1, amount: 3 } }, visibility("exact"));
  const secret = await act(damage(1, 1), hidden(1, true), hidden(1, false));
  const read = async () => (await page(player.token)).entries;
  expect((await read()).find(row => row.operationId === exact.operationId)?.summary).toContain("7");
  await act(hidden(1, true));
  expect((await read()).some(row => row.operationId === exact.operationId)).toBe(false);
  await act(hidden(1, false));
  await act(visibility("hidden"));
  expect((await read()).find(row => row.operationId === exact.operationId)?.summary).not.toMatch(/\d/);
  await act(visibility("exact"));
  await act(removeEntity(1));
  const rows = await read();
  expect(rows.some(row => row.operationId === secret.operationId)).toBe(false);
  const entry = rows.find(row => row.operationId === mixed.operationId)!;
  expect(entry.summary).toMatch(/damage.*heal/i);
  expect(entry.summary).not.toMatch(/\d/);
  expect(entry.affected).toEqual([{ instanceId: 1, name: "Guard" }]);
  expect(JSON.stringify(rows)).not.toMatch(/Private lieutenant|settings|visibility|appliedEvents|changes|pending|pcAuthority|Keys|carryRevision/i);
  const gmRead = await page(gm.token);
  expect(gmRead.entries.find(row => row.operationId === mixed.operationId)?.summary).toMatch(/4.*3/);
  expect(JSON.stringify(gmRead)).not.toMatch(/appliedEvents|changes|pcAuthority|writeKeys|readKeys|carryRevision/);
});

test("The GM can confirm the precise chronological suffix across pages after an undo and redo", async () => {
  const { id, gm, player, act, history, page, preview } = await setup();
  await act(start);
  const hit = await act(damage(1, 3));
  // Seed the two linked journal rows as a pair. Their net effect on the saved HP is zero.
  const undoId = randomUUID();
  const redoId = randomUUID();
  await withTransaction(corePool, async db => {
    const run = (await actionModel.currentRun(id, db))!;
    const original = (await actionModel.findAction(run, hit.operationId, db))!;
    const state = (await snapshots.getSnapshot(id, db))!;
    for (const kind of ["undo", "redo"] as const) {
      state.version++;
      await actionModel.append({
        ...original, kind, operationId: kind === "undo" ? undoId : redoId, version: state.version,
        appliedEvents: [], changes: [], reversal: { kind, targets: [
          { operationId: hit.operationId, expectedLastReversalId: kind === "undo" ? null : undoId },
        ] },
      }, db);
    }
    await snapshots.saveSnapshot(id, state, db);
  });
  const latest = await page(gm.token, 2);
  expect(latest.entries.map(row => row.reversal)).toEqual(["redo", "undo"]);
  const turn = await act(turnRequest((await snapshots.getSnapshot(id))!, latest.runId, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  const older = await page(gm.token, 1, latest.nextCursor!);
  expect(older.entries[0]).toMatchObject({ operationId: hit.operationId, isEffective: true });
  const rewind = (await preview(hit.operationId).expect(200)).body as RewindPreview;
  expect(rewind.ok).toBe(true);
  if (!rewind.ok) throw new Error(rewind.reason);
  expect(rewind.preview).toEqual({
    encounterId: id, runId: latest.runId, version: turn.version, kind: "rewind", anchorOperationId: hit.operationId,
    targets: [
      { operationId: hit.operationId, expectedLastReversalId: redoId },
      { operationId: turn.operationId, expectedLastReversalId: null },
    ],
  });
  expect(rewind.actions.map(row => row.operationId)).toEqual([hit.operationId, turn.operationId]);
  expect(JSON.stringify(rewind)).not.toMatch(/appliedEvents|restore|changes|pcAuthority|writeKeys|readKeys/);
  await history(gm.token).query({ beforeVersion: hit.version }).expect(400);
  await history(gm.token).query({ limit: 101 }).expect(400);
  expect((await preview(randomUUID()).expect(200)).body).toEqual({ ok: false, reason: "stale" });
  expect((await loadEncounterEngine(id)).snapshot()).toMatchObject({ version: turn.version });
  expect(await page(gm.token, 1, latest.nextCursor!)).toEqual(older);
});

test("Activity names a combatant as each viewer's board does, through renames, hidden copies and removal", async () => {
  const { id, gm, player, goblin, act, apply, page } = await setup();
  await act(addEntity(goblin), addEntity(goblin), hidden(2, true), start);
  const first = await apply(id, player.user, damage(1, 2));
  const third = await apply(id, player.user, damage(3, 2));
  const named = async (token: string, operation: { operationId: string }) =>
    (await page(token)).entries.find(row => row.operationId === operation.operationId)?.affected.map(row => row.name);
  // The hidden second copy must not show up as a gap in the numbers.
  expect([await named(player.token, first), await named(player.token, third)]).toEqual([["Guard 1"], ["Guard 2"]]);
  expect([await named(gm.token, first), await named(gm.token, third)]).toEqual([["Guard 1"], ["Guard 3"]]);

  const rename = { type: "edit", instanceId: 1, displayName: "Old Merchant", privateLabel: "Vampire Lord" } as const;
  const { version } = (await snapshots.getSnapshot(id))!;
  await act({ type: "roster", values: { expectedVersion: version, command: rename } });
  const later = await apply(id, player.user, damage(1, 1));
  for (const operation of [first, later]) {
    expect(await named(player.token, operation)).toEqual(["Old Merchant"]);
    expect(await named(gm.token, operation)).toEqual(["Vampire Lord"]);
  }
  await act(removeEntity(1));
  await act(removeEntity(3));
  expect(await named(player.token, first)).toEqual(["Old Merchant"]);
  expect(await named(gm.token, first)).toEqual(["Vampire Lord"]);
  // Alone on the player's board once the merchant was renamed, so it had lost its number.
  expect(await named(player.token, third)).toEqual(["Guard"]);
  expect(JSON.stringify(await page(player.token))).not.toMatch(/Vampire Lord/);
});

test("A record from before public names were stored still shows the explicit name of a removed combatant", async () => {
  const { id, player, act, apply, page } = await setup();
  await act(start);
  const { version } = (await snapshots.getSnapshot(id))!;
  await act({ type: "roster", values: { expectedVersion: version,
    command: { type: "edit", instanceId: 1, displayName: "Old Merchant" } } });
  const hit = await apply(id, player.user, damage(1, 2));
  await act(removeEntity(1));
  await corePool.execute(`UPDATE dnd5e.encounter_actions
    SET payload = JSON_REPLACE(payload, '$.participants[0].publicName', 'Guard', '$.participants[1].publicName', 'Guard')
    WHERE encounter_id = ?`, [id]);
  const entry = (await page(player.token)).entries.find(row => row.operationId === hit.operationId);
  expect(entry?.affected).toEqual([{ instanceId: 1, name: "Old Merchant" }]);
});

test("A combatant removed from reserve leaves a player's Activity on every page, unless it last left in view", async () => {
  const { id, gm, player, goblin, act, apply, page } = await setup();
  await act(addEntity(goblin), start);
  const roster = async (command: RosterRequest) =>
    act({ type: "roster", values: { expectedVersion: (await snapshots.getSnapshot(id))!.version, command } });
  await roster({ type: "edit", instanceId: 1, displayName: "Merchant" });
  const hit = await apply(id, player.user, damage(1, 2));
  const guard = await apply(id, player.user, damage(2, 1));
  const own = await apply(id, player.user, damage(0, 1));
  const read = async (token: string) => {
    const pages = [await page(token, 1)];
    while (pages.at(-1)!.nextCursor) pages.push(await page(token, 1, pages.at(-1)!.nextCursor!));
    return pages.flatMap(({ entries }) => entries);
  };
  const named = async (token: string, { operationId }: { operationId: string }) =>
    (await read(token)).find(row => row.operationId === operationId)?.affected.map(row => row.name);
  expect(await named(player.token, hit)).toEqual(["Merchant"]);

  await roster({ type: "park", memberIds: [1] });
  await roster({ type: "edit", instanceId: 1, displayName: "Vampire Lord" });
  const removal = await act(removeEntity(1));
  expect(await named(player.token, hit)).toBeUndefined();
  expect(JSON.stringify(await read(player.token))).not.toMatch(/Vampire Lord|Merchant/);
  expect(JSON.stringify(await page(player.token))).not.toMatch(/Vampire Lord|Merchant/);
  expect(await named(player.token, own)).toEqual(["Tess"]);
  expect(await named(player.token, guard)).toEqual(["Guard"]);
  expect(await named(gm.token, hit)).toEqual(["Vampire Lord"]);

  const undo = (await page(gm.token)).entries.find(row => row.operationId === removal.operationId)!.correction;
  if (!undo?.ok) throw new Error("The removal cannot be undone");
  await act({ type: "history", values: undo.preview });
  await roster({ type: "deploy", memberIds: [1], hidden: false, timing: "normal" });
  await act(removeEntity(1));
  expect(await named(player.token, hit)).toEqual(["Vampire Lord"]);
});
