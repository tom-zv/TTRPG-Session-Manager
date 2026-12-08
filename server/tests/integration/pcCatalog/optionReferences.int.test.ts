import { expect, test } from 'vitest';
import type { PcCatalogOptionDetail, PcCatalogWriteResult } from 'shared/DTO/pcCatalog/types.js';
import type { PcClassId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { OptionResolveResult, RecordUsage } from 'shared/domain/dnd5e/references.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
import { createCampaign } from '../../support/factories.js';
import { createCompendium } from '../../support/compendium.js';

const runeguard = { kind: 'class', source: 'HB', description: 'A class.' } as const;

test('renaming a class repairs the {@option} tag in a feat and reports it', async () => {
  const { send, createOption } = await createCompendium();
  const guard = await createOption('Runeguard', runeguard);
  await createOption('Runeguard', { source: 'HB', kind: 'background' });
  const feat = await createOption('Rune Adept', {
    description: 'For a {@option Runeguard|HB|class|guard}, {@option runeguard||class}, {@option Runeguard|HB|background} or {@option Runeguard|HB}.',
  });

  const saved = (await send('put', `/pc-options/${guard.id}`, { ...guard.authoring, name: 'Glyphguard' }).expect(200)).body as PcCatalogWriteResult;
  expect(saved).toMatchObject({ name: 'Glyphguard', renamed: { options: 1, total: 1 } });
  const after = (await send('get', `/pc-options/${feat.id}`).expect(200)).body as PcCatalogOptionDetail;
  // The last tag also fits the background, so it named neither.
  expect(after.sections[0].text)
    .toBe('For a {@option Glyphguard|HB|class|guard}, {@option Glyphguard||class}, {@option Runeguard|HB|background} or {@option Runeguard|HB}.');
  expect(after.revision).toBe(feat.revision! + 1);
  expect((await send('put', `/pc-options/${guard.id}`, saved.authoring).expect(200)).body).not.toHaveProperty('renamed');
});

test('usage lists the characters, linking options and texts, but not the features of the option', async () => {
  const { send, player, campaign, joinParty, createOption, createEntity, createItem } = await createCompendium();
  const guard = await createOption('Runeguard', runeguard);
  await createOption('Rune Strike', { kind: 'classFeature', parentId: guard.id });
  const feat = await createOption('Rune Adept', { references: [{ relation: 'mention', optionId: guard.id }] });
  const shield = await createItem('Rune Shield', { details: { description: 'Made for a {@option Runeguard|HB|class}.' } });
  const lin = await createEntity('Lin', { role: 'pc' });
  await joinParty(lin.templateId);
  const sheetPath = `/entities/${lin.templateId}/pc-sheet`;
  const sheet = (await send('get', `${sheetPath}?campaignId=${campaign.id}`).expect(200)).body as PcSheet;
  const id = 'guard' as PcClassId;
  await send('put', `${sheetPath}/build?campaignId=${campaign.id}`, {
    expectedRevision: sheet.revisions.build,
    build: { ...sheet.build, startingClassId: id, levels: [{ level: 1, classId: id, spells: [] }], classes: [{ id, origin: { name: 'Runeguard', catalogId: guard.id, choices: [] }, level: 1, hitDie: 10 }] },
  }).expect(200);

  expect((await send('get', `/pc-options/${guard.id}/usage?campaignId=${campaign.id}`).expect(200)).body as RecordUsage).toEqual({
    characters: [{ id: lin.templateId, name: 'Lin' }], entities: [], spells: [],
    items: [{ id: shield.id, name: 'Rune Shield', source: 'homebrew' }],
    options: [{ id: feat.id, kind: 'feat', name: 'Rune Adept', source: 'homebrew' }],
  });
  await send('get', `/pc-options/${guard.id}/usage?campaignId=${campaign.id}`, undefined, player.token).expect(403);
});

test('a batch resolves each reference to the one option the viewer may see', async () => {
  const { send, gm, player, campaign, createOption } = await createCompendium();
  const elsewhere = await createCampaign(gm.user, {});
  const guard = await createOption('Runeguard', runeguard);
  await createOption('Runeguard', { source: 'HB', kind: 'background' });
  const hidden = await createOption('Secret Oath');
  await send('put', `/pc-options/${hidden.id}/visibility`, { hidden: true }).expect(200);
  const far = await createOption('Far Oath');
  await send('put', `/pc-options/${far.id}/campaigns`, { campaignIds: [elsewhere.id] }).expect(200);

  const refs = [
    { name: 'runeguard', source: 'hb', kind: 'class' }, { name: 'Runeguard', source: 'HB' }, { name: 'Secret Oath' }, { name: 'Far Oath' },
  ];
  const resolve = async (token: string) => ((await send('post', `/pc-options/resolve?campaignId=${campaign.id}`, { refs }, token).expect(200))
    .body as OptionResolveResult).results.map(result => result.option?.id ?? null);
  expect(await resolve(player.token)).toEqual([guard.id, null, null, null]);
  expect(await resolve(gm.token)).toEqual([guard.id, null, hidden.id, null]);
  await send('post', `/pc-options/resolve?campaignId=${campaign.id}`, { refs: [{ name: 'A', kind: 'deity' }] }).expect(400);
  await send('post', `/pc-options/resolve?campaignId=${campaign.id}`, { refs: Array(101).fill({ name: 'A' }) }).expect(400);
});

test('renaming a creature repairs the {@creature} tags that mean it', async () => {
  const { send, createOption, createEntity } = await createCompendium();
  const wolf = await createEntity('Ash Wolf', { source: 'HB' });
  const feat = await createOption('Packmate', { description: 'Befriend an {@creature ash wolf|HB} or {@creature Ash Wolf|MM}.' });
  const saved = (await send('put', `/entities/${wolf.templateId}`, { data: { name: 'Cinder Wolf' } }).expect(200)).body as { entity: DnD5eEntityDetails; renamed?: object };
  expect(saved).toMatchObject({ entity: { name: 'Cinder Wolf' }, renamed: { options: 1, total: 1 } });
  const after = (await send('get', `/pc-options/${feat.id}`).expect(200)).body as PcCatalogOptionDetail;
  expect(after.sections[0].text).toBe('Befriend an {@creature Cinder Wolf|HB} or {@creature Ash Wolf|MM}.');
});

test('a board sees each repaired creature once alongside a directly renamed creature', async () => {
  const { send, gm, campaign, createOption, createEntity } = await createCompendium();
  const guard = await createOption('Runeguard', runeguard);
  const wolf = await createEntity('Ash Wolf', {
    source: 'HB', traits: [{ name: 'Pack', description: 'A fellow {@creature Ash Wolf|HB}.' }],
  });
  const keeper = await createEntity('Keeper', {
    traits: [{ name: 'Training', description: 'A {@option Runeguard|HB|class} with an {@creature Ash Wolf|HB}.' }],
  });
  const { insertId: encounterId } = (await send('post', '/encounters', {
    campaignId: campaign.id, data: { name: 'Pack' },
  }).expect(201)).body as { insertId: number };
  const socket = await (await startSocketServer()).connect('/encounter', gm.token);
  const sync = async () => expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
  await sync();
  const request = encounterRequest([addEntity(wolf.templateId), addEntity(keeper.templateId)], { encounterId });
  expect(await emitWithAck(socket, 'encounter:request', request)).toEqual({ success: true });
  const notices: unknown[] = [];
  socket.on('encounter:templateUpdated', payload => notices.push(payload));

  const option = await send('put', `/pc-options/${guard.id}`, { ...guard.authoring, name: 'Glyphguard' }).expect(200);
  expect(option.body).toMatchObject({ renamed: { entities: 1, total: 1 } });
  expect(option.body).not.toHaveProperty('entityIds');
  await sync();
  expect(notices.splice(0)).toEqual([{ templateId: keeper.templateId }]);

  const creature = await send('put', `/entities/${wolf.templateId}`, { data: { name: 'Cinder Wolf' } }).expect(200);
  expect(creature.body).toMatchObject({ renamed: { entities: 1, total: 1 } });
  expect(Object.keys(creature.body).sort()).toEqual(['entity', 'renamed']);
  await sync();
  expect(notices).toHaveLength(2);
  expect(notices).toEqual(expect.arrayContaining([{ templateId: keeper.templateId }, { templateId: wolf.templateId }]));
  const after = (await send('get', `/entities/${keeper.templateId}`).expect(200)).body as { entity: DnD5eEntityDetails };
  expect(after.entity.traits?.[0].description).toBe('A {@option Glyphguard|HB|class} with an {@creature Cinder Wolf|HB}.');
});
