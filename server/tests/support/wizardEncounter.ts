import { expect } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import encounterService from "src/api/encounters/encounterService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { addEntity, encounterRequest } from "../fixtures/encounters.js";
import { scriptedEncounterClient } from "./scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "./socket.js";
import { asToken } from "./http.js";
import type { pinnedWorld } from "./pinnedPcCatalog.js";

type WizardTable = Awaited<ReturnType<typeof pinnedWorld>>;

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
  const marker = /beastId|Pack Tactics|wizardChanges|wizardBoard|wizardLive|previousForm|spellId|poolId|useWizard|offeredHp|[Vv]erses|keptFields/;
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
  return { encounterId, connect: server.connect, owner, board, stored, apply, send, correct };
}
