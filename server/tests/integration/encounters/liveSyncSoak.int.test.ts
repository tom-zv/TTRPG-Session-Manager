import { expect, test } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import encounterService from "src/api/encounters/encounterService.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { addEntity, damage } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { joinEncounter, scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { startSocketServer } from "../../support/socket.js";

type Client = Awaited<ReturnType<typeof scriptedEncounterClient>>;
const heal = (targetId: number, amount: number): DnD5eEncounterEvent => ({ type: "heal", values: { targetId, amount } });

async function runningTable() {
  const [host, ...accounts] = await Promise.all([createGm(), createPlayer(), createPlayer(), createPlayer()]);
  const campaign = await createCampaign(host.user, { members: accounts.map(account => account.user) });
  const encounterId = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"),
    campaign_id: campaign.id, name: "Siege", gm_notes: [],
  }, host.user);

  const http = createHttpAgent();
  async function combatant(name: string, controller?: number) {
    const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { name, role: controller ? "pc" : "creature", hp: 100 }, placement: { campaignIds: null, hidden: false } })
      .expect(201);
    const { entity } = response.body as { entity: DnD5eEntityDetails };
    if (controller) {
      await asToken(http.put(`/api/dnd5e/entities/${entity.templateId}/controllers`), host.token)
        .send({ userIds: [controller] }).expect(200);
    }
    return addEntity(entity.templateId);
  }

  const pcs = [];
  for (const [i, { user }] of accounts.entries()) pcs.push(await combatant(`Hero ${i}`, user.id));
  const guard = await combatant("Guard");
  const server = await startSocketServer();
  const connect = (token: string) => server.connect("/encounter", token);
  const gm = await scriptedEncounterClient(await connect(host.token), encounterId, "GM");
  // One setup operation. Each player's index is also their PC's instance ID.
  await gm.send([...pcs, guard, { type: "startCombat", values: {} }]);
  const players = await Promise.all(accounts.map(async ({ token }, i) =>
    scriptedEncounterClient(await connect(token), encounterId, `Player ${i}`)));

  async function converged(version: number, recovery?: { client: Client; through: number }) {
    const engine = encounterEngineManager.getEngine(encounterId)?.snapshot();
    expect(engine?.version, "committed version").toBe(version);
    const clients = [gm, ...players];
    await Promise.all(clients.map(client => client.waitForVersion(version)));
    for (const client of clients) {
      const initial = client === gm ? 0 : 1;
      const through = recovery?.client === client ? recovery.through : initial;
      expect(client.joins, client.name).toEqual(through === initial ? [initial] : [initial, through]);
      expect(client.applied, `${client.name} applied versions`).toEqual(
        Array.from({ length: version - through }, (_, i) => through + i + 1),
      );
      expect(client.state, client.name).toEqual(engine);
    }
    expect(await joinEncounter(await connect(host.token), encounterId), "fresh join").toEqual(engine);
    expect(await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId), "stored snapshot").toEqual(engine);
  }

  return { gm, players, guard, encounterId, converged };
}

test("GM and player hits, then two players' stale damage and healing, all count on the same target", async () => {
  const { gm, players: [first, second], converged } = await runningTable();
  const baseVersion = first.state.version;
  await Promise.all([gm.send(damage(0, 16)), first.send(damage(0, 9))]);
  await converged(3);
  expect(gm.state.entityStates[0].currentHp).toBe(75);

  await Promise.all([first.send(heal(0, 7), { baseVersion }), second.send(damage(0, 11), { baseVersion })]);
  await converged(5);
  expect(gm.state.entityStates[0].currentHp).toBe(71);
});
