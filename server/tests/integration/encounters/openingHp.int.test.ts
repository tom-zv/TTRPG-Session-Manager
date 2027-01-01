import { afterEach, expect, test, vi } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent, OpeningHpChoice } from "shared/domain/encounters/dnd5e/events/types.js";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";
import campaignService from "src/api/campaigns/campaignService.js";
import currentEncounterModel, { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import snapshotModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { readPcCurrentHp, readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { corePool, dnd5ePool, withTransaction } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, damage, encounterEntity, encounterRequest, encounterState } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

afterEach(() => vi.restoreAllMocks());

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const end: DnD5eEncounterEvent = { type: "endCombat", values: {} };

/** Mira carries 7 of 24. Orin carries 18 of 26 with 3 temporary HP. */
async function table() {
  const http = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const home = await createCampaign(gm.user, { members: [player.user] });
  const away = await createCampaign(gm.user, { members: [player.user] });
  const create = async (name: string, role: "pc" | "creature", hp: number) =>
    ((await asToken(http.post("/api/dnd5e/entities"), gm.token)
      .send({ data: { name, role, hp }, placement: { campaignIds: null, hidden: false } }).expect(201))
      .body as { entity: DnD5eEntityDetails }).entity.templateId;
  const mira = await create("Mira", "pc", 24);
  const orin = await create("Orin", "pc", 26);
  const wolf = await create("Wolf", "creature", 9);
  const sheet = async (id: number, kind: "setHp" | "setTempHp", hp: number) => {
    const path = `/api/dnd5e/entities/${id}/pc-sheet`;
    const { revisions } = (await asToken(http.get(`${path}?campaignId=${home.id}`), gm.token).expect(200)).body as PcSheet;
    await asToken(http.post(`${path}/commands?campaignId=${home.id}`), gm.token).send({ kind, hp, expected: revisions }).expect(200);
  };
  await sheet(mira, "setHp", 7);
  await sheet(orin, "setHp", 18);
  await sheet(orin, "setTempHp", 3);

  async function board(name: string, campaignId = home.id) {
    const id = await encounterService.insertEncounter("dnd5e", {
      system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaignId, name, gm_notes: [],
    }, gm.user);
    const get = (token = gm.token, scope: number | string = campaignId) =>
      asToken(http.get(`/api/dnd5e/encounters/${id}/opening-hp?campaignId=${scope}`), token);
    const read = async () => (await get().expect(200)).body as OpeningHpReview;
    const apply = async (...events: DnD5eEncounterEvent[]) =>
      (await loadEncounterEngine(id)).dispatch(encounterRequest(events, { encounterId: id }), gm.user);
    const stored = async () => (await snapshotModel.getSnapshot(id))!;
    const deploy = async (...templateIds: number[]) => {
      const { version, nextInstanceId } = await stored();
      await apply(...templateIds.flatMap((templateId, index): DnD5eEncounterEvent[] => [
        { type: "roster", values: { expectedVersion: version, command: { type: "add", templateId } } },
        { type: "roster", values: { expectedVersion: version, command: {
          type: "edit", instanceId: nextInstanceId + index, affiliation: "party",
        } } },
      ]));
    };
    return { id, get, read, apply, stored, deploy };
  }
  const persisted = async (...ids: number[]) => ({
    sheets: await Promise.all([mira, orin].map(id => readPcSheetRow(dnd5ePool, id))),
    hp: await Promise.all([mira, orin].map(id => readPcCurrentHp(dnd5ePool, id))),
    boards: await Promise.all(ids.map(id => snapshotModel.getSnapshot(id))),
    selected: await currentEncounterModel.getCurrentEncounterId(home.id),
  });
  return { http, gm, player, home, away, mira, orin, wolf, sheet, board, persisted };
}

/** What a client sends: the read, unchanged, with the GM's choice for each PC. */
const startWith = (review: OpeningHpReview, choices: Record<number, OpeningHpChoice["hp"]>, wholeParty?: true): DnD5eEncounterEvent => ({
  type: "startCombat", values: { openingHp: {
    expectedVersion: review.version, ...(wholeParty && { wholeParty }),
    choices: review.party.filter(({ instanceId }) => instanceId in choices)
      .map(({ instanceId, reviewed }) => ({ instanceId, reviewed, hp: choices[instanceId] })),
  } },
});

test("only a GM reads starting HP, for a board in setup in the campaign they name", async () => {
  const f = await table();
  const board = await f.board("Bridge Patrol");
  expect(await board.read()).toEqual({ version: 0, party: [], others: [], unavailable: [] });
  await board.deploy(f.mira);
  const missing = (id: number) => asToken(f.http.get(`/api/dnd5e/encounters/${id}/opening-hp?campaignId=${f.home.id}`), f.gm.token);

  await f.http.get(`/api/dnd5e/encounters/${board.id}/opening-hp?campaignId=${f.home.id}`).expect(401);
  await board.get(f.player.token).expect(403);
  await board.get(f.gm.token, f.away.id).expect(404);
  await board.get(f.gm.token, "").expect(400);
  await missing(board.id + 1000).expect(404);
  expect((await board.read()).party).toHaveLength(1);
  await board.apply(start);
  await board.get().expect(409);
  await board.apply(end);
  await board.get().expect(409);

  const other = await f.board("Mill");
  await campaignService.archiveCampaign(f.home.id);
  await other.get().expect(404);
});

test("a read claims nothing, and after the sheet changes a fresh read is what Start accepts", async () => {
  const f = await table();
  const former = await f.board("Blackwater Ford");
  await former.deploy(f.wolf);
  await former.apply(start);
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira, f.orin);
  const before = await f.persisted(former.id, board.id);
  const review = await board.read();
  expect(review).toEqual({ version: before.boards[1]!.version, unavailable: [], others: [], party: [
    { instanceId: 0, reviewed: { carryRevision: before.sheets[0].carryRevision, currentHp: 7, maxHp: 24, fullHp: 24, tempHp: 0, source: null } },
    { instanceId: 1, reviewed: { carryRevision: before.sheets[1].carryRevision, currentHp: 18, maxHp: 26, fullHp: 26, tempHp: 3, source: null } },
  ] });
  expect(await f.persisted(former.id, board.id)).toEqual(before);

  // The board still shows the staged 7. Only the read follows the sheet.
  await f.sheet(f.mira, "setHp", 14);
  const changed = await f.persisted(former.id, board.id);
  const choices = { 0: "full", 1: 15 } as const;
  await expect(board.apply(startWith(review, choices, true))).rejects.toThrow("Starting HP changed for Mira.");
  expect(await f.persisted(former.id, board.id)).toEqual(changed);

  // A read that fails part way leaves nothing behind either.
  vi.spyOn(encounterModel, "getEncounterDetailsById").mockRejectedValueOnce(new Error("Test read failure"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await board.get().expect(500);
  const fresh = await board.read();
  expect(fresh.version).toBe(review.version);
  expect(fresh.party[0].reviewed).toMatchObject({ currentHp: 14, carryRevision: review.party[0].reviewed.carryRevision + 1 });
  expect(fresh.party[1]).toEqual(review.party[1]);
  expect(await f.persisted(former.id, board.id)).toEqual(changed);

  await board.apply(startWith(fresh, choices, true));
  expect((await board.stored()).entityStates).toMatchObject([{ currentHp: 24, tempHp: 0 }, { currentHp: 15, tempHp: 3 }]);
  expect((await f.persisted()).selected).toBe(board.id);
});

test("HP the GM types after the sheet changed is what Start uses, until the sheet changes again", async () => {
  const f = await table();
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira, f.orin);
  await f.sheet(f.mira, "setHp", 14);
  await board.apply({ type: "setCurrentHp", values: { targetId: 0, hp: 9 } });
  const row = await readPcSheetRow(dnd5ePool, f.mira);
  expect((await board.stored()).entityStates[0]).toMatchObject({ currentHp: 9, maxHp: 24, pcCarryRevision: row.carryRevision });
  expect((await board.read()).party[0].reviewed).toMatchObject({ currentHp: 9, maxHp: 24 });

  // Newer on the sheet wins again, and one more edit on top of that wins over it.
  await f.sheet(f.mira, "setHp", 16);
  expect((await board.read()).party[0].reviewed.currentHp).toBe(16);
  await f.sheet(f.orin, "setHp", 5);
  await board.apply({ type: "setHp", values: { targetId: 1, hp: 30 } });
  await board.apply(start);
  expect((await board.stored()).entityStates).toMatchObject([{ currentHp: 16, maxHp: 24 }, { currentHp: 30, maxHp: 30 }]);
});

test("HP typed for a PC another fight here still holds gives way only to what that fight changes", async () => {
  const f = await table();
  const former = await f.board("Blackwater Ford");
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira, f.orin);
  await f.sheet(f.mira, "setHp", 14);
  await f.sheet(f.orin, "setHp", 12);
  await former.deploy(f.mira, f.orin);
  await former.apply(start);
  await board.apply({ type: "setCurrentHp", values: { targetId: 0, hp: 9 } }, { type: "setCurrentHp", values: { targetId: 1, hp: 9 } });
  const opening = async () => (await board.read()).party.map(({ reviewed }) => reviewed.currentHp);
  expect(await opening()).toEqual([9, 9]);
  // Three temporary HP go first.
  await former.apply(damage(1, 5));
  expect(await opening()).toEqual([9, 10]);
  await board.apply(start);
  expect((await board.stored()).entityStates.map(member => member.currentHp)).toEqual([9, 10]);
});

