import { expect, test } from 'vitest';
import type { PcCatalogOptionDetail, PcCatalogPage, PcCatalogWriteResult } from 'shared/DTO/pcCatalog/types.js';
import type { PcClassId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { OptionResolveResult, RecordUsage } from 'shared/domain/dnd5e/references.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
import { createCampaign } from '../../support/factories.js';
import { createCompendium } from '../../support/compendium.js';
import { pcCatalogFixtureInputs } from '../../fixtures/5eToolsPcCatalog.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';

const runeguard = { kind: 'class', source: 'HB', description: 'A class.' } as const;

test('renaming a class repairs the {@option} tag in a feat and reports it', async () => {
  const { send, createOption } = await createCompendium();
  const guard = await createOption('Runeguard', runeguard);
  await createOption('Runeguard', { source: 'HB', kind: 'background' });
  const feat = await createOption('Rune Adept', {
    description: 'For a {@option Runeguard|HB|class|guard}, {@option runeguard||class}, {@option Runeguard|HB|background} or {@option Runeguard|HB}.',
  });

  const saved = (await send('put', `/pc-options/${guard.id}`, { ...guard.authoring, expectedRevision: guard.revision, name: 'Glyphguard' }).expect(200)).body as PcCatalogWriteResult;
  expect(saved).toMatchObject({ name: 'Glyphguard', renamed: { options: 1, total: 1 } });
  const after = (await send('get', `/pc-options/${feat.id}`).expect(200)).body as PcCatalogOptionDetail;
  // The last tag also fits the background, so it named neither.
  expect(after.sections[0].text)
    .toBe('For a {@option Glyphguard|HB|class|guard}, {@option Glyphguard||class}, {@option Runeguard|HB|background} or {@option Runeguard|HB}.');
  expect(after.revision).toBe(feat.revision! + 1);
  expect((await send('put', `/pc-options/${guard.id}`, { ...saved.authoring, expectedRevision: saved.revision }).expect(200)).body).not.toHaveProperty('renamed');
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

test('a player is not led to the namesake of an option hidden from them, and deleted or foreign ones do not count', async () => {
  const { send, gm, player, campaign, createOption } = await createCompendium();
  const elsewhere = await createCampaign(gm.user, {});
  const hide = (id: number) => send('put', `/pc-options/${id}/visibility`, { hidden: true }).expect(200);
  const resolve = async (token: string, ...refs: object[]) => ((await send('post', `/pc-options/resolve?campaignId=${campaign.id}`, { refs }, token).expect(200))
    .body as OptionResolveResult).results.map(result => result.option?.id ?? null);

  // Named without a book: one hidden, one visible.
  const hidden = await createOption('Rune Oath', { source: 'HB' });
  const shown = await createOption('Rune Oath', { source: 'HB2' });
  await hide(hidden.id);
  const oath = [{ name: 'Rune Oath' }, { name: 'Rune Oath', source: 'HB' }, { name: 'Rune Oath', source: 'HB2' }, { name: 'No Such Oath' }];
  expect(await resolve(player.token, ...oath)).toEqual([null, null, shown.id, null]);
  expect(await resolve(gm.token, ...oath)).toEqual([null, hidden.id, shown.id, null]);

  // A subclass is hidden with its class.
  const guard = await createOption('Runeguard', runeguard);
  const wall = await createOption('Rune Wall', { kind: 'subclass', parentId: guard.id });
  await hide(guard.id);
  expect(await resolve(player.token, { name: 'Rune Wall' })).toEqual([null]);
  expect(await resolve(gm.token, { name: 'Rune Wall' })).toEqual([wall.id]);

  // What another campaign lists, or the GM deleted, is no namesake here.
  const here = await createOption('Rune Song');
  const far = await createOption('Rune Song');
  await send('put', `/pc-options/${far.id}/campaigns`, { campaignIds: [elsewhere.id] }).expect(200);
  const gone = await createOption('Rune Song');
  await send('delete', `/pc-options/${gone.id}?cascade=1`).expect(204);
  expect(await resolve(player.token, { name: 'Rune Song' })).toEqual([here.id]);
  expect(await resolve(gm.token, { name: 'Rune Song' })).toEqual([here.id]);
});

test('renaming an option repairs its imported mentions in all four families, and they still open', async () => {
  const { send, player, campaign, createOption, createItem, createEntity } = await createCompendium();
  const guard = await createOption('Runeguard', runeguard);
  const text = 'Ask {@option Runeguard|HB|class|the guards} here.';
  const feat = await createOption('Rune Adept', { description: text });
  const item = await createItem('Rune Shield', { details: { description: text } });
  const entity = await createEntity('Keeper', { traits: [{ name: 'Training', description: text }] });
  const { spell } = (await send('post', '/spells', {
    name: 'Rune Call', source: 'HB', level: 1, school: 'evocation', ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
    range: 'Self', components: { v: true, s: false, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous', description: text,
    classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { spell: { id: number } };

  expect((await send('put', `/pc-options/${guard.id}`, { ...guard.authoring, expectedRevision: guard.revision, name: 'Glyphguard' }).expect(200)).body)
    .toMatchObject({ renamed: { options: 1, items: 1, entities: 1, spells: 1, total: 4 } });
  const paths = [`/pc-options/${feat.id}`, `/items/${item.id}`, `/entities/${entity.templateId}`, `/spells/${spell.id}`];
  for (const path of paths) {
    expect(JSON.stringify((await send('get', path).expect(200)).body)).toContain('Ask {@option Glyphguard|HB|class|the guards} here.');
  }
  const { body } = await send('post', `/pc-options/resolve?campaignId=${campaign.id}`, { refs: [{ name: 'Glyphguard', source: 'HB', kind: 'class' }] }, player.token).expect(200);
  expect((body as OptionResolveResult).results[0]!.option).toMatchObject({ id: guard.id });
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

  const option = await send('put', `/pc-options/${guard.id}`, { ...guard.authoring, expectedRevision: guard.revision, name: 'Glyphguard' }).expect(200);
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

test('an unchanged GM edit keeps pending prose searchable and hidden mentions private', async () => {
  const { send, gm, player, campaign } = await createCompendium();
  const plan = buildPcCatalogImportPlan({
    ...pcCatalogFixtureInputs(),
    feats: { feat: [
      { name: 'Beacon', source: 'XPHB', entries: ['A signal.'] },
      { name: 'Watch', source: 'XPHB', page: 17, entries: [
        'Use {@feat Beacon|XPHB} near {@hazard Extreme Cold|DMG|frostbound shores}.',
        'Await {@feat Envoy|XPHB} at the {@object Gate||moonlit arch}.',
      ] },
    ] },
  }, createSourceFilter({ only: ['XPHB'] }));
  const result = await import5eToolsPcCatalog(plan, { revision: 'watch', mode: 'upsert', continueOnError: false });
  expect(result.failed).toEqual([]);
  const search = async (q: string, token = player.token) =>
    ((await send('get', `/pc-options?campaignId=${campaign.id}&q=${q}`, undefined, token).expect(200)).body as PcCatalogPage).rows;
  const [watch] = await search('frostbound');
  expect(watch.name).toBe('Watch');
  const path = `/pc-options/${watch.id}`;
  const detail = async (token: string) =>
    (await send('get', `${path}?campaignId=${campaign.id}`, undefined, token).expect(200)).body as PcCatalogOptionDetail;
  const visible = await detail(player.token);
  expect(visible.references).toMatchObject([{ relation: 'mention', option: { name: 'Beacon' } }]);
  const beacon = visible.references[0].option.id;
  await send('put', `/pc-options/${beacon}/visibility`, { hidden: true }).expect(200);
  const before = await detail(gm.token);
  expect(before.authoring?.sections).toMatchObject([
    { requiresOptionIds: [beacon] }, { requiresPendingKeys: ['feat:envoy|xphb'] },
  ]);
  await send('put', path, { ...before.authoring, expectedRevision: before.revision }).expect(200);
  const saved = await detail(gm.token);
  expect(saved.authoring).toEqual(before.authoring);
  expect(saved.page).toBe(17);
  expect(saved.references).toMatchObject([{ relation: 'mention', option: { id: beacon, hidden: true } }]);
  expect(await search('frostbound', gm.token)).toMatchObject([{ id: watch.id }]);
  expect(await search('frostbound')).toEqual([]);
  expect(await search('Beacon')).toEqual([]);
  expect(await search('moonlit')).toMatchObject([{ id: watch.id }]);
  const scoped = await detail(player.token);
  expect(scoped.sections).toEqual([{ text: 'Await Envoy at the moonlit arch.' }]);
  expect(scoped.references).toEqual([]);
  expect(JSON.stringify(scoped)).not.toMatch(/Beacon|frostbound|authoring|requires|pendingKey/i);
});

test('search reads the words of linked text, not its tags, also after a rename', async () => {
  const { send, player, campaign, createOption } = await createCompendium();
  const guard = await createOption('Runeguard', runeguard);
  const shown = await createOption('Rune Adept', {
    description: 'Cast {@spell Mage Hand|XPHB} freely beside a {@option Runeguard|HB|class}, then rest.',
  });
  const guarded = await createOption('Rune Warden', { sections: [
    { text: 'Read {@item Spell Scroll|XDMG| an old scroll } aloud near the {@option Runeguard|HB|class|stone guard} or {@option Runeguard |HB|class} now.', requiresOptionIds: [guard.id] },
  ] });
  const search = async (q: string) =>
    ((await send('get', `/pc-options?campaignId=${campaign.id}&q=${encodeURIComponent(q)}`, undefined, player.token).expect(200)).body as PcCatalogPage)
      .rows.map(row => row.id);

  expect(await search('cast mage hand freely beside a runeguard, then')).toEqual([shown.id]);
  expect(await search('read an old scroll aloud near the stone guard or runeguard now')).toEqual([guarded.id]);
  for (const syntax of ['XPHB', 'XDMG', '@spell', '|HB']) expect(await search(syntax)).toEqual([]);

  await send('put', `/pc-options/${guard.id}`, { ...guard.authoring, expectedRevision: guard.revision, name: 'Glyphguard' }).expect(200);
  expect(await search('beside a glyphguard, then')).toEqual([shown.id]);
  expect(await search('stone guard or glyphguard now')).toEqual([guarded.id]);
  expect(await search('|HB')).toEqual([]);
});
