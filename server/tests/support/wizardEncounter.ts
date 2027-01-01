import { expect } from "vitest";
import { seedEffectCarry } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { PcConditionId } from "shared/DTO/pcSheets/types.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import encounterService from "src/api/encounters/encounterService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { addEntity, encounterRequest, turnRequest } from "../fixtures/encounters.js";
import { scriptedEncounterClient } from "./scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "./socket.js";
import { asToken } from "./http.js";
import type { pinnedWorld } from "./pinnedPcCatalog.js";

type WizardTable = Awaited<ReturnType<typeof pinnedWorld>>;

/** Reload a saved fight that still has the carried condition. The wire cannot create a carry. */
export async function savedDeath({ stored, encounterId }: Awaited<ReturnType<typeof wizardEncounter>>, expired: boolean) {
  const state = await stored();
  const carry = { id: "dead" as PcConditionId, name: "Dead", ...(expired && { expiresAt: "2001-01-01T00:00:00.000Z" }) };
  state.effects = seedEffectCarry(state.effects!, 0, [carry]);
  await snapshots.saveSnapshot(encounterId, state);
  expect((await stored()).entityStates[0].conditions).toMatchObject([{ carry }]);
  encounterEngineManager.discardEngine(encounterId);
}


export async function wizardEncounter(app: WizardTable, duplicate = false, attacker?: { id: number; player: WizardTable["owner"] }) {
  const actor = attacker?.player ?? app.owner;
  const server = await startSocketServer();
  const encounterId = await encounterService.insertEncounter("dnd5e", {
    campaign_id: app.campaign.id, system_id: await encounterService.getSystemId("dnd5e"), name: "Spell school", gm_notes: [],
  }, app.gm.user);
  const board = await scriptedEncounterClient(await server.connect("/encounter", app.gm.token), encounterId, app.gm.user.username);
  if (attacker) await board.send(addEntity(attacker.id));
  await board.send(addEntity(app.id));
  if (duplicate) await board.send(addEntity(app.id));
  await board.send({ type: "startCombat", values: {} });
  const owner = await scriptedEncounterClient(await server.connect("/encounter", actor.token), encounterId, actor.user.username);
  const stored = async () => (await snapshots.getSnapshot(encounterId))!;
  const marker = /beastId|Pack Tactics|wizardChanges|wizardBoard|wizardLive|spellId|poolId|useWizard|keptFields/;
  const send = async (events: DnD5eEncounterEvent[], baseVersion?: number, gm = false) => {
    const result = await emitWithAck(gm ? board.socket : owner.socket, "encounter:request",
      encounterRequest(events, { encounterId, baseVersion: baseVersion ?? (await stored()).version }));
    const snapshot = await stored();
    await board.waitForVersion(snapshot.version);
    await owner.waitForVersion(snapshot.version);
    expect(JSON.stringify(snapshot)).not.toMatch(marker);
    return result;
  };
  const apply = (command: WizardLiveCommand, targetId = 0, baseVersion?: number) =>
    send([{ type: "useWizard", values: { targetId, command } }], baseVersion);
  const correct = async (gm = false) => {
    const result = (await asToken(app.http.get("/api/dnd5e/encounters/" + encounterId + "/history"), gm ? app.gm.token : actor.token)
      .query({ mine: 0, undone: "show" }).expect(200)).body as EncounterHistory;
    expect(JSON.stringify(result)).not.toMatch(marker);
    const entry = result.entries.find(row => row.reversal === null)!;
    const correction = entry.correction;
    if (!correction?.ok) throw new Error(JSON.stringify({ text: entry.summary, correction }));
    expect(await send([{ type: "history", values: correction.preview }], correction.preview.version, gm)).toEqual({ success: true });
  };
  /** The GM ends the turn that is being played. */
  const advance = async () => {
    const state = await stored();
    const { runId } = (await asToken(app.http.get(`/api/dnd5e/encounters/${encounterId}/history`), app.gm.token)
      .query({ mine: 0 }).expect(200)).body as EncounterHistory;
    const templates = currentSlot(rosterState(state))!.memberIds.map(id => state.entityStates.find(row => row.instanceId === id)!.templateId);
    const profiles = await getCombatProfiles(templates);
    await board.send(turnRequest(state, runId, templates.map(id => {
      const { controllerUserIds, controllerRevision } = profiles.find(row => row.id === id)!;
      return { controllerUserIds, controllerRevision };
    })));
  };
  return { encounterId, connect: server.connect, owner, board, stored, apply, send, correct, advance };
}