test("HP typed over a hit in the fight being replaced stays until that fight or the sheet moves the character again", async () => {
  const f = await table();
  const former = await f.board("Blackwater Ford");
  await former.deploy(f.mira, f.orin);
  await former.apply(start, damage(0, 3), damage(1, 5));
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira, f.orin);
  const opening = async () => (await board.read()).party.map(({ reviewed: { currentHp, maxHp, tempHp } }) => [currentHp, maxHp, tempHp]);
  expect(await opening()).toEqual([[4, 24, 0], [16, 26, 0]]);
  const type = (targetId: number, hp: number) => board.apply({ type: "setCurrentHp", values: { targetId, hp } });
  await type(0, 20);
  await board.apply({ type: "setHp", values: { targetId: 1, hp: 30 } });
  expect(await opening()).toEqual([[20, 24, 0], [30, 30, 0]]);
  // Typed twice, it still counts from the same hit.
  await type(1, 25);
  expect(await opening()).toEqual([[20, 24, 0], [25, 30, 0]]);

  // Another hit is newer than what was typed, and typing again is newer than that hit.
  await former.apply(damage(0, 1), damage(1, 6));
  expect(await opening()).toEqual([[3, 24, 0], [10, 26, 0]]);
  await type(0, 21);
  expect(await opening()).toEqual([[21, 24, 0], [10, 26, 0]]);

  // The end of that fight writes its HP to the sheet, which is no new change. A heal on the sheet is one.
  await former.apply(end);
  expect(await opening()).toEqual([[21, 24, 0], [10, 26, 0]]);
  await type(1, 24);
  await f.sheet(f.orin, "setHp", 12);
  expect(await opening()).toEqual([[21, 24, 0], [12, 26, 0]]);
  await board.apply(start);
  const { entityStates } = await board.stored();
  expect(entityStates).toMatchObject([{ currentHp: 21, maxHp: 24 }, { currentHp: 12, maxHp: 26 }]);
  expect(entityStates.some(member => "hpTypedOver" in member)).toBe(false);
});

