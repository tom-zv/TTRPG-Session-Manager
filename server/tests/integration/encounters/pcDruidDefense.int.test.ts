import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { DamagePreview } from 'shared/domain/encounters/dnd5e/combat/damagePreview.js';
import type { DamageRequest } from 'shared/domain/encounters/dnd5e/combat/damageRequest.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import encounterService from 'src/api/encounters/encounterService.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { asToken } from '../../support/http.js';
import { scriptedEncounterClient } from '../../support/scriptedEncounterClient.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
import { previewClassRules } from '../../support/pcAcquireSetup.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function fight() {
  const classFile = pinnedClasses(['druid', 'XPHB', 'Spores|TCE'], ['druid', 'PHB', 'Spores|TCE']);
  const app = await pinnedWorld({ classFile });
  const druid = await app.option('class', 'Druid');
  const circle = await app.option('subclass', 'Circle of Spores');
  const sheet = await app.read();
  const next = app.levelTo(sheet, druid, 14);
  next.build.classes[0].origin = pcBuildOrigin(druid);
  next.build.classes[0].subclass = pcBuildOrigin(circle);
  await app.saved([...next.acquire, app.asks({ ...sheet, build: previewClassRules(next.build, druid) }, circle)], { build: next.build });
  const server = await startSocketServer();
  const encounterId = await encounterService.insertEncounter('dnd5e', {
    system_id: await encounterService.getSystemId('dnd5e'), campaign_id: app.campaign.id, name: 'Spores', gm_notes: [],
  }, app.gm.user);
  const gm = await scriptedEncounterClient(await server.connect('/encounter', app.gm.token), encounterId, app.gm.user.username);
  await gm.send([addEntity(app.id), addEntity(app.id), { type: 'startCombat', values: {} }]);
  const player = await scriptedEncounterClient(await server.connect('/encounter', app.owner.token), encounterId, app.owner.user.username);
  const preview = async () => (await asToken(app.http.get(`/api/dnd5e/encounters/${encounterId}/damage-preview`), app.owner.token)
    .query({ campaignId: app.campaign.id, sourceId: 'none', targetIds: '0,1' }).expect(200)).body as DamagePreview;
  const strike = ({ recipients, runId }: DamagePreview) => {
    const { recipient, facts } = recipients[0];
    if (facts.status !== 'known') throw new Error('The authorized player needs a defense preview.');
    const values: DamageRequest = {
      encounterId, runId, source: null, actionSource: { kind: 'unknown' }, mode: 'rolled',
      portions: [{ damageType: 'lightning', amount: 9 }], expression: '9', recipients: [{ recipient, share: 'full', facts }],
    };
    return emitWithAck(player.socket, 'encounter:request', encounterRequest([{ type: 'reviewDamage', values }], { encounterId }));
  };
  const hp = async () => (await app.read()).vitals.currentHp;
  return { ...app, gmBoard: gm, preview, strike, hp };
}

describe.skipIf(!existsSync(pinnedData))('Druid defenses from a running encounter', () => {
  test('Fungal Body uses each copy’s active conditions and leaves a typed amount alone', async () => {
    const app = await fight();
    const hp = await app.hp();
    const active = await app.preview();
    const protectedTarget = { targetId: 0, status: 'known', defenses: [], criticalProtection: 'fungalBody' };
    expect(active.recipients[0].facts).toEqual(protectedTarget);
    await app.gmBoard.send({ type: 'setConditions', values: { targetId: 0, exhaustion: 0,
      conditions: [{ name: 'Stunned', duration: 1, startedOnRound: null }] } });
    const stunned = await app.preview();
    expect(stunned.recipients.map(row => row.facts)).toEqual([
      { targetId: 0, status: 'known', defenses: [] }, { ...protectedTarget, targetId: 1 },
    ]);
    expect(await app.strike(active)).toMatchObject({ success: false });
    await app.gmBoard.send({ type: 'setConditions', values: { targetId: 0, exhaustion: 0, conditions: [] } });
    const restored = await app.preview();
    expect(restored.recipients[0].facts).toEqual(protectedTarget);
    expect(await app.strike(restored)).toEqual({ success: true });
    expect(await app.hp()).toBe(hp - 9);
  });
});
