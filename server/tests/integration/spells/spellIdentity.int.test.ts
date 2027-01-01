import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail, PcCatalogPage, PcCatalogRevisionConflict } from 'shared/DTO/pcCatalog/types.js';
import type { PcSheet, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { Item } from 'shared/domain/dnd5e/item.js';
import type { Spell, SpellInput, SpellLists, SpellListsChange, SpellSummary, SpellUsage, SpellWriteResult } from 'shared/domain/dnd5e/spell.js';
import type { SpellCast } from 'shared/domain/dnd5e/spellCast.js';
import { addedSpellTags } from 'shared/domain/dnd5e/spellTags.js';
import { dnd5ePool, withTransaction } from '../../../src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { import5eToolsSpells, type FiveEToolsSpellImportOptions } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { buildSpellListLookup, type FiveEToolsSpell } from 'src/imports/5etools/convert/spell-converter.js';
import { pcCatalogFixtures } from '../../fixtures/5eToolsPcCatalog.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { emitWithAck, startSocketServer, waitForEvent } from '../../support/socket.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const path = '/api/dnd5e/spells';
const SHARED = { campaignIds: null, hidden: false };
const input = (patch: Partial<SpellInput> = {}): SpellInput => ({
  name: 'Ember Lance', source: 'homebrew', level: 2, school: 'evocation', ritual: false, concentration: false,
  castingTime: '1 action', castingUnit: 'action', range: '60 feet', rangeFeet: 60,
  components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous',
  description: 'A lance of fire.', classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], ...patch,
});
// The GM form's snapshot of a spell.
const asInput = ({ id: _id, gm: _gm, origin: _origin, formerly: _formerly, derivedFromId: _derived, locallyEdited: _edited, revision: _revision, ...spell }: Spell): SpellInput => spell;

const upstream = (name = 'Fireball', text = 'A bright streak.', patch: FiveEToolsSpell = {}): FiveEToolsSpell => ({
  name, source: 'XPHB', page: 274, level: 3, school: 'V',
  time: [{ number: 1, unit: 'action' }],
  range: { type: 'point', distance: { type: 'feet', amount: 150 } },
  components: { v: true, s: true },
  duration: [{ type: 'instant' }],
  entries: [text], ...patch,
});
const importSpells = (spells = [upstream()], options: FiveEToolsSpellImportOptions = {}) => import5eToolsSpells(spells, options);

async function importFighter() {
  const { fighter, races, backgrounds, feats, optionalFeatures } = pcCatalogFixtures();
  const plan = buildPcCatalogImportPlan({ races, backgrounds, feats, optionalFeatures, classFiles: [{ file: 'class/fighter.json', data: fighter }] }, createSourceFilter({ only: ['XPHB'] }));
  await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false });
  const [[row]] = await dnd5ePool.query<RowDataPacket[]>("SELECT id FROM pc_catalog_options WHERE import_key = 'class:fighter|xphb'");
  return row.id as number;
}