test("Start keeps HP typed over a hit when it replaces that fight itself, and takes what else the fight left", async () => {
  const f = await table();
  const former = await f.board("Blackwater Ford");
  await former.deploy(f.mira);
  await former.apply(start, damage(0, 3));
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira);
  await board.apply({ type: "setCurrentHp", values: { targetId: 0, hp: 20 } });
  await former.apply({ type: "setConditions", values: { targetId: 0, conditions: [], exhaustion: 2 } });
  const review = await board.read();
  expect(review.party[0].reviewed).toMatchObject({ currentHp: 20, maxHp: 24, source: { encounterId: former.id, instanceId: 0 } });
  await board.apply(startWith(review, { 0: "keep" }, true));
  expect((await board.stored()).entityStates[0]).toMatchObject({ currentHp: 20, maxHp: 24, exhaustion: 2 });
  // The fight that was left gave the sheet its own HP, not the typed one.
  expect((await f.persisted()).hp[0]).toBe(4);
});

test("resetting the board forgets what the GM typed over", async () => {
  const f = await table();
  const former = await f.board("Blackwater Ford");
  await former.deploy(f.mira);
  await former.apply(start, damage(0, 3));
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira);
  await board.apply({ type: "setCurrentHp", values: { targetId: 0, hp: 20 } });
  expect((await board.stored()).entityStates[0].hpTypedOver).toEqual({ currentHp: 4, maxHp: 24, tempHp: 0 });
  await board.apply({ type: "resetEncounter", values: {} });
  expect((await board.stored()).entityStates[0].hpTypedOver).toBeUndefined();
  expect((await board.read()).party[0].reviewed.currentHp).toBe(4);
});

