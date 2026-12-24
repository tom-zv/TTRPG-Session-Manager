import { reviewed } from "../../fixtures/lifecycle.js";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { SocketAck } from "shared/sockets/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { dnd5ePool } from "src/db.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { readPcCurrentHp, readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import combatEventsModel from "src/api/encounters/stats/combatEventsModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { turnRequest, damage, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

afterEach(() => vi.restoreAllMocks());

const start = { type: "startCombat", values: {} } satisfies DnD5eEncounterEvent;

async function setup() {
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  const encounterId = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"),
    campaign_id: campaign.id,
    name: "Ambush",
    gm_notes: [],
  }, gm.user);
  const agent = createHttpAgent();
  async function createCombatant(name: string, role: "pc" | "creature") {
    const response = await asToken(agent.post("/api/dnd5e/entities"), gm.token)
      .send({ data: { name, role, hp: 10 }, placement: { campaignIds: null, hidden: false } })
      .expect(201);
    const entity = (response.body as { entity: DnD5eEntityDetails }).entity;
    return {
      type: "addEntity",
      values: { templateId: entity.templateId, name: entity.name, hp: entity.hp },
    } satisfies DnD5eEncounterEvent;
  }
  const server = await startSocketServer();
  const socket = await server.connect("/encounter", gm.token);
  expect(await emitWithAck(socket, "encounter:join", { encounterId })).toMatchObject({ success: true });
  const request = (events: DnD5eEncounterEvent[], baseVersion?: number) => encounterRequest(events, { encounterId, baseVersion });
  const send = (payload: ReturnType<typeof request>) => emitWithAck(socket, "encounter:request", payload) as Promise<SocketAck>;
  const stored = () => dnd5eEncounterSnapshotsModel.getSnapshot(encounterId);
  const logs = () => combatEventsModel.listByEncounterId(encounterId);
  const run = () => actionModel.currentRun(encounterId, dnd5ePool);
  const history = async () => actionModel.listAfter((await run())!, 0, dnd5ePool);
  return { gm, campaign, encounterId, createCombatant, request, send, stored, logs, run, history, socket };
}

test("Socket batches record ordered running steps and attribute an actor added in that batch", async () => {
  const { gm, campaign, encounterId, createCombatant, request, send, stored, logs, run, history } = await setup();
  const goblin = await createCombatant("Goblin", "creature");
  const aria = await createCombatant("Aria", "pc");
  const setCurrentHp = (hp: number): DnD5eEncounterEvent => ({ type: "setCurrentHp", values: { targetId: 0, hp } });
  const opening = request([
    goblin,
    { type: "setHp", values: { targetId: 0, hp: 9 } },
    await createCombatant("Guard", "creature"),
    start,
    { type: "setTempHp", values: { targetId: 0, tempHp: 2, source: { kind: "environment" } } },
  ]);
  expect(await send(opening)).toEqual({ success: true });
  const board = (await stored())!;
  expect(await send(request([turnRequest(board, (await run())!.runId)], board.version))).toEqual({ success: true });
  const steps: DnD5eEncounterEvent[] = [
    aria,
    { type: "damage", values: { targetId: 0, amount: 14, source: { kind: "combatant", instanceId: 2 } } },
    { type: "moveToGrave", values: { targetId: 0 } },
    { type: "restoreFromGrave", values: { targetId: 0, hp: 3 } },
    setCurrentHp(5),
    { type: "heal", values: { targetId: 0, amount: 9 } },
  ];
  const before = [await stored(), await logs(), await history()];
  expect(await send(request([...steps, await reviewed(encounterId, "endCombat"), damage(0, 1)])))
    .toMatchObject({ success: false, error: expect.stringMatching(/separately/) });
  expect([await stored(), await logs(), await history()]).toEqual(before);
  const batch = request(steps, board.version + 1);
  expect(await send(batch)).toEqual({ success: true });
  expect(await send(batch)).toEqual({ success: true });
  expect(await send(request([await reviewed(encounterId, "endCombat")]))).toEqual({ success: true });
  const snapshot = await stored();
  expect(snapshot).toMatchObject({ phase: "ended", version: 4, entityStates: [{ currentHp: 9 }, { currentHp: 10 }, { currentHp: 10 }] });
  const common = {
    encounter_id: encounterId, campaign_id: campaign.id, operation_version: 3, round_num: 1,
    target_instance_id: 0, target_entity_id: goblin.values.templateId, target_name: "Goblin", target_role: "creature",
    recorded_by_user_id: gm.user.id,
  };
  expect(await logs()).toMatchObject([
    { ...common, operation_version: 1, turn_index: 0, event_type: "temp_hp", source_kind: "environment", raw_amount: 2, effective_amount: 2 },
    {
      ...common, turn_index: 1, event_type: "damage", source_kind: "combatant",
      source_instance_id: 2, source_entity_id: aria.values.templateId, source_name: "Aria", source_role: "pc",
      raw_amount: 14, effective_amount: 9, temp_hp_absorbed: 2, overkill_amount: 3, caused_kill: true,
    },
    { ...common, event_type: "revived", source_kind: "unknown" },
    { ...common, event_type: "heal", source_kind: "unknown", raw_amount: 9, effective_amount: 4, overkill_amount: 5 },
  ]);

  expect(await send(request([await reviewed(encounterId, "resetEncounter")]))).toEqual({ success: true });
  expect(await stored()).toMatchObject({ phase: "setup", version: 5 });
  expect(await logs()).toEqual([]);
});

