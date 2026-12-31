import type { SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { reactionSeen, reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { expect } from "vitest";
import type { EncounterHistory, HistoryEntry, HistoryPreview } from "shared/DTO/encounterHistory.js";
import type { ReactionPayment } from "shared/DTO/pcSheets/reactions.js";
import type { PcBuild, PcPoolId, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { forecastReminders } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { corePool } from "src/db.js";
import { createCampaign, createGm, createPlayer } from "../support/factories.js";
import { asToken, createHttpAgent } from "../support/http.js";
import { scriptedEncounterClient } from "../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../support/socket.js";
import { addEntity, encounterRequest, turnRequest } from "./encounters.js";

type Account = Awaited<ReturnType<typeof createGm>>;
export type Use = Partial<Extract<DnD5eEncounterEvent, { type: "useReaction" }>["values"]> & { baseVersion?: number; requestId?: string };

/** Board places. Lin stands on it twice, and the sheet is bound to the first copy. */
export const CAPTAIN = 0, LIN = 1, ORIN = 2, COPY = 3;
export const SHIELD = "spell:wizard:shield";
export const slot: ReactionPayment = { kind: "slot", poolId: "slot:1" };
export const dice: ReactionPayment = { kind: "pool", poolId: "dice" as PcPoolId };

/**
 * Lin (Mira's) and Orin (Sam's) with a captain on a running Ford, the captain first. Lin has two level 1 slots, four dice that
 * Parry and Riposte share, one free Rebuke, an at-will Ward, Sidestep without a cost, Gambit with a choice of two counters
 * and Action Surge, which is no reaction. Shield has its casting time from the catalog alone.
 */
export async function reactionTable(setup?: {
  character: (sheet: PcSheet) => object;
  captain: number;
}) {
  const http = createHttpAgent();
  const [gm, mira, sam] = [await createGm(), await createPlayer(), await createPlayer()];
  const campaign = await createCampaign(gm.user, { members: [mira.user, sam.user] });
  const scope = `?campaignId=${campaign.id}`;
  const character = async (name: string, account: Account) => ((await asToken(http.post(`/api/dnd5e/entities/mine${scope}`), account.token).send({
    name, size: "medium", hp: 20, ac: 12, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId;
  const lin = await character("Lin", mira), orin = await character("Orin", sam);
  const captain = setup?.captain ?? ((await asToken(http.post("/api/dnd5e/entities"), gm.token).send({
    data: { role: "creature", name: "Captain", hp: 30 }, placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId;
  await asToken(http.post("/api/dnd5e/spells"), gm.token).send({
    name: "Shield", source: "IRONVALE", level: 1, school: "abjuration", ritual: false, concentration: false, castingTime: "1 reaction",
    castingUnit: "reaction", range: "Self", components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: "1 round",
    description: "A barrier.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
  }).expect(201);

  const path = (suffix = "", id = lin) => `/api/dnd5e/entities/${id}/pc-sheet${suffix}${scope}`;
  const sheet = async (account: Account = mira, id = lin) => (await asToken(http.get(path("", id)), account.token).expect(200)).body as PcSheet;
  const save = async (change: (build: PcBuild) => object) => {
    const { build, revisions } = await sheet();
    const answer = await asToken(http.put(path("/build")), gm.token)
      .send({ expectedRevision: revisions.build, build: { ...build, ...change(build) } });
    expect({ status: answer.status, body: answer.status === 200 ? undefined : answer.body as unknown }).toEqual({ status: 200, body: undefined });
  };
  const command = async (body: Omit<PcSheetCommand, "expected">, account: Account = mira) => {
    const { revisions } = await sheet();
    return asToken(http.post(path("/commands")), account.token)
      .send({ ...body, expected: { build: revisions.build, play: revisions.play } }).expect(200);
  };
  const feature = (id: string, name: string, patch: object = {}) =>
    ({ id, name, source: { name: "Fighter" }, category: "class", choices: [], paragraphs: [`${name} text.`], timing: "reaction", ...patch });
  const pool = (id: string, label: string, capacity: number, on = "short") =>
    ({ id, label, capacity, source: { name: "Fighter" }, recovery: [{ on, kind: "all" }] });
  const details = { castingTime: "1 reaction", range: "Self", components: "V", duration: "1 round", paragraphs: [] };
  const spell = (id: string, name: string, patch: object = {}) =>
    ({ id, name, source: "IRONVALE", level: 1, availability: "alwaysPrepared", details, ...patch });
  if (setup) {
    const answer = await asToken(http.put(path("/build")), gm.token).send(setup.character(await sheet()));
    expect(answer.status, answer.text).toBe(200);
  } else await save(build => ({
    startingClassId: "wizard", levels: [{ level: 1, classId: "wizard", spells: [] }],
    classes: [{ id: "wizard", origin: { name: "Wizard" }, level: 1, hitDie: 6, spellcasting: "full" }],
    features: [...build.features, feature("parry", "Parry", { poolIds: ["dice"] }), feature("riposte", "Riposte", { poolIds: ["dice"] }),
      feature("sidestep", "Sidestep"), feature("gambit", "Gambit", { poolIds: ["dice", "focus"] }),
      feature("surge", "Action Surge", { timing: "other", poolIds: ["focus"] })],
    pools: [pool("dice", "Superiority Dice", 4), pool("focus", "Focus", 1), pool("rebuke-use", "Rebuke uses", 1, "long")],
    spellSources: [{ id: "wizard", origin: { name: "Wizard" }, classId: "wizard", spells: [
      spell("shield", "Shield", { details: undefined }), spell("ward", "Ward", { atWill: true, withSlot: false }),
      spell("rebuke", "Rebuke", { freeUsePoolId: "rebuke-use" }),
    ] }],
  }));

  const server = await startSocketServer();
  const encounterId = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Ford", gm_notes: [],
  }, gm.user);
  const join = async (account: Account) => {
    const client = await scriptedEncounterClient(await server.connect("/encounter", account.token), encounterId, account.user.username);
    const operations: EncounterOperation[] = [];
    client.socket.on("encounter:operation", (operation: EncounterOperation) => operations.push(operation));
    return Object.assign(client, { operations });
  };
  const table = await join(gm);
  await table.send([captain, lin, orin, lin].map(addEntity));
  await table.send({ type: "startCombat", values: {} });

  const stored = async () => (await snapshots.getSnapshot(encounterId))!;
  /** One press as this client would send it on the board as it is, with whatever the test changes. */
  async function use(client: typeof table, { baseVersion, requestId, ...patch }: Use = {}) {
    const board = await stored();
    const targetId = patch.targetId ?? LIN;
    const reaction = reactionSeen(board, targetId);
    const { revisions } = await sheet(gm);
    const event: DnD5eEncounterEvent = { type: "useReaction", values: {
      targetId, key: SHIELD, ...(!patch.key && { payment: slot }), override: reaction.count > 0,
      expected: { build: revisions.build, play: revisions.play, reaction }, ...patch } };
    return await emitWithAck(client.socket, "encounter:request",
      encounterRequest([event], { encounterId, baseVersion: baseVersion ?? board.version, ...(requestId && { requestId }) })) as { success: boolean; error?: string };
  }
  const historyText = async (account: Account, query: object = {}) =>
    (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history`), account.token).query(query).expect(200)).text;
  const entries = async (account: Account, query: object = {}): Promise<HistoryEntry[]> =>
    (JSON.parse(await historyText(account, query)) as EncounterHistory).entries;
  /** What is left of Lin's pools and whether the reaction is spent. */
  const standing = async () => {
    const { calculated } = await sheet(gm);
    const left = (id: string) => calculated.pools.find(entry => entry.id === id)!.current;
    return { slots: left("slot:1"), dice: left("dice"), focus: left("focus"), rebuke: left("rebuke-use"),
      spent: reactionSpent(await stored(), LIN) };
  };
  /** The GM's request on the board as it is, whoever changed it last. */
  async function send(events: DnD5eEncounterEvent | DnD5eEncounterEvent[]) {
    await table.waitForVersion((await stored()).version);
    await table.send(events);
  }
  /** One correction as it was reviewed. */
  const correct = async (client: typeof table, preview: HistoryPreview) => await emitWithAck(client.socket, "encounter:request",
    encounterRequest([{ type: "history", values: preview }], { encounterId, baseVersion: preview.version })) as { success: boolean; error?: string };
  /** Saves that come due at the end of the turn and are not answered are put off. */
  async function advance(resolutions: SaveResolution[] = []) {
    const { runId } = JSON.parse(await historyText(gm)) as EncounterHistory;
    const templates = [captain, lin, orin];
    const { entities } = (await asToken(http.post("/api/dnd5e/entities/batch"), gm.token).send({ entityIds: templates }).expect(200))
      .body as { entities: DnD5eEntityDetails[] };
    const board = await stored();
    const actor = board.entityStates.find(row => row.instanceId === board.initiativeOrder[board.currentTurn])!;
    const { controllerUserIds, controllerRevision } = entities.find(row => row.templateId === actor.templateId)!;
    await table.waitForVersion(board.version);
    const request = turnRequest(table.state, runId, [{ controllerUserIds: controllerUserIds!, controllerRevision: controllerRevision! }]);
    // A reminder that comes up with the turn is acknowledged as shown and stays pending.
    const reminders = forecastReminders(rosterState(table.state)).map(({ reminderId, round, revision }) => ({ reminderId, round, revision }));
    const due = pendingForTurn(rosterState(table.state));
    await table.send({ ...request, values: { ...request.values, pendingIds: due.map(({ id }) => String(id)), defer: due.length > resolutions.length, ...(resolutions.length && { resolutions }), ...(reminders.length && { reminders }) } });
  }
  /** The stored play document, which a client never gets whole. */
  const rawPlay = async (id = lin) => {
    const [rows] = await corePool.query("SELECT play FROM dnd5e.pc_sheets WHERE entity_id = ?", [id]);
    return (rows as { play: { spent: Record<string, number>; spentAt?: Record<string, number> } | null }[])[0].play ?? { spent: {} };
  };
  return { http, gm, mira, sam, campaign, lin, orin, captain, encounterId, table, join, use, send, correct, sheet, save, command, stored, standing, entries, historyText, advance, rawPlay, path };
}

export const READY = { slots: 2, dice: 4, focus: 1, rebuke: 1, spent: false };
