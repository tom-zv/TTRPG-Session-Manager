import { reactionMark } from "shared/domain/encounters/dnd5e/testSupport.js";
import { confirmation } from "../../fixtures/lifecycle.js";
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import type { CampaignCombatStats, EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory, HistoryAction, HistoryCursor, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { playerIdentities, type PublicIdentityEdit } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool, withTransaction } from "src/db.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { turnRequest, addEntity, damage, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { asOlderServer } from "../../support/olderWithdrawals.js";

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
    return engine.dispatch(encounterRequest(events, { encounterId, baseVersion: engine.snapshot().version }), user);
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
  expect(JSON.stringify(rewind)).not.toMatch(/reviewedDamage|expression|settled|targetId/);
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

test("A temporary HP correction reads as one to the GM only, and as an HP change to a player who sees exact HP", async () => {
  const { gm, player, act, page } = await setup();
  await act(visibility("exact"), start);
  await act({ type: "setTempHp", values: { targetId: 0, tempHp: 4 } });
  await act({ type: "setTempHp", values: { targetId: 0, tempHp: 10, correction: true } });
  const labels = async (token: string) => (await page(token)).entries.slice(0, 2).map(entry => entry.summary);
  expect(await labels(gm.token)).toEqual(["Temporary HP corrected to 10", "Temporary HP 4"]);
  expect(await labels(player.token)).toEqual(["HP updated", "Temporary HP 4"]);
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
    SET payload = JSON_REMOVE(JSON_REPLACE(payload, '$.participants[0].publicName', 'Guard', '$.participants[1].publicName', 'Guard'),
      '$.participants[0].identity', '$.participants[1].identity')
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

  await asOlderServer(() => roster({ type: "park", memberIds: [1] }));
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

/** Two Mimics (1 and 2), one of them a Chest at the table, beside Tess (0). */
async function disguisedBoard() {
  const table = await setup();
  const { agent, id, campaign, gm, player, act, combatant, page } = table;
  const mimic = await combatant("Mimic", "creature");
  await act(removeEntity(1), addEntity(mimic), addEntity(mimic), visibility("exact"));
  const { entityStates } = (await snapshots.getSnapshot(id))!;
  const [chest, known] = entityStates.slice(1).map(row => row.instanceId);
  const identity = async (edit: PublicIdentityEdit, instanceId = chest) => act({ type: "roster", values: {
    expectedVersion: (await snapshots.getSnapshot(id))!.version, command: { type: "identity", instanceId, ...edit } } });
  const correct = async (operation: { operationId: string }) => {
    const found = (await page(gm.token)).entries.find(row => row.operationId === operation.operationId)?.correction;
    if (!found?.ok) throw new Error("This correction was refused");
    return act({ type: "history", values: found.preview });
  };
  const hitBy = (instanceId: number, amount: number) => act({ type: "damage",
    values: { targetId: 0, amount, source: { kind: "combatant", instanceId } } });
  const end = async () => act({ type: "endCombat", values: { review: (await confirmation(id, "endCombat")).review } });
  const read = async <T>(path: string, token: string) => (await asToken(agent.get(path), token).expect(200)).body as T;
  const encounterStats = (token: string) => read<EncounterCombatStats>(`/api/dnd5e/encounters/${id}/stats`, token);
  const campaignStats = (token: string) => read<CampaignCombatStats>(`/api/campaigns/${campaign.id}/stats`, token);
  /** Everything a player can read about the fight. */
  const playerText = async (ended: boolean) => JSON.stringify([await page(player.token),
    ...(ended ? [await encounterStats(player.token), await campaignStats(player.token)] : [])]);
  return { ...table, mimic, chest, known, identity, correct, hitBy, end, encounterStats, campaignStats, playerText };
}

test("A disguised copy never shows its creature in Activity or either statistics read, while the GM keeps both together", async () => {
  const { id, gm, player, act, page, mimic, chest, known, identity, hitBy, end, encounterStats, campaignStats, playerText } = await disguisedBoard();
  await identity({ name: "Chest", icon: "chest" });
  await act(start);
  await hitBy(chest, 6);
  await hitBy(known, 12);
  await act(damage(chest, 3));
  const text = await playerText(false);
  expect(text).toMatch(/Chest/);
  expect(text).not.toMatch(/Mimic \d/);
  const results = (await page(player.token)).entries.flatMap(entry => entry.results);
  expect(results.map(({ name, event }) => [name, event?.sourceName ?? null, event?.sourceEntityId ?? null, event?.targetEntityId ?? null]))
    .toEqual([["Chest", null, null, null], ["Tess", "Mimic", mimic, expect.any(Number)], ["Tess", "Chest", null, expect.any(Number)]]);

  await end();
  const board = await encounterStats(player.token);
  const row = (stats: EncounterCombatStats | CampaignCombatStats, name: string) => stats.combatants.find(item => item.name === name);
  for (const stats of [board, await campaignStats(player.token)]) {
    expect(row(stats, "Chest")).toMatchObject({ entityId: null, role: null, damageDealt: 6, damageTaken: 3 });
    expect(row(stats, "Mimic")).toMatchObject({ entityId: mimic, damageDealt: 12, damageTaken: 0 });
  }
  const [master] = (await campaignStats(gm.token)).enemySummary.topThreats;
  expect(master).toMatchObject({ entityId: mimic, role: "creature", damageDealt: 18, damageTaken: 3 });
  // The snapshot and record of the GM's own attribution are untouched.
  expect((await encounterStats(gm.token)).events.map(event => event.sourceEntityId)).toEqual([mimic, mimic, null]);
  // Nothing edited in the Compendium afterwards may lift the disguise.
  await corePool.execute("UPDATE dnd5e.entities SET role = 'pc' WHERE id = ?", [mimic]);
  expect(row(await campaignStats(player.token), "Chest")).toMatchObject({ entityId: null, role: null, damageDealt: 6 });
  expect((await snapshots.getSnapshot(id))!.entityStates.find(item => item.instanceId === chest)?.publicIdentity)
    .toEqual({ disguised: true, icon: "chest" });
});

test("Only a deliberate reveal joins the copy to its creature, and undo, redo and a new disguise each hold until the next edit", async () => {
  const { id, player, act, page, mimic, chest, known, identity, correct, hitBy, end, campaignStats } = await disguisedBoard();
  await identity({ name: "Chest", icon: "chest" });
  await act(start);
  const hit = await hitBy(chest, 6);
  await hitBy(known, 12);
  const credited = async () => {
    const entry = (await page(player.token)).entries.find(row => row.operationId === hit.operationId)!;
    const { sourceName, sourceEntityId } = entry.results[0].event!;
    return [sourceName, sourceEntityId];
  };
  const saved = async () => (await snapshots.getSnapshot(id))!.entityStates.find(row => row.instanceId === chest)!.publicIdentity;
  expect(await credited()).toEqual(["Chest", null]);
  await act(visibility("exact"), hidden(chest, true), hidden(chest, false));
  expect(await credited()).toEqual(["Chest", null]);

  const reveal = await identity({ disguised: false });
  expect(await credited()).toEqual(["Chest", mimic]);
  await correct(reveal);
  expect(await saved()).toEqual({ disguised: true, icon: "chest" });
  expect(await credited()).toEqual(["Chest", null]);
  await correct(reveal);
  expect(await saved()).toEqual({ disguised: false, icon: "chest" });
  expect(await credited()).toEqual(["Chest", mimic]);
  await identity({ disguised: true, icon: null });
  expect(await credited()).toEqual(["Chest", null]);
  await identity({ name: null });
  expect(await saved()).toBeUndefined();
  expect(await credited()).toEqual(["Mimic 1", mimic]);
  await end();
  expect((await campaignStats(player.token)).enemySummary.topThreats)
    .toMatchObject([{ entityId: mimic, role: "creature", damageDealt: 18 }]);
});

test("A buried copy and one that left keep the disguise they last had, also when the name matches the creature's", async () => {
  const { act, player, mimic, chest, known, identity, hitBy, end, encounterStats, campaignStats } = await disguisedBoard();
  await identity({ name: "Chest" });
  await identity({ name: "Mimic" }, known);
  await act(start);
  await hitBy(chest, 6);
  await hitBy(known, 12);
  await act({ type: "moveToGrave", values: { targetId: chest } });
  await act(removeEntity(known));
  await corePool.execute("UPDATE core.entities SET name = 'Greater Mimic' WHERE id = ?", [mimic]);
  await end();
  for (const stats of [await encounterStats(player.token), await campaignStats(player.token)]) {
    expect(stats.combatants.filter(row => row.side === "enemy").map(({ name, entityId, role, damageDealt }) => [name, entityId, role, damageDealt]))
      .toEqual([["Chest", null, null, 6], ["Mimic", null, null, 12]]);
    expect(JSON.stringify(stats)).not.toMatch(/Greater/);
  }
});

test("A disguised copy under its automatic name counts with its creature in campaign totals, also buried or gone", async () => {
  const { id, gm, player, act, mimic, chest, known, hitBy, end, encounterStats, campaignStats } = await disguisedBoard();
  const expectedVersion = (await snapshots.getSnapshot(id))!.version;
  await act({ type: "roster", values: { expectedVersion, command: { type: "add", templateId: mimic, quantity: 2, disguised: true } } });
  const [buried, gone] = (await snapshots.getSnapshot(id))!.entityStates.slice(-2).map(row => row.instanceId);
  await act(start);
  for (const [instanceId, amount] of [[known, 1], [chest, 2], [buried, 3], [gone, 4]]) await hitBy(instanceId, amount);
  await act({ type: "moveToGrave", values: { targetId: buried } });
  await act(removeEntity(gone));
  await end();
  for (const reader of [player, gm]) {
    expect((await campaignStats(reader.token)).combatants.filter(row => row.side === "enemy"))
      .toMatchObject([{ entityId: mimic, damageDealt: 10, encountersParticipated: 1 }]);
  }
  expect((await encounterStats(player.token)).combatants.filter(row => row.side === "enemy")
    .map(({ instanceId, entityId, damageDealt }) => [instanceId, entityId, damageDealt]))
    .toEqual([[known, mimic, 1], [chest, mimic, 2], [buried, mimic, 3], [gone, mimic, 4]]);

  // Without a name left for the one that is gone, nothing says whose copy it was.
  await corePool.execute("UPDATE dnd5e.encounter_actions SET payload = JSON_SET(payload, '$.participants', JSON_ARRAY()) WHERE encounter_id = ?", [id]);
  expect((await campaignStats(player.token)).combatants.filter(row => row.side === "enemy"))
    .toMatchObject([{ entityId: mimic, damageDealt: 6 }, { name: "Unknown combatant", entityId: null, role: null, damageDealt: 4 }]);
});

test("End keeps the names, disguise and role players knew, so the past board survives a rename and a change to a PC", async () => {
  const { id, player, act, mimic, chest, known, identity, end, encounterStats, hitBy } = await disguisedBoard();
  await identity({ name: "Chest" });
  await act(start);
  await hitBy(known, 12);
  await end();
  await corePool.execute("UPDATE core.entities SET name = 'Greater Mimic' WHERE id = ?", [mimic]);
  await corePool.execute("UPDATE dnd5e.entities SET role = 'pc' WHERE id = ?", [mimic]);
  const past = (await snapshots.getSnapshot(id))!;
  const today = new Map(past.entityStates.map(row => [row.templateId, { name: "Greater Mimic", role: "pc" as const }]));
  const board = playerIdentities(past, today);
  expect(board.get(chest)).toEqual({ name: "Chest", disguised: true, art: { kind: "token" }, role: "creature" });
  expect(board.get(known)).toEqual({ name: "Mimic", disguised: false, art: { kind: "template" }, role: "creature" });
  expect((await encounterStats(player.token)).combatants.map(row => row.name).sort()).toEqual(["Mimic", "Tess"]);

  // A fight that ended before this was kept trusts only the role its own records give.
  delete past.finalIdentities;
  await snapshots.saveSnapshot(id, past);
  expect(playerIdentities(past, today).get(chest)).toMatchObject({ name: "Chest", disguised: true, role: "npc" });
  expect(JSON.stringify(await encounterStats(player.token))).not.toMatch(/"Chest".*"pc"/);
});

test("An older fight still shows a nicknamed PC in Activity, on the board and in the party's totals, with or without a role in its actions", async () => {
  const { id, pc, gm, player, act, page, chest, identity, end, encounterStats, campaignStats } = await disguisedBoard();
  await act({ type: "roster", values: { expectedVersion: (await snapshots.getSnapshot(id))!.version,
    command: { type: "edit", instanceId: 0, displayName: "Stormcaller" } } });
  await identity({ name: "Chest" });
  await act(start);
  await act({ type: "damage", values: { targetId: chest, amount: 7, source: { kind: "combatant", instanceId: 0 } } });
  await end();
  const past = (await snapshots.getSnapshot(id))!;
  delete past.finalIdentities;
  for (const member of past.entityStates) delete member.pcCarryRevision;
  await snapshots.saveSnapshot(id, past);
  for (const roleInActions of [true, false]) {
    if (!roleInActions) {
      const paths = [0, 1, 2, 3, 4].flatMap(i => [`$.participants[${i}].role`, `$.participants[${i}].identity`]);
      await corePool.execute(`UPDATE dnd5e.encounter_actions
        SET payload = JSON_REMOVE(payload, ${paths.map(path => `'${path}'`).join(", ")}) WHERE encounter_id = ?`, [id]);
    }
    const stats = await encounterStats(player.token);
    expect(stats.recordedPcs).toEqual([0]);
    expect(stats.combatants.find(row => row.name === "Stormcaller")).toMatchObject({ side: "party", role: "pc", entityId: pc, damageDealt: 7 });
    expect(stats.combatants.find(row => row.name === "Chest")).toMatchObject({ role: null, entityId: null });
    expect(stats.sideTotals.party).toEqual((await encounterStats(gm.token)).sideTotals.party);
    expect((await campaignStats(player.token)).partyStats).toMatchObject([{ entityId: pc, damageDealt: 7 }]);
    const activity = JSON.stringify(await page(player.token));
    expect(activity).toMatch(/Chest/);
    expect(activity).not.toMatch(/Unknown combatant|Mimic/);
  }
});

test("A pooled hit keeps its credit after a member leaves, and loses it when that member was disguised", async () => {
  for (const disguised of [false, true]) {
    const { id, gm, player, act, page, chest, known, identity, end, encounterStats, campaignStats } = await disguisedBoard();
    await act({ type: "roster", values: { expectedVersion: (await snapshots.getSnapshot(id))!.version,
      command: { type: "group", name: "Vault guards", memberIds: [chest, known], rollerId: chest } } });
    const groupId = (await snapshots.getSnapshot(id))!.roster!.groups[0].id;
    await act(start);
    await act({ type: "damage", values: { targetId: 0, amount: 9, source: { kind: "group", groupId } } });
    if (disguised) await identity({ name: "Chest" }, known);
    await act(removeEntity(known));
    await end();
    const credit = disguised ? ["unknown", null] : ["group", "Mimic"];
    expect((await page(player.token)).entries.flatMap(entry => entry.results).map(({ event }) => [event?.sourceKind, event?.sourceName ?? null]))
      .toEqual([credit]);
    for (const stats of [await encounterStats(player.token), await campaignStats(player.token)]) {
      expect(stats.combatants.filter(row => row.damageDealt).map(row => [row.name, row.damageDealt])).toEqual(disguised ? [] : [["Mimic", 9]]);
      expect(stats.combatants.find(row => row.name === "Tess")).toMatchObject({ damageTaken: 9 });
      expect(JSON.stringify(stats)).not.toMatch(/Vault guards|Chest/);
    }
    expect((await encounterStats(gm.token)).combatants.filter(row => row.damageDealt).map(row => row.damageDealt)).toEqual([9]);
  }
});

test("A combatant parked or removed out of sight is named by no read, and what it dealt stays unattributed", async () => {
  const { id, player, act, page, chest, known, identity, hitBy, end, encounterStats, campaignStats } = await disguisedBoard();
  await identity({ name: "Chest" });
  await act(start);
  await hitBy(chest, 6);
  await hitBy(known, 12);
  await act(damage(chest, 3));
  const { version: expectedVersion } = (await snapshots.getSnapshot(id))!;
  await asOlderServer(() => act({ type: "roster", values: { expectedVersion, command: { type: "park", memberIds: [chest] } } }));
  await identity({ name: "Coffin" });
  await act(hidden(known, true));
  await act(removeEntity(known));
  await end();
  for (const read of [await page(player.token), await encounterStats(player.token), await campaignStats(player.token)]) {
    expect(JSON.stringify(read)).not.toMatch(/Chest|Coffin|Mimic/);
  }
  for (const stats of [await encounterStats(player.token), await campaignStats(player.token)]) {
    expect(stats.combatants).toMatchObject([{ name: "Tess", damageTaken: 18 }]);
  }
});

/** A read that chooses whether undone actions are listed. */
async function chosen({ history }: Awaited<ReturnType<typeof setup>>, token: string, undone: "hide" | "show", limit = 30, cursor?: HistoryCursor) {
  const page = (await history(token).query({ undone, limit, ...cursor }).expect(200)).body as EncounterHistory;
  return { ...page, undone: page.undone! };
}

function corrector({ page, apply, id }: Awaited<ReturnType<typeof setup>>) {
  return async (reader: Awaited<ReturnType<typeof createGm>>, operationId: string) => {
    const entry = (await page(reader.token, 100)).entries.find(row => row.operationId === operationId)!;
    if (!entry.correction?.ok) throw new Error("Not offered");
    return apply(id, reader.user, { type: "history", values: entry.correction.preview });
  };
}

test("Undone actions leave full pages, are counted, and the newest standing Undo names its Redo", async () => {
  const table = await setup();
  const { act, gm, preview, id, apply } = table;
  const correct = corrector(table);
  await act(start);
  const hits = [];
  for (let i = 0; i < 6; i++) hits.push((await act(damage(1, 1))).operationId);
  const other = (await act(damage(0, 2))).operationId;
  await correct(gm, hits[5]);
  await correct(gm, hits[4]);
  await correct(gm, other);

  const first = await chosen(table, gm.token, "hide", 2);
  expect(first.entries.map(row => row.operationId)).toEqual([hits[3], hits[2]]);
  expect(first.undone).toMatchObject({ count: 3, last: { operationId: other, isEffective: false, correction: {
    ok: true, preview: { kind: "redo" }, review: false, outcomes: [{ kind: "hp", name: "Tess", before: 30, after: 28 }] } } });
  const rest = await chosen(table, gm.token, "hide", 2, first.nextCursor!);
  expect(rest.entries.map(row => row.operationId)).toEqual([hits[1], hits[0]]);
  const all = await chosen(table, gm.token, "show", 100);
  expect(all.entries.filter(row => row.reversal)).toHaveLength(3);
  expect(all.entries.filter(row => !row.isEffective).map(row => row.operationId)).toEqual([other, hits[5], hits[4]]);
  expect(all.undone.count).toBe(3);

  // Hit 5 was undone last but one, so it is offered only once the newer Undo no longer stands.
  await correct(gm, other);
  expect((await chosen(table, gm.token, "hide")).undone.last?.operationId).toBe(hits[4]);
  const rewind = (await preview(hits[2]).expect(200)).body as RewindPreview;
  if (!rewind.ok) throw new Error(rewind.reason);
  expect(rewind).toMatchObject({ review: true, outcomes: [{ kind: "hp", name: "Tess", before: 28, after: 30 }, { kind: "hp", name: "Guard", before: 26, after: 28 }] });
  await apply(id, gm.user, { type: "history", values: rewind.preview });
  const { count, last } = (await chosen(table, gm.token, "hide")).undone;
  expect(count).toBe(5);
  expect(last).toMatchObject({ operationId: hits[2], correction: { ok: true, review: true, preview: { targets: { length: 3 } } } });
  const redo = (await preview(hits[2]).query({ kind: "redo" }).expect(200)).body as RewindPreview;
  if (!redo.ok) throw new Error(redo.reason);
  expect(redo.actions.map(row => row.operationId)).toEqual([hits[2], hits[3], other]);
  expect(redo.outcomes.map(({ name, before, after }) => [name, before, after])).toEqual([["Tess", 30, 28], ["Guard", 28, 26]]);
  await preview(hits[2]).query({ kind: "undo" }).expect(400);
});

test("The newest Undo is named even when it cannot be redone, never an older one", async () => {
  const table = await setup();
  const { act, gm } = table;
  const correct = corrector(table);
  await act(start);
  const free = (await act(damage(0, 2))).operationId;
  const hit = (await act(damage(1, 2))).operationId;
  await correct(gm, free);
  await correct(gm, hit);
  await act(damage(1, 5));
  expect((await chosen(table, gm.token, "hide")).undone.last)
    .toMatchObject({ operationId: hit, correction: { ok: false, reason: "dependency" } });
});

test("A player reads no consequences, and counts only the undone actions they may see", async () => {
  const table = await setup();
  const { id, act, apply, gm, player, combatant, page } = table;
  const correct = corrector(table);
  await act(addEntity(await combatant("Mimic", "creature")), hidden(2, true));
  await act(start);
  const own = (await apply(id, player.user, damage(1, 2))).operationId;
  const shown = (await act(damage(0, 1))).operationId;
  const secret = (await act(damage(2, 3))).operationId;
  const planned = (await act({ type: "schedule", values: { type: "create", id: 1,
    plan: { text: "The mimic wakes", round: 4, repeat: false, count: null, side: "start" } } })).operationId;
  await correct(player, own);
  for (const operationId of [shown, secret, planned]) await correct(gm, operationId);

  expect((await chosen(table, gm.token, "hide")).undone).toMatchObject({ count: 4, last: { operationId: planned, correction: { review: true } } });
  const mine = await chosen(table, player.token, "hide");
  expect(mine.undone).toMatchObject({ count: 2, last: { operationId: shown, correction: null } });
  expect(mine.entries.map(row => row.operationId)).not.toEqual(expect.arrayContaining([own]));
  await correct(gm, shown);
  const after = await chosen(table, player.token, "show");
  expect(after.undone).toMatchObject({ count: 1, last: { operationId: own, correction: { ok: true, preview: { kind: "redo" } } } });
  const plain = await page(player.token);
  expect(plain).not.toHaveProperty("undone");
  expect(plain.entries).toEqual(after.entries);
  expect(Object.keys(plain.entries.find(row => row.operationId === own)!.correction!)).toEqual(["ok", "preview"]);
  expect(JSON.stringify([mine, after, plain])).not.toMatch(/"review"|outcomes|mimic|wakes|restored/i);
});

test("The GM's rows name the turn on record and who acted off it, and a player's name neither", async () => {
  const table = await setup();
  const { id, act, gm, player } = table;
  await act(start);
  const engine = await loadEncounterEngine(id);
  const run = (await actionModel.currentRun(id, corePool))!;
  const first = engine.snapshot().initiativeOrder[engine.snapshot().currentTurn];
  const names = ["Tess", "Guard"];
  const from = (targetId: number, instanceId: number): DnD5eEncounterEvent =>
    ({ type: "damage", values: { targetId, amount: 1, source: { kind: "combatant", instanceId } } });
  await act(from(1 - first, first));
  await act(from(first, 1 - first));
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([engine.snapshot().entityStates[first].templateId], corePool);
  await act(turnRequest(engine.snapshot(), run.runId, [{ controllerUserIds, controllerRevision }]));
  await act(damage(1, 1));
  const rows = (await chosen(table, gm.token, "hide")).entries.map(({ turn, offTurn }) => ({ turn: turn?.name, offTurn }));
  expect(rows.slice(0, 4)).toEqual([
    { turn: names[1 - first], offTurn: undefined }, { turn: names[first], offTurn: undefined },
    { turn: names[first], offTurn: names[1 - first] }, { turn: names[first], offTurn: undefined },
  ]);
  const page = await chosen(table, player.token, "show");
  expect(page.entries.length).toBeGreaterThan(3);
  for (const row of page.entries) for (const key of ["turn", "offTurn"]) expect(row).not.toHaveProperty(key);
});

test("One action is read by its ID with what was entered, by a GM alone and only in the current run", async () => {
  const table = await reviewedBoard();
  const { agent, id, act, gm, player, viewer, base, tess, guard, record, board, history } = table;
  const read = (operationId: string, token = gm.token, target = id) =>
    asToken(agent.get(`/api/dnd5e/encounters/${target}/history/${operationId}`), token);
  const command: DamageRequest = { ...base, mode: "resolved", amount: 14, expression: "14", recipients: [tess, guard] };
  const hit = await record(player.user, command);
  const heals = await act({ type: "heal", values: { targetId: 0, amount: 3, source: { kind: "combatant", instanceId: 0 } } },
    { type: "heal", values: { targetId: 1, amount: 3, source: { kind: "environment" } } });
  const mixed = await act(damage(0, 1), reactionMark((await snapshots.getSnapshot(id))!, 0));
  expect((await read(hit).expect(200)).body).toMatchObject({
    runId: base.runId, version: mixed.version, lastReversalId: null, entry: { operationId: hit, isEffective: true },
    input: { type: "damage", request: command },
  });
  expect((await read(heals.operationId).expect(200)).body.input).toEqual({ type: "heal", amount: 3, targets: [
    { recipient: tess.recipient, source: { kind: "combatant", instanceId: 0 } }, { recipient: guard.recipient, source: { kind: "environment" } }] });
  expect((await read(mixed.operationId).expect(200)).body.input).toBeNull();

  const undone = await corrector(table)(gm, mixed.operationId);
  expect((await read(mixed.operationId).expect(200)).body)
    .toMatchObject({ lastReversalId: undone.operationId, entry: { isEffective: false, correction: { preview: { kind: "redo" } } } });
  for (const reader of [player, viewer]) await read(hit, reader.token).expect(403);
  await read(randomUUID()).expect(404);
  await read(hit, gm.token, await board((await createCampaign(gm.user)).id)).expect(404);
  await history(gm.token).query({ undone: "yes" }).expect(400);
  await act(reset, start);
  await read(hit).expect(404);
});

test("The read of one removal says that it cannot be undone once the creature's template is deleted", async () => {
  const { agent, id, gm, act, page, combatant } = await setup();
  const wraith = await combatant("Wraith", "creature");
  await act(addEntity(wraith), start);
  const { operationId } = await act(removeEntity(2));
  const correction = async () => ((await asToken(agent.get(`/api/dnd5e/encounters/${id}/history/${operationId}`), gm.token)
    .expect(200)).body as HistoryAction).entry.correction;
  expect(await correction()).toMatchObject({ ok: true });
  await asToken(agent.delete(`/api/dnd5e/entities/${wraith}`), gm.token).expect(200);

  expect(await correction()).toEqual({ ok: false, reason: "unavailable" });
  // The list is not checked row by row.
  expect((await page(gm.token)).entries.find(row => row.operationId === operationId)!.correction).toMatchObject({ ok: true });
});