test("1587 · a balance corrected upward changes HP and history but adds no combat event, while an uncredited grant still does", async () => {
  const { createCombatant, request, send, stored, logs, history } = await setup();
  const temp = (tempHp: number, more = {}): DnD5eEncounterEvent => ({ type: "setTempHp", values: { targetId: 0, tempHp, ...more } });
  expect(await send(request([await createCombatant("Aria", "pc"), start, temp(4, { source: { kind: "environment" } })]))).toEqual({ success: true });
  const granted = await logs();
  expect(granted).toMatchObject([{ event_type: "temp_hp", effective_amount: 4 }]);
  expect(await send(request([temp(10, { correction: true })]))).toEqual({ success: true });
  expect((await stored())!.entityStates[0].tempHp).toBe(10);
  expect(await logs()).toEqual(granted);
  expect((await history()).at(-1)!.appliedEvents).toEqual([temp(10, { correction: true })]);
  expect(await send(request([temp(12, { source: { kind: "unknown" } })]))).toEqual({ success: true });
  expect(await logs()).toMatchObject([granted[0], { event_type: "temp_hp", source_kind: "unknown", raw_amount: 12, effective_amount: 2 }]);
});

test("A hit between combatants whose public names have the longest allowed length is applied and logged whole", async () => {
  const { createCombatant, request, send, stored, logs } = await setup();
  const names = ["\u00c9", "S"].map(letter => letter.repeat(PC_LIMITS.label));
  expect(await send(request([await createCombatant("Goblin", "creature"), await createCombatant("Ogre", "creature")]))).toEqual({ success: true });
  for (const [instanceId, displayName] of names.entries()) {
    const { version } = (await stored())!;
    expect(await send(request([{
      type: "roster", values: { expectedVersion: version, command: { type: "edit", instanceId, displayName } },
    }], version))).toEqual({ success: true });
  }
  expect(await send(request([
    start, { type: "damage", values: { targetId: 0, amount: 3, source: { kind: "combatant", instanceId: 1 } } },
  ], (await stored())!.version))).toEqual({ success: true });
  expect((await stored())!.entityStates[0].currentHp).toBe(7);
  expect(await logs()).toMatchObject([{ event_type: "damage", target_name: names[0], source_name: names[1] }]);
});