async function setup() {
  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  async function board(...ids: number[]) {
    const { insertId: encounterId } = (await asToken(http.post('/api/dnd5e/encounters'), gm.token)
      .send({ campaignId: campaign.id, data: { name: 'Academy' } }).expect(201)).body as { insertId: number };
    const socket = await (await startSocketServer()).connect('/encounter', gm.token);
    const sync = async () => expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
    await sync();
    const request = encounterRequest(ids.map(addEntity), { encounterId });
    expect(await emitWithAck(socket, 'encounter:request', request)).toEqual({ success: true });
    return { socket, sync };
  }
  const get = async <T>(route: string, token = gm.token, query: object = {}) => (await asToken(http.get(`${path}${route}`).query(query), token).expect(200)).body as T;
  const post = (route: string, body?: object) => asToken(http.post(`${path}${route}`), gm.token).send(body);
  const put = (id: number, body: object) => asToken(http.put(`${path}/${id}`), gm.token).send(body);
  const remove = (id: number) => asToken(http.delete(`${path}/${id}`), gm.token).expect(204);
  const create = async (patch: Partial<SpellInput> = {}) =>
    ((await post('', { ...input(patch), placement: SHARED }).expect(201)).body as { spell: Spell }).spell;
  const read = async (id: number) => (await get<{ spell: Spell }>(`/${id}`)).spell;
  const list = async (query: object = {}, token = gm.token) => (await get<{ spells: SpellSummary[] }>('', token, query)).spells;
  const rename = async (spell: Spell, patch: Partial<SpellInput>) =>
    (await put(spell.id, { ...asInput(spell), ...patch }).expect(200)).body as SpellWriteResult;

  const createEntity = async (name: string, spells: Array<{ name: string; source?: string }>, traits: DnD5eEntityDetails['traits'] = []) =>
    ((await asToken(http.post('/api/dnd5e/entities'), gm.token).send({
      data: {
        name, role: 'creature', ac: 12, hp: 20, speeds: { walk: 30 }, size: 'medium', alignment: 'neutral',
        abilityScores: { str: 10, dex: 12, con: 12, int: 10, wis: 10, cha: 10 }, traits,
        spellcasting: [{ name: 'Spellcasting', descriptions: [], frequencyGroups: [{ frequency: 'will', spells }] }],
      },
      placement: SHARED,
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const readEntity = async (id: number) =>
    ((await asToken(http.get(`/api/dnd5e/entities/${id}`), gm.token).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  const monsterSpells = async (id: number) => (await readEntity(id)).spellcasting?.[0].frequencyGroups?.[0].spells;
  const createItem = async (details: Item['details']) => ((await asToken(http.post('/api/dnd5e/items'), gm.token).send({
    name: 'Ember Wand', source: 'homebrew', category: 'wondrous item', rarity: 'rare', requiresAttunement: false, aliases: [], details, placement: SHARED,
  }).expect(201)).body as { item: Item }).item;
  const createOption = async (name: string, campaignId?: number, patch: object = {}) =>
    (await asToken(http.post('/api/dnd5e/pc-options').query(campaignId === undefined ? {} : { campaignId }), gm.token)
      .send({ kind: 'class', name, description: 'A class.', ...patch }).expect(201)).body as PcCatalogOptionDetail;
  const setLists = (id: number, optionIds: number[], token = gm.token) => asToken(http.put(`${path}/${id}/lists`), token).send({ optionIds });
  const changeLists = (id: number, change: SpellListsChange, token = gm.token) => asToken(http.patch(`${path}/${id}/lists`), token).send(change);
  const lists = async (id: number) => (await get<SpellLists>(`/${id}/lists`)).optionIds;
  return {
    http, gm, player, campaign, board, get, post, put, remove, create, read, list, rename,
    createEntity, readEntity, monsterSpells, createItem, createOption, setLists, changeLists, lists,
  };
}

describe('renaming a spell', () => {
  test('a monster, an item and another spell’s tag follow, and a same-name spell from another source is untouched', async () => {
    const { http, gm, create, read, rename, createEntity, monsterSpells, createItem } = await setup();
    const lance = await create();
    const other = await create({ source: 'ASHES', description: 'See {@spell Ember Lance|ASHES}.' });
    const storm = await create({ name: 'Ember Storm', description: 'Many an {@spell Ember Lance|homebrew} falls.' });
    const mage = await createEntity('Mage', [{ name: 'Ember Lance', source: 'homebrew' }]);
    const rival = await createEntity('Rival', [{ name: 'Ember Lance', source: 'ASHES' }]);
    const wand = await createItem({ description: 'It hums.', spells: [{ name: 'Ember Lance', source: 'homebrew' }] });

    const { spell, renamed } = await rename(lance, { name: 'Cinder Spear' });
    expect(spell.name).toBe('Cinder Spear');
    expect(renamed).toEqual({ entities: 1, items: 1, spells: 1, options: 0, characters: 0, total: 3 });
    expect(await monsterSpells(mage.templateId)).toEqual([{ spellId: lance.id, name: 'Cinder Spear', source: 'homebrew' }]);
    expect(await read(storm.id)).toMatchObject({ description: 'Many an {@spell Cinder Spear|homebrew} falls.', revision: 2 });
    const item = (await asToken(http.get(`/api/dnd5e/items/${wand.id}`), gm.token).expect(200)).body as { item: Item };
    expect(item.item.details.spells).toEqual([{ name: 'Cinder Spear', source: 'homebrew' }]);

    expect(await read(other.id)).toEqual(other);
    expect(await monsterSpells(rival.templateId)).toEqual([{ spellId: other.id, name: 'Ember Lance', source: 'ASHES' }]);
  });

  test('the spell an item casts links on save and follows, also where only the effect names it', async () => {
    const { http, gm, create, rename, createItem } = await setup();
    const lance = await create();
    const cost = { kind: 'charges', amount: 1 } as const;
    const wand = await createItem({ effects: [{ kind: 'spell', name: 'Ember Lance', cost }] });
    expect(wand.details.effects).toEqual([{ kind: 'spell', name: 'Ember Lance', spellId: lance.id, cost }]);

    expect((await rename(lance, { name: 'Cinder Spear' })).renamed).toMatchObject({ items: 1, total: 1 });
    const { item } = (await asToken(http.get(`/api/dnd5e/items/${wand.id}`), gm.token).expect(200)).body as { item: Item };
    expect(item.details.effects).toMatchObject([{ name: 'Cinder Spear', spellId: lance.id }]);
  });

  test('monster text and PC options follow too, and a tag without a source follows only a name nobody else has', async () => {
    const { http, gm, create, rename, createEntity, readEntity, createOption } = await setup();
    const lance = await create();
    const shield = await create({ name: 'Shield' });
    await importSpells([upstream('Shield')]);
    const text = 'Casts {@spell Ember Lance} and {@spell Shield}.';
    const mage = await createEntity('Mage', [], [{ name: 'Ward', description: text }]);
    const option = await createOption('Emberblade', undefined, { description: text });
    expect((await rename(lance, { name: 'Cinder Spear' })).renamed).toMatchObject({ entities: 1, options: 1, total: 2 });
    expect((await rename(shield, { name: 'Ward' })).renamed).toMatchObject({ total: 0 });

    const followed = 'Casts {@spell Cinder Spear} and {@spell Shield}.';
    expect((await readEntity(mage.templateId)).traits?.[0].description).toBe(followed);
    const detail = (await asToken(http.get(`/api/dnd5e/pc-options/${option.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
    expect(JSON.stringify(detail.sections)).toContain(followed);
  });

  test('X9: a deleted monster is neither rewritten nor counted', async () => {
    const { http, gm, create, rename, createEntity } = await setup();
    const lance = await create();
    const mage = await createEntity('Mage', [{ name: 'Ember Lance' }], [{ name: 'Ward', description: 'Casts {@spell Ember Lance}.' }]);
    await asToken(http.delete(`/api/dnd5e/entities/${mage.templateId}`), gm.token);
    expect((await rename(lance, { name: 'Cinder Spear' })).renamed).toMatchObject({ entities: 0, total: 0 });
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT description FROM entity_traits WHERE entity_id = ?', [mage.templateId]);
    expect(rows).toEqual([{ description: 'Casts {@spell Ember Lance}.' }]);
  });

  test('a spell rename notifies the character’s sheet and the board using the repaired monster separately', async () => {
    const { http, gm, campaign, board, create, rename, get, createEntity } = await setup();
    const lance = await create();
    const lin = ((await asToken(http.post('/api/dnd5e/entities'), gm.token).send({
      data: { name: 'Lin', role: 'pc', ac: 12, hp: 20, speeds: { walk: 30 }, size: 'medium', alignment: 'N', abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 } },
      placement: SHARED,
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    await asToken(http.put(`/api/campaigns/${campaign.id}/party/${lin.templateId}`), gm.token).expect(200);
    const sheetPath = `/api/dnd5e/entities/${lin.templateId}/pc-sheet`;
    const sheet = async () => (await asToken(http.get(sheetPath).query({ campaignId: campaign.id }), gm.token).expect(200)).body as PcSheet;
    const before = await sheet();
    const spell = { level: 2, availability: 'learned' as const };
    await asToken(http.put(`${sheetPath}/build`).query({ campaignId: campaign.id }), gm.token).send({
      expectedRevision: before.revisions.build,
      build: { ...before.build, spellSources: [{
        id: 'source' as PcSpellSourceId, origin: { name: 'Wizard' },
        spells: [
          { ...spell, id: 'linked' as PcSpellId, spellId: lance.id, name: 'Ember Lance', source: 'homebrew' },
          { ...spell, id: 'written' as PcSpellId, name: 'Other Lance' },
        ],
      }] },
    }).expect(200);
    const saved = await sheet();

    expect((await get<SpellUsage>(`/${lance.id}/usage`)).characters).toEqual([{ id: lin.templateId, name: 'Lin' }]);
    const mage = await createEntity('Mage', [{ name: lance.name }], [{ name: 'Magic', description: '{@spell Ember Lance}' }]);
    const { socket, sync } = await board(lin.templateId, mage.templateId);
    expect(await emitWithAck(socket, 'pc-sheet:watch', { watchId: 'lin', campaignId: campaign.id, entityId: lin.templateId }))
      .toEqual({ success: true });
    const notices: unknown[] = [];
    socket.on('encounter:templateUpdated', payload => notices.push(payload));
    const changed = waitForEvent(socket, 'pc-sheet:changed');
    const result = await rename(lance, { name: 'Cinder Spear' });
    expect(Object.keys(result).sort()).toEqual(['renamed', 'spell']);
    expect(result.renamed).toEqual({ entities: 1, items: 0, options: 0, spells: 0, characters: 1, total: 2 });
    expect(await changed).toEqual([{ reason: 'sheet' }]);
    await sync();
    // Two repaired references on the mage, only a sheet spell on Lin.
    expect(notices).toEqual([{ templateId: mage.templateId }]);
    const after = await sheet();
    expect(after.build.spellSources[0].spells.map(entry => entry.name)).toEqual(['Cinder Spear', 'Other Lance']);
    expect(after.revisions.build).toBe(saved.revisions.build + 1);
  });

  test('a taken name is refused and nothing follows', async () => {
    const { put, create, createEntity, monsterSpells } = await setup();
    const lance = await create();
    await create({ name: 'Cinder Spear' });
    const mage = await createEntity('Mage', [{ name: 'Ember Lance' }]);
    await put(lance.id, input({ name: 'cinder spear' })).expect(409);
    expect(await monsterSpells(mage.templateId)).toEqual([{ spellId: lance.id, name: 'Ember Lance' }]);
  });

  test('renaming a spell repairs option startsAs, filter.names and text in one revision, leaving bystanders and deleted options alone', async () => {
    const { http, gm, player, campaign, create, rename, createOption } = await setup();
    const lance = await create();
    const readOption = async (id: number) =>
      (await asToken(http.get(`/api/dnd5e/pc-options/${id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
    const searchOptions = async (q: string) =>
      ((await asToken(http.get('/api/dnd5e/pc-options').query({ campaignId: campaign.id, q }), player.token).expect(200)).body as PcCatalogPage)
        .rows.map(row => row.id);

    const allowance = [{ text: 'On a Long Rest, swap this cantrip.' }];
    const skillValues = [{ value: 'skill:arcana', label: 'Arcana', category: 'skill' as const }];
    const option = await createOption('Ember Adept', undefined, {
      kind: 'feat',
      description: 'Channel {@spell Ember Lance|homebrew} at will.',
      metadata: { spellSuggestions: [{ name: 'Ember Lance', source: 'homebrew', mode: 'known' }] },
      choices: [
        { key: 'cantrip', label: 'Starting cantrip', kind: 'spell', count: 1, startsAs: { name: 'Ember Lance', source: 'homebrew' }, allowances: allowance, filter: { levels: [0] } },
        { key: 'picks', label: 'Bonus spell', kind: 'spell', count: 1, filter: { names: ['Light', 'Ember Lance', 'Guidance'] } },
        { key: 'study', label: 'Study skill', kind: 'skill', count: 1, values: skillValues },
      ],
    });
    const otherPrinting = await createOption('Other Printing', undefined, {
      kind: 'feat',
      choices: [{ key: 'cantrip', label: 'Other cantrip', kind: 'spell', count: 1, startsAs: { name: 'Ember Lance', source: 'OTHER' }, filter: { levels: [0] } }],
    });
    const labelOnly = await createOption('Label Only', undefined, {
      kind: 'feat',
      choices: [{ key: 'note', label: 'Ember Lance technique', kind: 'manual', text: 'Write a note.' }],
    });
    const deleted = await createOption('Deleted Option', undefined, {
      kind: 'feat',
      choices: [{ key: 'cantrip', label: 'Deleted cantrip', kind: 'spell', count: 1, startsAs: { name: 'Ember Lance', source: 'homebrew' }, filter: { names: ['Ember Lance'] } }],
    });
    const [[deletedBefore]] = await dnd5ePool.query<RowDataPacket[]>('SELECT content, revision FROM dnd5e.pc_catalog_options WHERE id = ?', [deleted.id]);
    await asToken(http.delete(`/api/dnd5e/pc-options/${deleted.id}`), gm.token).expect(204);

    // Rename by name: tag, suggestion, startsAs and filter.names all move in one revision bump.
    const byName = await rename(lance, { name: 'Cinder Spear' });
    expect(byName.renamed).toEqual({ entities: 0, items: 0, spells: 0, options: 1, characters: 0, total: 1 });
    const afterName = await readOption(option.id);
    expect(afterName.revision).toBe(option.revision! + 1);
    expect(afterName.sections[0].text).toBe('Channel {@spell Cinder Spear|homebrew} at will.');
    expect(afterName.metadata.spellSuggestions).toEqual([{ name: 'Cinder Spear', source: 'homebrew', mode: 'known' }]);
    expect(afterName.choices).toEqual([
      { key: 'cantrip', label: 'Starting cantrip', kind: 'spell', count: 1, startsAs: { name: 'Cinder Spear', source: 'homebrew' }, allowances: allowance, filter: { levels: [0] } },
      { key: 'picks', label: 'Bonus spell', kind: 'spell', count: 1, filter: { names: ['Light', 'Cinder Spear', 'Guidance'] } },
      { key: 'study', label: 'Study skill', kind: 'skill', count: 1, values: skillValues },
    ]);
    expect(await searchOptions('Cinder Spear')).toEqual([option.id]);
    expect(await searchOptions('Ember Lance')).toEqual([]);

    // Rename by source: startsAs follows exact name and source; filter.names stays as written.
    const bySource = await rename(byName.spell, { source: 'ASHES' });
    expect(bySource.renamed).toEqual({ entities: 0, items: 0, spells: 0, options: 1, characters: 0, total: 1 });
    const afterSource = await readOption(option.id);
    expect(afterSource.revision).toBe(option.revision! + 2);
    expect(afterSource.choices[0]).toMatchObject({ startsAs: { name: bySource.spell.name, source: bySource.spell.source } });
    expect(afterSource.choices[1]).toMatchObject({ filter: { names: ['Light', 'Cinder Spear', 'Guidance'] } });

    // Bystanders and the soft-deleted option keep content and revision.
    expect(await readOption(otherPrinting.id)).toMatchObject({ revision: otherPrinting.revision, choices: otherPrinting.choices });
    expect(await readOption(labelOnly.id)).toMatchObject({ revision: labelOnly.revision, choices: labelOnly.choices });
    const [[deletedAfter]] = await dnd5ePool.query<RowDataPacket[]>('SELECT content, revision FROM dnd5e.pc_catalog_options WHERE id = ?', [deleted.id]);
    expect(deletedAfter).toEqual(deletedBefore);
  });

  test('an old option draft cannot undo a spell repair until the GM saves against that particular revision', async () => {
    const { http, gm, create, rename, createOption } = await setup();
    const spell = await create();
    const option = await createOption('Ember Adept', undefined, {
      kind: 'feat', description: 'Channel {@spell Ember Lance|homebrew}.',
      choices: [{ key: 'start', label: 'Starting spell', kind: 'spell', count: 1,
        startsAs: { name: spell.name, source: spell.source }, filter: { names: [spell.name] } }],
    });
    const url = `/api/dnd5e/pc-options/${option.id}`;
    const readSaved = async () => (await asToken(http.get(url), gm.token).expect(200)).body as PcCatalogOptionDetail;
    const save = (expectedRevision: number) => asToken(http.put(url), gm.token)
      .send({ ...option.authoring, name: 'My Adept', expectedRevision });
    const warn = async (expected: number, name: string) => {
      const repaired = await readSaved();
      const warning = (await save(expected).expect(409)).body as PcCatalogRevisionConflict;
      expect(warning).toMatchObject({ code: 'stale-option', revision: repaired.revision, authoring: repaired.authoring });
      expect(warning.authoring.choices).toMatchObject([{ startsAs: { name }, filter: { names: [name] } }]);
      expect(await readSaved()).toEqual(repaired);
      return warning.revision;
    };

    const first = await rename(spell, { name: 'Cinder Spear' });
    const warned = await warn(option.revision!, 'Cinder Spear');
    await rename(first.spell, { name: 'Flame Dart' });
    const latest = await warn(warned, 'Flame Dart');
    await save(latest).expect(200);
    expect(await readSaved()).toMatchObject({ name: 'My Adept', revision: latest + 1, choices: option.choices, sections: option.sections });
  });

  test('filter.names follows only a unique spell name within the filter’s sources', async () => {
    const { http, gm, create, rename, createOption } = await setup();
    const readOption = async (id: number) =>
      (await asToken(http.get(`/api/dnd5e/pc-options/${id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
    const choiceNames = async (id: number) => {
      const choice = (await readOption(id)).choices[0];
      return choice.kind === 'spell' ? choice.filter.names : undefined;
    };

    // Unique name: follows case-insensitively and with matching source|edition entry; excluded source stays.
    const spark = await create({ name: 'Spark Bolt', source: 'XPHB' });
    const uniqueOpt = await createOption('Unique Filter', undefined, {
      kind: 'feat',
      choices: [{ key: 'pick', label: 'Pick', kind: 'spell', count: 1, filter: { names: ['Light', ' spark bolt ', 'Guidance'], sources: ['xphb|2024', 'TCE'] } }],
    });
    const excludedOpt = await createOption('Excluded Source', undefined, {
      kind: 'feat',
      choices: [{ key: 'pick', label: 'Pick', kind: 'spell', count: 1, filter: { names: ['Spark Bolt'], sources: ['PHB'] } }],
    });
    const renamedSpark = await rename(spark, { name: 'Arc Bolt' });
    expect(renamedSpark.renamed).toMatchObject({ options: 1, total: 1 });
    expect(await choiceNames(uniqueOpt.id)).toEqual(['Light', 'Arc Bolt', 'Guidance']);
    expect(await readOption(excludedOpt.id)).toMatchObject({ revision: excludedOpt.revision, choices: excludedOpt.choices });

    // Moving to a source outside filter.sources leaves filter.names alone.
    await rename(renamedSpark.spell, { name: 'Volt Bolt', source: 'ASHES' });
    expect(await choiceNames(uniqueOpt.id)).toEqual(['Light', 'Arc Bolt', 'Guidance']);

    // Another live spell holds the old name (followUnsourced is false): filter.names stays, startsAs follows.
    const twinA = await create({ name: 'Frost Ray', source: 'HB1' });
    await create({ name: 'Frost Ray', source: 'HB2' });
    const twinOpt = await createOption('Twin Filter', undefined, {
      kind: 'feat',
      choices: [{ key: 'pick', label: 'Pick', kind: 'spell', count: 1, startsAs: { name: 'Frost Ray', source: 'HB1' }, filter: { names: ['Frost Ray'] } }],
    });
    await rename(twinA, { name: 'Ice Ray' });
    expect((await readOption(twinOpt.id)).choices[0]).toMatchObject({
      startsAs: { name: 'Ice Ray', source: 'HB1' },
      filter: { names: ['Frost Ray'] },
    });

    // Another live spell holds the new name (qualifyUnsourced is true), also as an alias: filter.names stays.
    const flare = await create({ name: 'Solar Flare', source: 'HB1' });
    await create({ name: 'Sunbeam', source: 'HB2', aliases: ['Star Burst'] });
    const aliasOpt = await createOption('Alias Filter', undefined, {
      kind: 'feat',
      choices: [{ key: 'pick', label: 'Pick', kind: 'spell', count: 1, filter: { names: ['Solar Flare'] } }],
    });
    const renamedFlare = await rename(flare, { name: 'Star Burst' });
    expect(renamedFlare.renamed).toMatchObject({ options: 0, total: 0 });
    expect(await choiceNames(aliasOpt.id)).toEqual(['Solar Flare']);
    const afterAlias = await readOption(aliasOpt.id);
    expect(afterAlias.revision).toBe(aliasOpt.revision);
  });

  test('resetting a renamed imported spell brings option startsAs and filter.names back to the official name', async () => {
    const { http, gm, post, read, list, rename, createOption } = await setup();
    await importSpells();
    const [fireball] = await list();
    const option = await createOption('Pyromancy', undefined, {
      kind: 'feat',
      choices: [
        { key: 'start', label: 'Start', kind: 'spell', count: 1, startsAs: { name: 'Fireball', source: 'XPHB' }, filter: { levels: [3] } },
        { key: 'pick', label: 'Pick', kind: 'spell', count: 1, filter: { names: ['Fireball', 'Light'] } },
      ],
    });

    await rename(await read(fireball.id), { name: 'Bead of Fire' });
    const readOption = async () =>
      (await asToken(http.get(`/api/dnd5e/pc-options/${option.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
    expect((await readOption()).choices).toMatchObject([
      { startsAs: { name: 'Bead of Fire', source: 'XPHB' } },
      { filter: { names: ['Bead of Fire', 'Light'] } },
    ]);

    const reset = (await post(`/${fireball.id}/reset`).expect(200)).body as SpellWriteResult;
    expect(reset).toMatchObject({ spell: { name: 'Fireball' }, renamed: { options: 1, total: 1 } });
    expect((await readOption()).choices).toMatchObject([
      { startsAs: { name: 'Fireball', source: 'XPHB' } },
      { filter: { names: ['Fireball', 'Light'] } },
    ]);
  });

  test('a failure during choice repair rolls back the spell rename, option content and revision', async () => {
    const { http, gm, put, create, read, createOption } = await setup();
    const lance = await create();
    const option = await createOption('Rollback Option', undefined, {
      kind: 'feat',
      choices: [
        { key: 'start', label: 'Start', kind: 'spell', count: 1, startsAs: { name: 'Ember Lance', source: 'homebrew' }, filter: { names: ['Ember Lance'] } },
      ],
    });
    const readOption = async () =>
      (await asToken(http.get(`/api/dnd5e/pc-options/${option.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;

    await dnd5ePool.query(`
      CREATE TRIGGER dnd5e.spell_rename_choice_failure BEFORE UPDATE ON dnd5e.pc_catalog_options
      FOR EACH ROW
      BEGIN
        IF NEW.id = ${option.id} THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture choice repair failure';
        END IF;
      END`);
    try {
      await put(lance.id, { ...asInput(lance), name: 'Cinder Spear' }).expect(500);
    } finally {
      await dnd5ePool.query('DROP TRIGGER dnd5e.spell_rename_choice_failure');
    }

    expect((await read(lance.id)).name).toBe('Ember Lance');
    expect(await readOption()).toMatchObject({ revision: option.revision, choices: option.choices });
  });
});

describe('importing again', () => {
  test('a renamed spell keeps its row and name while its official version follows upstream, and old links still find it', async () => {
    const { board, post, get, read, list, rename, monsterSpells } = await setup();
    const monster = {
      name: 'Pyromancer', source: 'XMM', spellcasting: [{ name: 'Spellcasting', type: 'spellcasting', headerEntries: ['It casts:'], will: ['{@spell Fireball|XPHB}'] }],
    };
    await importSpells();
    await import5eToolsEntities([monster]);
    const [fireball] = await list();
    expect(fireball.origin).toBe('imported');
    // Saving the form unchanged is not an edit.
    expect((await rename(await read(fireball.id), {})).spell.origin).toBe('imported');
    await rename(await read(fireball.id), { name: 'Bead of Fire' });

    const result = await importSpells([upstream('Fireball', 'A brighter streak.')]);
    expect(result).toMatchObject({ inserted: 0, updated: 0, skipped: 1 });
    expect(await list()).toMatchObject([{ id: fireball.id, name: 'Bead of Fire', origin: 'edited', formerly: { name: 'fireball', source: 'xphb' } }]);
    expect((await read(fireball.id)).description).toBe('A bright streak.');
    expect(await get(`/${fireball.id}/official`)).toMatchObject({ spell: { name: 'Fireball', description: 'A brighter streak.' } });

    // The monster's upstream text still says Fireball.
    await import5eToolsEntities([monster]);
    const [[{ id: monsterId }]] = await dnd5ePool.query<RowDataPacket[]>("SELECT id FROM core.entities WHERE name = 'Pyromancer'");
    expect(await monsterSpells(monsterId as number)).toEqual([{ spellId: fireball.id, name: 'Bead of Fire', source: 'XPHB' }]);

    const { socket } = await board(monsterId as number);
    const updated = waitForEvent(socket, 'encounter:templateUpdated');
    const reset = (await post(`/${fireball.id}/reset`).expect(200)).body as SpellWriteResult;
    expect(await updated).toEqual([{ templateId: monsterId }]);
    expect(reset).toMatchObject({ spell: { name: 'Fireball', origin: 'imported', description: 'A brighter streak.' }, renamed: { entities: 1, total: 1 } });
    expect(await monsterSpells(monsterId as number)).toEqual([{ spellId: fireball.id, name: 'Fireball', source: 'XPHB' }]);
  });

  test('a deleted spell stays deleted, also when forced, and a monster keeps showing its name', async () => {
    const { http, gm, remove, list, create, createEntity, monsterSpells } = await setup();
    await importSpells();
    const [fireball] = await list();
    const mage = await createEntity('Mage', [{ name: 'Fireball', source: 'XPHB' }]);
    await remove(fireball.id);
    await asToken(http.get(`${path}/${fireball.id}`), gm.token).expect(404);
    expect(await importSpells([upstream('Fireball', 'New.')])).toMatchObject({ inserted: 0, skipped: 1 });
    expect(await importSpells([upstream('Fireball', 'New.')], { force: true })).toMatchObject({ inserted: 0, updated: 1 });
    expect(await list()).toEqual([]);
    expect(await monsterSpells(mage.templateId)).toEqual([{ spellId: fireball.id, name: 'Fireball', source: 'XPHB' }]);
    // The name is free again.
    expect((await create({ name: 'Fireball', source: 'XPHB' })).id).not.toBe(fireball.id);
  });

  test('a row without a key is adopted once, and a forced import undoes an edit and its rename', async () => {
    const { list, read, rename, createEntity, monsterSpells } = await setup();
    await importSpells();
    await dnd5ePool.query('UPDATE spells SET import_key = NULL, official = NULL');
    expect(await importSpells()).toMatchObject({ inserted: 0, updated: 1 });
    expect(await importSpells()).toMatchObject({ inserted: 0, updated: 0, unchanged: 1 });
    const [fireball] = await list();
    const mage = await createEntity('Mage', [{ name: 'Fireball', source: 'XPHB' }]);
    await rename(await read(fireball.id), { name: 'Bead of Fire' });
    expect(await importSpells([upstream()], { force: true })).toMatchObject({ updated: 1 });
    expect(await list()).toMatchObject([{ id: fireball.id, name: 'Fireball', origin: 'imported' }]);
    expect(await monsterSpells(mage.templateId)).toEqual([{ spellId: fireball.id, name: 'Fireball', source: 'XPHB' }]);
  });

  test('a spell made in the app is never taken over by an upstream spell with its name and source', async () => {
    const { list, read, create, lists, rename } = await setup();
    const fighter = await importFighter();
    const listLookup = buildSpellListLookup({ xphb: { fireball: { class: { XPHB: { Fighter: true } } } } });
    const own = await create({ name: 'Fireball', source: 'XPHB' });
    const clash = /already called "Fireball" \(XPHB\)/;
    for (const force of [false, true]) {
      const result = await importSpells([upstream(), upstream('Spark')], { listLookup, force, continueOnError: true });
      expect(result).toMatchObject({ failed: 1, results: [{ status: 'failed', error: expect.stringMatching(clash) }, { name: 'Spark' }] });
      expect(await read(own.id)).toEqual(own);
      expect(await lists(own.id)).toEqual([]);
    }

    // Its name is free for the import once the GM renames it, and the imported spell cannot take it back later.
    await rename(own, { name: 'Own Fire' });
    expect(await importSpells([upstream()], { listLookup })).toMatchObject({ inserted: 1 });
    const imported = (await list()).find(spell => spell.name === 'Fireball')!;
    expect(await lists(imported.id)).toEqual([fighter]);
    await rename(await read(imported.id), { name: 'Bead of Fire' });
    const taken = (await rename(await read(own.id), { name: 'Fireball' })).spell;
    // The run stops there and names the spell. The one after it is not attempted.
    const stopped = await importSpells([upstream(), upstream('Spark')], { force: true });
    expect(stopped).toMatchObject({ failed: 1, stoppedAt: 'Fireball|XPHB' });
    expect(stopped.results).toEqual([expect.objectContaining({ name: 'Fireball', status: 'failed', error: expect.stringMatching(clash) })]);
    expect(await read(own.id)).toEqual(taken);
    expect((await read(imported.id)).name).toBe('Bead of Fire');
  });

  test('spells imported after a monster are linked to it', async () => {
    const { list, createEntity, monsterSpells } = await setup();
    const mage = await createEntity('Mage', [{ name: 'Fireball', source: 'XPHB' }, { name: 'Unknown' }]);
    await importSpells();
    const [fireball] = await list();
    expect(await monsterSpells(mage.templateId)).toEqual([{ spellId: fireball.id, name: 'Fireball', source: 'XPHB' }, { name: 'Unknown' }]);
  });
});

describe('spell lists', () => {
  test('a GM puts a spell on a homebrew class’s list and filters by it; players cannot write or see a hidden class’s list', async () => {
    const { http, player, campaign, create, list, createOption, setLists, lists, get, remove } = await setup();
    const lance = await create();
    await create({ name: 'Other' });
    const shown = await createOption('Emberblade');
    const hidden = await createOption('Secret Order', undefined, { placement: { campaignIds: null, hidden: true } });
    const feat = await createOption('Ember Feat', undefined, { kind: 'feat' });
    await setLists(lance.id, [shown.id], player.token).expect(403);
    await asToken(http.get(`${path}/${lance.id}/lists`), player.token).expect(403);
    await setLists(lance.id, [feat.id]).expect(400);
    await setLists(lance.id, [999999]).expect(400);
    await setLists(lance.id, [hidden.id, shown.id]).expect(200, { optionIds: [shown.id, hidden.id] });

    const named = async (listOptionId: number, token?: string) =>
      (await list({ listOptionId, campaignId: campaign.id }, token)).map(spell => spell.name);
    expect(await named(shown.id)).toEqual(['Ember Lance']);
    expect(await named(hidden.id)).toEqual(['Ember Lance']);
    expect(await named(shown.id, player.token)).toEqual(['Ember Lance']);
    expect(await named(hidden.id, player.token)).toEqual([]);
    expect((await get<SpellUsage>(`/${lance.id}/usage`)).options.map(option => option.name)).toEqual(['Emberblade', 'Secret Order']);

    await asToken(http.put(`${path}/${lance.id}/visibility`), (await createGm()).token).send({ scope: 'library', hidden: true }).expect(200);
    expect(await named(shown.id, player.token)).toEqual([]);
    await setLists(lance.id, []).expect(200);
    expect(await lists(lance.id)).toEqual([]);
    await remove(lance.id);
  });

  test('a campaign’s own class keeps the spell when the lists are saved elsewhere', async () => {
    const { http, gm, campaign, create, createOption, setLists } = await setup();
    const lance = await create();
    const local = await createOption('Local Order', campaign.id);
    const at = (request: 'get' | 'put') => asToken(http[request](`${path}/${lance.id}/lists`).query({ campaignId: campaign.id }), gm.token);
    await at('put').send({ optionIds: [local.id] }).expect(200);
    await setLists(lance.id, [local.id]).expect(400);
    await setLists(lance.id, []).expect(200, { optionIds: [] });
    expect((await at('get').expect(200)).body).toEqual({ optionIds: [local.id] });
  });

  test('list changes other GMs send at the same moment all stand', async () => {
    const { create, createOption, setLists, changeLists, lists } = await setup();
    const lance = await create();
    const [ember, frost, storm] = [await createOption('Emberblade'), await createOption('Frostblade'), await createOption('Stormblade')];
    const other = await createGm();
    await setLists(lance.id, [storm.id]).expect(200);
    // Every request is under way before the first may read or write the lists.
    const writes: Promise<{ status: number; body: SpellLists }>[] = [];
    try {
      await withTransaction(dnd5ePool, async blocker => {
        await blocker.execute('SELECT id FROM spells WHERE id = ? FOR UPDATE', [lance.id]);
        writes.push(...[
          changeLists(lance.id, { add: [ember.id] }), changeLists(lance.id, { add: [frost.id] }, other.token), changeLists(lance.id, { remove: [storm.id] }, other.token),
        ].map(request => request.then(({ status, body }) => ({ status, body: body as SpellLists }))));
        await vi.waitFor(async () => {
          const [waits] = await blocker.query<RowDataPacket[]>(
            `SELECT DISTINCT w.REQUESTING_ENGINE_TRANSACTION_ID FROM performance_schema.data_lock_waits w
             JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
             WHERE l.OBJECT_SCHEMA = 'dnd5e' AND l.OBJECT_NAME = 'spells'`,
          );
          expect(waits).toHaveLength(3);
        }, { timeout: 3000 });
      });
    } finally {
      await Promise.allSettled(writes);
    }
    const answers = await Promise.all(writes);
    expect(answers.map(answer => answer.status)).toEqual([200, 200, 200]);
    expect(await lists(lance.id)).toEqual([ember.id, frost.id]);
    // Each answers the lists as they then stood, so the last one to be saved knows of all three.
    expect(answers.map(answer => answer.body)).toContainEqual({ optionIds: [ember.id, frost.id] });
  });

  test('a list change applies whole or not at all, repeats safely, and touches only what the GM can reach', async () => {
    const { http, gm, player, campaign, create, read, createOption, setLists, changeLists, lists } = await setup();
    const lance = await create();
    const [ember, frost] = [await createOption('Emberblade'), await createOption('Frostblade')];
    const local = await createOption('Local Order', campaign.id);
    const inCampaign = (change: SpellListsChange) =>
      asToken(http.patch(`${path}/${lance.id}/lists`).query({ campaignId: campaign.id }), gm.token).send(change);
    await setLists(lance.id, [ember.id]).expect(200);
    await inCampaign({ add: [local.id] }).expect(200, { optionIds: [ember.id, local.id] });

    // The library read does not have the campaign's class: it cannot be added there, and its list stays.
    await changeLists(lance.id, { add: [frost.id, local.id], remove: [ember.id] }).expect(400);
    await changeLists(lance.id, { remove: [local.id] }).expect(200, { optionIds: [ember.id] });
    for (const change of [{}, { add: [0] }, { add: [frost.id], remove: [frost.id] }]) await changeLists(lance.id, change).expect(400);
    await changeLists(lance.id, { add: [frost.id] }, player.token).expect(403);
    expect(await lists(lance.id)).toEqual([ember.id]);

    for (let sent = 0; sent < 2; sent += 1) {
      await inCampaign({ add: [frost.id], remove: [ember.id] }).expect(200, { optionIds: [frost.id, local.id] });
    }
    expect(await read(lance.id)).toMatchObject({ origin: 'homebrew', locallyEdited: false });

    // A failure after the removal takes the removal back.
    await dnd5ePool.query(`CREATE TRIGGER dnd5e.refuse_spell_list BEFORE INSERT ON dnd5e.spell_list_entries FOR EACH ROW
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'refused'`);
    try {
      await changeLists(lance.id, { add: [ember.id], remove: [frost.id] }).expect(500);
    } finally {
      await dnd5ePool.query('DROP TRIGGER dnd5e.refuse_spell_list');
    }
    expect(await lists(lance.id)).toEqual([frost.id]);
  });

  test('an import fills a class’s list once the class is imported too, and a list the GM changed stays changed', async () => {
    const { list, read, changeLists, lists, createOption } = await setup();
    const listLookup = buildSpellListLookup({ xphb: { fireball: { class: { XPHB: { Fighter: true, Wizard: true } } } } });
    const ownClass = upstream('Spark', 'A spark.', { classes: { fromClassList: [{ name: 'Fighter', source: 'XPHB' }] } });
    await importSpells([upstream(), ownClass], { listLookup });
    const [fireball, spark] = await list();
    expect(await lists(fireball.id)).toEqual([]);
    // Importing the class links the lists that waited for it.
    const fighter = await importFighter();
    expect(await lists(fireball.id)).toEqual([fighter]);
    await importSpells([upstream()], { listLookup });
    expect(await lists(fireball.id)).toEqual([fighter]);
    expect(await lists(spark.id)).toEqual([fighter]);

    const own = await createOption('Emberblade');
    await changeLists(fireball.id, { add: [own.id], remove: [fighter] }).expect(200);
    await importSpells([upstream('Fireball', 'New.')], { listLookup });
    expect(await lists(fireball.id)).toEqual([own.id]);
    // The GM's list is not an edit of the spell, so the import still brought the new text.
    expect(await read(fireball.id)).toMatchObject({ origin: 'imported', description: 'New.' });
    // Upstream takes Spark off the list.
    await importSpells([{ ...ownClass, classes: undefined }], { listLookup });
    expect(await lists(spark.id)).toEqual([]);
  });
});

describe('official versions, copies and usage', () => {
  test('an imported spell registers its book as official, so a later edit does not make it homebrew', async () => {
    const { list, read, put } = await setup();
    await importSpells([upstream('Fireball', 'A bright streak.', { source: 'NewBook' })]);
    const [fireball] = await list();
    await put(fireball.id, { ...asInput(await read(fireball.id)), description: 'Edited.' }).expect(200);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT kind FROM sources WHERE code = ?", [fireball.source]);
    expect(rows).toEqual([{ kind: 'official' }]);
  });

  test('importing a spell without a book leaves the homebrew source homebrew', async () => {
    const { list } = await setup();
    for (const text of ['A spark.', 'A bigger spark.']) await importSpells([upstream('Spark', text, { source: undefined })]);
    expect(await list()).toMatchObject([{ name: 'Spark', source: 'homebrew', origin: 'imported' }]);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT kind FROM sources WHERE code = 'homebrew'");
    expect(rows).toEqual([{ kind: 'homebrew' }]);
  });

  test('reset restores the official text but not lists, and homebrew has no official version', async () => {
    const { http, player, get, post, put, read, list, create, createOption, setLists, lists } = await setup();
    await importSpells();
    const [{ id }] = await list();
    const option = await createOption('Emberblade');
    await setLists(id, [option.id]).expect(200);
    const imported = await read(id);
    expect(imported.origin).toBe('imported');
    await put(id, { ...asInput(imported), description: 'Our table’s fire.', classes: ['Emberblade'] }).expect(200);
    expect(await read(id)).toMatchObject({ origin: 'edited', description: 'Our table’s fire.' });
    expect((await get<{ spell: SpellInput }>(`/${id}/official`)).spell).toEqual(asInput(imported));
    await post(`/${id}/reset`).expect(200);
    expect(await read(id)).toEqual({ ...imported, revision: 3 });
    expect(await lists(id)).toEqual([option.id]);

    const homebrew = await create();
    await post(`/${homebrew.id}/reset`).expect(409);
    await asToken(http.get(`${path}/${homebrew.id}/official`), player.token).expect(403);
    await asToken(http.post(`${path}/${id}/reset`), player.token).expect(403);
  });

  test('what a cast does is imported, replaced by an edit, copied by a duplicate and restored by a reset', async () => {
    const { post, put, read, list } = await setup();
    const blast = upstream('Fireball', 'Each creature in the area makes a Dexterity saving throw, taking {@damage 8d6} Fire damage on a failed save or half as much damage on a successful one.');
    await importSpells([blast]);
    const [{ id }] = await list();
    const rest = asInput(await read(id));
    const { cast: imported } = rest;
    expect(imported).toEqual({ steps: [{
      targets: { who: 'creatures', count: null }, test: { kind: 'save', ability: 'dex' },
      results: [{ on: 'landed', kind: 'damage', damageTypes: ['fire'], amount: { dice: { base: 8, sides: 6 } }, half: true }],
    }] });
    // An unchanged save and an unchanged import are no content change.
    await put(id, rest).expect(200);
    await importSpells([blast]);
    expect(await read(id)).toMatchObject({ revision: 1, origin: 'imported' });
    await put(id, { ...rest, description: 'Our fire.' }).expect(200);
    expect(await read(id)).toMatchObject({ revision: 2, origin: 'edited', cast: imported });

    const refused = await put(id, { ...rest, cast: { steps: [], note: '' } }).expect(400);
    expect(refused.body).toMatchObject({ details: [{ path: 'cast.note' }] });
    const own = { steps: [], effect: { duration: { kind: 'manual' } }, note: 'Constructs save with Disadvantage.' };
    await put(id, { ...rest, cast: own }).expect(200);
    expect(await read(id)).toMatchObject({ revision: 3, cast: own });

    const short = ((await post(`/${id}/duplicate`).expect(201)).body as { spell: Spell }).spell;
    expect(short).toMatchObject({ revision: 1, cast: own });
    await post(`/${id}/duplicate`, { ...input({ name: 'Rune Fire' }), cast: undefined, placement: SHARED }).expect(400);

    // An import refreshes only the official version of an edited spell.
    await importSpells([{ ...blast, entries: ['A creature takes {@damage 1d6} Fire damage.'] }]);
    expect(await read(id)).toMatchObject({ revision: 3, cast: own });
    await post(`/${id}/reset`).expect(200);
    const reset = await read(id);
    expect(reset).toMatchObject({ revision: 4, origin: 'imported', description: 'A creature takes 1d6 Fire damage.' });
    expect(reset.cast.steps).toHaveLength(1);
    expect(reset.cast).not.toEqual(imported);
  });

  test('the lists it is filtered by follow the steps, and keep what a person added', async () => {
    const { put, post, read, list } = await setup();
    // The record names a save that no step asks for.
    await importSpells([upstream('Rune Trap', 'Each creature in the area makes a Dexterity saving throw, taking {@damage 8d6} Fire damage on a failed save.', {
      damageInflict: ['fire'], savingThrow: ['dexterity', 'wisdom'],
    })]);
    const [{ id }] = await list();
    const imported = await read(id);
    expect(imported).toMatchObject({ damageTypes: ['fire'], saves: ['dexterity', 'wisdom'], conditions: [] });

    const [step] = imported.cast.steps;
    const cast: SpellCast = {
      steps: [{ ...step, test: { kind: 'save', ability: 'con' }, results: [
        { on: 'landed', kind: 'damage', damageTypes: ['cold'], amount: { dice: { base: 2, sides: 6 } } }, { on: 'landed', kind: 'effect' },
      ] }],
      effect: { duration: { kind: 'manual' }, conditions: [{ name: 'restrained' }] },
    };
    await put(id, { ...asInput(imported), ...addedSpellTags(imported), cast }).expect(200);
    const edited = await read(id);
    expect(edited).toMatchObject({ damageTypes: ['cold'], saves: ['constitution', 'wisdom'], conditions: ['restrained'] });
    expect(addedSpellTags(edited)).toEqual({ damageTypes: [], saves: ['wisdom'], conditions: [] });
    expect((await list())[0]).toMatchObject({ damageTypes: ['cold'], saves: ['constitution', 'wisdom'] });
    // An added attack counts until a step attacks, whoever writes it.
    const attacks = async (steps: SpellCast['steps']) => {
      await put(id, { ...asInput(edited), attack: 'melee', cast: { ...cast, steps } }).expect(200);
      const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT tag FROM spell_tags WHERE spell_id = ? AND tag_type = 'attack'", [id]);
      return [(await read(id)).attack, ...rows.map(({ tag }) => tag)];
    };
    expect(await attacks(cast.steps)).toEqual(['melee', 'melee']);
    expect(await attacks([{ ...cast.steps[0], test: { kind: 'attack', reach: 'ranged' } }])).toEqual(['ranged', 'ranged']);
    await post(`/${id}/reset`).expect(200);
    expect(await read(id)).toMatchObject({ damageTypes: ['fire'], saves: ['dexterity', 'wisdom'], conditions: [] });
  });

  test('a stored cast that the format no longer allows is refused on read, and a forced import replaces it', async () => {
    const { get, post, put, read, list } = await setup();
    await importSpells();
    const [{ id }] = await list();
    const text = { ...asInput(await read(id)), cast: { steps: [] }, description: 'Edited.' };
    await dnd5ePool.query('UPDATE spells SET cast_rules = \'{"steps":[],"later":[]}\', locally_edited = 1 WHERE id = ?', [id]);
    await expect(get(`/${id}`)).rejects.toThrow('500');
    // No write copies it.
    await post(`/${id}/duplicate`).expect(409);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT revision FROM spells');
    expect(rows).toEqual([{ revision: 1 }]);
    await importSpells([upstream()], { force: true });
    expect(await read(id)).toMatchObject({ revision: 2, cast: { steps: [] } });
    // Nobody edited it, and the official version is as it was.
    await dnd5ePool.query('UPDATE spells SET cast_rules = \'{"steps":[],"later":[]}\' WHERE id = ?', [id]);
    await importSpells();
    await expect(get(`/${id}`)).rejects.toThrow('500');
    await importSpells([upstream()], { force: true });
    expect(await read(id)).toMatchObject({ revision: 3, cast: { steps: [] } });
    // A reset does not fall back to the live rules when the official version has none.
    await put(id, text).expect(200);
    await dnd5ePool.query("UPDATE spells SET official = JSON_REMOVE(official, '$.cast') WHERE id = ?", [id]);
    await post(`/${id}/reset`).expect(409);
    expect(await read(id)).toMatchObject({ revision: 4, description: 'Edited.' });
    await expect(dnd5ePool.query("UPDATE spells SET cast_rules = '{}' WHERE id = ?", [id])).rejects.toThrow('chk_spells_cast_rules');
  });

  test('a duplicate is homebrew on the same lists, hidden in the GM’s campaign, with a free name', async () => {
    const { http, gm, campaign, post, list, createOption, setLists } = await setup();
    await importSpells();
    const [{ id }] = await list();
    const option = await createOption('Emberblade');
    await setLists(id, [option.id]).expect(200);
    // 05-R9: a class of another campaign keeps its list as it is.
    const elsewhere = await createCampaign(gm.user, {});
    const far = await createOption('Farblade', elsewhere.id);
    await asToken(http.put(`${path}/${id}/lists`).query({ campaignId: elsewhere.id }), gm.token).send({ optionIds: [option.id, far.id] }).expect(200);
    const copy = async () => ((await asToken(http.post(`${path}/${id}/duplicate`).query({ campaignId: campaign.id }), gm.token).expect(201)).body as { spell: Spell }).spell;
    const first = await copy();
    expect(first).toMatchObject({ name: 'Fireball (copy)', source: 'homebrew', origin: 'homebrew', derivedFromId: id, gm: { hidden: true, campaignIds: [campaign.id] } });
    expect((await copy()).name).toBe('Fireball (copy 2)');
    const [entries] = await dnd5ePool.query<RowDataPacket[]>('SELECT spell_id FROM spell_list_entries WHERE option_id = ?', [far.id]);
    expect(entries).toEqual([{ spell_id: id }]);
    expect((await list({ campaignId: campaign.id, listOptionId: option.id })).map(spell => spell.name)).toEqual(['Fireball', 'Fireball (copy 2)', 'Fireball (copy)']);
    expect((await list({ campaignId: campaign.id, origin: 'homebrew' })).length).toBe(2);
    expect((await list({ campaignId: campaign.id, source: 'XPHB' })).map(spell => spell.id)).toEqual([id]);
    await asToken(http.get(path).query({ origin: 'stolen' }), gm.token).expect(400);
    await post(`/${id}/duplicate`, { name: 'Fireball', source: 'XPHB' }).expect(409);
  });

  test('a duplicate draft saved as a full create input is that new spell, names its original and joins no list; a create body cannot', async () => {
    const { http, gm, player, campaign, post, read, list, lists, createOption, setLists } = await setup();
    await importSpells();
    const [{ id }] = await list();
    const option = await createOption('Emberblade');
    await setLists(id, [option.id]).expect(200);

    const draft = { ...input({ name: 'Rune Fire', source: 'IRONVALE' }), placement: SHARED };
    const saved = ((await post(`/${id}/duplicate`, draft).expect(201)).body as { spell: Spell }).spell;
    // The input's text and placement (a short duplicate is hidden), and a homebrew spell is never edited (A-U2).
    expect(saved).toMatchObject({
      name: 'Rune Fire', source: 'IRONVALE', description: 'A lance of fire.', origin: 'homebrew', locallyEdited: false, derivedFromId: id,
      gm: { hidden: false },
    });
    expect(await read(saved.id)).toMatchObject({ derivedFromId: id, locallyEdited: false });
    expect(await lists(saved.id)).toEqual([]);

    await post(`/${id}/duplicate`, { ...draft, name: '' }).expect(400);
    await asToken(http.post(`${path}/${id}/duplicate`), player.token).send({ ...draft, name: 'Stolen Fire' }).expect(403);
    const plain = ((await post('', { ...input({ name: 'Plain Fire' }), placement: SHARED, derivedFromId: id }).expect(201)).body as { spell: Spell }).spell;
    expect(plain).toMatchObject({ origin: 'homebrew', locallyEdited: false });
    expect(plain).not.toHaveProperty('derivedFromId');
    expect((await list({ origin: 'homebrew' })).map(spell => spell.name)).toEqual(['Plain Fire', 'Rune Fire']);

    // A GM reading another campaign cannot copy a spell that campaign does not have.
    const elsewhere = await createCampaign(gm.user, {});
    const inCampaign = (route: string, campaignId: number, body: object) =>
      asToken(http.post(`${path}${route}`).query({ campaignId }), gm.token).send(body);
    const secret = ((await inCampaign('', campaign.id, { ...input({ name: 'Secret Fire' }), placement: { campaignIds: [campaign.id], hidden: false } })
      .expect(201)).body as { spell: Spell }).spell;
    await inCampaign(`/${secret.id}/duplicate`, elsewhere.id, { ...input({ name: 'Leaked Fire' }), placement: { campaignIds: [elsewhere.id], hidden: false } })
      .expect(404);
    expect((await list({ origin: 'homebrew' })).map(spell => spell.name)).not.toContain('Leaked Fire');
  });

  test('usage lists the monster, item and class, and not those of a same-name spell from another source', async () => {
    const { create, createEntity, createItem, createOption, setLists, get, http, gm } = await setup();
    const lance = await create();
    const other = await create({ source: 'ASHES' });
    const mage = await createEntity('Mage', [{ name: 'Ember Lance', source: 'homebrew' }]);
    const wand = await createItem({ description: 'It hums.', spells: [{ name: 'Ember Lance', source: 'homebrew' }] });
    const option = await createOption('Emberblade');
    await setLists(lance.id, [option.id]).expect(200);
    expect(await get(`/${lance.id}/usage`)).toEqual({
      entities: [{ id: mage.templateId, name: 'Mage' }],
      items: [{ id: wand.id, name: 'Ember Wand', source: 'homebrew' }],
      options: [{ id: option.id, kind: 'class', name: 'Emberblade', source: 'homebrew' }],
      characters: [],
    });
    expect(await get(`/${other.id}/usage`)).toEqual({ entities: [], items: [], options: [], characters: [] });
    // A deleted monster no longer counts.
    await asToken(http.delete(`/api/dnd5e/entities/${mage.templateId}`), gm.token).expect(200);
    for (const scope of ['campaign', 'affected']) {
      expect((await get<SpellUsage>(`/${lance.id}/usage`, undefined, { scope })).entities).toEqual([]);
    }
  });

  test('12-N1: usage lists an item that names the spell only in a spell effect', async () => {
    const { create, createItem, get } = await setup();
    const lance = await create();
    const other = await create({ source: 'ASHES' });
    const wand = await createItem({ effects: [{ kind: 'spell', name: 'Ember Lance', source: 'homebrew', cost: { kind: 'atWill' } }, { kind: "add", to: "save", amount: 1 }] });
    expect(wand.details.spells).toBeUndefined();
    expect((await get<SpellUsage>(`/${lance.id}/usage`)).items).toEqual([{ id: wand.id, name: 'Ember Wand', source: 'homebrew' }]);
    expect((await get<SpellUsage>(`/${other.id}/usage`)).items).toEqual([]);
  });

  test('a monster with a deleted spell does not count as using, or follow, a new spell with its name', async () => {
    const { create, remove, rename, createEntity, monsterSpells, get } = await setup();
    const old = await create();
    const mage = await createEntity('Mage', [{ name: 'Ember Lance', source: 'homebrew' }]);
    await remove(old.id);
    const recreated = await create();
    for (const scope of ['campaign', 'affected']) {
      expect((await get<SpellUsage>(`/${recreated.id}/usage`, undefined, { scope })).entities).toEqual([]);
    }
    expect((await rename(recreated, { name: 'Cinder Spear' })).renamed).toMatchObject({ entities: 0, total: 0 });
    expect(await monsterSpells(mage.templateId)).toEqual([{ spellId: old.id, name: 'Ember Lance', source: 'homebrew' }]);
  });
});

test('a school must be in the vocabulary, and one a spell uses cannot be deleted', async () => {
  const { http, gm, post, create } = await setup();
  const term = '/api/dnd5e/vocabulary/spellSchool/chronomancy';
  const refused = await post('', { ...input({ school: 'chronomancy' }), placement: SHARED }).expect(400);
  expect(refused.body.details).toEqual([{ path: 'school', message: 'Choose a school of magic.' }]);
  await asToken(http.post(term), gm.token).send({ label: 'Chronomancy' }).expect(201);
  expect((await create({ school: 'chronomancy' })).school).toBe('chronomancy');
  expect((await asToken(http.delete(term), gm.token).expect(409)).body).toMatchObject({ count: 1 });
});