test("PCs on another side are read apart from the party, and one another campaign holds keeps the board's HP", async () => {
  const f = await table();
  const away = await f.board("Across the sea", f.away.id);
  const board = await f.board("Bridge Patrol");
  await board.apply(addEntity(f.mira), addEntity(f.orin), addEntity(f.wolf));
  await f.sheet(f.mira, "setHp", 14);
  await f.sheet(f.orin, "setHp", 12);
  await away.deploy(f.orin);
  await away.apply(start);
  const review = await board.read();
  expect(review).toMatchObject({ party: [], unavailable: [], others: [{ instanceId: 0, reviewed: { currentHp: 14, maxHp: 24 } }] });
  expect(review.others).toHaveLength(1);
  await board.apply({ type: "setCurrentHp", values: { targetId: 1, hp: 9 } }, start);
  expect((await board.stored()).entityStates.map(member => member.currentHp)).toEqual([14, 9, 9]);
});

test("HP that went from 7 to 14 and back since the read is refused by its revision alone, and a fresh read is accepted", async () => {
  const f = await table();
  const former = await f.board("Blackwater Ford");
  await former.deploy(f.wolf);
  await former.apply(start);
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira, f.orin);
  const review = await board.read();
  await f.sheet(f.mira, "setHp", 14);
  await f.sheet(f.mira, "setHp", 7);
  const settled = await f.persisted(former.id, board.id);
  expect(settled.hp[0]).toBe(7);
  const fresh = await board.read();
  // Every number the GM reviewed is the same again. Only the sheet's revision tells the two reads apart.
  expect(fresh).toEqual({ ...review, party: [{ instanceId: 0, reviewed: {
    ...review.party[0].reviewed, carryRevision: review.party[0].reviewed.carryRevision + 2 } }, review.party[1]] });
  const choices = { 0: "full", 1: 15 } as const;
  await expect(board.apply(startWith(review, choices, true))).rejects.toThrow("Starting HP changed for Mira.");
  expect(await f.persisted(former.id, board.id)).toEqual(settled);
  expect(await actionModel.currentRun(board.id, dnd5ePool)).toBeNull();

  await board.apply(startWith(fresh, choices, true));
  expect((await board.stored()).entityStates).toMatchObject([{ currentHp: 24 }, { currentHp: 15, tempHp: 3 }]);
});