test("A failed socket write rolls back the log and snapshot for both recording and reset", async () => {
  const { encounterId, createCombatant, request, send, stored, logs, run, history } = await setup();
  const goblin = await createCombatant("Goblin", "creature");
  expect(await send(request([goblin, start]))).toEqual({ success: true });
  const before = await stored();
  const current = () => encounterEngineManager.getEngine(encounterId)?.snapshot();

  expect(await send(request([damage(0, 2), damage(0, 0.5)]))).toMatchObject({ success: false });
  expect(await stored()).toEqual(before);
  expect(current()).toEqual(before);
  expect(await logs()).toEqual([]);

  const hit = request([damage(0, 2)]);
  // Make MySQL reject a second write after a real snapshot update and combat log insert.
  const insert = combatEventsModel.insertEvents;
  vi.spyOn(combatEventsModel, "insertEvents").mockImplementationOnce(async (rows, transaction) => {
    await insert(rows, transaction);
    await insert(rows.map(row => ({ ...row, recorded_by_user_id: 0 })), transaction);
  });
  expect(await send(hit)).toMatchObject({ success: false });
  expect(await stored()).toEqual(before);
  expect(current()).toEqual(before);
  expect(await logs()).toEqual([]);

  expect(await send(hit)).toEqual({ success: true });
  const afterHit = await stored();
  const afterHitLog = await logs();
  const original = await run();
  const actions = await history();
  expect(actions.map(action => action.version)).toEqual([1, 2]);
  expect(afterHit).toMatchObject({ version: 2, entityStates: [{ currentHp: 8 }] });
  expect(afterHitLog).toMatchObject([{ source_kind: "unknown", effective_amount: 2 }]);

  const resetRequest = request([await reviewed(encounterId, "resetEncounter")]);
  vi.spyOn(currentEncounterModel, "clearIfCurrent").mockRejectedValueOnce(new Error("Selection write failed"));
  expect(await send(resetRequest)).toEqual({ success: false, error: "Selection write failed" });
  expect(await stored()).toEqual(afterHit);
  expect(current()).toEqual(afterHit);
  expect(await logs()).toEqual(afterHitLog);
  expect(await history()).toEqual(actions);

  expect(await send(resetRequest)).toEqual({ success: true });
  expect(await stored()).toMatchObject({ phase: "setup", version: 3 });
  expect(await logs()).toEqual([]);
  expect(await run()).not.toEqual(original);
  expect(await history()).toEqual([]);
  expect(await actionModel.listAfter(original!, 0, dnd5ePool)).toEqual([]);
});

test("A late rejection and failed append publish nothing and a retried PC release commits once", async () => {
  const { encounterId, createCombatant, request, send, stored, logs, history, socket } = await setup();
  const pc = await createCombatant("Aria", "pc");
  const entityId = pc.values.templateId;
  expect(await send(request([pc, start]))).toEqual({ success: true });
  const sheet = () => readPcSheetRow(dnd5ePool, entityId);
  const before = await stored();
  const binding = await sheet();
  const actions = await history();
  const published: EncounterOperation[] = [];
  socket.on("encounter:operation", (operation: EncounterOperation) => published.push(operation));
  const events = [damage(0, 4), removeEntity(0)];
  const hit = request(events);
  expect(await send(request([...events, damage(0, 1)]))).toMatchObject({ success: false });
  const append = actionModel.append;
  vi.spyOn(actionModel, "append").mockImplementationOnce(async (action, db) => {
    await append(action, db);
    throw new Error("Append failed");
  });
  expect(await send(hit)).toEqual({ success: false, error: "Append failed" });
  expect(await stored()).toEqual(before);
  expect(encounterEngineManager.getEngine(encounterId)?.snapshot()).toEqual(before);
  expect(await logs()).toEqual([]);
  expect(await history()).toEqual(actions);
  expect(await sheet()).toEqual(binding);
  expect(await readPcCurrentHp(dnd5ePool, entityId)).toBeNull();
  expect(published).toEqual([]);

  expect(await send(hit)).toEqual({ success: true });
  expect(await send(hit)).toEqual({ success: true });
  expect(await stored()).toMatchObject({ version: 2, entityStates: [] });
  expect(await logs()).toMatchObject([{ operation_version: 2, effective_amount: 4 }]);
  expect(await readPcCurrentHp(dnd5ePool, entityId)).toBe(6);
  expect((await sheet()).binding).toBeNull();
  expect(await history()).toMatchObject([actions[0], {
    version: 2, operationId: published[0].operationId, causedByRequestId: hit.requestId,
    pcAuthority: [{ kind: "release", bindingGeneration: actions[0].pcAuthority[0].bindingGeneration }],
  }]);
  expect(published[0]).not.toHaveProperty("changes");
});
