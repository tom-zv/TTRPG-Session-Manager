import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { ExtraTurn, RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { currentSlot, turnOccurrence } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { createCampaign, createGm, createPlayer } from "../support/factories.js";
import { asToken, createHttpAgent } from "../support/http.js";
import { scriptedEncounterClient } from "../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../support/socket.js";
import { addEntity, encounterRequest, turnRequest } from "./encounters.js";

/** A running fight of one-member turns at these counts, where combatant 0 also acts at `extra`.
 * No command sets a second turn yet, so it is stored in the setup snapshot. Everything after that,
 * Start included, is an ordinary socket request. */
export async function twoTurnTable(counts: number[], extra: ExtraTurn["initiative"]) {
  const host = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [player.user] });
  const http = createHttpAgent();
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Lair", gm_notes: [],
  }, host.user);
  const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
    .send({ data: { name: "Naga", role: "creature", hp: 30 }, placement: { campaignIds: null, hidden: false } }).expect(201);
  const template = (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  await asToken(http.put(`/api/dnd5e/entities/${template}/controllers`), host.token)
    .send({ userIds: [player.user.id] }).expect(200);
  await (await loadEncounterEngine(id)).dispatch(encounterRequest([
    ...counts.map(() => addEntity(template)),
    ...counts.map((initiative, targetId): DnD5eEncounterEvent => ({ type: "setInitiative", values: { targetId, initiative } })),
  ], { encounterId: id }), host.user);
  const stored = async () => rosterState((await snapshots.getSnapshot(id))!);
  await snapshots.saveSnapshot(id, withExtraTurn(await stored(), 0, extra));

  async function connect() {
    const server = await startSocketServer();
    return async (account: typeof host) =>
      scriptedEncounterClient(await server.connect("/encounter", account.token), id, account.user.username);
  }
  const join = await connect();
  const gm = await join(host);
  await gm.send({ type: "startCombat", values: {} });
  const member = await join(player);
  const run = (await actionModel.currentRun(id, dnd5ePool))!;

  /** What a client sends for the turn it shows, with one answer for every save that turn ends with. */
  function advance(state = gm.state, outcome?: "success" | "failure") {
    const request = turnRequest(state, run.runId, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]);
    const due = pendingForTurn(rosterState(state));
    return { ...request, values: { ...request.values, pendingIds: due.map(prompt => String(prompt.id)),
      defer: due.length > 0 && !outcome,
      ...(outcome && due.length && { resolutions: due.map(prompt => ({ pendingId: prompt.id, revision: prompt.revision, outcome })) }) },
    } satisfies DnD5eEncounterEvent;
  }
  const request = (event: DnD5eEncounterEvent, baseVersion = gm.state.version) => encounterRequest([event], { encounterId: id, baseVersion });
  const submit = (client: typeof gm, payload: ReturnType<typeof request>) => emitWithAck(client.socket, "encounter:request", payload);
  async function correct(version: number) {
    const page = (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), host.token).expect(200)).body as EncounterHistory;
    const { correction } = page.entries.find(entry => entry.version === version)!;
    if (!correction?.ok) throw new Error(`No correction for version ${version}`);
    await gm.send({ type: "history", values: correction.preview });
    return correction.preview.kind;
  }
  const journal = () => actionModel.listAfter(run, 0, dnd5ePool);
  return { gm, member, host, player, connect, stored, advance, request, submit, correct, journal,
    acting: (state = gm.state) => [state.currentRound, currentSlot(rosterState(state))?.id],
    occurrence: (state = gm.state) => turnOccurrence(rosterState(state))!.id! };
}

/** What a correction must bring back. Versions, grants and allocation counters only move on. */
export function reversible(state: RosterState) {
  return { ...state, version: 0, turnGeneration: 0, effects: { ...state.effects!, nextId: 0 } };
}
