import { expect } from 'vitest';
import type { PcDruidAction } from 'shared/DTO/pcSheets/druid.js';
import type { pinnedWorld } from './pinnedPcCatalog.js';
import { asToken } from './http.js';
import type { EncounterHistory, RewindPreview } from 'shared/DTO/encounterHistory.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import encounterService from 'src/api/encounters/encounterService.js';
import snapshots from 'src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js';
import { addEntity, damage, encounterRequest } from '../fixtures/encounters.js';
import { scriptedEncounterClient } from './scriptedEncounterClient.js';
import { emitWithAck, startSocketServer } from './socket.js';

/** Keep the original ID across several corrections. Review again before every socket commit. */
export function formHistory(
  app: Awaited<ReturnType<typeof pinnedWorld>>, board: Awaited<ReturnType<typeof scriptedEncounterClient>>, encounterId: number,
) {
  const url = `/api/dnd5e/encounters/${encounterId}/history`;
  const originals = async () => {
    const result = await asToken(app.http.get(url), app.gm.token).query({ mine: 0, undone: 'show' }).expect(200);
    expect(result.text).not.toMatch(/keptFields|suspendedRepairs|boardLink|guardianAt|concentrationSaves|druidChanges/);
    return (result.body as EncounterHistory).entries.filter(row => !row.reversal);
  };
  const latest = async () => (await originals())[0].operationId;
  const review = async (id: string, kind: 'undo' | 'rewind' | 'redo') => {
    if (kind === 'undo') return (await originals()).find(row => row.operationId === id)!.correction;
    const result = await asToken(app.http.get(`${url}/${id}/rewind-preview`), app.gm.token).query({ kind }).expect(200);
    expect(result.text).not.toMatch(/keptFields|suspendedRepairs|boardLink|guardianAt|concentrationSaves|druidChanges/);
    return result.body as RewindPreview;
  };
  const reverse = async (id: string, kind: 'undo' | 'rewind' | 'redo') => {
    const proposal = await review(id, kind);
    if (!proposal?.ok) throw new Error(`${kind} failed: ${JSON.stringify(proposal)}`);
    expect(proposal.preview.kind).toBe(kind);
    await board.send({ type: 'history', values: proposal.preview }, proposal.preview.version);
    return proposal.preview;
  };
  const blockedBy = async (id: string, kind: 'undo' | 'redo', blockerId: string) => {
    expect(await review(id, kind)).toMatchObject({ ok: false, reason: 'dependency', blockerId });
  };
  const link = () => board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
    preset: { name: 'Concentration', concentration: true } } });
  const remove = () => {
    const [{ id, revision }] = board.state.effects!.applications;
    return board.send({ type: 'effect', values: { type: 'remove', applicationId: id, revision } });
  };
  return { latest, blockedBy, reverse, link, remove };
}

export async function startFormCombat(app: Awaited<ReturnType<typeof pinnedWorld>>) {
  const server = await startSocketServer();
  const encounterId = await encounterService.insertEncounter('dnd5e', {
    system_id: await encounterService.getSystemId('dnd5e'), campaign_id: app.campaign.id, name: 'Form', gm_notes: [],
  }, app.gm.user);
  const board = await scriptedEncounterClient(await server.connect('/encounter', app.gm.token), encounterId, app.gm.user.username);
  await board.send([addEntity(app.id)]);
  await board.send({ type: 'startCombat', values: {} });
  const owner = await scriptedEncounterClient(await server.connect('/encounter', app.owner.token), encounterId, app.owner.user.username);
  const version = async () => (await snapshots.getSnapshot(encounterId))!.version;
  const correct = async (gm = false) => {
    const result = (await asToken(app.http.get(`/api/dnd5e/encounters/${encounterId}/history`), gm ? app.gm.token : app.owner.token)
      .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
    expect(JSON.stringify(result)).not.toMatch(/Sphinx|Guardian Wolf|fluidAt|guardianAt|beastId|Pack Tactics|concentrationSaves|druidChanges/);
    const correction = result.entries.find(row => row.reversal === null)!.correction;
    if (!correction?.ok) throw new Error(JSON.stringify(correction));
    expect(await emitWithAck(gm ? board.socket : owner.socket, 'encounter:request',
      encounterRequest([{ type: 'history', values: correction.preview }], { encounterId, baseVersion: correction.preview.version }))).toEqual({ success: true });
  };
  return { board, encounterId, owner, version, correct };
}

/** From a player socket. A new form's price belongs to the same reversible event as its temporary HP. */
export async function checkLiveForm(
  app: Awaited<ReturnType<typeof pinnedWorld>>, action: PcDruidAction, name: string, hp: number, poolLabel: string,
) {
  const { board, encounterId, owner, version, correct } = await startFormCombat(app);
  const send = async (event: DnD5eEncounterEvent) => emitWithAck(owner.socket, 'encounter:request',
    encounterRequest([event], { encounterId, baseVersion: await version() }));
  const status = async () => {
    const { calculated, vitals } = await app.read();
    return [calculated.druidForm?.name, vitals.tempHp, calculated.pools.find(pool => pool.label === poolLabel)?.current];
  };
  const command = { kind: 'druid' as const, action, expected: (await app.read()).revisions };
  await app.command(command).expect(409);
  expect(await send({ type: 'useDruid', values: { targetId: 0, command } })).toEqual({ success: true });
  expect(await status()).toEqual([name, hp, 0]);
  await correct();
  expect(await status()).toEqual([undefined, 0, 1]);
  await correct();
  expect(await status()).toEqual([name, hp, 0]);
  await board.waitForVersion(await version());
  await board.send(damage(0, hp));
  expect(await status()).toEqual([undefined, 0, 0]);
  await correct(true);
  expect(await status()).toEqual([name, hp, 0]);
  return { board, status, correct, send, encounterId, version };
}