test("a PC with two turns opens once at the chosen HP, beside a secondary, a reserve and one who starts at 0, and End carries one pool", async () => {
  const f = await table();
  const board = await f.board("Bridge Patrol");
  const edit = async (command: Extract<DnD5eEncounterEvent, { type: "roster" }>["values"]["command"]) =>
    board.apply({ type: "roster", values: { expectedVersion: (await board.stored()).version, command } });
  // 0 Orin takes two turns, 1 Mira, 2 a second copy of Orin, 3 a reserve wolf.
  await board.deploy(f.orin, f.mira, f.orin);
  await edit({ type: "add", templateId: f.wolf, inReserve: true });
  for (const [instanceId, initiative] of [[0, 18], [1, 14]]) await edit({ type: "initiative", instanceId, initiative });
  await edit({ type: "addTurn", instanceId: 0, initiative: 9 });
  await board.apply({ type: "effect", values: { type: "apply", source: 1, targets: [{ instanceId: 2 }],
    preset: { name: "Bless", concentration: true, duration: { kind: "manual" } } } });
  const before = await f.persisted(board.id);
  const review = await board.read();
  expect(review.party.map(entry => entry.instanceId)).toEqual([0, 1]);
  // Preparing and reading claim nobody and open no statistics.
  expect(await f.persisted(board.id)).toEqual(before);
  expect(before.sheets.map(sheet => sheet.binding)).toEqual([null, null]);
  expect(await actionModel.currentRun(board.id, dnd5ePool)).toBeNull();

  await board.apply(startWith(review, { 0: 15, 1: 0 }, true));
  const live = await board.stored();
  expect(live.entityStates).toMatchObject([
    { currentHp: 15, tempHp: 3 }, { currentHp: 0 }, { currentHp: 18, tempHp: 3 }, { currentHp: 9, inReserve: true },
  ]);
  expect(turnSlots(rosterState(live)).map(slot => slot.id)).toEqual(["actor:0", "actor:1", "extra:0", "actor:2"]);
  // Starting Mira at 0 crosses it, so what she concentrated on ends.
  expect(live.effects!.applications).toEqual([]);
  expect((await readPcSheetRow(dnd5ePool, f.orin)).binding).toEqual({ encounterId: board.id, instanceId: 0 });

  // One HP pool takes hits at either position, and End carries what is left of it.
  await board.apply(damage(0, 5));
  expect((await board.stored()).entityStates[0]).toMatchObject({ currentHp: 13, tempHp: 0 });
  await board.apply(end);
  const ended = await f.persisted(board.id);
  expect(ended.hp).toEqual([0, 13]);
  expect(ended.sheets.map(sheet => sheet.binding)).toEqual([null, null]);
});

test("the read follows the fight being replaced: a claim at the same HP, then a hit on temporary HP", async () => {
  const f = await table();
  const former = await f.board("Blackwater Ford");
  await former.deploy(f.wolf, f.orin);
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.orin);
  const unclaimed = await board.read();
  await former.apply(start);
  const claimed = await board.read();
  // Nothing the GM can see on the prepared board moved, only who holds Orin.
  expect(claimed).toEqual({ ...unclaimed, party: [{ instanceId: 0, reviewed: {
    ...unclaimed.party[0].reviewed, source: { encounterId: former.id, instanceId: 1 },
  } }] });
  await expect(board.apply(startWith(unclaimed, { 0: "full" }))).rejects.toThrow("Starting HP changed for Orin.");

  await former.apply(damage(1, 2));
  const live = await f.persisted(former.id, board.id);
  const hit = await board.read();
  expect(hit.party[0].reviewed).toEqual({ ...claimed.party[0].reviewed, tempHp: 1 });
  await expect(board.apply(startWith(claimed, { 0: 15 }))).rejects.toThrow("Starting HP changed for Orin.");
  expect(await f.persisted(former.id, board.id)).toEqual(live);
  expect(live.selected).toBe(former.id);

  await board.apply(startWith(hit, { 0: 15 }));
  expect((await board.stored()).entityStates[0]).toMatchObject({ currentHp: 15, tempHp: 1 });
  expect((await readPcSheetRow(dnd5ePool, f.orin)).binding).toEqual({ encounterId: board.id, instanceId: 0 });
});

test("a PC held in another campaign is only marked unavailable, until that fight ends", async () => {
  const f = await table();
  const away = await f.board("Across the sea", f.away.id);
  await away.deploy(f.orin);
  await away.apply(start);
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira, f.orin);
  const review = await board.read();
  expect(review.party.map(({ instanceId }) => instanceId)).toEqual([0]);
  expect(review.unavailable).toEqual([1]);

  await away.apply(damage(0, 9), end);
  const fresh = await board.read();
  expect(fresh).toMatchObject({ version: review.version, unavailable: [], party: [
    review.party[0], { instanceId: 1, reviewed: { currentHp: 12, tempHp: 0, source: null } },
  ] });
  await expect(board.apply(startWith(review, { 0: "full" }, true))).rejects.toThrow("Starting HP changed for Orin.");
  await board.apply(startWith(fresh, { 0: "full", 1: "keep" }, true));
  expect((await board.stored()).entityStates).toMatchObject([{ currentHp: 24 }, { currentHp: 12, tempHp: 0 }]);
});

