import type { RowDataPacket } from 'mysql2/promise';
import { expect, test } from 'vitest';
import type { PcCatalogCreateInput, PcCatalogMetadata, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type {
  PcAcquireRequest, PcBuild, PcBuildSave, PcClass, PcClassId, PcFeatureChoice, PcSheet, PcSpellId, PcSpellSourceId,
} from 'shared/DTO/pcSheets/types.js';
import type { Spell, SpellCreateRequest } from 'shared/domain/dnd5e/spell.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcCastingListIds } from 'shared/domain/encounters/dnd5e/pcAcquire/casting.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcSpellListOwners } from 'shared/domain/encounters/dnd5e/pcSpellLists.js';
import { pcSpellMarks } from 'shared/domain/encounters/dnd5e/pcSpellGrants.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const casting = {
  ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: Array<number>(20).fill(5), cantripsByLevel: [3],
} satisfies PcCatalogMetadata['spellcasting'];
const group = { id: 'extra', label: 'Extra' };
const expanded = (...names: string[]): PcCatalogMetadata => ({
  spellGroups: [group],
  spellSuggestions: names.map(name => ({ name, source: 'TST', mode: 'expanded', spellGrant: { groupId: group.id } })),
});

async function setup() {
  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const scope = `?campaignId=${campaign.id}`;
  const { entity } = (await asToken(http.post('/api/dnd5e/entities/mine' + scope), player.token).send({
    name: 'Mira', size: 'medium', ac: 12, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 12, cha: 10 },
  }).expect(201)).body as { entity: { templateId: number } };
  const sheet = `/api/dnd5e/entities/${entity.templateId}/pc-sheet`;
  const read = async (asGm = false) => (await asToken(http.get(sheet + scope), asGm ? gm.token : player.token).expect(200)).body as PcSheet;
  // The GM can take levels beyond the player's grant. New links still use player visibility.
  const save = async (body: PcBuildSave, token = gm.token) =>
    (await asToken(http.put(sheet + '/build' + scope), token).send(body).expect(200)).body as PcSheet;
  const refuse = async (body: PcBuildSave) => {
    const before = await read();
    await asToken(http.put(sheet + '/build' + scope), gm.token).send(body).expect(400);
    const after = await read();
    expect(after.revisions).toEqual(before.revisions);
    expect(after.build).toEqual(before.build);
    expect(after.play).toEqual(before.play);
  };
  const refresh = (entry: PcClass, current: PcSheet) => asToken(http.post(sheet + '/commands' + scope), player.token)
    .send({ kind: 'refreshOrigin', originRef: `class:${entry.id}`, expected: { build: current.revisions.build } }).expect(200);
  const options = '/api/dnd5e/pc-options';
  const detail = async (id: number) => (await asToken(http.get(`${options}/${id}${scope}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
  const option = async (input: PcCatalogCreateInput) => detail(((await asToken(http.post(options), gm.token)
    .send({ placement: 'global', ...input }).expect(201)).body as PcCatalogOptionDetail).id);
  const replaceChoices = (owner: PcCatalogOptionDetail, choices: PcCatalogCreateInput['choices']) =>
    asToken(http.put(`${options}/${owner.id}`), gm.token).send({ ...owner.authoring, expectedRevision: owner.revision, choices }).expect(200);
  const caster = (name: string, metadata: PcCatalogMetadata = {}) => option({
    name, kind: 'class', description: 'Caster.', metadata: { spellcasting: casting, ...metadata },
  });
  const spells = '/api/dnd5e/spells';
  const spell = async (name: string, level = 1, source = 'TST') => ((await asToken(http.post(spells), gm.token).send({
    name, source, level, school: 'divination', ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
    range: 'Self', components: { v: true, s: false, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous', description: 'Rules.',
    classes: ['Wizard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
  } satisfies SpellCreateRequest).expect(201)).body as { spell: Spell }).spell.id;
  const onList = (id: number, ...optionIds: number[]) => asToken(http.put(`${spells}/${id}/lists`), gm.token).send({ optionIds }).expect(200);
  const hide = (id: number, kind: 'spell' | 'option', hidden = true) =>
    asToken(http.put(`${kind === 'spell' ? spells : options}/${id}/visibility`), gm.token).send(kind === 'spell' ? { hidden, scope: 'library' } : { hidden }).expect(200);
  const moveAway = async (id: number, kind: 'spell' | 'option') => {
    const other = await createCampaign(gm.user);
    await asToken(http.put(`${kind === 'spell' ? spells : options}/${id}/campaigns${scope}`), gm.token).send({ campaignIds: [other.id] }).expect(200);
  };
  const query = (filter: object) => asToken(http.get(spells + scope), player.token).query(filter);
  const grant = (toLevel: number) => asToken(http.post('/api/dnd5e/party-levels' + scope), gm.token)
    .send({ grants: [{ entityId: entity.templateId, toLevel }] }).expect(200);
  const list = async (entry: PcClass, build: PcBuild, extra: object = {}) => {
    const [listOptionId] = pcCastingListIds({ classes: [entry] });
    const response = await query({ listOptionId, listOwners: JSON.stringify(pcSpellListOwners(build, entry)), ...extra }).expect(200);
    return (response.body as { spells: Spell[] }).spells.map(row => row.id);
  };
  return { player, read, save, refuse, refresh, option, replaceChoices, caster, detail, spell, onList, hide, moveAway, query, list, grant };
}

function take(option: PcCatalogOptionDetail, build: PcBuild, classId?: PcClassId, selections?: PcFeatureChoice[]): PcAcquireRequest {
  const characterLevel = build.levels?.length || 1;
  const keys = resolveAcquirePlan(option, { build, characterLevel, classId, selections }).lines
    .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
  return { optionId: option.id, classId, selections, keys };
}

function level(sheet: PcSheet, option: PcCatalogOptionDetail, to: number, subclass?: PcCatalogOptionDetail): PcBuildSave {
  const id = `class-${option.id}` as PcClassId;
  const build = structuredClone(sheet.build);
  build.startingClassId ??= id;
  let entry = build.classes.find(row => row.id === id);
  if (!entry) {
    entry = { id, level: 0, origin: pcBuildOrigin(option), hitDie: 8 };
    build.classes.push(entry);
  }
  build.levels ??= [];
  for (let n = entry.level; n < to; n++) build.levels.push({ level: build.levels.length + 1, classId: id, spells: [] });
  entry.level = to;
  if (subclass) entry.subclass = pcBuildOrigin(subclass);
  const acquire = [take(option, build, id)];
  if (subclass) acquire.push(take(subclass, build, id));
  return { expectedRevision: sheet.revisions.build, build, acquire };
}

function pick(request: PcBuildSave, spellId: number, rank = 1, at = request.build.levels!.length): PcBuildSave {
  const build = structuredClone(request.build);
  const record = build.levels![at - 1];
  const entry = build.classes.find(row => row.id === record.classId)!;
  record.spells.push(spellId);
  let source = build.spellSources.find(row => row.classId === entry.id && !row.featureId);
  if (!source) {
    source = { id: `source-${entry.id}` as PcSpellSourceId, classId: entry.id, origin: { name: entry.origin.name, catalogId: entry.origin.catalogId }, spells: [] };
    build.spellSources.push(source);
  }
  source.spells.push({ id: `pick-${at}-${spellId}` as PcSpellId, spellId, name: 'Picked', level: rank, availability: 'learned' });
  return { ...request, build };
}

test('the player list unions live class memberships and selected packages, respecting campaign visibility and ordinary filters', async () => {
  const { caster, option, query, list, read, save, refuse, spell, onList, hide, moveAway } = await setup();
  const wizard = await caster('Wizard');
  const cleric = await caster('Cleric');
  const domain = await option({ kind: 'subclass', parentId: cleric.id, name: 'Light', description: 'Domain.' });
  const mark = await option({ kind: 'background', name: 'School', description: 'Pick one.', metadata: {
    groups: [{ id: 'school', label: 'School', alternatives: [{ id: 'sun', label: 'Sun' }, { id: 'moon', label: 'Moon' }] }],
    spellGroups: ['sun', 'moon'].map(id => ({ id, label: id, branch: { groupId: 'school', alternativeId: id } })),
    spellLists: [{ groupId: 'sun', classes: ['Wizard'], levels: [0, 1] }, { groupId: 'moon', sources: ['MOON'] }],
  } });
  const plain = await spell('Bless');
  const gmAdded = await spell('GM Light', 0);
  const moon = await spell('Moonbeam', 2, 'MOON');
  await onList(plain, cleric.id, wizard.id);
  await onList(gmAdded, wizard.id);
  await onList(await spell('Too High', 2), wizard.id);
  await onList(await spell('Domain Only'), domain.id);
  const request = level(await read(), cleric, 1, domain);
  const { build } = request;
  const entry = { ...build.classes[0], rules: { spellcasting: casting } };
  build.background = pcBuildOrigin(mark);
  expect(await list(entry, build)).toEqual([plain]);
  const choose = (key: string) => { build.background!.choices = [{ key: 'branch.school', selections: [{ key, label: key }] }]; };
  choose('moon');
  expect(await list(entry, build)).toEqual([plain, moon]);
  choose('sun');
  expect(await list(entry, build)).toEqual([gmAdded, plain]);
  expect(await list(entry, build, { source: 'MOON' })).toEqual([]);
  expect((await query({ listOptionId: cleric.id }).expect(200)).body.spells).toMatchObject([{ id: plain }]);
  for (const id of [wizard.id, mark.id, cleric.id]) {
    await hide(id, 'option');
    expect(await list(entry, build)).toEqual(id === cleric.id ? [] : [plain]);
    await hide(id, 'option', false);
  }
  const owner = pcSpellListOwners(build, entry)[0];
  for (const bad of ['bad', '{}', '[null]', ...[{ optionId: -1 }, { classLevel: 21 }, { branches: [null] }, { kind: 'species' }]
    .map(change => JSON.stringify([{ ...owner, ...change }]))]) {
    await query({ listOptionId: cleric.id, listOwners: bad }).expect(400);
  }
  await query({ listOwners: '[]' }).expect(400);
  // Submitted origin choices alone cannot grant a package. Only the acquisition's resolved answer counts.
  const withChoice = (key: string) => pick({ ...request, acquire: [...request.acquire!, take(mark, build, undefined, [
    { key: 'branch.school', selections: [{ key, label: key }] },
  ])] }, gmAdded, 0);
  await refuse(withChoice('moon'));
  const saved = await save(withChoice('sun'));
  expect(saved.build.spellSources[0].spells).toMatchObject([{ spellId: gmAdded, availability: 'learned' }]);
  await moveAway(wizard.id, 'option');
  expect(await list(entry, build)).toEqual([plain]);
  choose('moon');
  await moveAway(moon, 'spell');
  expect(await list(entry, build)).toEqual([plain]);
  await spell('Another Moon', 1, 'MOON');
  await moveAway(mark.id, 'option');
  expect(await list(entry, build)).toEqual([plain]);
});

test('Lorehold uses the exact printing first, and only absent PHB names can use an official XPHB spell', async () => {
  const { caster, detail, read, save, refuse, list, hide, spell, player } = await setup();
  const plan = buildPcCatalogImportPlan({
    classFiles: [], races: { race: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    backgrounds: { background: [{ name: 'Lorehold', source: 'SCC', additionalSpells: [{ expanded: { s1: [
      'identify', 'comprehend languages', 'alarm|tce', 'homebrew', 'hidden',
    ] } }] }] },
  });
  expect(plan.invalid).toEqual([]);
  await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false });
  const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT id FROM pc_catalog_options WHERE kind = 'background'");
  const lorehold = await detail(rows[0].id as number);
  const printing = async (name: string, source = 'XPHB') => {
    const { results } = await import5eToolsSpells([{
      name, source, level: 1, school: 'D', time: [{ number: 1, unit: 'action' }], components: { v: true },
      range: { type: 'point', distance: { type: 'feet', amount: 60 } }, duration: [{ type: 'instant' }], entries: ['Rules.'],
    }]);
    return results[0].spellId!;
  };
  const identify = await printing('Identify');
  const old = await printing('Comprehend Languages', 'PHB');
  const newer = await printing('Comprehend Languages');
  const otherBook = await printing('Alarm');
  const homebrew = await spell('Homebrew', 1, 'XPHB');
  const hidden = await printing('Hidden');
  await hide(hidden, 'spell');
  const cleric = await caster('Cleric');
  const start = level(await read(), cleric, 1);
  start.build.background = pcBuildOrigin(lorehold);
  const entry = { ...start.build.classes[0], rules: { spellcasting: casting } };
  expect(await list(entry, start.build)).toEqual([old, identify]);
  await hide(old, 'spell');
  expect(await list(entry, start.build)).toEqual([identify]);
  for (const id of [old, newer, otherBook, homebrew, hidden]) await refuse(pick(start, id));
  const saved = await save(pick(start, identify), player.token);
  expect(saved.build.spellSources).toMatchObject([{ classId: entry.id, spells: [{ spellId: identify, source: 'XPHB', availability: 'preparable' }] }]);
  expect(saved.play.preparedSpellIds).toEqual([]);
});

test('a lost background blocks new spells on direct and acquire saves but preserves marked picks through refresh, reload and Undo', async () => {
  const { caster, option, spell, read, save, refuse, refresh, list, hide } = await setup();
  const lorehold = await option({ kind: 'background', name: 'Lorehold', description: 'Magic.', metadata: expanded('Identify', 'Comprehend Languages') });
  const cleric = await caster('Cleric');
  const identify = await spell('Identify');
  const languages = await spell('Comprehend Languages');
  const one = level(await read(), cleric, 1);
  one.build.background = pcBuildOrigin(lorehold);
  const initial = await save(one);
  expect(initial.build.spellSources.flatMap(source => source.spells)).toEqual([]);
  expect(initial.build.pools).toEqual([]);
  const two = level(initial, cleric, 2);
  await refuse(pick(two, await spell('Unlisted')));
  await hide(lorehold.id, 'option');
  expect(await list(initial.build.classes[0], initial.build)).toEqual([]);
  await refuse(pick(two, identify));
  await hide(lorehold.id, 'option', false);
  const held = await save(pick(two, identify));
  const entry = held.build.classes[0];
  expect(pcSpellMarks(entry.origin).map(mark => mark.id)).toEqual([held.build.spellSources[0].spells[0].id]);
  const three = level(held, cleric, 3);
  delete three.build.background;
  await refuse(pick(three, languages));
  await refuse(pick({ ...three, acquire: undefined }, languages));
  const independent = { id: 'manual' as PcSpellSourceId, origin: { name: 'Manual' },
    spells: [{ id: 'other' as PcSpellId, name: 'Identify', level: 1, availability: 'learned' as const, spellId: identify }] };
  const removed = await save({ expectedRevision: held.revisions.build, build: { ...held.build, background: undefined,
    spellSources: [...held.build.spellSources, independent] } });
  await save({ expectedRevision: removed.revisions.build, build: removed.build });
  await refresh(entry, removed);
  const reloaded = await read();
  expect(reloaded.build.spellSources).toEqual(removed.build.spellSources);
  expect(reloaded.build.spellSources.map(row => row.spells[0].spellId)).toEqual([identify, identify]);
  expect(await list(entry, reloaded.build)).toEqual([]);
  const undo = resolveChangePlan(reloaded, { kind: 'removeLevels', fromLevel: 2 }, new Map([[cleric.id, cleric]]));
  const lowered = await save({ expectedRevision: reloaded.revisions.build, build: undo.build, entity: undo.entity });
  expect(lowered.build.spellSources.flatMap(source => source.spells.map(row => row.id))).toEqual(['other']);
  await refuse(pick(level(lowered, cleric, 2), identify));
});

test('Bard gains other lists at Bard 10 only, even when levelling several times beside a Warlock', async () => {
  const { caster, spell, onList, read, save, refuse, list } = await setup();
  const wizard = await caster('Wizard');
  const warlock = await caster('Warlock', { spellcasting: { ...casting, progression: 'pact', preparation: 'known' } });
  const bard = await caster('Bard', { spellGroups: [group], spellLists: [
    { groupId: group.id, classes: ['Wizard', 'Cleric', 'Druid'], levels: [1, 2, 3, 4, 5], level: 10 },
  ] });
  const shield = await spell('Shield');
  const sleep = await spell('Sleep');
  await onList(shield, wizard.id);
  await onList(sleep, wizard.id);
  const first = await save(level(await read(), warlock, 1));
  const ten = level(first, bard, 10);
  await refuse(pick(ten, shield, 1, 10));
  const nine = await save(level(first, bard, 9));
  expect(await list(nine.build.classes[1], nine.build)).toEqual([]);
  const saved = await save(pick(level(nine, bard, 10), shield));
  expect(await list(saved.build.classes[1], saved.build)).toEqual([shield, sleep]);
  expect(await list(saved.build.classes[0], saved.build)).toEqual([]);
  expect(saved.build.spellSources.find(source => source.classId === saved.build.classes[1].id)?.spells).toMatchObject([{ spellId: shield }]);
  await refuse(pick(level(saved, warlock, 2), sleep));
});

test('a feat widens both the Wizard book and Cleric list without raising rank limits or widening Savant and own-list awards', async () => {
  const { caster, option, spell, onList, read, save, refuse, list } = await setup();
  const wizard = await caster('Wizard', { spellcasting: { ...casting, bookByLevel: [6, 2, 2], allowLowerBookLevels: true } });
  const cleric = await caster('Cleric');
  const feat = await option({ kind: 'feat', name: 'Mark', description: 'Magic.', metadata: expanded('Identify', 'Languages', 'Thoughts') });
  const identify = await spell('Identify');
  const languages = await spell('Languages');
  const thoughts = await spell('Thoughts', 2);
  const first = level(await read(), wizard, 1);
  first.acquire!.push(take(feat, first.build));
  await refuse(pick(first, thoughts, 2));
  const book = await save(pick(first, identify));
  expect(book.build.spellSources[0].spells).toMatchObject([{ spellId: identify, availability: 'preparable', inSpellbook: true }]);
  const second = level(book, cleric, 1);
  await refuse(pick(second, thoughts, 2));
  const both = await save(pick(second, languages));
  for (const entry of both.build.classes) expect(await list(entry, both.build)).toEqual([identify, languages, thoughts]);
  expect(both.build.spellSources[1].spells).toMatchObject([{ spellId: languages, availability: 'preparable' }]);
  const third = level(both, wizard, 2);
  third.build.features = [];
  await refuse(pick(third, languages));
  const boon = await option({ kind: 'feat', name: 'Boon', description: 'Magic.', choices: [
    { kind: 'spell', key: 'own', label: 'Own list', count: 1, filter: { ownList: true } },
  ] });
  const answer = (key: string) => [{ key, selections: [{ key: 'new', spellId: thoughts, label: 'Thoughts' }] }];
  const own = { build: both.build, expectedRevision: both.revisions.build, acquire: [take(boon, both.build, undefined, answer('own'))] };
  await refuse(own);
  const diviner = await option({ kind: 'subclass', parentId: wizard.id, name: 'Diviner', description: 'Savant.', choices: [
    { kind: 'spell', key: 'savant', label: 'Savant', destination: 'book', count: 1, level: 3,
      filter: { levels: [1, 2], schools: ['divination'], classes: ['Wizard'] } },
  ] });
  const award = level(both, wizard, 3, diviner);
  award.acquire![1] = take(diviner, award.build, both.build.classes[0].id, answer('savant'));
  await refuse(award);
  await onList(thoughts, wizard.id);
  const accepted = await save(award);
  expect(accepted.build.spellSources[0].spells.map(row => row.spellId)).toEqual([identify, thoughts]);
});

test.each([['Fighter', 'Eldritch Knight'], ['Rogue', 'Arcane Trickster']])('%s uses Wizard memberships only through its casting subclass at the reached rank', async (name, sub) => {
  const { caster, option, spell, onList, read, save, refuse, list } = await setup();
  const wizard = await caster('Wizard');
  const base = await option({ kind: 'class', name, description: 'Martial.' });
  const subclass = await option({ kind: 'subclass', name: sub, description: 'Magic.', parentId: base.id, metadata: {
    spellcasting: { ...casting, progression: 'third', preparation: 'known' },
    spellGroups: [group], spellLists: [{ groupId: group.id, classes: ['Wizard'] }],
    ...(name === 'Rogue' ? { spellSuggestions: [{ name: 'Mage Hand', source: 'TST', mode: 'known', spellGrant: { groupId: group.id } }] } : {}),
  } });
  const light = await spell('GM Light', 0);
  const shield = await spell('Shield');
  const misty = await spell('Misty Step', 2);
  const mageHand = await spell('Mage Hand', 0);
  for (const id of [light, shield, misty, mageHand]) await onList(id, wizard.id);
  const bless = await spell('Bless');
  await onList(bless, (await caster('Cleric')).id);
  const three = level(await read(), base, 3, subclass);
  await refuse(pick(three, bless));
  await refuse(pick(three, misty, 2));
  const saved = await save(pick(pick(three, light, 0), shield));
  expect(await list(saved.build.classes[0], saved.build)).toEqual([light, mageHand, shield, misty]);
  const learned = saved.build.spellSources.flatMap(source => source.spells);
  expect(learned.map(row => row.spellId)).toEqual(expect.arrayContaining([light, shield]));
  expect(learned.filter(row => row.spellId === mageHand)).toHaveLength(name === 'Rogue' ? 1 : 0);
  await refuse(pick(level(saved, base, 6), misty, 2));
  const seven = await save(pick(level(saved, base, 7), misty, 2));
  expect(seven.build.spellSources[0].spells).toContainEqual(expect.objectContaining({ spellId: misty, availability: 'learned' }));
});

test('a borrowed subclass keeps its list and takes new picks after its class is hidden', async () => {
  const { caster, option, spell, onList, hide, read, save, list, grant, player: { token: playerToken } } = await setup();
  const wizard = await caster('Wizard');
  const fighter = await option({ kind: 'class', name: 'Fighter', description: 'Martial.' });
  const warrior = await option({ kind: 'class', name: 'Warrior', description: 'Martial.',
    references: [{ relation: 'mention', optionId: fighter.id, grantsSubclass: true }] });
  const knight = await option({ kind: 'subclass', name: 'Eldritch Knight', description: 'Magic.', parentId: fighter.id, metadata: {
    spellcasting: { ...casting, progression: 'third', preparation: 'known' },
    spellGroups: [group], spellLists: [{ groupId: group.id, classes: ['Wizard'] }],
  } });
  const [shield, jump] = [await spell('Shield'), await spell('Jump')];
  for (const id of [shield, jump]) await onList(id, wizard.id);
  const taken = await save(pick(level(await read(), warrior, 3, knight), shield));

  await hide(warrior.id, 'option');
  const seen = await read();
  expect(seen.build.classes[0].origin.catalogId).toBeUndefined();
  expect(await list(seen.build.classes[0], seen.build)).toEqual(expect.arrayContaining([shield, jump]));
  // The class's own link, as the GM's sheet has it.
  expect(await list(taken.build.classes[0], taken.build)).toEqual(expect.arrayContaining([shield, jump]));

  await grant(4);
  // The player levels from their own sheet, which no longer links the class.
  const own = await read();
  const raised = structuredClone(own.build);
  raised.classes[0].level = 4;
  raised.levels!.push({ level: 4, classId: raised.classes[0].id, spells: [] });
  const saved = await save(pick({ expectedRevision: own.revisions.build, build: raised }, jump), playerToken);
  expect(saved.build.spellSources.flatMap(source => source.spells.map(row => row.spellId))).toEqual([shield, jump]);
  expect(saved.build.classes[0].origin.catalogId).toBeUndefined();
  const asGm = await save({ expectedRevision: saved.revisions.build, build: (await read(true)).build });
  expect(asGm.build.classes[0].origin.catalogId).toBe(warrior.id);
});

test('menus narrowed by a re-import keep the picks already held, and Spell Sniper takes only its list of attack cantrips', async () => {
  const { read, save, refuse, detail, spell } = await setup();
  const weapon = (name: string, type: string) => ({ name, source: 'XPHB', type, weaponCategory: 'martial', mastery: ['Topple|XPHB'] });
  const shot = (name: string, source: string) => ({ name, source, featureType: ['AS'], entries: [`${name}.`] });
  const plan = buildPcCatalogImportPlan({
    classFiles: [
      { file: 'class/class-barbarian.json', data: { class: [{ name: 'Barbarian', source: 'XPHB', hd: { number: 1, faces: 8 }, itemMasteriesProgression: { 1: 2 } }] } },
      { file: 'class/class-fighter.json', data: {
        class: [{ name: 'Fighter', source: 'XPHB', hd: { number: 1, faces: 8 } }],
        subclass: [{ name: 'Arcane Archer', shortName: 'Arcane Archer', source: 'AU', className: 'Fighter', classSource: 'XPHB',
          optionalfeatureProgression: [{ name: 'Arcane Shots', featureType: ['AS'], progression: { 3: 2 } }] }],
      } },
    ],
    races: { race: [] }, backgrounds: { background: [] }, items: { item: [] },
    itemsBase: { baseitem: [weapon('Handaxe', 'M|XPHB'), weapon('Javelin', 'M|XPHB'), weapon('Longbow', 'R|XPHB')] },
    optionalFeatures: { optionalfeature: [shot('Banishing Arrow', 'XGE'), shot('Banishing Shot', 'AU')] },
    feats: { feat: [{ name: 'Spell Sniper', source: 'PHB', entries: ['Snipe.'], additionalSpells: [
      { name: 'Wizard Spells', ability: 'int', known: { _: [{ choose: 'level=0|class=Wizard|spell attack=m;r;o', count: 1 }] } },
      { name: 'Warlock Spells', ability: 'cha', known: { _: [{ choose: 'level=0|class=Warlock|spell attack=m;r;o', count: 1 }] } },
    ] }] },
  }, createSourceFilter({ exclude: [], includeReprinted: true }));
  // What an import before these menus wrote: every weapon kind, both books' shots and a typed cantrip.
  const older = structuredClone(plan);
  for (const row of older.rows) {
    for (const choice of row.content.choices) {
      if (choice.kind === 'proficiency' && choice.mastery) choice.values = [...choice.values, { label: 'Longbow', value: 'weapon:longbow' }];
      if (choice.kind === 'optionalFeature') delete choice.filter.sources;
    }
    row.content.choices = row.content.choices.map(choice => choice.kind !== 'spell' ? choice
      : { kind: 'manual', key: choice.key, label: choice.label, text: 'Use the rules.', branch: choice.branch });
  }
  const upsert = async (next: typeof plan) => expect((await import5eToolsPcCatalog(next, {
    revision: 'menus', mode: 'upsert', continueOnError: false, force: false,
  })).failed).toEqual([]);
  await upsert(older);
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, name FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL');
  const named = (name: string) => detail(rows.find(row => row.name === name)!.id);
  const barbarian = await named('Barbarian');
  const fighter = await named('Fighter');
  const archer = await named('Arcane Archer');
  const answer = (key: string, label: string, pickKey: string, extra: object = {}) => ({ key, selections: [{ key: pickKey, label, ...extra }] });
  const mastery = answer('weapon-mastery-1', 'Longbow', 'weapon:longbow');
  const raging = level(await read(), barbarian, 1);
  raging.acquire = [take(barbarian, raging.build, raging.build.classes[0].id, [mastery])];
  const first = await save(raging);
  const arrow = await named('Banishing Arrow');
  const shots = answer('optionalfeatureProgression-1-3', arrow.name, `new-${arrow.id}`, { catalogId: arrow.id });
  const archery = level(first, fighter, 3, archer);
  archery.acquire = [take(fighter, archery.build, archery.build.classes[1].id), take(archer, archery.build, archery.build.classes[1].id, [shots])];
  const held = await save(archery);
  const answers = (sheet: PcSheet) => sheet.build.classes.flatMap(entry => [...entry.origin.choices ?? [], ...entry.subclass?.choices ?? []]);
  expect(answers(held).flatMap(entry => entry.selections.map(row => row.label))).toEqual(['Longbow', 'Banishing Arrow']);

  let sniper = await named('Spell Sniper');
  const cantrip = sniper.choices.find(choice => choice.key.includes('wizard'))!;
  const fireBolt = await spell('Fire Bolt', 0, 'PHB');
  const sacredFlame = await spell('Sacred Flame', 0, 'PHB');
  const snipe = (sheet: PcSheet, label: string, spellId?: number, name = 'sniper'): PcBuildSave => {
    const selections = [
      answer('branch.spell-package', 'Wizard Spells', 'spells-named-wizard-spells'),
      answer(cantrip.key, label, `pick-${name}`, spellId ? { spellId } : {}),
    ];
    const id = `feature-${name}` as PcBuild['features'][number]['id'];
    const build = { ...sheet.build, features: [...sheet.build.features, {
      id, category: 'feat' as const, source: { name: sniper.name, catalogId: sniper.id }, name: sniper.name, choices: selections, paragraphs: [],
    }] };
    const keys = resolveAcquirePlan(sniper, { build, characterLevel: 4, featureId: id, selections }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    return { expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: sniper.id, featureId: id, keys }] };
  };
  const typed = await save(snipe(held, 'Fire Bolt, by hand', undefined, 'typed'));

  await upsert(plan);
  sniper = await named('Spell Sniper');
  expect((await named('Barbarian')).choices).toMatchObject([{ values: [{ value: 'weapon:handaxe' }, { value: 'weapon:javelin' }] }]);
  expect((await named('Arcane Archer')).choices).toMatchObject([{ filter: { sources: ['AU'] } }]);
  const resaved = await save({ expectedRevision: typed.revisions.build, build: { ...typed.build, training: { ...typed.build.training, tools: ['Lute'] } } });
  expect(answers(resaved)).toEqual(answers(held));
  expect(resaved.build.features).toEqual(typed.build.features);
  expect((await read()).build.classes).toEqual(resaved.build.classes);

  await refuse(snipe(resaved, 'Sacred Flame', sacredFlame));
  const sniped = await save(snipe(resaved, 'Fire Bolt', fireBolt));
  expect(sniped.build.spellSources.find(source => source.featureId === 'feature-sniper')).toMatchObject({ ability: 'int', spells: [{ spellId: fireBolt }] });
});

test('Divine Soul widens only its parent class and never contributes its whole subclass list or fixed spells', async () => {
  const { caster, option, spell, onList, read, save, refuse, list } = await setup();
  const sorcerer = await caster('Sorcerer');
  const wizard = await caster('Wizard');
  const cleric = await caster('Cleric');
  const soul = await option({ kind: 'subclass', name: 'Divine Soul', parentId: sorcerer.id, description: 'Magic.', metadata: {
    spellGroups: [group], spellLists: [{ groupId: group.id, classes: ['Cleric'] }],
    spellSuggestions: [{ name: 'Fixed', source: 'TST', mode: 'prepared', spellGrant: { groupId: group.id } }],
  } });
  const bless = await spell('Bless');
  const sleep = await spell('Sleep');
  const fixed = await spell('Fixed');
  await onList(bless, cleric.id);
  await onList(sleep, sorcerer.id);
  await onList(fixed, soul.id);
  const initial = await read();
  const wrong = level(initial, wizard, 1);
  wrong.build.classes[0].subclass = pcBuildOrigin(soul);
  await refuse(pick(wrong, bless));
  const request = level(initial, sorcerer, 1);
  request.build.classes[0].subclass = pcBuildOrigin(soul);
  await refuse(pick(request, fixed));
  const held = await save(pick(request, bless));
  expect(await list(held.build.classes[0], held.build)).toEqual([bless, sleep]);
  const next = level(held, sorcerer, 2);
  delete next.build.classes[0].subclass;
  const cure = await spell('Cure');
  await onList(cure, cleric.id);
  await refuse(pick(next, cure));
  const saved = await save(pick(next, sleep));
  expect(saved.build.spellSources[0].spells.map(row => row.spellId)).toEqual([bless, sleep]);
});

async function lineageFixture(races: unknown) {
  const api = await setup();
  const plan = buildPcCatalogImportPlan({
    classFiles: [], backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    races,
  }, createSourceFilter({ exclude: [], includeReprinted: true }));
  expect(plan.invalid).toEqual([]);
  expect((await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false })).failed).toEqual([]);
  const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, name FROM pc_catalog_options');
  const byName = (name: string) => api.detail(rows.find(row => row.name === name)!.id as number);
  const answer = (lineage: PcCatalogOptionDetail) => [{
    key: 'lineage', selections: [{ key: `new-${lineage.id}`, label: lineage.name, catalogId: lineage.id }],
  }];
  return { ...api, byName, answer };
}

async function wardingFixture() {
  const api = await lineageFixture({
    race: [{ name: 'Dwarf', source: 'PHB', entries: ['Dwarf.'] }, { name: 'Elf', source: 'PHB', entries: ['Elf.'] }],
    subrace: [
      { name: 'Hill', source: 'PHB', raceName: 'Dwarf', raceSource: 'PHB', entries: ['Hill.'] },
      { name: 'Mark of Warding', source: 'ERLW', raceName: 'Dwarf', raceSource: 'PHB', entries: ['Warding.'],
        additionalSpells: [{ ability: 'int', known: { 1: ['alarm', 'mage armor'] }, expanded: { s1: ['alarm', 'armor of agathys'], s2: ['knock'] } }] },
    ],
  });
  const { byName, answer } = api;
  const dwarf = await byName('Dwarf');
  const warding = await byName('Mark of Warding');
  const hill = await byName('Hill');
  const elf = await byName('Elf');
  const alarm = await api.spell('Alarm', 1, 'PHB');
  const mageArmor = await api.spell('Mage Armor', 1, 'PHB');
  const armor = await api.spell('Armor of Agathys', 1, 'PHB');
  const knock = await api.spell('Knock', 2, 'PHB');
  const cleric = await api.caster('Cleric');
  const initial = await api.read();
  const build = { ...initial.build, species: pcBuildOrigin(dwarf) };
  const marked = await api.save({ expectedRevision: initial.revisions.build, build,
    acquire: [take(dwarf, build, undefined, answer(warding)), take(warding, build)] }, api.player.token);
  return { ...api, marked, cleric, dwarf, elf, warding, hill, alarm, mageArmor, armor, knock };
}

test('Warding offers ordinary class picks alongside its known grants and keeps held copies after replacement', async () => {
  const { marked, cleric, dwarf, hill, answer, alarm, mageArmor, armor, knock, read, list, save, refuse, refresh, caster } = await wardingFixture();
  expect(marked.build.spellSources.flatMap(source => source.spells.map(row => row.spellId))).toEqual([alarm, mageArmor]);
  const first = level(marked, cleric, 1);
  const entry = { ...first.build.classes[0], rules: { spellcasting: casting } };
  // The index returns all ranks. The Level chooser and save enforce the class's rank.
  expect(await list(entry, marked.build)).toEqual([alarm, armor, knock]);
  await refuse(pick(first, knock, 2));
  await refuse(pick(first, mageArmor));
  const held = await save(pick(first, armor));
  const source = held.build.spellSources.find(row => row.classId === entry.id)!;
  expect(source.spells).toMatchObject([{ spellId: armor, availability: 'preparable' }]);
  expect(pcSpellMarks(held.build.classes[0].origin).map(mark => mark.id)).toEqual([source.spells[0].id]);
  const wizard = await caster('Wizard');
  const both = await save(pick(level(held, wizard, 1), armor));
  expect(await list(both.build.classes[1], both.build)).toEqual([alarm, armor, knock]);
  const next = level(both, cleric, 3);
  next.acquire!.push(take(dwarf, next.build, undefined, answer(hill)));
  await refuse(pick(next, knock, 2));
  const replaced = await save(next);
  expect(replaced.build.species?.choices?.[0].selections[0].catalogId).toBe(hill.id);
  expect(await list(replaced.build.classes[0], replaced.build)).toEqual([]);
  await refresh(replaced.build.classes[0], replaced);
  const reloaded = await read();
  expect(reloaded.build.spellSources.filter(row => row.classId).map(row => row.spells.map(spell => spell.spellId))).toEqual([[armor], [armor]]);
  expect(pcSpellMarks(reloaded.build.classes[0].origin).map(mark => mark.id)).toEqual([source.spells[0].id]);
});

test('a hidden, unrelated, stale or mismatched lineage cannot qualify new picks or change a refused save', async () => {
  const { marked, cleric, dwarf, elf, warding, hill, answer, armor, knock, list, save, refuse, hide, query, replaceChoices, option, detail } = await wardingFixture();
  const initial = await save(level(marked, cleric, 1));
  expect(initial.build.spellSources.find(row => row.classId)?.spells).toEqual([]);
  const second = level(initial, cleric, 2);
  const entry = second.build.classes[0];
  await query({ listOptionId: cleric.id, listOwners: JSON.stringify([{ kind: 'lineage', optionId: warding.id, classLevel: 1 }]) }).expect(400);
  for (const id of [warding.id, dwarf.id]) {
    await hide(id, 'option');
    expect(await list(entry, second.build)).toEqual([]);
    await refuse(pick(second, armor));
    await hide(id, 'option', false);
  }
  const { build } = second;
  const offersMark = [{ kind: 'lineage' as const, key: 'lineage', label: 'Lineage', count: 1, optionIds: [warding.id] }];
  // A visible choice cannot make the Dwarf's Mark belong to an Elf.
  await replaceChoices(elf, offersMark);
  const unrelated = build.features.map(feature => ({ ...feature, from: undefined }));
  for (const preview of [
    { ...build, species: pcBuildOrigin(elf) },
    { ...build, species: { ...pcBuildOrigin(dwarf), choices: answer(hill) } },
    { ...build, species: pcBuildOrigin(dwarf), features: unrelated, lineage: 'Mark of Warding' },
    { ...build, species: undefined, features: [] },
  ]) expect(await list(entry, preview)).toEqual([]);
  await refuse(pick({ ...second, build: { ...build, species: undefined, features: unrelated, lineage: 'Mark of Warding' } }, armor));
  const cleared = { ...build, features: [], spellSources: build.spellSources.filter(source => source.classId) };
  for (const acquire of [undefined, second.acquire]) await refuse(pick({ ...second, build: cleared, acquire }, armor));
  await refuse(pick({ ...second, build: { ...build, species: pcBuildOrigin(elf) } }, armor));
  // The link on the child is not sufficient after the species stops offering it.
  await replaceChoices(dwarf, []);
  expect(await list(entry, build)).toEqual([]);
  await refuse(pick({ ...second, acquire: undefined }, armor));
  await replaceChoices(await detail(dwarf.id), offersMark);
  const accepted = await save(pick({ ...second, acquire: undefined }, armor));
  expect(accepted.build.spellSources.find(row => row.classId === entry.id)?.spells).toMatchObject([{ spellId: armor }]);
  const feat = await option({ kind: 'feat', name: 'Mark of Warding', source: 'EFA', description: 'Magic.',
    metadata: { spellGroups: [group], spellSuggestions: [{ name: 'Knock', source: 'PHB', mode: 'expanded', spellGrant: { groupId: group.id } }] } });
  const third = level(accepted, cleric, 3);
  third.build.features = [];
  third.build.spellSources = third.build.spellSources.filter(source => source.classId);
  await refuse(pick(third, knock, 2));
  third.acquire!.push(take(feat, third.build));
  const independent = await save(pick(third, knock, 2));
  expect(await list(independent.build.classes[0], independent.build)).toEqual([knock]);
});

test.each([
  { choice: 'Draconblood (Black)', eligible: true },
  { choice: 'Ravenite', eligible: false },
])('a nested $choice pick requires Draconblood as its immediate parent in the list and on save', async ({ choice, eligible }) => {
  // Real subrace version shape with a synthetic list addition on each candidate.
  const additionalSpells = [{ expanded: { s1: ['shield'] } }];
  const { byName, answer, replaceChoices, detail, read, save, refuse, player, caster, spell, list } = await lineageFixture({
    race: [{ name: 'Dragonborn', source: 'PHB', entries: ['Dragonborn.'] }],
    subrace: [
      { name: 'Draconblood', source: 'EGW', raceName: 'Dragonborn', raceSource: 'PHB', entries: ['Draconblood.'],
        _versions: [{ name: 'Draconblood (Black)', source: 'EGW', additionalSpells }] },
      { name: 'Ravenite', source: 'EGW', raceName: 'Dragonborn', raceSource: 'PHB', entries: ['Ravenite.'], additionalSpells },
    ],
  });
  const species = await byName('Dragonborn');
  let parent = await byName('Draconblood');
  const child = await byName(choice);
  if (!eligible) {
    // Offering a sibling as a variant leaves its own parent link pointing at the root species.
    await replaceChoices(parent, [{ kind: 'lineage', key: 'lineage', label: 'Variant', count: 1, optionIds: [child.id] }]);
    parent = await detail(parent.id);
  }
  const shield = await spell('Shield', 1, 'PHB');
  const initial = await read();
  const build = { ...initial.build, species: pcBuildOrigin(species) };
  const nested = await save({ expectedRevision: initial.revisions.build, build, acquire: [
    take(species, build, undefined, answer(parent)), take(parent, build, undefined, answer(child)), take(child, build),
  ] }, player.token);
  const first = level(nested, await caster('Cleric'), 1);
  const entry = { ...first.build.classes[0], rules: { spellcasting: casting } };
  expect(await list(entry, nested.build)).toEqual(eligible ? [shield] : []);
  if (!eligible) return refuse(pick(first, shield));
  const saved = await save(pick(first, shield));
  const source = saved.build.spellSources.find(row => row.classId === entry.id);
  expect(source?.spells).toMatchObject([{ spellId: shield, availability: 'preparable' }]);
});

test('granted spells and open class awards leave the class its own picks through save, reload, Undo and re-level', async () => {
  const { caster, option, spell, onList, read, save, refuse, detail } = await setup();
  const known = { ability: 'cha', progression: 'full', preparation: 'known', cantripsByLevel: [1, 1, 1, 2], countByLevel: [1, 2, 3, 4] } satisfies PcCatalogMetadata['spellcasting'];
  const secret = { kind: 'spell' as const, key: 'spells-named-secrets-known-4-1', label: 'Secrets', count: 1, level: 4, mode: 'known' as const, filter: {} };
  const bard = await detail((await caster('Bard', { spellcasting: known })).id);
  const singer = await option({ kind: 'class', name: 'Singer', description: 'Magic.', metadata: { spellcasting: known, hitDie: { count: 1, faces: 8 } }, choices: [secret] });
  const grant = { id: 'gift', label: 'Gift' };
  const lore = await option({ kind: 'subclass', parentId: singer.id, name: 'Lore', description: 'Gifts.', metadata: {
    spellGroups: [grant],
    spellSuggestions: ['Gift Light', 'Gift Ward'].map(name => ({ name, source: 'TST', mode: 'known', spellGrant: { groupId: grant.id } })),
  } });
  await spell('Gift Light', 0);
  await spell('Gift Ward');
  const cantrips = [await spell('Own One', 0), await spell('Own Two', 0)];
  const spells: number[] = [];
  for (const name of ['First', 'Second', 'Third', 'Fourth', 'Fifth']) spells.push(await spell(name));
  for (const id of [...cantrips, ...spells]) await onList(id, singer.id, bard.id);

  const one = await save(pick(pick(level(await read(), singer, 1), cantrips[0], 0), spells[0]));
  const two = await save(pick(level(one, singer, 2, lore), spells[1]));
  const three = await save(pick(level(two, singer, 3), spells[2]));
  // Level 4: a second cantrip beside the granted one, and no ordinary spell while the award takes the table's new place.
  const four = (spellId: number) => {
    const request = level(three, singer, 4);
    request.acquire = [take(singer, request.build, request.build.classes[0].id, [
      { key: secret.key, selections: [{ key: 'secret', label: 'Fifth', spellId }] },
    ])];
    return pick(request, cantrips[1], 0);
  };
  await refuse(pick(four(spells[4]), spells[3]));
  const saved = await save(four(spells[4]));
  const held = (sheet: PcSheet) => sheet.build.spellSources.find(source => !source.featureId)!.spells.map(row => row.spellId).sort();
  expect(held(await read())).toEqual(held(saved));
  expect(held(saved)).toEqual(expect.arrayContaining([...cantrips, spells[4]]));
  expect(saved.calculated.spellPreparation[0]).toMatchObject({ count: 4, limit: 4 });

  const undo = resolveChangePlan(saved, { kind: 'removeLevels', fromLevel: 4 }, new Map([[singer.id, singer], [lore.id, lore]]));
  const lowered = await save({ expectedRevision: saved.revisions.build, build: undo.build, entity: undo.entity });
  expect(held(lowered)).toEqual(held(three));
  // Left open, the award's place may still be filled: the table is not exceeded.
  const open = await save(pick(pick(level(lowered, singer, 4), cantrips[1], 0), spells[3]));
  expect(open.calculated.spellPreparation[0]).toMatchObject({ count: 4, limit: 4 });
});
