import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcOrigin, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { pcBuildOrigin, pcBuildOrigins, resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { pcBuilderRealInputs } from '../../fixtures/5eToolsPcBuilder.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

// Step 10-r7: a class's, subclass's, species' or background's answers are stored on it by the build save, with the choice
// key each answers; a feature acquired for a choice names it; a level record names its spells. On the real XPHB Elf.

/** A plain skill answer as the server stores it, with the destination it accepted the picks into (02-R15). */
const accepted = (key: string, label: string): PcFeatureChoice => ({ key: 'skill-1', category: 'skill', selections: [{ key, label }] });

async function setup() {
  const plan = buildPcCatalogImportPlan(pcBuilderRealInputs(), createSourceFilter({ only: ['XPHB', 'SCAG'] }));
  expect((await import5eToolsPcCatalog(plan, { revision: 'stored-answers', mode: 'upsert', continueOnError: false, force: false })).failed).toEqual([]);
  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, kind, name FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL');
  const detail = async (kind: string, name: string) => {
    const row = rows.find(entry => entry.kind === kind && entry.name === name);
    if (!row) throw new Error(`Missing ${kind} ${name}`);
    return (await asToken(http.get(`/api/dnd5e/pc-options/${row.id}?campaignId=${campaign.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
  };
  const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
    name: 'Sylwen', size: 'medium', ac: 12, hp: 8, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 15, wis: 13, cha: 10 },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
  const read = async (token = gm.token) => (await asToken(http.get(url()), token).expect(200)).body as PcSheet;
  const save = async (body: object, token = gm.token) => {
    const response = await asToken(http.put(url('/build')), token).send(body);
    expect(response.body.details ?? []).toEqual([]);
    expect(response.status).toBe(200);
    return response.body as PcSheet;
  };
  const stored = async () => {
    const [found] = await dnd5ePool.execute<RowDataPacket[]>('SELECT build FROM dnd5e.pc_sheets WHERE entity_id = ?', [id]);
    const build = found[0].build as PcBuild | string;
    return (typeof build === 'string' ? JSON.parse(build) : build) as PcBuild;
  };
  /** An acquire request as the client sends it: the answers and every ticked line they reach. */
  const request = (option: PcCatalogOptionDetail, sheet: PcSheet, build: PcBuild, selections: PcFeatureChoice[], featureId?: string): PcAcquireRequest => ({
    optionId: option.id, selections, ...(featureId ? { featureId: featureId as PcBuild['features'][number]['id'] } : {}),
    keys: resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, selections, ...(featureId ? { featureId: featureId as PcBuild['features'][number]['id'] } : {}) })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
  });
  const elf = await detail('species', 'Elf');
  const highElf = await detail('lineage', 'Elf – High Elf Lineage');
  const lineage: PcFeatureChoice = { key: 'lineage', selections: [{ key: `new-${highElf.id}`, label: highElf.name, catalogId: highElf.id }] };
  const skill = (key: string, label: string): PcFeatureChoice => ({ key: 'skill-1', selections: [{ key, label }] });
  /** The Elf taken at Origin with the High Elf lineage and Perception. */
  const elfTaken = async () => {
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(elf) };
    return save({ expectedRevision: first.revisions.build, build, acquire: [request(elf, first, build, [lineage, skill('perception', 'Perception')])] });
  };
  const hide = (option: PcCatalogOptionDetail) => asToken(http.put(`/api/dnd5e/pc-options/${option.id}/visibility`), gm.token).send({ hidden: true }).expect(200);
  const command = (body: object) => asToken(http.post(url('/commands')), gm.token).send(body);
  return { id, gm, player, read, save, stored, request, detail, command, elf, highElf, lineage, skill, elfTaken, hide };
}

describe('answers stored on the origin they answer', () => {
  test('survive a save and a reload, a second answer replaces only its own key, and the lineage feature names its choice', async () => {
    const { read, save, stored, request, elf, highElf, skill, elfTaken } = await setup();
    const taken = await elfTaken();
    const expectedLineage = { key: 'lineage', selections: [expect.objectContaining({ label: highElf.name, catalogId: highElf.id })] };
    expect((await stored()).species?.choices).toEqual([expectedLineage, accepted('perception', 'Perception')]);
    expect((await read()).build.species?.choices).toEqual((await stored()).species?.choices);
    expect((await stored()).features.find(feature => feature.source.catalogId === highElf.id)?.from).toEqual({ ref: 'species', choice: 'lineage' });

    await save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [request(elf, taken, taken.build, [skill('insight', 'Insight')])] });
    expect((await stored()).species?.choices).toEqual([expectedLineage, accepted('insight', 'Insight')]);
  });

  test('removing the origin removes its answers and the feature\'s link; taking it again starts with none stored', async () => {
    const { save, stored, elf, highElf, elfTaken } = await setup();
    const taken = await elfTaken();
    const removed = await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, species: undefined } });
    expect((await stored()).species).toBeUndefined();
    expect((await stored()).features.find(feature => feature.source.catalogId === highElf.id)).not.toHaveProperty('from');

    await save({ expectedRevision: removed.revisions.build, build: { ...removed.build, species: pcBuildOrigin(elf) } });
    expect((await stored()).species?.choices).toEqual([]);
  });

  test('the client cannot write them: a sent answer or link that no acquire gave is replaced by what is stored', async () => {
    const { save, stored, highElf, elfTaken } = await setup();
    const taken = await elfTaken();
    const forged = {
      ...taken.build,
      species: { ...taken.build.species!, choices: [{ key: 'skill-1', selections: [{ key: 'arcana', label: 'Arcana' }] }] },
      features: taken.build.features.map(feature => feature.source.catalogId === highElf.id ? { ...feature, from: { ref: 'background', choice: 'feat' } } : feature),
    };
    await save({ expectedRevision: taken.revisions.build, build: forged });
    const after = await stored();
    expect(after.species?.choices?.find(choice => choice.key === 'skill-1')?.selections).toEqual([{ key: 'perception', label: 'Perception' }]);
    expect(after.features.find(feature => feature.source.catalogId === highElf.id)?.from).toEqual({ ref: 'species', choice: 'lineage' });
  });

  test('a player\'s read leaves a hidden lineage\'s link out of the stored answer, and saving the read back keeps the stored link', async () => {
    const { player, read, save, stored, highElf, elfTaken, hide } = await setup();
    await elfTaken();
    await hide(highElf);
    const seen = await read(player.token);
    const pick = seen.build.species?.choices?.find(choice => choice.key === 'lineage')?.selections[0];
    expect(pick).toMatchObject({ label: highElf.name });
    expect(pick).not.toHaveProperty('catalogId');

    await save({ expectedRevision: seen.revisions.build, build: seen.build }, player.token);
    expect((await stored()).species?.choices?.find(choice => choice.key === 'lineage')?.selections[0]).toMatchObject({ catalogId: highElf.id });
    expect((await stored()).features.find(feature => feature.source.catalogId === highElf.id)?.from).toEqual({ ref: 'species', choice: 'lineage' });
  });

  // 10r7-R1: an answer is what the origin's choice gave, so a pick the build no longer holds no longer answers it.
  test('a feature acquired for a choice and then removed reopens that choice: the Human\'s feat and the Elf\'s lineage, other answers kept', async () => {
    const { read, save, stored, request, detail, highElf, skill, elfTaken } = await setup();
    const taken = await elfTaken();
    // Removed in the Features tab: the lineage feature goes, its answer with it; the skill answer stays.
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: taken.build.features.filter(feature => feature.source.catalogId !== highElf.id) } });
    expect((await stored()).species?.choices).toEqual([accepted('perception', 'Perception')]);

    const human = await detail('species', 'Human');
    const alert = await detail('feat', 'Alert');
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(human) };
    const feat: PcFeatureChoice = { key: 'feats-1', selections: [{ key: `new-${alert.id}`, label: alert.name, catalogId: alert.id }] };
    const withHuman = await save({ expectedRevision: first.revisions.build, build, acquire: [request(human, first, build, [skill('insight', 'Insight'), feat])] });
    const held = withHuman.build.features.find(feature => feature.source.catalogId === alert.id);
    expect(held?.from).toEqual({ ref: 'species', choice: 'feats-1' });
    expect((await stored()).species?.choices?.map(choice => choice.key)).toEqual(['skill-1', 'feats-1']);

    await save({ expectedRevision: withHuman.revisions.build, build: { ...withHuman.build, features: withHuman.build.features.filter(feature => feature !== held) } });
    expect((await stored()).species?.choices).toEqual([accepted('insight', 'Insight')]);
    expect((await read()).build.species?.choices).toEqual([accepted('insight', 'Insight')]);
  });

  test('a spell an origin\'s choice gave, removed from its source, leaves that choice; the choice\'s other pick stays', async () => {
    const { gm, read, save, stored, request } = await setup();
    const http = createHttpAgent();
    const spell = async (name: string) => ((await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
      name, source: 'homebrew', level: 0, school: 'evocation', ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
      range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false }, materialConsumed: false, duration: 'Instantaneous',
      description: `${name} rules.`, classes: ['Wizard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
    }).expect(201)).body as { spell: { id: number } }).spell.id;
    const [mote, spark] = [await spell('Ember Mote'), await spell('Frost Spark')];
    const starborn = (await asToken(http.post('/api/dnd5e/pc-options'), gm.token).send({
      kind: 'species', name: 'Starborn', description: 'Born under stars.', placement: 'global',
      choices: [{ key: 'cantrips', label: 'Cantrips', kind: 'spell', count: 2, filter: { levels: [0], classes: ['Wizard'] } }],
    }).expect(201)).body as PcCatalogOptionDetail;

    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(starborn) };
    const cantrips: PcFeatureChoice = { key: 'cantrips', selections: [
      { key: `new-${mote}`, label: 'Ember Mote', spellId: mote }, { key: `new-${spark}`, label: 'Frost Spark', spellId: spark },
    ] };
    const taken = await save({ expectedRevision: first.revisions.build, build, acquire: [request(starborn, first, build, [cantrips])] });
    expect(taken.build.spellSources.flatMap(source => source.spells.map(entry => entry.spellId))).toEqual([mote, spark]);
    expect((await stored()).species?.choices?.[0].selections.map(selection => selection.spellId)).toEqual([mote, spark]);

    // Removed in the Spells tab: Ember Mote leaves its source; the answer keeps Frost Spark alone (the choice reads 1 of 2).
    const spellSources = taken.build.spellSources.map(source => ({ ...source, spells: source.spells.filter(entry => entry.spellId !== mote) }));
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, spellSources } });
    expect((await stored()).species?.choices).toEqual([{ key: 'cantrips', selections: [expect.objectContaining({ label: 'Frost Spark', spellId: spark })] }]);
  });

  test('a level record keeps the spells picked at it, and `[]` when it picked none', async () => {
    const { read, save, stored } = await setup();
    const first = await read();
    const classId = 'class-1' as PcBuild['classes'][number]['id'];
    const build: PcBuild = { ...first.build, startingClassId: classId, classes: [{ id: classId, origin: { name: 'Bard' }, level: 2, hitDie: 8 }],
      levels: [{ level: 1, classId, hp: { method: 'max', value: 8 }, spells: [101, 102, 111] }, { level: 2, classId, hp: { method: 'average', value: 5 }, spells: [] }] };
    await save({ expectedRevision: first.revisions.build, build });
    expect((await stored()).levels).toEqual(build.levels);
    expect((await read()).build.levels).toEqual(build.levels);
  });

  // 10-cut: the fields are required, so every path that writes a build writes them.
  test('a first save, a level taken, a class moved and a refresh each store a linked origin\'s answers and every level record\'s spells', async () => {
    const { read, save, stored, detail, command, elf } = await setup();
    const [bard, monk] = [await detail('class', 'Bard'), await detail('class', 'Monk')];
    const [bardId, monkId] = ['class-1', 'class-2'] as PcBuild['classes'][number]['id'][];
    const spellsOf = (build: PcBuild) => (build.levels ?? []).map(record => [record.level, record.classId, record.spells]);

    const first = await read();
    const started = await save({ expectedRevision: first.revisions.build, build: { ...first.build, species: pcBuildOrigin(elf), startingClassId: bardId,
      classes: [{ id: bardId, origin: pcBuildOrigin(bard), level: 1, hitDie: 8 }], levels: [{ level: 1, classId: bardId, hp: { method: 'max', value: 8 }, spells: [] }] } });
    expect((await stored()).species?.choices).toEqual([]);
    expect((await stored()).classes[0].origin.choices).toEqual([]);

    const leveled = await save({ expectedRevision: started.revisions.build, build: { ...started.build,
      classes: [...started.build.classes, { id: monkId, origin: pcBuildOrigin(monk), level: 1, hitDie: 8 }],
      levels: [...started.build.levels!, { level: 2, classId: monkId, hp: { method: 'average', value: 5 }, spells: [] }] } });
    expect(spellsOf(await stored())).toEqual([[1, bardId, []], [2, monkId, []]]);
    expect((await stored()).classes.map(entry => entry.origin.choices)).toEqual([[], []]);

    const moved = resolveChangePlan(leveled, { kind: 'class', level: 2, toClassId: bardId }, new Map([elf, bard, monk].map(option => [option.id, option]))).build;
    const afterMove = await save({ expectedRevision: leveled.revisions.build, build: moved });
    expect(spellsOf(await stored())).toEqual([[1, bardId, []], [2, bardId, []]]);

    let revision = afterMove.revisions.build;
    for (const originRef of ['species', `class:${bardId}`]) {
      revision = ((await command({ kind: 'refreshOrigin', originRef, expected: { build: revision } }).expect(200)).body as PcSheet).revisions.build;
    }
    expect((await stored()).species?.choices).toEqual([]);
    expect((await stored()).classes.find(entry => entry.id === bardId)?.origin.choices).toEqual([]);
    expect(spellsOf(await stored())).toEqual([[1, bardId, []], [2, bardId, []]]);
  });
});

// Architecture review S5: an origin is rebuilt field by field in several places, and a field added later was dropped in
// one of them each time. Every key a stored origin can hold, through each place that copies one.
describe('every key of a stored origin, through each place that copies one', () => {
  test('a save back, a refresh, a player\'s read (visible and hidden) and the change plan keep what each should', async () => {
    const { read, save, stored, detail, command, elf, highElf, elfTaken, hide, player } = await setup();
    const entertainer = await detail('background', 'Entertainer');
    const bard = await detail('class', 'Bard');
    const taken = await elfTaken();

    // The background with an increase applied, its tool typed, a custom part and its stored answers; Bard 2 with its skills.
    const increase: PcFeatureChoice = { key: 'ability-1', distribution: [2, 1], selections: [{ key: 'cha', label: 'Charisma', weight: 2 }, { key: 'dex', label: 'Dexterity', weight: 1 }] };
    const withBackground: PcBuild = { ...taken.build, background: { ...pcBuildOrigin(entertainer), custom: { tools: ['Lute'] }, applied: ['choice.tool-1-anyMusicalInstrument.Lute'] } };
    const backgroundKeys = resolveAcquirePlan(entertainer, { build: withBackground, entity: taken.entity, characterLevel: 1, selections: [increase] })
      .lines.filter(line => line.apply && !line.alreadyPresent && (!line.unticked || line.kind === 'abilityIncrease')).map(line => line.key);
    const background = await save({ expectedRevision: taken.revisions.build, build: withBackground,
      acquire: [{ optionId: entertainer.id, selections: [increase], keys: backgroundKeys }] });
    const classId = 'class-1' as PcBuild['classes'][number]['id'];
    const withClass: PcBuild = { ...background.build, startingClassId: classId, classes: [{ id: classId, origin: pcBuildOrigin(bard), level: 2, hitDie: 8 }],
      levels: [{ level: 1, classId, hp: { method: 'max', value: 8 }, spells: [1] }, { level: 2, classId, hp: { method: 'average', value: 5 }, spells: [] }] };
    const bardSkills: PcFeatureChoice = { key: 'starting-skill-1', selections: [{ key: 'deception', label: 'Deception' }, { key: 'history', label: 'History' }, { key: 'stealth', label: 'Stealth' }] };
    const classKeys = resolveAcquirePlan(bard, { build: withClass, entity: background.entity, classId, characterLevel: 2, selections: [bardSkills] })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    const full = await save({ expectedRevision: background.revisions.build, build: withClass,
      acquire: [{ optionId: bard.id, classId, classLevel: 2, selections: [bardSkills], keys: classKeys }] });

    const keysOf = (origin: PcOrigin | undefined) => Object.keys(origin ?? {}).sort();
    const origins = (build: PcBuild) => Object.fromEntries(pcBuildOrigins(build).filter(({ ref }) => !ref.startsWith('feature:') && !ref.startsWith('spellSource:'))
      .map(({ ref, origin }) => [ref, origin]));
    const before = origins(await stored());
    expect(Object.fromEntries(Object.entries(before).map(([ref, origin]) => [ref, keysOf(origin)]))).toEqual({
      species: ['applied', 'book', 'catalogId', 'catalogRevision', 'choices', 'name', 'page'],
      background: ['applied', 'book', 'catalogId', 'catalogRevision', 'choices', 'custom', 'name', 'page'],
      [`class:${classId}`]: ['book', 'catalogId', 'catalogRevision', 'choices', 'name', 'page'],
    });
    expect(before.species.applied).toEqual(['speed.walk.30']);
    expect(before.background.choices).toEqual([increase]);
    expect(before[`class:${classId}`].choices).toEqual([{ ...bardSkills, category: 'skill' }]);

    // The resolver: the build sent back as read keeps every origin whole.
    const back = await save({ expectedRevision: full.revisions.build, build: (await read()).build });
    expect(origins(await stored())).toEqual(before);

    // A refresh from the catalog keeps the answers, the marks and the custom parts.
    let revision = back.revisions.build;
    for (const originRef of ['species', 'background', `class:${classId}`]) {
      const refreshed = await command({ kind: 'refreshOrigin', originRef, expected: { build: revision } }).expect(200);
      revision = (refreshed.body as PcSheet).revisions.build;
    }
    expect(origins(await stored())).toEqual(before);

    // The change plan: what one change removes leaves the other origins whole, and a lowered class keeps its answers.
    const sheet = await read();
    const options = new Map([elf, highElf, entertainer, bard].map(option => [option.id, option]));
    const species = resolveChangePlan(sheet, { kind: 'species' }, options).build;
    expect(species.background).toEqual(before.background);
    expect(species.classes[0].origin).toEqual(before[`class:${classId}`]);
    const lowered = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 }, options).build;
    expect(lowered.classes[0].origin).toMatchObject({ choices: [{ ...bardSkills, category: 'skill' }], catalogRevision: before[`class:${classId}`].catalogRevision });
    expect(lowered.levels).toEqual([{ level: 1, classId, hp: { method: 'max', value: 8 }, spells: [1] }]);

    // A player's read: a visible origin whole; a hidden one loses its link and what the server keeps for the link, its
    // answers keep their text with their links stripped, and a background's custom parts stay.
    expect(origins((await read(player.token)).build)).toEqual(before);
    await hide(elf);
    const redacted = origins((await read(player.token)).build);
    expect(keysOf(redacted.species)).toEqual(['book', 'choices', 'name', 'page']);
    expect(redacted.species.choices).toEqual([
      { key: 'lineage', selections: [expect.not.objectContaining({ catalogId: expect.anything() })] }, accepted('perception', 'Perception'),
    ]);
    expect(redacted.background).toEqual(before.background);
  });
});