test("the party is each PC's first deployed copy on the party's side, with the GM's setup edits", async () => {
  const f = await table();
  const board = await f.board("Bridge Patrol");
  const edit = async (command: Extract<DnD5eEncounterEvent, { type: "roster" }>["values"]["command"]) =>
    board.apply({ type: "roster", values: { expectedVersion: (await board.stored()).version, command } });
  await edit({ type: "add", templateId: f.mira, inReserve: true });
  await edit({ type: "edit", instanceId: 0, affiliation: "party" });
  await board.deploy(f.mira, f.mira, f.wolf);
  // The older add event has no side, so this PC stays out until the GM moves it to the party.
  await board.apply(addEntity(f.orin), { type: "setCurrentHp", values: { targetId: 1, hp: 11 } });
  const review = await board.read();
  expect(review).toMatchObject({ unavailable: [], party: [{ instanceId: 1, reviewed: { currentHp: 11, maxHp: 24 } }] });
  expect(review.party).toHaveLength(1);

  await edit({ type: "edit", instanceId: 4, affiliation: "party" });
  const moved = await board.read();
  expect(moved.party.map(({ instanceId }) => instanceId)).toEqual([1, 4]);
  await board.apply(startWith(moved, { 1: "full", 4: "full" }, true));
  expect((await board.stored()).entityStates.map(member => member.currentHp)).toEqual([7, 24, 7, 9, 26]);
});

test("members and fights stored before carry revisions and bindings resolve as Start would", async () => {
  const f = await table();
  const former = await f.board("Blackwater Ford");
  const board = await f.board("Bridge Patrol");
  await snapshotModel.saveSnapshot(former.id, encounterState(
    [encounterEntity(6, { templateId: f.orin, currentHp: 4, maxHp: 26 })], { id: former.id, version: 3 }));
  await withTransaction(corePool, db => currentEncounterModel.setCurrentEncounter(db, former.id));
  // A sheet last changed before authority was recorded has neither a binding nor the marker.
  await dnd5ePool.execute("UPDATE dnd5e.pc_sheets SET authority_initialized_at = NULL WHERE entity_id = ?", [f.orin]);
  const legacy = encounterState([
    encounterEntity(0, { templateId: f.mira, currentHp: 20, maxHp: 24, affiliation: "party" }),
    encounterEntity(1, { templateId: f.orin, currentHp: 20, maxHp: 26, affiliation: "party" }),
  ], { id: board.id, version: 5, phase: "setup" });
  await snapshotModel.saveSnapshot(board.id, legacy);
  expect((await board.stored()).entityStates.every(member => member.pcCarryRevision === undefined)).toBe(true);

  const review = await board.read();
  expect(review).toMatchObject({ version: 5, unavailable: [], party: [
    { instanceId: 0, reviewed: { currentHp: 7, maxHp: 24, source: null } },
    { instanceId: 1, reviewed: { currentHp: 4, maxHp: 26, tempHp: 0, source: { encounterId: former.id, instanceId: 6 } } },
  ] });
  expect((await readPcSheetRow(dnd5ePool, f.orin)).authorityInitializedAt).toBeNull();
  await board.apply(startWith(review, { 0: "keep", 1: 9 }, true));
  expect((await board.stored()).entityStates.map(member => member.currentHp)).toEqual([7, 9]);
});

test("a read takes no locks, so it answers from the last commit while a write holds the campaign and the PC", async () => {
  const f = await table();
  const board = await f.board("Bridge Patrol");
  await board.deploy(f.mira);
  const review = await board.read();
  await withTransaction(corePool, async db => {
    await lockCampaignAndCurrentEncounter(db, f.home.id);
    await db.execute("SELECT id FROM core.entities WHERE id = ? FOR UPDATE", [f.mira]);
    await db.execute("UPDATE dnd5e.entities SET current_hp = 2 WHERE id = ?", [f.mira]);
    await db.execute("UPDATE dnd5e.pc_sheets SET carry_revision = carry_revision + 1 WHERE entity_id = ?", [f.mira]);
    expect(await board.read()).toEqual(review);
  });
  expect((await board.read()).party[0].reviewed.currentHp).toBe(2);
});
