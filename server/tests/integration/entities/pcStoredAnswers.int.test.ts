import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeatureChoice, PcOrigin, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { pcBuildOrigin, pcBuildOrigins } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcBackgroundGrantCounts, pcBranchChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/branches.js';
import { pcFeatureChoiceAnswered } from 'shared/domain/encounters/dnd5e/pcAcquire/casting.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcSpellMarks } from 'shared/domain/encounters/dnd5e/pcSpellGrants.js';
import { pcTrainingKey } from 'shared/domain/encounters/dnd5e/pcTraining.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { masteryAwards, masteryKinds } from 'src/imports/5etools/convert/catalogAwards.js';
import { createSourceFilter, type SourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { pcBuilderRealInputs } from '../../fixtures/5eToolsPcBuilder.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { finalScores, heldIncreases } from '../../../../client/src/pages/Compendium/components/pcSheet/build/scores.js';

// Step 10-r7: a class's, subclass's, species' or background's answers are stored on it by the build save, with the choice
// key each answers; a feature acquired for a choice names it; a level record names its spells. On the real XPHB Elf.

/** A plain skill answer as the server stores it, with the destination it accepted the picks into (02-R15). */
const accepted = (key: string, label: string): PcFeatureChoice => ({ key: 'skill-1', category: 'skill', selections: [{ key, label }] });

async function setup(name = 'Sylwen') {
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
    name, size: 'medium', ac: 12, hp: 8, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 15, wis: 13, cha: 10 },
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
  return { id, gm, player, read, save, stored, request, detail, command, elf, highElf, lineage, skill, elfTaken, hide, http, url };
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
    const spellSources = taken.build.spellSources.map(source => ({ ...source, spells: source.spells.map(entry =>
      entry.spellId === mote ? { ...entry, id: 'manual-mote' as typeof entry.id } : entry) }));
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, spellSources } });
    expect((await stored()).spellSources[0].spells[0]).toMatchObject({ id: 'manual-mote', spellId: mote });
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
    const { gm, read, save, stored, detail, command, elf, highElf, elfTaken, hide, player } = await setup();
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
    const http = createHttpAgent();
    const spellId = ((await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
      name: 'Bard Light', source: 'homebrew', level: 0, school: 'evocation', ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
      range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false }, materialConsumed: false, duration: 'Instantaneous',
      description: 'Make a light.', classes: ['Bard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
    }).expect(201)).body as { spell: { id: number } }).spell.id;
    await asToken(http.put(`/api/dnd5e/spells/${spellId}/lists`), gm.token).send({ optionIds: [bard.id] }).expect(200);
    const withClass: PcBuild = { ...background.build, startingClassId: classId, classes: [{ id: classId, origin: pcBuildOrigin(bard), level: 2, hitDie: 8 }],
      spellSources: [...background.build.spellSources, { id: 'bard-source' as PcBuild['spellSources'][number]['id'], classId, origin: { name: bard.name, catalogId: bard.id },
        spells: [{ id: 'bard-light' as PcBuild['spellSources'][number]['spells'][number]['id'], name: 'Bard Light', level: 0, spellId, availability: 'learned' }] }],
      levels: [{ level: 1, classId, hp: { method: 'max', value: 8 }, spells: [spellId] }, { level: 2, classId, hp: { method: 'average', value: 5 }, spells: [] }] };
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
      [`class:${classId}`]: ['applied', 'book', 'catalogId', 'catalogRevision', 'choices', 'name', 'page'],
    });
    expect(before.species.applied).toEqual(['speed.walk.30', 'trait.{"kind":"sense","sense":"darkvision","distance":60}']);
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
    expect(lowered.levels).toEqual([{ level: 1, classId, hp: { method: 'max', value: 8 }, spells: [spellId] }]);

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

// Step 14b: exclusive packages and lineage overwrites, through player PUTs on the HTTP stack. The records are the pinned
// 5etools ones (01b77a4f: backgrounds.json RHW Haunted One, BMT Rewarded, ERLW House Agent; races.json PHB Dragonborn,
// EGW Draconblood, PHB Half-Elf, SCAG Wood Elf Descent, PHB Elf and High Elf), trimmed to the fields the importer reads.
const feat14b = (name: string, source: string, extra: Record<string, unknown> = {}) => ({ name, source, entries: [name], ...extra });
const inputs14b = () => ({
  classFiles: [], optionalFeatures: { optionalfeature: [] },
  itemsBase: { baseitem: [{ name: 'Lute', source: 'PHB', type: 'INS' }, { name: 'Drum', source: 'PHB', type: 'INS' }] },
  items: { item: [{ name: 'Dice Set', source: 'PHB', type: 'GS' }, { name: 'Playing Card Set', source: 'PHB', type: 'GS' }] },
  feats: { feat: [
    ...['Lucky', 'Magic Initiate', 'Skilled', 'Alert', 'Tough'].flatMap(name => [feat14b(name, 'PHB', { reprintedAs: [`${name}|XPHB`] }), feat14b(name, 'XPHB', { category: 'O' })]),
    feat14b('Survivor', 'RHW', { category: 'O' }), feat14b('Gift of the Depths', 'VRGR', { category: 'DG' }), feat14b('Gift of the Ether', 'VRGR', { category: 'DG' }),
    // Synthetic (14b-O5): a package feat with a fixed increase of its own; no pinned package feat has one.
    feat14b('Mighty Boon', 'HB', { ability: [{ str: 2 }] }),
  ] },
  backgrounds: { background: [
    { name: 'Sage', source: 'XPHB', edition: 'one', ability: [[2, 1], [1, 1, 1]].map(weights => ({ choose: { weighted: { from: ['con', 'int', 'wis'], weights } } })) },
    { name: 'Haunted One', source: 'RHW', edition: 'one', feats: [{ 'survivor|rhw': true }, { anyFromCategory: { category: ['DG'] } }],
      skillProficiencies: [{ arcana: true, survival: true }] },
    { name: 'Rewarded', source: 'BMT', feats: [{ 'lucky|phb': true }, { 'magic initiate|phb': true }, { 'skilled|phb': true }],
      skillProficiencies: [{ insight: true, persuasion: true }], fromFeature: { feats: true } },
    { name: 'Ruined', source: 'BMT', feats: [{ 'alert|phb': true }, { 'skilled|phb': true }, { 'tough|phb': true }],
      skillProficiencies: [{ stealth: true, survival: true }], fromFeature: { feats: true } },
    // Synthetic: two packages, one of them a feat with STR +2 (14b-O5, R2).
    { name: 'Synthetic Patron', source: 'HB', feats: [{ 'mighty boon|hb': true }, { 'skilled|phb': true }], skillProficiencies: [{ history: true }] },
    { name: 'House Agent', source: 'ERLW', reprintedAs: ['House Agent|EFA'], skillProficiencies: [{ investigation: true, persuasion: true }],
      toolProficiencies: [{ "alchemist's supplies": true, "tinker's tools": true }, { anyGamingSet: 1, 'vehicles (land)': true }, { "brewer's supplies": true, "cook's utensils": true },
        { "alchemist's supplies": true, 'herbalism kit': true }, { "tinker's tools": true, "thieves' tools": true }, { 'vehicles (water)': true, 'vehicles (air)': true, "navigator's tools": true },
        { "thieves' tools": true, 'disguise kit': true }, { 'disguise kit': true, anyMusicalInstrument: 1 }, { "calligrapher's supplies": true, 'forgery kit': true },
        { "thieves' tools": true, anyGamingSet: 1 }, { "poisoner's kit": true, anyMusicalInstrument: 1 }, { 'vehicles (land)': true, 'herbalism kit': true }] },
  ] },
  races: {
    race: [
      { name: 'Dragonborn', source: 'PHB', size: ['M'], speed: 30, ability: [{ str: 2, cha: 1 }], entries: [{ name: 'Breath Weapon', entries: ['Exhale.'] }] },
      { name: 'Half-Elf', source: 'PHB', size: ['M'], speed: 30, darkvision: 60, skillProficiencies: [{ any: 2 }], entries: [{ name: 'Fey Ancestry', entries: ['Charm.'] }] },
      { name: 'Elf', source: 'PHB', size: ['M'], speed: 30, ability: [{ dex: 2 }], skillProficiencies: [{ perception: true }], entries: [{ name: 'Trance', entries: ['Rest.'] }] },
    ],
    subrace: [
      { name: 'Draconblood', source: 'EGW', raceName: 'Dragonborn', raceSource: 'PHB', ability: [{ int: 2, cha: 1 }], darkvision: 60, overwrite: { ability: true },
        entries: [{ name: 'Forceful Presence', entries: ['Advantage.'] }] },
      { name: 'Variant; Wood Elf Descent', source: 'SCAG', raceName: 'Half-Elf', raceSource: 'PHB', skillProficiencies: [{ any: 2 }], overwrite: { skillProficiencies: true },
        entries: [{ type: 'inset', name: 'Variant Feature (Choose 1)', entries: [{ type: 'entries', name: 'Fleet of Foot', entries: ['35 feet.'] }] }],
        _versions: [{ name: 'Variant; Wood Elf Descent; Fleet of Foot', source: 'SCAG', speed: 35, skillProficiencies: null,
          _mod: { entries: { mode: 'replaceArr', replace: 'Variant Feature (Choose 1)', items: { name: 'Variant Feature; Fleet of Foot', type: 'entries', entries: ['Your base walking speed increases to 35 feet.'] } } } }] },
      { name: 'High', source: 'PHB', raceName: 'Elf', raceSource: 'PHB', ability: [{ int: 1 }], overwrite: { languageProficiencies: true }, entries: [{ name: 'Cantrip', entries: ['A cantrip.'] }] },
    ],
  },
});

async function packages(filter: SourceFilter) {
  const plan = buildPcCatalogImportPlan(inputs14b(), filter);
  expect(plan.invalid).toEqual([]);
  expect((await import5eToolsPcCatalog(plan, { revision: 'packages', mode: 'upsert', continueOnError: false, force: false })).failed).toEqual([]);
  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, kind, name FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL');
  const idOf = (kind: string, name: string) => rows.find(entry => entry.kind === kind && entry.name === name)?.id as number | undefined;
  const options = '/api/dnd5e/pc-options';
  /** The option as the player reads it. */
  const detailOf = async (optionId: number | undefined) =>
    (await asToken(http.get(`${options}/${optionId}?campaignId=${campaign.id}`), player.token).expect(200)).body as PcCatalogOptionDetail;
  const detail = (kind: string, name: string) => detailOf(idOf(kind, name));
  const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
    name: 'Corrin', size: 'medium', ac: 12, hp: 8, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 15, wis: 13, cha: 10 },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
  const read = async () => (await asToken(http.get(url()), player.token).expect(200)).body as PcSheet;
  /** A player's PUT. */
  const put = (body: object) => asToken(http.put(url('/build')), player.token).send(body);
  const save = async (body: object) => {
    const response = await put(body);
    expect(response.body.details ?? []).toEqual([]);
    expect(response.status).toBe(200);
    return response.body as PcSheet;
  };
  /** What the client sends after its preview: the answers and every line they reach, increases ticked. */
  const request = (option: PcCatalogOptionDetail, sheet: PcSheet, build: PcBuild, selections: PcFeatureChoice[], lineages: PcCatalogOptionDetail[] = []): PcAcquireRequest => ({
    optionId: option.id, ...(selections.length ? { selections } : {}),
    keys: resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, selections, options: new Map(lineages.map(entry => [entry.id, entry])) })
      .lines.filter(line => line.apply && !line.alreadyPresent && (!line.unticked || line.unticked === 'abilityIncrease')).map(line => line.key),
  });
  const pick = (key: string, value: string, label = value): PcFeatureChoice => ({ key, selections: [{ key: value, label }] });
  const linked = (key: string, target: PcCatalogOptionDetail): PcFeatureChoice => ({ key, selections: [{ key: `new-${target.id}`, label: target.name, catalogId: target.id }] });
  /** Takes the background with these answers, as Origin's Confirm does. */
  const takeBackground = async (background: PcCatalogOptionDetail, selections: PcFeatureChoice[], sheet?: PcSheet) => {
    const first = sheet ?? await read();
    const build: PcBuild = { ...first.build, background: first.build.background?.catalogId === background.id ? first.build.background : pcBuildOrigin(background) };
    return put({ expectedRevision: first.revisions.build, build, acquire: [request(background, first, build, selections)] });
  };
  const hide = (kind: string, name: string) => asToken(http.put(`${options}/${idOf(kind, name)}/visibility`), gm.token).send({ hidden: true }).expect(200);
  const create = async (input: object) => (await asToken(http.post(options), gm.token).send({ placement: 'global', ...input }).expect(201)).body as PcCatalogOptionDetail;
  const show = (kind: string, name: string) => asToken(http.put(`${options}/${idOf(kind, name)}/visibility`), gm.token).send({ hidden: false }).expect(200);
  const command = (body: object) => asToken(http.post(url('/commands')), player.token).send(body);
  /** A GM's edit of a homebrew option, as the editor sends it whole. */
  const replace = (id: number, input: object) => asToken(http.put(`${options}/${id}`), gm.token).send(input).expect(200);
  /** Hides or shows one option by ID, when two share a name (PHB and XPHB Lucky). */
  const setHidden = (optionId: number, hidden: boolean) => asToken(http.put(`${options}/${optionId}/visibility`), gm.token).send({ hidden }).expect(200);
  const gmRead = async () => (await asToken(http.get(url()), gm.token).expect(200)).body as PcSheet;
  const gmEntity = async () => (await asToken(http.get(`/api/dnd5e/entities/${id}`), gm.token).expect(200)).body.entity as DnD5eEntityDetails;
  return { read, put, save, request, pick, linked, detail, detailOf, takeBackground, hide, show, create, replace, command, idOf, setHidden, gmRead, gmEntity };
}
const XPHB_DEFAULT = () => createSourceFilter({});
const EVERY_SOURCE = () => createSourceFilter({ exclude: [], includeReprinted: true });
const ok = (response: { status: number; body: unknown }) => {
  expect((response.body as { details?: unknown }).details ?? []).toEqual([]);
  expect(response.status).toBe(200);
  return response.body as PcSheet;
};
const feats = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.category === 'feat').map(feature => [feature.name, feature.from]);

test.each(['before', 'after'])('Sage increases confirmed %s the array survive reload and a new array until the background goes', async order => {
  const { read, save, takeBackground, detail, gmEntity } = await packages(XPHB_DEFAULT());
  const sage = await detail('background', 'Sage');
  const options = new Map([[sage.id, sage]]);
  const first = await read();
  const classId = 'class-1' as PcBuild['classes'][number]['id'];
  const started = await save({
    expectedRevision: first.revisions.build,
    build: { ...first.build, startingClassId: classId, classes: [{ id: classId, origin: { name: 'Monk' }, level: 1, hitDie: 8 }],
      levels: [{ level: 1, classId, hp: { method: 'max', value: 8 }, spells: [] }] },
    entity: { abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } },
  });
  ok(await takeBackground(sage, [], started));
  const answer = async () => ok(await takeBackground(sage, [{
    key: 'ability-1', distribution: [2, 1], selections: [{ key: 'int', label: 'Intelligence', weight: 2 }, { key: 'con', label: 'Constitution', weight: 1 }],
  }]));
  const array = { str: 8, dex: 14, con: 13, int: 15, wis: 12, cha: 10 };
  const place = async (base: typeof array) => {
    const { build, revisions } = await read();
    await save({ expectedRevision: revisions.build, build: { ...build, originScores: { method: 'array', base } },
      entity: { abilityScores: finalScores(base, heldIncreases(build, options).increases) } });
  };
  if (order === 'before') await answer();
  await place(array);
  if (order === 'after') await answer();
  const check = async (base: typeof array, totals: typeof array) => {
    const sheet = await read();
    expect(sheet.build.originScores?.base).toEqual(base);
    expect(sheet.entity.abilityScores).toEqual(totals);
    expect((await gmEntity()).abilityScores).toEqual(totals);
    return sheet;
  };
  await check(array, { ...array, int: 17, con: 14 });
  const changed = { ...array, int: 13, con: 15 };
  await place(changed);
  const saved = await check(changed, { ...changed, int: 15, con: 16 });
  const removal = resolveChangePlan(saved, { kind: 'background' }, options);
  await save({ expectedRevision: saved.revisions.build, build: removal.build, entity: removal.entity });
  expect((await check(changed, changed)).build.background).toBeUndefined();
});

describe('exclusive background packages (14b)', () => {
  test('Rewarded on the XPHB default import offers no feat and grants none; a forged package is refused and writes nothing', async () => {
    const { read, detail, takeBackground, pick } = await packages(XPHB_DEFAULT());
    const rewarded = await detail('background', 'Rewarded');
    expect(rewarded.choices.filter(choice => choice.branch)).toEqual([]);
    expect(pcBranchChoices(rewarded)).toEqual([expect.objectContaining({ key: 'branch.feats', values: [] })]);
    const taken = ok(await takeBackground(rewarded, []));
    expect(feats(taken)).toEqual([]);
    expect(taken.build.skills).toMatchObject({ insight: { rank: 'proficient' }, persuasion: { rank: 'proficient' } });

    const forged = await takeBackground(rewarded, [pick('branch.feats', 'feats-1')], taken);
    expect(forged.status).toBe(400);
    expect(forged.body.details).toEqual([expect.objectContaining({ path: 'acquire.0.selections.0.selections.0.key' })]);
    expect((await read()).revisions.build).toBe(taken.revisions.build);
  });

  test('Rewarded with PHB imported asks one question; Magic Initiate comes alone; a second package, two at once or a hidden feat are refused', async () => {
    const { read, detail, takeBackground, pick, linked, hide } = await packages(EVERY_SOURCE());
    const rewarded = await detail('background', 'Rewarded');
    const sheet = await read();
    const asked = pcAcquireChoices(rewarded, { build: { ...sheet.build, background: pcBuildOrigin(rewarded) }, characterLevel: 1 });
    expect(asked.map(choice => [choice.key, 'values' in choice ? choice.values.map(value => value.label) : []]))
      .toEqual([['branch.feats', ['Lucky', 'Magic Initiate', 'Skilled']]]);

    const twice = await takeBackground(rewarded, [{ key: 'branch.feats', selections: [{ key: 'feats-1', label: 'Lucky' }, { key: 'feats-2', label: 'Magic Initiate' }] }]);
    expect(twice.status).toBe(400);
    const taken = ok(await takeBackground(rewarded, [pick('branch.feats', 'feats-2')]));
    expect(feats(taken)).toEqual([['Magic Initiate', { ref: 'background', choice: 'feats-2' }]]);
    expect(taken.build.background?.choices).toEqual([{ key: 'branch.feats', selections: [{ key: 'feats-2', label: 'Magic Initiate' }] }]);

    // A pick of another package beside the stored one, and its feat line, are refused.
    const lucky = await detail('feat', 'Lucky');
    const second = await takeBackground(rewarded, [linked('feats-1', lucky)], taken);
    expect(second.status).toBe(400);
    expect(second.body.details).toEqual([expect.objectContaining({ path: 'acquire.0.selections.0.key', message: "Choose this option's package first." })]);
    expect(feats(await read())).toEqual([['Magic Initiate', { ref: 'background', choice: 'feats-2' }]]);

    await hide('feat', 'Lucky');
    const seen = await detail('background', 'Rewarded');
    expect(pcBranchChoices(seen)[0]).toMatchObject({ values: [{ value: 'feats-2' }, { value: 'feats-3' }] });
    const hidden = await takeBackground(seen, [pick('branch.feats', 'feats-1')], await read());
    expect(hidden.status).toBe(400);
  });

  test('Haunted One offers Survivor or a Dark Gift: the Dark Gift package asks its feat and never grants Survivor', async () => {
    const { detail, takeBackground, pick } = await packages(XPHB_DEFAULT());
    const haunted = await detail('background', 'Haunted One');
    expect(pcBranchChoices(haunted)[0]).toMatchObject({ values: [{ value: 'feats-1', label: 'Survivor' }, { value: 'feats-2', label: 'Dark Gift of your choice' }] });
    const taken = ok(await takeBackground(haunted, [pick('branch.feats', 'feats-2')]));
    expect(feats(taken)).toEqual([]);
    expect(pcAcquireChoices(haunted, { build: taken.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(['branch.feats', 'feats-2']);
  });

  test('House Agent: Cannith gives its two tools; switching to Orien gives them up for Deneith\'s package, keeps the skills, and a reload agrees', async () => {
    const { read, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    expect(agent.metadata.groups?.[0].alternatives).toHaveLength(13);
    const cannith = ok(await takeBackground(agent, [pick('branch.house', 'cannith')]));
    expect(cannith.build.training.tools).toEqual(["Alchemist's Supplies", "Tinker's Tools"]);

    const gaming = agent.choices.find(choice => choice.key === 'tool-orien-anyGamingSet');
    const dice = gaming && 'values' in gaming ? gaming.values.find(value => value.label === 'Dice Set') : undefined;
    expect(dice).toBeDefined();
    const orien = ok(await takeBackground(agent, [pick('branch.house', 'orien'), pick('tool-orien-anyGamingSet', dice!.value, dice!.label)], cannith));
    expect(orien.build.training.tools).toEqual(['Vehicles (Land)', 'Dice Set']);
    expect(orien.build.skills).toMatchObject({ investigation: { rank: 'proficient' }, persuasion: { rank: 'proficient' } });
    const reloaded = await read();
    expect(reloaded.build.training.tools).toEqual(['Vehicles (Land)', 'Dice Set']);
    expect(reloaded.build.background?.choices?.map(choice => choice.key)).toEqual(['branch.house', 'tool-orien-anyGamingSet']);
  });
});

describe('a lineage that overwrites its species (14b)', () => {
  test('Draconblood keeps Dragonborn\'s STR +2 out; removing the lineage gives INT +2 back and takes STR +2, while High Elf stays additive', async () => {
    const { read, save, detail, request, linked } = await packages(EVERY_SOURCE());
    const [dragonborn, draconblood] = [await detail('species', 'Dragonborn'), await detail('lineage', 'Draconblood')];
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(dragonborn) };
    const taken = await save({ expectedRevision: first.revisions.build, build, acquire: [
      request(dragonborn, first, build, [linked('lineage', draconblood)], [draconblood]), request(draconblood, first, build, []),
    ] });
    expect(taken.entity.abilityScores).toMatchObject({ str: 8, int: 17, cha: 11 });
    expect(taken.build.species?.applied).toEqual(expect.arrayContaining(['fixed.cha', 'replaced.ability-str']));
    expect(taken.build.species?.applied).not.toContain('fixed.str');

    const removed = await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: taken.build.features.filter(feature => feature.source.catalogId !== draconblood.id) } });
    expect(removed.entity.abilityScores).toMatchObject({ str: 10, int: 15, cha: 11 });
    expect(removed.build.species?.applied).toEqual(expect.arrayContaining(['fixed.cha', 'fixed.str']));
    expect(removed.build.species?.applied?.some(mark => mark.startsWith('replaced.'))).toBe(false);

    const [elf, high] = [await detail('species', 'Elf'), await detail('lineage', 'High')];
    const lines = resolveAcquirePlan(elf, { build: { ...removed.build, species: pcBuildOrigin(elf) }, characterLevel: 1, selections: [linked('lineage', high)], options: new Map([[high.id, high]]) }).lines;
    expect(lines.map(line => line.label)).toEqual(expect.arrayContaining(['DEX +2', 'Perception']));
    expect(high.metadata.replacesParentGrants).toBeUndefined();
  });

  test('Fleet of Foot picked on a held Half-Elf\'s Wood Elf Descent gives up its Skill Versatility picks; clearing the pick asks them again', async () => {
    const { read, save, detail, request, linked } = await packages(EVERY_SOURCE());
    const [halfElf, descent, fleet] = [await detail('species', 'Half-Elf'), await detail('lineage', 'Variant – Wood Elf Descent'),
      await detail('lineage', 'Variant – Wood Elf Descent – Fleet of Foot')];
    expect(fleet.metadata.replacesParentGrants).toEqual(['skill-1']);
    const skills: PcFeatureChoice = { key: 'skill-1', selections: [{ key: 'arcana', label: 'Arcana' }, { key: 'stealth', label: 'Stealth' }] };
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(halfElf) };
    const held = await save({ expectedRevision: first.revisions.build, build, acquire: [request(halfElf, first, build, [skills])] });
    expect(held.build.skills).toMatchObject({ arcana: { rank: 'proficient' }, stealth: { rank: 'proficient' } });

    // The Descent through the species' lineage choice replaces nothing; Fleet of Foot, answered on the Descent, does.
    const descended = await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [request(halfElf, held, held.build, [linked('lineage', descent)], [descent])] });
    expect(descended.build.skills).toMatchObject({ arcana: { rank: 'proficient' }, stealth: { rank: 'proficient' } });
    expect(descended.build.species?.applied ?? []).not.toContain('replaced.skill-1');
    const lineaged = await save({ expectedRevision: descended.revisions.build, build: descended.build, acquire: [request(descent, descended, descended.build, [linked('lineage', fleet)], [fleet])] });
    expect(lineaged.build.skills.arcana?.rank ?? 'none').toBe('none');
    expect(lineaged.build.skills.stealth?.rank ?? 'none').toBe('none');
    expect(lineaged.build.species?.choices?.map(choice => choice.key)).toEqual(['lineage']);
    expect(lineaged.build.species?.applied).toContain('replaced.skill-1');
    // A feature shows its own picks: Fleet of Foot is held as the Descent's answer.
    expect(lineaged.build.features.find(feature => feature.source.catalogId === descent.id)?.choices[0]?.selections[0]?.catalogId).toBe(fleet.id);

    // Clearing the Descent's pick gives the replacement back: Skill Versatility is asked again.
    const cleared = await save({ expectedRevision: lineaged.revisions.build, build: { ...lineaged.build,
      features: lineaged.build.features.map(feature => feature.source.catalogId === descent.id ? { ...feature, choices: [] } : feature) } });
    expect(cleared.build.species?.applied ?? []).not.toContain('replaced.skill-1');
    expect(pcAcquireChoices(halfElf, { build: cleared.build, characterLevel: 1 }).map(choice => choice.key)).toContain('skill-1');
  });
});

describe('points a removed feature gave come back once (14b, 14-R1)', () => {
  test('a direct removal gives back a fixed increase and a plain ability answer, beside an unrelated lowering in the same save', async () => {
    const { read, save, request, create } = await packages(XPHB_DEFAULT());
    const values = ['str', 'dex'].map(value => ({ value, label: value.toUpperCase() }));
    const boon = await create({ kind: 'feat', name: 'Plain Boon', description: 'A boon.', metadata: { abilityIncreases: [{ ability: 'dex', amount: 1 }] },
      choices: [{ key: 'boost', label: 'Increase', kind: 'ability', count: 1, amount: 1, values }] });
    const first = await read();
    const taken = await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [request(boon, first, first.build, [{ key: 'boost', selections: [{ key: 'str', label: 'STR' }] }])] });
    expect(taken.entity.abilityScores).toMatchObject({ str: 9, dex: 15, con: 12 });

    const removed = await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] },
      entity: { abilityScores: { ...taken.entity.abilityScores, con: 11 } } });
    expect(removed.entity.abilityScores).toMatchObject({ str: 8, dex: 14, con: 11 });
  });

  test('an award removed with its ability lowered by less than it gave loses only the rest: 8 +2 is 10, sent as 9, saved as 8', async () => {
    const { read, save, request, create } = await packages(XPHB_DEFAULT());
    const values = ['str', 'dex'].map(value => ({ value, label: value.toUpperCase() }));
    const award = await create({ kind: 'feat', name: 'Heavy Award', description: 'An award.',
      choices: [{ key: 'boost', label: 'Increase', kind: 'ability', count: 1, amount: 2, ceiling: 20, values }] });
    const first = await read();
    const taken = await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [request(award, first, first.build, [{ key: 'boost', selections: [{ key: 'str', label: 'STR' }] }])] });
    expect(taken.entity.abilityScores.str).toBe(10);

    const removed = await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] },
      entity: { abilityScores: { ...taken.entity.abilityScores, str: 9 } } });
    expect(removed.entity.abilityScores.str).toBe(8);
  });
});

// Step 14b fix round 1: the review's R1–R10, each through the player's own requests.
describe('switching and customizing a package (14b-R1–R6)', () => {
  test('R1: a Dark Gift given anew replaces the held one', async () => {
    const { detail, takeBackground, pick, linked } = await packages(EVERY_SOURCE());
    const haunted = await detail('background', 'Haunted One');
    const [depths, ether] = [await detail('feat', 'Gift of the Depths'), await detail('feat', 'Gift of the Ether')];
    const first = ok(await takeBackground(haunted, [pick('branch.feats', 'feats-2'), linked('feats-2', depths)]));
    expect(feats(first)).toEqual([['Gift of the Depths', { ref: 'background', choice: 'feats-2' }]]);
    const again = ok(await takeBackground(haunted, [linked('feats-2', ether)], first));
    expect(feats(again)).toEqual([['Gift of the Ether', { ref: 'background', choice: 'feats-2' }]]);
    expect(again.build.background?.choices?.find(choice => choice.key === 'feats-2')?.selections.map(entry => entry.label)).toEqual(['Gift of the Ether']);
  });

  test('R1: a switch away from Lucky while the campaign hides it still drops Lucky, also once it is shown again', async () => {
    const { read, detail, takeBackground, pick, hide, show } = await packages(EVERY_SOURCE());
    const lucky = ok(await takeBackground(await detail('background', 'Rewarded'), [pick('branch.feats', 'feats-1')]));
    expect(feats(lucky)).toEqual([['Lucky', { ref: 'background', choice: 'feats-1' }]]);
    await hide('feat', 'Lucky');
    const switched = ok(await takeBackground(await detail('background', 'Rewarded'), [pick('branch.feats', 'feats-3')], await read()));
    expect(feats(switched)).toEqual([['Skilled', { ref: 'background', choice: 'feats-3' }]]);
    await show('feat', 'Lucky');
    expect(feats(await read())).toEqual([['Skilled', { ref: 'background', choice: 'feats-3' }]]);
  });

  test('R2 (O5): switching away from a package feat with STR +2 in the same background takes its points and the feat, with no score sent', async () => {
    const { read, put, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const patron = await detail('background', 'Synthetic Patron');
    const boon = ok(await takeBackground(patron, [pick('branch.feats', 'feats-1')]));
    expect(feats(boon)).toEqual([['Mighty Boon', { ref: 'background', choice: 'feats-1' }]]);
    // The feat's own STR +2, ticked as Origin's nested line is.
    const feature = boon.build.features.find(entry => entry.name === 'Mighty Boon')!;
    const mighty = await detail('feat', 'Mighty Boon');
    const key = resolveAcquirePlan(mighty, { build: boon.build, entity: boon.entity, characterLevel: 1, featureId: feature.id }).lines
      .find(line => line.apply?.kind === 'abilityIncrease')!.key;
    const strong = ok(await put({ expectedRevision: boon.revisions.build, build: boon.build, acquire: [{ optionId: mighty.id, featureId: feature.id, keys: [key] }] }));
    expect(strong.entity.abilityScores.str).toBe(10);

    const switched = ok(await takeBackground(patron, [pick('branch.feats', 'feats-2')], strong));
    expect(feats(switched)).toEqual([['Skilled', { ref: 'background', choice: 'feats-2' }]]);
    expect(switched.entity.abilityScores.str).toBe(8);
    expect((await read()).entity.abilityScores.str).toBe(8);
  });

  test('R3: Vehicles (Land) added by hand under Cannith stays the character\'s through a switch to Orien and back', async () => {
    const { read, save, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    const cannith = ok(await takeBackground(agent, [pick('branch.house', 'cannith')]));
    const manual = await save({ expectedRevision: cannith.revisions.build, build: { ...cannith.build, training: { ...cannith.build.training, tools: [...cannith.build.training.tools, 'Vehicles (Land)'] } } });
    const gaming = agent.choices.find(choice => choice.key === 'tool-orien-anyGamingSet');
    const dice = gaming && 'values' in gaming ? gaming.values.find(value => value.label === 'Dice Set')! : undefined;
    const orien = ok(await takeBackground(agent, [pick('branch.house', 'orien'), pick('tool-orien-anyGamingSet', dice!.value, dice!.label)], manual));
    expect(orien.build.training.tools).toEqual(['Vehicles (Land)', 'Dice Set']);
    const back = ok(await takeBackground(agent, [pick('branch.house', 'cannith')], orien));
    expect(back.build.training.tools).toEqual(expect.arrayContaining(['Vehicles (Land)', "Alchemist's Supplies", "Tinker's Tools"]));
    expect(back.build.training.tools).not.toContain('Dice Set');
    expect((await read()).build.training.tools).toContain('Vehicles (Land)');
  });

  test('R4: one save that takes Cannith and then Orien is refused and writes nothing; the same house twice is fine', async () => {
    const { read, put, request, detail, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    const first = await read();
    const build: PcBuild = { ...first.build, background: pcBuildOrigin(agent) };
    const twoHouses = await put({ expectedRevision: first.revisions.build, build, acquire: [
      request(agent, first, build, [pick('branch.house', 'cannith')]), request(agent, first, build, [pick('branch.house', 'orien')]),
    ] });
    expect(twoHouses.status).toBe(400);
    expect(twoHouses.body.details).toEqual([expect.objectContaining({ path: 'acquire.1.selections.0.key' })]);
    expect((await read()).revisions.build).toBe(first.revisions.build);
    const same = ok(await put({ expectedRevision: first.revisions.build, build, acquire: [
      request(agent, first, build, [pick('branch.house', 'cannith')]), request(agent, first, build, [pick('branch.house', 'cannith')]),
    ] }));
    expect(same.build.training.tools).toEqual(["Alchemist's Supplies", "Tinker's Tools"]);
  });

  test('R5: Other proficiencies on Phiarlan asks two tools, and takes its own Drum and disguise kit but not a Lute learned apart', async () => {
    const { save, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    expect(pcBackgroundGrantCounts(agent, [pick('branch.house', 'phiarlan')])).toEqual({ skills: 2, tools: 2 });
    const instrument = agent.choices.find(choice => choice.key === 'tool-phiarlan-anyMusicalInstrument');
    const drum = instrument && 'values' in instrument ? instrument.values.find(value => value.label === 'Drum')! : undefined;
    const phiarlan = ok(await takeBackground(agent, [pick('branch.house', 'phiarlan'), pick('tool-phiarlan-anyMusicalInstrument', drum!.value, drum!.label)]));
    expect(phiarlan.build.training.tools).toEqual(expect.arrayContaining(['Disguise Kit', 'Drum']));
    const lute = await save({ expectedRevision: phiarlan.revisions.build, build: { ...phiarlan.build, training: { ...phiarlan.build.training, tools: [...phiarlan.build.training.tools, 'Lute'] } } });
    const custom = await save({ expectedRevision: lute.revisions.build, build: { ...lute.build, background: { ...lute.build.background!, custom: { tools: ["Thieves' Tools", 'Forgery Kit'] } } } });
    expect(custom.build.training.tools).toEqual(expect.arrayContaining(['Lute', "Thieves' Tools", 'Forgery Kit']));
    expect(custom.build.training.tools).not.toContain('Drum');
    expect(custom.build.training.tools).not.toContain('Disguise Kit');
  });

  test('R6: Another feat in place of Rewarded\'s Lucky takes only that Lucky; an independent Skilled stays, Lucky is not offered again until reset', async () => {
    const { put, save, request, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const rewarded = await detail('background', 'Rewarded');
    const lucky = ok(await takeBackground(rewarded, [pick('branch.feats', 'feats-1')]));
    const [skilled, initiate] = [await detail('feat', 'Skilled'), await detail('feat', 'Magic Initiate')];
    const own = (id: string, option: PcCatalogOptionDetail) => ({ id, name: option.name, category: 'feat' as const, paragraphs: [], source: { name: option.name, catalogId: option.id }, choices: [] });
    const held = await save({ expectedRevision: lucky.revisions.build, build: { ...lucky.build, features: [...lucky.build.features, own('feature-skilled', skilled)] } });
    const custom = await save({ expectedRevision: held.revisions.build, build: { ...held.build,
      background: { ...held.build.background!, custom: { feat: 'feature-initiate' } }, features: [...held.build.features, own('feature-initiate', initiate)] } });
    expect(custom.build.features.map(feature => feature.name).sort()).toEqual([initiate.name, 'Skilled'].sort());
    expect(pcAcquireChoices(rewarded, { build: custom.build, characterLevel: 1 }).map(choice => choice.key)).toEqual([]);
    const target = rewarded.choices.find(choice => choice.key === 'feats-1');
    const luckyLine = `${rewarded.id}:feature:choice.feats-1.${target && 'options' in target ? target.options[0].id : 0}`;
    const again = await put({ expectedRevision: custom.revisions.build, build: custom.build, acquire: [{ optionId: rewarded.id, keys: [luckyLine] }] });
    expect(again.status).toBe(400);

    // Reset to standard: the feat goes with its part, and the package's Lucky is offered again.
    const background = { ...custom.build.background! };
    delete background.custom;
    const reset = await save({ expectedRevision: custom.revisions.build, build: { ...custom.build, background, features: custom.build.features.filter(feature => feature.id !== 'feature-initiate') },
      acquire: [request(rewarded, custom, { ...custom.build, background }, [])] });
    expect(feats(reset)).toEqual(expect.arrayContaining([['Lucky', { ref: 'background', choice: 'feats-1' }], ['Skilled', undefined]]));
  });

  test('Ruined through the player API: Alert, Skilled or Tough with PHB imported', async () => {
    const withPhb = await packages(EVERY_SOURCE());
    const ruined = await withPhb.detail('background', 'Ruined');
    expect(pcBranchChoices(ruined)[0]).toMatchObject({ values: [{ label: 'Alert' }, { label: 'Skilled' }, { label: 'Tough' }] });
    const tough = ok(await withPhb.takeBackground(ruined, [withPhb.pick('branch.feats', 'feats-3')]));
    expect(feats(tough)).toEqual([['Tough', { ref: 'background', choice: 'feats-3' }]]);
    expect(feats(await withPhb.read())).toEqual([['Tough', { ref: 'background', choice: 'feats-3' }]]);
  });

  test('Ruined on the XPHB default import through the player API: the package stays open and a forged one is refused', async () => {
    const xphb = await packages(XPHB_DEFAULT());
    const plain = await xphb.detail('background', 'Ruined');
    expect(pcBranchChoices(plain)[0]).toMatchObject({ values: [] });
    const open = ok(await xphb.takeBackground(plain, []));
    expect(feats(open)).toEqual([]);
    expect((await xphb.takeBackground(plain, [xphb.pick('branch.feats', 'feats-1')], open)).status).toBe(400);
  });
});

describe('lineage replacement and partial releases (14b-R7–R10)', () => {
  test('R7: a Dragonborn that declined STR +2 gets none back when Draconblood comes and goes', async () => {
    const { read, save, detail, request, linked } = await packages(EVERY_SOURCE());
    const [dragonborn, draconblood] = [await detail('species', 'Dragonborn'), await detail('lineage', 'Draconblood')];
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(dragonborn) };
    const plain = request(dragonborn, first, build, []);
    const declined = await save({ expectedRevision: first.revisions.build, build, acquire: [{ ...plain, keys: plain.keys.filter(key => !key.includes('str')) }] });
    expect(declined.entity.abilityScores).toMatchObject({ str: 8, cha: 11 });
    const lineaged = await save({ expectedRevision: declined.revisions.build, build: declined.build, acquire: [
      request(dragonborn, declined, declined.build, [linked('lineage', draconblood)], [draconblood]), request(draconblood, declined, declined.build, []),
    ] });
    expect(lineaged.entity.abilityScores).toMatchObject({ str: 8, int: 17 });
    expect(lineaged.build.species?.applied).toContain('replaced.ability-str=0');
    const removed = await save({ expectedRevision: lineaged.revisions.build, build: { ...lineaged.build, features: lineaged.build.features.filter(feature => feature.source.catalogId !== draconblood.id) } });
    expect(removed.entity.abilityScores.str).toBe(8);
    expect(removed.build.species?.applied).not.toContain('fixed.str');
  });

  test('R8: a Half-Elf\'s Descent relinked to Fleet of Foot is no longer its lineage: Skill Versatility stays', async () => {
    const { read, save, detail, request, linked } = await packages(EVERY_SOURCE());
    const [halfElf, descent, fleet] = [await detail('species', 'Half-Elf'), await detail('lineage', 'Variant – Wood Elf Descent'),
      await detail('lineage', 'Variant – Wood Elf Descent – Fleet of Foot')];
    const skills: PcFeatureChoice = { key: 'skill-1', selections: [{ key: 'arcana', label: 'Arcana' }, { key: 'stealth', label: 'Stealth' }] };
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(halfElf) };
    const held = await save({ expectedRevision: first.revisions.build, build, acquire: [request(halfElf, first, build, [skills, linked('lineage', descent)], [descent])] });
    const relinked = await save({ expectedRevision: held.revisions.build, build: { ...held.build, features: held.build.features.map(feature => feature.source.catalogId === descent.id
      ? { ...feature, name: fleet.name, source: { name: fleet.name, catalogId: fleet.id } } : feature) } });
    expect(relinked.build.skills).toMatchObject({ arcana: { rank: 'proficient' }, stealth: { rank: 'proficient' } });
    expect(relinked.build.species?.applied ?? []).not.toContain('replaced.skill-1');
    expect(relinked.build.features.find(feature => feature.source.catalogId === fleet.id)?.from).toBeUndefined();
    expect(relinked.build.species?.choices?.find(choice => choice.key === 'skill-1')?.selections.map(entry => entry.key)).toEqual(['arcana', 'stealth']);
  });

  test('R9: a catalog change to Draconblood waits for an explicit refresh; an unrelated save keeps STR as acquired', async () => {
    const { read, save, detail, request, linked, command } = await packages(EVERY_SOURCE());
    const [dragonborn, draconblood] = [await detail('species', 'Dragonborn'), await detail('lineage', 'Draconblood')];
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(dragonborn) };
    const taken = await save({ expectedRevision: first.revisions.build, build, acquire: [
      request(dragonborn, first, build, [linked('lineage', draconblood)], [draconblood]), request(draconblood, first, build, []),
    ] });
    expect(taken.entity.abilityScores.str).toBe(8);
    // The GM's catalog no longer replaces STR +2 (a stored edit, as a reimport or editor would leave it).
    await dnd5ePool.execute(`UPDATE dnd5e.pc_catalog_options SET content = JSON_REMOVE(content, '$.metadata.replacesParentGrants'), revision = revision + 1 WHERE id = ?`,
      [draconblood.id]);
    const unrelated = await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, story: { notes: 'Scales.' } } });
    expect(unrelated.entity.abilityScores.str).toBe(8);
    expect(unrelated.build.species?.applied).toContain('replaced.ability-str');
    const feature = unrelated.build.features.find(entry => entry.source.catalogId === draconblood.id)!;
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: unrelated.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.entity.abilityScores.str).toBe(10);
    expect(refreshed.build.species?.applied).toEqual(expect.arrayContaining(['fixed.str', 'fixed.cha']));
    expect(refreshed.build.species?.applied?.some(mark => mark.startsWith('replaced.'))).toBe(false);
  });

  test('R10: a retake lowering STR by one of a background\'s two drops the rest before the feature\'s point: 11 sent as 10 saves 8', async () => {
    const { read, save, request, create } = await packages(XPHB_DEFAULT());
    const strong = await create({ kind: 'background', name: 'Strong Upbringing', description: 'Strong.', metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }] } });
    const values = ['str', 'dex'].map(value => ({ value, label: value.toUpperCase() }));
    const boon = await create({ kind: 'feat', name: 'Small Boon', description: 'A boon.', choices: [{ key: 'boost', label: 'Increase', kind: 'ability', count: 1, amount: 1, values }] });
    const first = await read();
    const build: PcBuild = { ...first.build, originScores: { method: 'manual', base: first.entity.abilityScores }, background: pcBuildOrigin(strong) };
    const taken = await save({ expectedRevision: first.revisions.build, build, acquire: [request(strong, first, build, [])] });
    expect(taken.entity.abilityScores.str).toBe(10);
    const boosted = await save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [request(boon, taken, taken.build, [{ key: 'boost', selections: [{ key: 'str', label: 'STR' }] }])] });
    expect(boosted.entity.abilityScores.str).toBe(11);

    const retake = await save({ expectedRevision: boosted.revisions.build, entity: { abilityScores: { ...boosted.entity.abilityScores, str: 10 } },
      build: { ...boosted.build, background: { ...boosted.build.background!, applied: [], choices: [] }, features: [] } });
    expect(retake.entity.abilityScores.str).toBe(8);
  });
});

// Step 14b fix round 2: the re-check's reopened R1, R5, R7 and R9 and new R11 and R12, through the player's own requests.
const refresh = (originRef: string, sheet: PcSheet, keys?: string[]) =>
  ({ kind: 'refreshOrigin', originRef, expected: { build: sheet.revisions.build }, ...(keys ? { keys } : {}) });
const tools = (sheet: PcSheet) => [...sheet.build.training.tools].sort();

describe('refresh and a package\'s own pick (14b-R1, fix round 2)', () => {
  test('a refresh keeps Rewarded\'s Lucky while the campaign hides it, with or without added keys, and shows the player nothing new', async () => {
    const { read, save, detail, takeBackground, pick, hide, command } = await packages(EVERY_SOURCE());
    const rewarded = await detail('background', 'Rewarded');
    const lucky = ok(await takeBackground(rewarded, [pick('branch.feats', 'feats-1')]));
    await hide('feat', 'Lucky');
    const before = await read();
    const plain = (await command(refresh('background', before)).expect(200)).body as PcSheet & { refreshIssues?: unknown[] };
    expect(plain.build.background?.choices).toEqual(lucky.build.background?.choices);
    expect(plain.refreshIssues ?? []).toEqual([]);
    // The held copy reads exactly as before: no new link, name or text reaches the player.
    expect(plain.build.features).toEqual(before.build.features);

    const lost = await save({ expectedRevision: plain.revisions.build, build: { ...plain.build, skills: { ...plain.build.skills, persuasion: { rank: 'none' } } } });
    const keyed = (await command(refresh('background', lost, [`${rewarded.id}:skill:persuasion`])).expect(200)).body as PcSheet;
    expect(keyed.build.skills.persuasion?.rank).toBe('proficient');
    expect(keyed.build.background?.choices).toEqual(lucky.build.background?.choices);
    expect(keyed.build.features).toEqual(before.build.features);
  });

  /** A homebrew background whose second package is one feat, which the GM later changes to another. */
  async function charter(world: Awaited<ReturnType<typeof packages>>) {
    const feat = (name: string) => world.create({ kind: 'feat', name, description: `${name}.` });
    const [keen, bright, dim] = [await feat('Keen Boon'), await feat('Bright Boon'), await feat('Dim Boon')];
    const input = (second: number) => ({
      kind: 'background', name: 'Synthetic Charter', description: 'A charter.',
      metadata: { groups: [{ id: 'feats', label: 'Feat', alternatives: [{ id: 'feats-1', label: 'Keen' }, { id: 'feats-2', label: 'Other' }] }] },
      choices: [
        { kind: 'catalog', key: 'feats-1', label: 'Feat', count: 1, optionIds: [keen.id], branch: { groupId: 'feats', alternativeId: 'feats-1' } },
        { kind: 'catalog', key: 'feats-2', label: 'Feat', count: 1, optionIds: [second], branch: { groupId: 'feats', alternativeId: 'feats-2' } },
      ],
    });
    const background = await world.create(input(bright.id));
    const taken = ok(await world.takeBackground(background, [world.pick('branch.feats', 'feats-2')]));
    expect(feats(taken)).toEqual([['Bright Boon', { ref: 'background', choice: 'feats-2' }]]);
    await world.replace(background.id, input(dim.id));
    return { background: await world.detailOf(background.id), taken, dim };
  }

  test('a catalog edit from Bright Boon to Dim Boon: a refresh with the new line replaces the held copy, never adds a second', async () => {
    const world = await packages(XPHB_DEFAULT());
    const { background, taken, dim } = await charter(world);
    const refreshed = (await world.command(refresh('background', taken, [`${background.id}:feature:choice.feats-2.${dim.id}`])).expect(200)).body as PcSheet;
    expect(feats(refreshed)).toEqual([['Dim Boon', { ref: 'background', choice: 'feats-2' }]]);
    expect(feats(await world.read())).toEqual([['Dim Boon', { ref: 'background', choice: 'feats-2' }]]);
  });

  test('the same edit: a refresh without keys gives up Bright Boon and offers Dim Boon; replaying the package then takes only Dim Boon', async () => {
    const world = await packages(XPHB_DEFAULT());
    const { background, taken } = await charter(world);
    const refreshed = (await world.command(refresh('background', taken)).expect(200)).body as PcSheet;
    expect(feats(refreshed)).toEqual([]);
    expect(refreshed.build.background?.choices?.map(choice => choice.key)).toEqual(['branch.feats']);
    const offered = resolveAcquirePlan(background, { build: refreshed.build, entity: refreshed.entity, characterLevel: 1 }).lines.filter(line => line.kind === 'feature');
    expect(offered.map(line => [line.label, line.alreadyPresent ?? false])).toEqual([['Dim Boon', false]]);
    const replayed = ok(await world.takeBackground(background, [world.pick('branch.feats', 'feats-2')], refreshed));
    expect(feats(replayed)).toEqual([['Dim Boon', { ref: 'background', choice: 'feats-2' }]]);
  });

  // Q54: taking the new target replaces the slot's held copy by the accepted line, before any refresh.
  const dimOnly = [['Dim Boon', { ref: 'background', choice: 'feats-2' }]];
  for (const [label, selections] of [['omitted', undefined], ['empty', []]] as const) {
    test(`the same edit: a player's keys-only acquisition of Dim Boon with selections ${label} replaces Bright Boon, never adds a second`, async () => {
      const world = await packages(XPHB_DEFAULT());
      const { background, taken, dim } = await charter(world);
      const accepted = ok(await world.put({
        expectedRevision: taken.revisions.build, build: taken.build,
        acquire: [{ optionId: background.id, ...(selections ? { selections } : {}), keys: [`${background.id}:feature:choice.feats-2.${dim.id}`] }],
      }));
      expect(feats(accepted)).toEqual(dimOnly);
      expect(accepted.build.background?.choices).toEqual(taken.build.background?.choices);
      expect(feats(await world.read())).toEqual(dimOnly);
    });
  }

  test('the same edit: a no-op and an unrelated save keep Bright Boon; replaying the package then takes Dim Boon alone, and an independent copy stays', async () => {
    const world = await packages(XPHB_DEFAULT());
    const { background, taken, dim } = await charter(world);
    const brightId = taken.build.features.find(feature => feature.name === 'Bright Boon')!.source.catalogId;
    const copy = { id: 'feature-own-bright', name: 'Bright Boon', category: 'feat' as const, paragraphs: ['Mine.'], source: { name: 'Bright Boon', catalogId: brightId }, choices: [] };
    const same = ok(await world.put({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [...taken.build.features, copy] } }));
    const unrelated = ok(await world.put({ expectedRevision: same.revisions.build, build: { ...same.build, skills: { ...same.build.skills, arcana: { rank: 'proficient' } } } }));
    expect(feats(unrelated)).toEqual([['Bright Boon', { ref: 'background', choice: 'feats-2' }], ['Bright Boon', undefined]]);
    const replay = world.request(background, unrelated, unrelated.build, [world.pick('branch.feats', 'feats-2')]);
    expect(replay.keys).toContain(`${background.id}:feature:choice.feats-2.${dim.id}`);
    const replayed = ok(await world.put({ expectedRevision: unrelated.revisions.build, build: unrelated.build, acquire: [replay] }));
    const expected = [['Bright Boon', undefined], ['Dim Boon', { ref: 'background', choice: 'feats-2' }]];
    expect(feats(replayed)).toEqual(expected);
    expect(feats(await world.read())).toEqual(expected);
  });
});

describe('Other proficiencies follow the house the save selects (14b-R5, fix round 2)', () => {
  test('Cannith drafted with Other proficiencies before the first save asks two tools, keeps the house through reload; Lyrandar asks three', async () => {
    const { read, put, request, detail, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    const first = await read();
    const custom = { tools: ["Thieves' Tools", 'Forgery Kit'] };
    const build: PcBuild = { ...first.build, background: { ...pcBuildOrigin(agent), custom } };
    // The house question stays asked while Other proficiencies stands in for its tools.
    expect(pcAcquireChoices(agent, { build, characterLevel: 1 }).map(choice => choice.key)).toEqual(['branch.house']);
    const lyrandar = await put({ expectedRevision: first.revisions.build, build, acquire: [request(agent, first, build, [pick('branch.house', 'lyrandar')])] });
    expect(lyrandar.status).toBe(400);
    expect(lyrandar.body.details).toEqual([expect.objectContaining({ path: 'build.background.custom.tools', message: expect.stringContaining('Choose 3 tools') })]);
    expect((await read()).revisions.build).toBe(first.revisions.build);

    const cannith = ok(await put({ expectedRevision: first.revisions.build, build, acquire: [request(agent, first, build, [pick('branch.house', 'cannith')])] }));
    expect(tools(cannith)).toEqual(['Forgery Kit', "Thieves' Tools"]);
    const reloaded = await read();
    expect(reloaded.build.background?.choices).toEqual([{ key: 'branch.house', selections: [{ key: 'cannith', label: 'Cannith' }] }]);
    expect(pcBackgroundGrantCounts(agent, reloaded.build.background?.choices)).toEqual({ skills: 2, tools: 2 });
    // An unrelated save keeps the custom tools as they are.
    const again = ok(await put({ expectedRevision: reloaded.revisions.build, build: { ...reloaded.build, story: { notes: 'Cannith.' } } }));
    expect(tools(again)).toEqual(['Forgery Kit', "Thieves' Tools"]);
  });

  test('Tinker\'s Tools held before Cannith stay the character\'s when Other proficiencies replaces Cannith\'s tools', async () => {
    const { read, save, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    const first = await read();
    const own = await save({ expectedRevision: first.revisions.build, build: { ...first.build, training: { ...first.build.training, tools: ["Tinker's Tools"] } } });
    const cannith = ok(await takeBackground(agent, [pick('branch.house', 'cannith')], own));
    expect(tools(cannith)).toEqual(["Alchemist's Supplies", "Tinker's Tools"]);
    const custom = await save({ expectedRevision: cannith.revisions.build, build: { ...cannith.build, background: { ...cannith.build.background!, custom: { tools: ["Thieves' Tools", 'Forgery Kit'] } } } });
    expect(tools(custom)).toEqual(['Forgery Kit', "Thieves' Tools", "Tinker's Tools"]);
  });

  test('Phiarlan with its instrument unanswered: a Lute learned apart stays when Other proficiencies replaces the house\'s tools', async () => {
    const { save, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    const phiarlan = ok(await takeBackground(agent, [pick('branch.house', 'phiarlan')]));
    expect(tools(phiarlan)).toEqual(['Disguise Kit']);
    const lute = await save({ expectedRevision: phiarlan.revisions.build, build: { ...phiarlan.build, training: { ...phiarlan.build.training, tools: [...phiarlan.build.training.tools, 'Lute'] } } });
    const custom = await save({ expectedRevision: lute.revisions.build, build: { ...lute.build, background: { ...lute.build.background!, custom: { tools: ["Thieves' Tools", 'Forgery Kit'] } } } });
    expect(tools(custom)).toEqual(['Forgery Kit', 'Lute', "Thieves' Tools"]);
  });
});

describe('a held species and its lineage (14b-R7, R9, fix round 2)', () => {
  test('R7: a held Dragonborn that declined both increases takes Draconblood with CHA +1 later; removing it gives no STR back', async () => {
    const { read, save, detail, request, linked } = await packages(EVERY_SOURCE());
    const [dragonborn, draconblood] = [await detail('species', 'Dragonborn'), await detail('lineage', 'Draconblood')];
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(dragonborn) };
    const plain = request(dragonborn, first, build, []);
    const declined = await save({ expectedRevision: first.revisions.build, build, acquire: [{ ...plain, keys: plain.keys.filter(key => !key.includes('abilityIncrease')) }] });
    expect(declined.entity.abilityScores).toMatchObject({ str: 8, cha: 10 });
    const lineaged = await save({ expectedRevision: declined.revisions.build, build: declined.build, acquire: [
      request(dragonborn, declined, declined.build, [linked('lineage', draconblood)], [draconblood]), request(draconblood, declined, declined.build, []),
    ] });
    expect(lineaged.entity.abilityScores).toMatchObject({ str: 8, int: 17, cha: 11 });
    expect(lineaged.build.species?.applied).toEqual(expect.arrayContaining(['fixed.cha', 'replaced.ability-str=0']));
    const removed = await save({ expectedRevision: lineaged.revisions.build, build: { ...lineaged.build, features: lineaged.build.features.filter(feature => feature.source.catalogId !== draconblood.id) } });
    expect(removed.entity.abilityScores).toMatchObject({ str: 8, cha: 11 });
    expect(removed.build.species?.applied).not.toContain('fixed.str');
  });

  /** Dragonborn taken with Draconblood and STR +2 ticked; `replacing`: whether the catalog's Draconblood replaces STR +2 then. */
  async function dragonbornWith(replacing: boolean) {
    const world = await packages(EVERY_SOURCE());
    const [dragonborn, draconblood] = [await world.detail('species', 'Dragonborn'), await world.detail('lineage', 'Draconblood')];
    const setReplacement = (on: boolean) => dnd5ePool.execute(on
      ? `UPDATE dnd5e.pc_catalog_options SET content = JSON_SET(content, '$.metadata.replacesParentGrants', JSON_ARRAY('ability-str')), revision = revision + 1 WHERE id = ?`
      : `UPDATE dnd5e.pc_catalog_options SET content = JSON_REMOVE(content, '$.metadata.replacesParentGrants'), revision = revision + 1 WHERE id = ?`, [draconblood.id]);
    if (!replacing) await setReplacement(false);
    const lineage = await world.detail('lineage', 'Draconblood');
    const first = await world.read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(dragonborn) };
    const taken = await world.save({ expectedRevision: first.revisions.build, build, acquire: [
      world.request(dragonborn, first, build, [world.linked('lineage', lineage)], [lineage]), world.request(lineage, first, build, []),
    ] });
    // The GM's catalog then flips the replacement (a stored edit, as a reimport or the editor would leave it).
    await setReplacement(!replacing);
    /** The held lineage answer replayed in a species acquisition with no new keys. */
    const replay = (sheet: PcSheet) => world.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      { optionId: dragonborn.id, selections: sheet.build.species!.choices!.filter(choice => choice.key === 'lineage'), keys: [] },
    ] });
    return { ...world, taken, replay, draconblood };
  }

  test('R9: replaying the held Draconblood answer after the catalog stops replacing STR +2 keeps STR as acquired until an explicit refresh', async () => {
    const { taken, replay, command } = await dragonbornWith(true);
    expect(taken.entity.abilityScores.str).toBe(8);
    const replayed = await replay(taken);
    expect(replayed.entity.abilityScores.str).toBe(8);
    expect(replayed.build.species?.applied).toContain('replaced.ability-str');
    const refreshed = (await command(refresh('species', replayed)).expect(200)).body as PcSheet;
    expect(refreshed.entity.abilityScores.str).toBe(10);
  });

  test('R9: replaying it after the catalog starts replacing STR +2 keeps STR as acquired until an explicit refresh', async () => {
    const { taken, replay, command } = await dragonbornWith(false);
    expect(taken.entity.abilityScores.str).toBe(10);
    const replayed = await replay(taken);
    expect(replayed.entity.abilityScores.str).toBe(10);
    expect(replayed.build.species?.applied?.some(mark => mark.startsWith('replaced.'))).toBe(false);
    const refreshed = (await command(refresh('species', replayed)).expect(200)).body as PcSheet;
    expect(refreshed.entity.abilityScores.str).toBe(8);
    expect(refreshed.build.species?.applied).toContain('replaced.ability-str=2');
  });

  test('R9: a refresh that drops a nested lineage pick gives the species back the choice it replaced', async () => {
    const { read, save, create, replace, request, linked, command } = await packages(XPHB_DEFAULT());
    const leaf = await create({ kind: 'lineage', name: 'Synthetic Leaf', description: 'A leaf.' });
    const twig = await create({ kind: 'lineage', name: 'Synthetic Twig', description: 'A twig.', metadata: { replacesParentGrants: ['skill-1'] } });
    const branchInput = (target: number) => ({ kind: 'lineage', name: 'Synthetic Branch', description: 'A branch.',
      choices: [{ kind: 'lineage', key: 'lineage', label: 'Variant', count: 1, optionIds: [target] }] });
    const branch = await create(branchInput(twig.id));
    const kin = await create({ kind: 'species', name: 'Synthetic Kin', description: 'Kin.', choices: [
      { kind: 'skill', key: 'skill-1', label: 'Skill Versatility', count: 1, values: [{ value: 'arcana', label: 'Arcana' }, { value: 'stealth', label: 'Stealth' }] },
      { kind: 'lineage', key: 'lineage', label: 'Lineage', count: 1, optionIds: [branch.id] },
    ] });
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(kin) };
    const held = await save({ expectedRevision: first.revisions.build, build, acquire: [
      request(kin, first, build, [{ key: 'skill-1', selections: [{ key: 'arcana', label: 'Arcana' }] }, linked('lineage', branch)], [branch]),
    ] });
    expect(held.build.skills.arcana?.rank).toBe('proficient');
    const nested = await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [request(branch, held, held.build, [linked('lineage', twig)], [twig])] });
    expect(nested.build.species?.applied).toContain('replaced.skill-1');
    expect(nested.build.skills.arcana?.rank ?? 'none').toBe('none');

    await replace(branch.id, branchInput(leaf.id));
    const feature = nested.build.features.find(entry => entry.source.catalogId === branch.id)!;
    const refreshed = (await command(refresh(`feature:${feature.id}`, nested)).expect(200)).body as PcSheet & { refreshIssues?: { field: string }[] };
    expect(refreshed.refreshIssues?.map(entry => entry.field)).toEqual(['choices.lineage']);
    expect(refreshed.build.species?.applied ?? []).not.toContain('replaced.skill-1');
    expect(pcAcquireChoices(kin, { build: refreshed.build, characterLevel: 1 }).map(choice => choice.key)).toContain('skill-1');
  });
});

describe('a retake that gives up the package\'s feat reopens the package (14b-R11, Q53)', () => {
  /** Synthetic Patron with History and its Skilled package. */
  async function patronSkilled() {
    const world = await packages(EVERY_SOURCE());
    const patron = await world.detail('background', 'Synthetic Patron');
    const taken = ok(await world.takeBackground(patron, [world.pick('branch.feats', 'feats-2')]));
    expect(feats(taken)).toEqual([['Skilled', { ref: 'background', choice: 'feats-2' }]]);
    expect(taken.build.skills.history?.rank).toBe('proficient');
    return { ...world, patron, taken };
  }

  test('a partial retake keeps History and gives up Skilled: the package is asked again, Mighty Boon is taken, and a reload agrees', async () => {
    const { read, save, takeBackground, pick, patron, taken } = await patronSkilled();
    const retake = await save({ expectedRevision: taken.revisions.build, entity: { abilityScores: taken.entity.abilityScores },
      build: { ...taken.build, background: { ...taken.build.background!, applied: [], choices: [] }, features: [] } });
    expect(feats(retake)).toEqual([]);
    expect(retake.build.skills.history?.rank).toBe('proficient');
    expect(retake.build.background?.choices ?? []).toEqual([]);
    expect(pcAcquireChoices(patron, { build: retake.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(['branch.feats']);
    const boon = ok(await takeBackground(patron, [pick('branch.feats', 'feats-1')], retake));
    expect(feats(boon)).toEqual([['Mighty Boon', { ref: 'background', choice: 'feats-1' }]]);
    const reloaded = await read();
    expect(feats(reloaded)).toEqual([['Mighty Boon', { ref: 'background', choice: 'feats-1' }]]);
    expect(reloaded.build.skills.history?.rank).toBe('proficient');
  });

  test('removing the package\'s Skilled outright reopens the package too, and keeps History', async () => {
    const { save, patron, taken } = await patronSkilled();
    const removed = await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } });
    expect(removed.build.background?.choices ?? []).toEqual([]);
    expect(removed.build.skills.history?.rank).toBe('proficient');
    expect(pcAcquireChoices(patron, { build: removed.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(['branch.feats']);
  });

  test('a complete retake that gives up History and Skilled starts the background fresh', async () => {
    const { save, patron, taken } = await patronSkilled();
    const retake = await save({ expectedRevision: taken.revisions.build, entity: { abilityScores: taken.entity.abilityScores },
      build: { ...taken.build, skills: { ...taken.build.skills, history: { rank: 'none' } }, background: { ...taken.build.background!, applied: [], choices: [] }, features: [] } });
    expect(feats(retake)).toEqual([]);
    expect(retake.build.background?.choices ?? []).toEqual([]);
    expect(retake.build.skills.history?.rank ?? 'none').toBe('none');
    expect(pcAcquireChoices(patron, { build: retake.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(['branch.feats']);
  });
});

describe('a hidden package feat still gives back its points (14b-R12)', () => {
  /** Synthetic Patron's Mighty Boon with its STR +2 applied (STR 10), an independent copy beside it, then hidden. */
  async function boonHidden() {
    const world = await packages(EVERY_SOURCE());
    const patron = await world.detail('background', 'Synthetic Patron');
    const mighty = await world.detail('feat', 'Mighty Boon');
    const boon = ok(await world.takeBackground(patron, [world.pick('branch.feats', 'feats-1')]));
    const feature = boon.build.features.find(entry => entry.name === 'Mighty Boon')!;
    const key = resolveAcquirePlan(mighty, { build: boon.build, entity: boon.entity, characterLevel: 1, featureId: feature.id }).lines
      .find(line => line.apply?.kind === 'abilityIncrease')!.key;
    const strong = ok(await world.put({ expectedRevision: boon.revisions.build, build: boon.build, acquire: [{ optionId: mighty.id, featureId: feature.id, keys: [key] }] }));
    expect(strong.entity.abilityScores.str).toBe(10);
    const copy = { id: 'feature-own-boon', name: 'Mighty Boon', category: 'feat' as const, paragraphs: ['Mine.'], source: { name: 'Mighty Boon', catalogId: mighty.id }, choices: [] };
    await world.save({ expectedRevision: strong.revisions.build, build: { ...strong.build, features: [...strong.build.features, copy] } });
    await world.hide('feat', 'Mighty Boon');
    return { ...world, patron, sheet: await world.read() };
  }
  const switchTo = (world: Awaited<ReturnType<typeof boonHidden>>, entity?: object) => world.put({
    expectedRevision: world.sheet.revisions.build, build: world.sheet.build, ...(entity ? { entity } : {}),
    acquire: [world.request(world.patron, world.sheet, world.sheet.build, [world.pick('branch.feats', 'feats-2')])],
  });

  test('switching to Skilled with no score sent takes the hidden feat and its STR +2; the independent copy stays, also once it is shown', async () => {
    const world = await boonHidden();
    const switched = ok(await switchTo(world));
    expect(switched.entity.abilityScores.str).toBe(8);
    expect(switched.build.features.filter(feature => feature.from?.ref === 'background').map(feature => feature.name)).toEqual(['Skilled']);
    expect(switched.build.features.some(feature => feature.id === 'feature-own-boon')).toBe(true);
    await world.show('feat', 'Mighty Boon');
    const shown = await world.read();
    expect(shown.entity.abilityScores.str).toBe(8);
    expect(feats(shown).map(([name]) => name).sort()).toEqual(['Mighty Boon', 'Skilled']);
  });

  test('switching with STR sent one lower takes the rest only once: 10 sent as 9 saves 8', async () => {
    const world = await boonHidden();
    const switched = ok(await switchTo(world, { abilityScores: { ...world.sheet.entity.abilityScores, str: 9 } }));
    expect(switched.entity.abilityScores.str).toBe(8);
  });

  // 14b-R13: removing the hidden package feat directly, with no acquisition, gives back its points the same way.
  for (const [label, str, saved] of [['no score sent', undefined, 8], ['STR sent one lower', 9, 8]] as const) {
    test(`removing the hidden Mighty Boon directly with ${label} saves STR ${saved}; the independent copy stays, also once it is shown`, async () => {
      const world = await boonHidden();
      const { sheet } = world;
      const removed = ok(await world.put({
        expectedRevision: sheet.revisions.build,
        build: { ...sheet.build, features: sheet.build.features.filter(feature => feature.from?.ref !== 'background') },
        ...(str === undefined ? {} : { entity: { abilityScores: { ...sheet.entity.abilityScores, str } } }),
      }));
      expect(removed.entity.abilityScores.str).toBe(saved);
      expect(removed.build.features.map(feature => feature.id)).toEqual(['feature-own-boon']);
      await world.show('feat', 'Mighty Boon');
      const shown = await world.read();
      expect(shown.entity.abilityScores.str).toBe(saved);
      expect(shown.build.features.map(feature => feature.id)).toEqual(['feature-own-boon']);
    });
  }
});

// 13-F003: turning Another feat off, or Reset to standard, gives the package its own feat back on the server, from the
// stored answer, even while the campaign hides that feat: the client's restore line is built from what the player can see.
describe('a reset restores the package\'s feat the campaign hides (13-F003)', () => {
  const own = (id: string, option: PcCatalogOptionDetail) => ({ id, name: option.name, category: 'feat' as const, paragraphs: [], source: { name: option.name, catalogId: option.id }, choices: [] });
  const packageFeats = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.from?.ref === 'background');

  /** The background taken with `alternative`, its feat then swapped for Another feat (with `extra` custom parts) and hidden. */
  async function swappedHidden(name: string, alternative: string, other: string, extra: object = {}, hidden = true) {
    const world = await packages(EVERY_SOURCE());
    const background = await world.detail('background', name);
    const taken = ok(await world.takeBackground(background, [world.pick('branch.feats', alternative)]));
    const [held] = packageFeats(taken);
    const heldId = held.source.catalogId!;
    const replacement = await world.detail('feat', other);
    const custom = await world.save({ expectedRevision: taken.revisions.build, build: { ...taken.build,
      background: { ...taken.build.background!, custom: { feat: 'feature-other', ...extra } }, features: [...taken.build.features, own('feature-other', replacement)] } });
    expect(packageFeats(custom)).toEqual([]);
    // The server keeps the slot and target Another feat set aside (17-R1–R3); a player who cannot read the target sees no mark.
    const mark = `aside.${held.from!.choice}=${heldId}`;
    expect((await world.gmRead()).build.background?.applied).toContain(mark);
    if (hidden) await world.setHidden(heldId, true);
    const sheet = await world.read();
    expect(JSON.stringify(sheet.build.background).includes(mark)).toBe(!hidden);
    expect((await world.gmRead()).build.background?.applied).toContain(mark);
    return { ...world, background, taken, held, heldId, sheet };
  }

  /** The player's save with no restore line (the hidden feat is not in the player's catalog) and what it sends back. */
  async function checkRestored(world: Awaited<ReturnType<typeof swappedHidden>>, response: { status: number; body: unknown }) {
    const saved = ok(response);
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual([[world.held.name, world.held.from]]);
    expect(saved.build.background?.choices).toEqual(world.taken.build.background?.choices);
    expect(saved.build.features.some(feature => feature.id === 'feature-other')).toBe(false);
    // The player reads the restored feat as the saved sheet shows it, with no link to the hidden option.
    expect(saved).toEqual(await world.read());
    expect(JSON.stringify(saved)).not.toContain(`"catalogId":${world.heldId}`);
    // The GM reads the stored link, and showing the feat again adds no second copy.
    expect(packageFeats(await world.gmRead()).map(feature => feature.source.catalogId)).toEqual([world.heldId]);
    await world.setHidden(world.heldId, false);
    expect(packageFeats(await world.read()).map(feature => [feature.name, feature.source.catalogId])).toEqual([[world.held.name, world.heldId]]);
  }

  test('Rewarded Lucky → Alert, Lucky hidden: turning Another feat off keeps the custom skills and restores one Lucky', async () => {
    const world = await swappedHidden('Rewarded', 'feats-1', 'Alert', { skills: ['arcana', 'history'] });
    const { sheet } = world;
    expect(sheet.build.skills.arcana?.rank).toBe('proficient');
    const custom = { ...sheet.build.background!.custom! };
    delete custom.feat;
    const response = await world.put({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, background: { ...sheet.build.background!, custom }, features: sheet.build.features.filter(feature => feature.id !== 'feature-other') } });
    await checkRestored(world, response);
    const after = await world.read();
    expect(after.build.background?.custom).toEqual({ skills: ['arcana', 'history'] });
    expect(after.build.skills.arcana?.rank).toBe('proficient');
  });

  test('Ruined Alert → Lucky, Alert hidden: Reset to standard restores one Alert', async () => {
    const world = await swappedHidden('Ruined', 'feats-1', 'Lucky');
    const { sheet } = world;
    const background = { ...sheet.build.background! };
    delete background.custom;
    const response = await world.put({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, background, features: sheet.build.features.filter(feature => feature.id !== 'feature-other') } });
    await checkRestored(world, response);
    expect((await world.read()).build.background?.custom).toBeUndefined();
  });

  test('the visible control: Reset to standard with the client\'s restore line saves exactly one Alert', async () => {
    const world = await swappedHidden('Ruined', 'feats-1', 'Lucky', {}, false);
    const { sheet, background: ruined } = world;
    const background = { ...sheet.build.background! };
    delete background.custom;
    const build = { ...sheet.build, background, features: sheet.build.features.filter(feature => feature.id !== 'feature-other') };
    const restore = world.request(ruined, sheet, build, []);
    expect(restore.keys).toEqual([`${ruined.id}:feature:choice.feats-1.${world.heldId}`]);
    const saved = ok(await world.put({ expectedRevision: sheet.revisions.build, build, acquire: [restore] }));
    expect(packageFeats(saved).map(feature => [feature.name, feature.source.catalogId])).toEqual([['Alert', world.heldId]]);
    expect(packageFeats(await world.read())).toHaveLength(1);
  });

  test('a save that keeps Another feat restores nothing', async () => {
    const world = await swappedHidden('Ruined', 'feats-1', 'Lucky');
    const { sheet } = world;
    const saved = await world.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, progressionNotes: 'Still Lucky.' } });
    expect(packageFeats(saved)).toEqual([]);
    expect(saved.build.features.some(feature => feature.id === 'feature-other')).toBe(true);
  });
});

// 17-R1–R3: a reset restores only the pick Another feat set aside, by the server's own record of its slot and target: never
// a fixed grant, a slot the GM retargeted or a forged record, and an explicit pick with its answer.
describe('a reset restores exactly the package pick Another feat set aside (17-R1–R3)', () => {
  const own = (id: string, option: PcCatalogOptionDetail) => ({ id, name: option.name, category: 'feat' as const, paragraphs: [], source: { name: option.name, catalogId: option.id }, choices: [] });
  const packageFeats = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.from?.ref === 'background');
  type World = Awaited<ReturnType<typeof packages>>;
  /** The player's Reset to standard: no custom parts, Another feat's feature gone, and the client's restore request if any. */
  const reset = (world: World, sheet: PcSheet, acquire?: (build: PcBuild) => PcAcquireRequest[], applied?: string[]) => {
    const background = { ...sheet.build.background! };
    delete background.custom;
    if (applied) background.applied = applied;
    const build = { ...sheet.build, background, features: sheet.build.features.filter(feature => feature.id !== 'feature-other') };
    return world.put({ expectedRevision: sheet.revisions.build, build, ...(acquire ? { acquire: acquire(build) } : {}) });
  };
  /** Another feat (Alert) turned on over the held package pick. */
  const swap = async (world: World, sheet: PcSheet) => world.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
    background: { ...sheet.build.background!, custom: { feat: 'feature-other' } }, features: [...sheet.build.features, own('feature-other', await world.detail('feat', 'Alert'))] } });
  /** The background newly taken with Another feat (Alert) from the start, with these answers. */
  const takeCustom = async (world: World, background: PcCatalogOptionDetail, selections: PcFeatureChoice[]) => {
    const first = await world.read();
    const build = { ...first.build, background: { ...pcBuildOrigin(background), custom: { feat: 'feature-other' } },
      features: [...first.build.features, own('feature-other', await world.detail('feat', 'Alert'))] } as PcBuild;
    return ok(await world.put({ expectedRevision: first.revisions.build, build, acquire: [world.request(background, first, build, selections)] }));
  };

  test('R1: a visible background taken with Another feat over its already hidden fixed feat grant restores nothing on reset', async () => {
    const world = await packages(EVERY_SOURCE());
    const boon = await world.create({ kind: 'feat', name: 'Hidden Boon', description: 'Secret rules.' });
    const grant = await world.create({ kind: 'background', name: 'Synthetic Grant', description: 'A grant.', references: [{ relation: 'grant', optionId: boon.id }] });
    await world.setHidden(boon.id, true);
    const taken = await takeCustom(world, await world.detailOf(grant.id), []);
    expect(feats(taken)).toEqual([['Alert', undefined]]);
    const saved = ok(await reset(world, taken));
    expect(saved.build.features).toEqual([]);
    expect(JSON.stringify(saved)).not.toContain('Hidden Boon');
    expect(JSON.stringify(saved)).not.toContain('Secret rules');
    expect(saved).toEqual(await world.read());
    expect((await world.gmRead()).build.features).toEqual([]);
  });

  test('R1, forged: a package never held under Another feat restores nothing, even with a sent aside mark', async () => {
    const world = await packages(EVERY_SOURCE());
    const rewarded = await world.detail('background', 'Rewarded');
    const target = rewarded.choices.find(choice => choice.key === 'feats-1');
    const luckyId = target && 'options' in target ? target.options[0].id : 0;
    const taken = await takeCustom(world, rewarded, [world.pick('branch.feats', 'feats-1')]);
    expect(packageFeats(taken)).toEqual([]);
    expect(taken.build.background?.choices?.map(choice => choice.key)).toEqual(['branch.feats']);
    await world.setHidden(luckyId, true);
    const saved = ok(await reset(world, await world.read(), undefined, [`aside.feats-1=${luckyId}`]));
    expect(packageFeats(saved)).toEqual([]);
    const gm = await world.gmRead();
    expect(packageFeats(gm)).toEqual([]);
    expect(gm.build.background?.applied ?? []).not.toContain(`aside.feats-1=${luckyId}`);
  });

  /** Synthetic Charter with Bright Boon taken in its Other package, then Another feat over it. */
  async function charterSwapped() {
    const world = await packages(XPHB_DEFAULT());
    const feat = (name: string) => world.create({ kind: 'feat', name, description: `${name} rules.` });
    const [keen, bright, dim] = [await feat('Keen Boon'), await feat('Bright Boon'), await feat('Dim Boon')];
    const input = (second: number) => ({
      kind: 'background', name: 'Synthetic Charter', description: 'A charter.',
      metadata: { groups: [{ id: 'feats', label: 'Feat', alternatives: [{ id: 'feats-1', label: 'Keen' }, { id: 'feats-2', label: 'Other' }] }] },
      choices: [
        { kind: 'catalog', key: 'feats-1', label: 'Feat', count: 1, optionIds: [keen.id], branch: { groupId: 'feats', alternativeId: 'feats-1' } },
        { kind: 'catalog', key: 'feats-2', label: 'Feat', count: 1, optionIds: [second], branch: { groupId: 'feats', alternativeId: 'feats-2' } },
      ],
    });
    const background = await world.create(input(bright.id));
    const taken = ok(await world.takeBackground(background, [world.pick('branch.feats', 'feats-2')]));
    expect(feats(taken)).toEqual([['Bright Boon', { ref: 'background', choice: 'feats-2' }]]);
    expect(packageFeats(await swap(world, taken))).toEqual([]);
    return { world, background, input, bright, dim, taken };
  }

  test('R2: the GM retargets the set-aside slot to a new hidden feat; a reset restores neither the old nor the new target', async () => {
    const { world, background, input, dim } = await charterSwapped();
    await world.replace(background.id, input(dim.id));
    await world.setHidden(dim.id, true);
    const saved = ok(await reset(world, await world.read()));
    expect(packageFeats(saved)).toEqual([]);
    expect(JSON.stringify(saved)).not.toContain('Dim Boon');
    const gm = await world.gmRead();
    expect(packageFeats(gm)).toEqual([]);
    expect(gm.build.background?.applied ?? []).toEqual([]);
  });

  test('R2 control: the unchanged slot whose target is merely hidden restores Bright Boon once, also once it is shown', async () => {
    const { world, bright, taken } = await charterSwapped();
    await world.setHidden(bright.id, true);
    const saved = ok(await reset(world, await world.read()));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual([['Bright Boon', { ref: 'background', choice: 'feats-2' }]]);
    expect(JSON.stringify(saved)).not.toContain(`"catalogId":${bright.id}`);
    expect(saved).toEqual(await world.read());
    expect(saved.build.background?.choices).toEqual(taken.build.background?.choices);
    await world.setHidden(bright.id, false);
    expect(packageFeats(await world.read()).map(feature => feature.source.catalogId)).toEqual([bright.id]);
  });

  /** Haunted One's Dark Gift package with Gift of the Depths picked, then Another feat over it. */
  async function giftSwapped() {
    const world = await packages(EVERY_SOURCE());
    const haunted = await world.detail('background', 'Haunted One');
    const depths = await world.detail('feat', 'Gift of the Depths');
    const taken = ok(await world.takeBackground(haunted, [world.pick('branch.feats', 'feats-2'), world.linked('feats-2', depths)]));
    expect(feats(taken)).toEqual([['Gift of the Depths', { ref: 'background', choice: 'feats-2' }]]);
    expect(packageFeats(await swap(world, taken))).toEqual([]);
    return { world, haunted, depths, taken };
  }
  const gift = [['Gift of the Depths', { ref: 'background', choice: 'feats-2' }]];

  test('R3: the explicit Gift of the Depths, hidden, comes back once on reset with its answer, through a reload', async () => {
    const { world, depths, taken } = await giftSwapped();
    await world.setHidden(depths.id, true);
    const saved = ok(await reset(world, await world.read()));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual(gift);
    expect(JSON.stringify(saved)).not.toContain(`"catalogId":${depths.id}`);
    expect(saved).toEqual(await world.read());
    const gm = await world.gmRead();
    expect(packageFeats(gm).map(feature => feature.source.catalogId)).toEqual([depths.id]);
    expect(gm.build.background?.choices?.find(choice => choice.key === 'feats-2')?.selections.map(pick => pick.catalogId)).toEqual([depths.id]);
    expect(saved.build.background?.choices?.map(choice => choice.key)).toEqual(taken.build.background?.choices?.map(choice => choice.key));
  });

  test('R3 visible: the client\'s reset (no answers, no line for the pick) keeps exactly one Gift of the Depths through a reload', async () => {
    const { world, haunted } = await giftSwapped();
    const sheet = await world.read();
    const saved = ok(await reset(world, sheet, build => [world.request(haunted, sheet, build, [])]));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual(gift);
    expect(packageFeats(await world.read()).map(feature => [feature.name, feature.from])).toEqual(gift);
  });

  test('R3: a Dark Gift answered anew in the reset (Ether) replaces the set-aside Depths: only Ether is held', async () => {
    const { world, haunted, depths } = await giftSwapped();
    const ether = await world.detail('feat', 'Gift of the Ether');
    await world.setHidden(depths.id, true);
    const sheet = await world.read();
    const saved = ok(await reset(world, sheet, build => [world.request(haunted, sheet, build, [world.linked('feats-2', ether)])]));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual([['Gift of the Ether', { ref: 'background', choice: 'feats-2' }]]);
    expect(packageFeats(await world.gmRead()).map(feature => feature.source.catalogId)).toEqual([ether.id]);
  });

  // 17-R5: a package feat the player removes in the very save that turns Another feat on was released, not set aside.
  test('R5: Rewarded\'s Lucky omitted as Another feat goes on is released, reopening the package, and a hidden reset restores nothing', async () => {
    const world = await packages(EVERY_SOURCE());
    const rewarded = await world.detail('background', 'Rewarded');
    const taken = ok(await world.takeBackground(rewarded, [world.pick('branch.feats', 'feats-1')]));
    const [lucky] = packageFeats(taken);
    expect([lucky.name, lucky.from]).toEqual(['Lucky', { ref: 'background', choice: 'feats-1' }]);
    const luckyId = lucky.source.catalogId!;
    const before = await world.gmRead();
    const saved = await world.save({ expectedRevision: taken.revisions.build, build: { ...taken.build,
      background: { ...taken.build.background!, custom: { feat: 'feature-other', skills: ['arcana', 'history'] } },
      features: [own('feature-other', await world.detail('feat', 'Alert'))] } });
    expect(feats(saved)).toEqual([['Alert', undefined]]);
    expect(saved).toEqual(await world.read());
    // The package answer goes; the custom parts, the fixed skills and the background's other marks stay.
    const released = await world.gmRead();
    expect(released.build.background?.choices ?? []).toEqual([]);
    expect(released.build.background?.custom).toEqual({ feat: 'feature-other', skills: ['arcana', 'history'] });
    expect(released.build.background?.applied ?? []).toEqual(before.build.background?.applied ?? []);
    expect(released.build.skills.arcana?.rank).toBe('proficient');
    await world.setHidden(luckyId, true);
    const reset = ok(await world.put({ expectedRevision: saved.revisions.build, build: { ...saved.build,
      background: { ...saved.build.background!, custom: { skills: ['arcana', 'history'] } }, features: [] } }));
    expect(packageFeats(reset)).toEqual([]);
    expect(reset).toEqual(await world.read());
    const gm = await world.gmRead();
    expect(packageFeats(gm)).toEqual([]);
    expect(gm.build.background?.choices ?? []).toEqual([]);
    expect(pcAcquireChoices(rewarded, { build: gm.build, characterLevel: 1 }).map(choice => choice.key)).toContain('branch.feats');
    expect(gm.build.background?.applied ?? []).toEqual(before.build.background?.applied ?? []);
    expect(gm.build.skills.arcana?.rank).toBe('proficient');
  });

  test('R5 control: the standard swap (Lucky sent) keeps the package and sets Lucky aside, which a hidden reset restores once', async () => {
    const world = await packages(EVERY_SOURCE());
    const rewarded = await world.detail('background', 'Rewarded');
    const taken = ok(await world.takeBackground(rewarded, [world.pick('branch.feats', 'feats-1')]));
    const luckyId = packageFeats(taken)[0].source.catalogId!;
    const swapped = await swap(world, taken);
    expect(feats(swapped)).toEqual([['Alert', undefined]]);
    const gm = await world.gmRead();
    expect(gm.build.background?.choices).toEqual(taken.build.background?.choices);
    expect(gm.build.background?.applied).toContain(`aside.feats-1=${luckyId}`);
    await world.setHidden(luckyId, true);
    const saved = ok(await reset(world, await world.read()));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual([['Lucky', { ref: 'background', choice: 'feats-1' }]]);
    expect(saved).toEqual(await world.read());
    expect(packageFeats(await world.gmRead()).map(feature => feature.source.catalogId)).toEqual([luckyId]);
  });
});

// 09-R6: a held feature's typed training question (the real XPHB Musician: three instruments) is closed only by its count of real
// values: a stored partial answer reloads open, completing it closes it, and no tool named after a tick is ever stored.
describe('a held feature\'s typed training answer after a reload (09-R6)', () => {
  test('one of three instruments reloads open with its tool held; the full answer closes it; nothing named Done is stored', async () => {
    const { read, save, stored, detail, request } = await setup();
    const musician = await detail('feat', 'Musician');
    const tools = musician.choices.find(choice => choice.kind === 'manual' && choice.training?.kind === 'tool');
    if (tools?.kind !== 'manual' || !tools.training) throw new Error('Musician has no typed instrument choice');
    const answer = (...names: string[]): PcFeatureChoice => ({ key: tools.key, selections: names.map(name => ({ key: name.toLowerCase(), label: name })) });
    const answered = async () => {
      const sheet = await read();
      const feature = sheet.build.features.find(entry => entry.source.catalogId === musician.id)!;
      return pcFeatureChoiceAnswered(sheet.build, musician, feature, tools);
    };

    const first = await read();
    const partial = [answer('Lute')];
    const keys = request(musician, first, first.build, partial).keys;
    await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [{ optionId: musician.id, selections: partial, keys }] });
    expect((await stored()).training.tools).toEqual(['Lute']);
    expect(await answered()).toBe(false);

    const sheet = await read();
    const feature = sheet.build.features.find(entry => entry.source.catalogId === musician.id)!;
    const whole = [answer('Lute', 'Drum', 'Horn')];
    const added = request(musician, sheet, sheet.build, whole, feature.id).keys;
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(entry => entry.id === feature.id ? { ...entry, choices: whole } : entry) },
      acquire: [{ optionId: musician.id, featureId: feature.id, selections: whole, keys: added }] });
    expect((await stored()).training.tools).toEqual(['Lute', 'Drum', 'Horn']);
    expect(await answered()).toBe(true);
    expect((await stored()).training.tools).not.toContain('Done');
  });
});

// catalog-effects-gaps 06: a weapon mastery pick is a saved answer on its class, subclass or feat, never training. The
// classes and the XPHB feat carry the importer's own awards (`masteryAwards` over `masteryKinds`); Field Master is the
// GM's editor-authored feat, whose typed kinds are stored as the same `weapon:` values.
describe('weapon mastery answers (catalog-effects-gaps 06)', () => {
  const weaponNames = ['Battleaxe', 'Glaive', 'Greataxe', 'Greatsword', 'Handaxe', 'Javelin', 'Longbow', 'Longsword', 'Maul', 'Musket'];
  const kinds = masteryKinds({ baseitem: weaponNames.map(name => ({ name, source: 'XPHB', weaponCategory: 'martial', mastery: ['Topple|XPHB'] })) });
  const FIGHTER = 'fighter' as PcClassId;
  const BARBARIAN = 'barbarian' as PcClassId;
  const PALADIN = 'paladin' as PcClassId;
  const pick = (key: string, ...labels: string[]): PcFeatureChoice =>
    ({ key, selections: labels.map(label => ({ key: `weapon:${pcTrainingKey(label)}`, label })) });

  async function masterySetup() {
    const http = createHttpAgent();
    const [gm, player] = await Promise.all([createGm(), createPlayer()]);
    const campaign = await createCampaign(gm.user, { members: [player.user] });
    const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name: 'Brakka', size: 'medium', ac: 12, hp: 12, speed: 30, imageUrl: null, abilityScores: { str: 15, dex: 12, con: 14, int: 8, wis: 10, cha: 12 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
    const read = async () => (await asToken(http.get(url()), gm.token).expect(200)).body as PcSheet;
    // The GM saves: these cases level the character beyond what a player may take without a grant.
    const put = (body: object) => asToken(http.put(url('/build')), gm.token).send(body);
    const stored = async () => {
      const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT build, build_revision FROM dnd5e.pc_sheets WHERE entity_id = ?', [id]);
      return rows[0] as { build: PcBuild; build_revision: number } | undefined;
    };
    const create = async (input: PcCatalogCreateInput) => {
      const { id: optionId } = (await asToken(http.post('/api/dnd5e/pc-options'), gm.token).send({ placement: 'global', ...input }).expect(201)).body as PcCatalogOptionDetail;
      return (await asToken(http.get(`/api/dnd5e/pc-options/${optionId}?campaignId=${campaign.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
    };
    const awards = (key: string, totals?: Record<number, number>) => {
      const { choices, diagnostic } = masteryAwards(key, totals ? { itemMasteriesProgression: totals } : {}, kinds);
      expect(diagnostic).toBeUndefined();
      return choices;
    };
    const fighter = await create({ kind: 'class', name: 'Fighter', description: 'Fights.', choices: awards('class:fighter|xphb', { 1: 3, 4: 4, 10: 5, 16: 6 }) });
    const barbarian = await create({ kind: 'class', name: 'Barbarian', description: 'Rages.', choices: awards('class:barbarian|xphb', { 1: 2, 4: 3, 10: 4 }) });
    const paladin = await create({ kind: 'class', name: 'Paladin', description: 'Swears.', choices: awards('class:paladin|xphb', { 1: 2 }) });
    const weaponMaster = await create({ kind: 'feat', name: 'Weapon Master', description: 'Masters a weapon.', choices: [
      { kind: 'ability', key: 'ability-1', label: 'Ability increase', count: 1, amount: 1, values: [{ value: 'str', label: 'Strength' }, { value: 'dex', label: 'Dexterity' }] },
      ...awards('feat:weapon master|xphb'),
    ] });
    // As the option editor stores a typed kind: `weapon:` + its training key, no category (D7, step 10).
    const fieldMaster = await create({ kind: 'feat', name: 'Field Master', description: 'Masters the field.', choices: [
      { kind: 'proficiency', mastery: true, key: 'mastery-1', label: 'Weapon mastery', count: 1, values: ['Longsword', 'Javelin', 'Maul'].map(label => ({ label, value: `weapon:${pcTrainingKey(label)}` })) },
    ] });
    const catalog = new Map([fighter, barbarian, paladin, weaponMaster, fieldMaster].map(option => [option.id, option]));
    /** A character of these classes (level records in order) with Longsword held as weapon training by hand. */
    const start = async (classes: [PcClassId, PcCatalogOptionDetail, number][]) => {
      const first = await read();
      const build: PcBuild = {
        ...first.build, startingClassId: classes[0][0], training: { ...first.build.training, weapons: ['Longsword'] },
        classes: classes.map(([classId, option, level]) => ({ id: classId, origin: pcBuildOrigin(option), hitDie: 10, level })),
        levels: classes.flatMap(([classId, , level]) => Array.from({ length: level }, () => classId)).map((classId, i) => ({ level: i + 1, classId, spells: [] })),
      };
      const response = await put({ expectedRevision: first.revisions.build, build });
      expect(response.body.details ?? []).toEqual([]);
      return response.body as PcSheet;
    };
    const classAnswer = (option: PcCatalogOptionDetail, classId: PcClassId, selections: PcFeatureChoice[]): PcAcquireRequest =>
      ({ optionId: option.id, classId, selections, keys: [] });
    /** A save that must be refused at `path`, writing nothing: the stored build and its revision stay. */
    const refused = async (body: object, path: string, message: unknown = expect.any(String)) => {
      const before = await stored();
      const response = await put(body);
      expect(response.status).toBe(400);
      expect(response.body.details).toEqual([{ path, message }]);
      expect(await stored()).toEqual(before);
    };
    const replace = (option: PcCatalogOptionDetail, choices: PcCatalogCreateInput['choices']) =>
      asToken(http.put(`/api/dnd5e/pc-options/${option.id}`), gm.token).send({ kind: option.kind, name: option.name, description: `${option.name}.`, choices }).expect(200);
    const hide = (option: PcCatalogOptionDetail) => asToken(http.put(`/api/dnd5e/pc-options/${option.id}/visibility`), gm.token).send({ hidden: true }).expect(200);
    const refresh = async (originRef: string) => {
      const { revisions } = await read();
      return (await asToken(http.post(url('/commands')), gm.token).send({ kind: 'refreshOrigin', originRef, expected: { build: revisions.build } }).expect(200)).body as PcSheet;
    };
    const asPlayer = {
      read: async () => (await asToken(http.get(url()), player.token).expect(200)).body as PcSheet,
      put: (body: object) => asToken(http.put(url('/build')), player.token).send(body),
    };
    /** A feat taken with these answers: its feature line ticked. */
    const featTaken = (option: PcCatalogOptionDetail, selections: PcFeatureChoice[]): PcAcquireRequest => ({ optionId: option.id, selections, keys: [`${option.id}:feature:${option.id}`] });
    /** A build lowered to `level` by hand, every answer as stored: what a client that cannot trim sends. */
    const lowered = (build: PcBuild, classId: PcClassId, level: number): PcBuild => ({
      ...build, classes: build.classes.map(entry => entry.id === classId ? { ...entry, level } : entry), levels: build.levels?.slice(0, level),
    });
    return {
      read, put, stored, create, fighter, barbarian, paladin, weaponMaster, fieldMaster, catalog, start, classAnswer, refused, replace, hide, refresh, asPlayer, featTaken, lowered,
    };
  }

  test('Brakka saves partial, then whole, Fighter picks on the class by award key; training never changes; unchanged GET → PUT keeps them', async () => {
    const { read, put, stored, fighter, start, classAnswer, refused } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 1]]);
    const partial = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin')])] }).expect(200)).body as PcSheet;
    expect(partial.build.classes[0].origin.choices).toEqual([pick('weapon-mastery-1', 'Longsword', 'Javelin')]);
    expect(partial.build.training).toEqual(sheet.build.training);
    // The award stays one open row with its stable key while it holds two of three.
    const openRows = (from: PcSheet) => resolveAcquirePlan(fighter, { build: from.build, characterLevel: 1, classId: FIGHTER, selections: from.build.classes[0].origin.choices })
      .lines.filter(line => line.unticked === 'choice');
    const open = openRows(partial);
    expect(open.map(line => line.key)).toEqual([`${fighter.id}:training:choice.weapon-mastery-1`]);

    // A repeat in one answer, an unknown kind and a premature award are refused and write nothing.
    await refused({ expectedRevision: partial.revisions.build, build: partial.build,
      acquire: [classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Javelin')])] }, 'acquire.0.selections.0.selections');
    await refused({ expectedRevision: partial.revisions.build, build: partial.build,
      acquire: [classAnswer(fighter, FIGHTER, [{ key: 'weapon-mastery-1', selections: [{ key: 'weapon:spoon', label: 'Spoon' }] }])] }, 'acquire.0.selections.0.selections.0.key');
    await refused({ expectedRevision: partial.revisions.build, build: partial.build,
      acquire: [classAnswer(fighter, FIGHTER, [pick('weapon-mastery-4', 'Longbow')])] }, 'acquire.0.selections.0.selections.0.key', 'The character has not reached this award.');

    const whole = (await put({ expectedRevision: partial.revisions.build, build: partial.build,
      acquire: [classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')])] }).expect(200)).body as PcSheet;
    expect((await stored())!.build.classes[0].origin.choices).toEqual([pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')]);
    expect(whole.build.training).toEqual(sheet.build.training);
    expect(openRows(whole)).toEqual([]);

    const reread = await read();
    await put({ expectedRevision: reread.revisions.build, build: reread.build }).expect(200);
    expect((await read()).build).toEqual(reread.build);
  });

  test('a kind once across awards and classes: Fighter 1 + Barbarian 1 cannot repeat Longsword, in one save or two; Longbow is fine; Barbarian 4 is gated by its own level', async () => {
    const { put, stored, fighter, barbarian, start, classAnswer, refused } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 3], [BARBARIAN, barbarian, 1]]);
    const fighterPicks = classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')]);
    // Simultaneous: the second request of one save takes the kind the first took.
    await refused({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [fighterPicks, classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-1', 'Greataxe', 'Longsword')])] }, 'acquire.1.selections.0.selections.1.key');
    // Character level 4, Barbarian 1: the Barbarian's level 4 award is not reached.
    await refused({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-4', 'Battleaxe')])] }, 'acquire.0.selections.0.selections.0.key', 'The character has not reached this award.');

    const first = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [fighterPicks] }).expect(200)).body as PcSheet;
    await refused({ expectedRevision: first.revisions.build, build: first.build,
      acquire: [classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-1', 'Longsword', 'Greataxe')])] }, 'acquire.0.selections.0.selections.0.key');
    // The printed melee limit is not checked: a Barbarian may master the Longbow.
    const both = (await put({ expectedRevision: first.revisions.build, build: first.build,
      acquire: [classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-1', 'Longbow', 'Greataxe')])] }).expect(200)).body as PcSheet;
    expect((await stored())!.build.classes.map(entry => entry.origin.choices)).toEqual([[fighterPicks.selections![0]], [pick('weapon-mastery-1', 'Longbow', 'Greataxe')]]);
    expect(both.build.training).toEqual(sheet.build.training);
  });

  test('Undo Fighter 4 loses only Longbow, and a later Undo below 1 of nothing else; training stays', async () => {
    const { put, read, fighter, catalog, start, classAnswer } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 4]]);
    const answers = [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword'), pick('weapon-mastery-4', 'Longbow')];
    const four = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [classAnswer(fighter, FIGHTER, answers)] }).expect(200)).body as PcSheet;
    expect(four.build.classes[0].origin.choices).toEqual(answers);
    const undo = resolveChangePlan(four, { kind: 'removeLevels', fromLevel: 4 }, catalog);
    expect(undo.build.classes[0].origin.choices).toEqual(answers.slice(0, 1));
    await put({ expectedRevision: four.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    const after = await read();
    expect(after.build.classes[0]).toMatchObject({ level: 3, origin: { choices: answers.slice(0, 1) } });
    expect(after.build.training).toEqual(sheet.build.training);
  });

  test('the Weapon Master feat on a Paladin 4 with Longsword and Javelin: neither repeats, Glaive saves on the feat, and losing the feat takes Glaive and STR +1 only', async () => {
    const { put, read, stored, paladin, weaponMaster, start, classAnswer, refused } = await masterySetup();
    const sheet = await start([[PALADIN, paladin, 4]]);
    const held = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [classAnswer(paladin, PALADIN, [pick('weapon-mastery-1', 'Longsword', 'Javelin')])] }).expect(200)).body as PcSheet;
    const feat = (mastery: string): PcAcquireRequest => {
      const selections = [{ key: 'ability-1', selections: [{ key: 'str', label: 'Strength' }] }, pick('weapon-mastery', mastery)];
      const keys = resolveAcquirePlan(weaponMaster, { build: held.build, entity: held.entity, characterLevel: 4, selections }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return { optionId: weaponMaster.id, selections, keys };
    };
    expect(feat('Glaive').keys).toEqual([`${weaponMaster.id}:feature:${weaponMaster.id}`, `${weaponMaster.id}:abilityIncrease:choice.ability-1.str`]);
    await refused({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Longsword')] }, 'acquire.0.selections.1.selections.0.key');
    await refused({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Javelin')] }, 'acquire.0.selections.1.selections.0.key');
    const taken = (await put({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Glaive')] }).expect(200)).body as PcSheet;
    const owned = taken.build.features.find(feature => feature.source.catalogId === weaponMaster.id)!;
    expect(owned.choices).toEqual([{ key: 'ability-1', selections: [{ key: 'str', label: 'Strength' }] }, pick('weapon-mastery', 'Glaive')]);
    expect(taken.entity.abilityScores.str).toBe(16);
    expect(taken.build.training).toEqual(sheet.build.training);

    // A direct change of the feat's answer to a held kind is judged as well, and writes nothing.
    const at = taken.build.features.indexOf(owned);
    const direct = { ...taken.build, features: taken.build.features.map(feature => feature === owned ? { ...feature, choices: [owned.choices[0], pick('weapon-mastery', 'Javelin')] } : feature) };
    await refused({ expectedRevision: taken.revisions.build, build: direct }, `build.features.${at}.choices.1.selections.0.key`);
    // The same feat answered Maul directly is a new pick of a free kind: it saves without an acquisition.
    const maul = { ...taken.build, features: taken.build.features.map(feature => feature === owned ? { ...feature, choices: [owned.choices[0], pick('weapon-mastery', 'Maul')] } : feature) };
    const swapped = (await put({ expectedRevision: taken.revisions.build, build: maul }).expect(200)).body as PcSheet;
    expect(swapped.build.features[at].choices[1]).toEqual(pick('weapon-mastery', 'Maul'));

    // Removing the feat (Features tab) takes its pick and its increase; the class's picks and the training stay.
    const removed = (await put({ expectedRevision: swapped.revisions.build, build: { ...swapped.build, features: swapped.build.features.filter(feature => feature.id !== owned.id) } })
      .expect(200)).body as PcSheet;
    expect(removed.entity.abilityScores.str).toBe(15);
    expect((await stored())!.build.classes[0].origin.choices).toEqual([pick('weapon-mastery-1', 'Longsword', 'Javelin')]);
    expect((await read()).build.training).toEqual(sheet.build.training);
  });

  test('the GM\'s typed Longsword and the imported Longsword are one kind: Field Master cannot repeat it; Maul saves and adds no training', async () => {
    const { put, paladin, fieldMaster, start, classAnswer, refused } = await masterySetup();
    const sheet = await start([[PALADIN, paladin, 4]]);
    const held = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [classAnswer(paladin, PALADIN, [pick('weapon-mastery-1', 'Longsword', 'Javelin')])] }).expect(200)).body as PcSheet;
    const feat = (mastery: string): PcAcquireRequest => ({ optionId: fieldMaster.id, selections: [pick('mastery-1', mastery)], keys: [`${fieldMaster.id}:feature:${fieldMaster.id}`] });
    await refused({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Longsword')] }, 'acquire.0.selections.0.selections.0.key');
    const taken = (await put({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Maul')] }).expect(200)).body as PcSheet;
    expect(taken.build.features.find(feature => feature.source.catalogId === fieldMaster.id)?.choices).toEqual([pick('mastery-1', 'Maul')]);
    expect(taken.build.training).toEqual(sheet.build.training);
  });

  test('06-R1: a refresh after the GM deletes a mastery choice keeps Longsword training held by hand, for an imported and an editor key; a typed proficiency still goes', async () => {
    const { put, read, stored, create, fighter, fieldMaster, start, classAnswer, replace, refresh, featTaken } = await masterySetup();
    const armsTraining = await create({ kind: 'feat', name: 'Arms Training', description: 'Trains.', choices: [
      { kind: 'proficiency', key: 'weapon-1', label: 'Choose a weapon', count: 1, values: [{ label: 'Maul', value: 'weapon:maul', category: 'weapon' }] },
    ] });
    const sheet = await start([[FIGHTER, fighter, 1]]);
    const maul = [{ key: 'weapon-1', selections: [{ key: 'weapon:maul', label: 'Maul' }] }];
    await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')]),
      { ...featTaken(armsTraining, maul), keys: resolveAcquirePlan(armsTraining, { build: sheet.build, entity: sheet.entity, characterLevel: 1, selections: maul }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key) },
    ] }).expect(200);
    expect((await read()).build.training.weapons.slice().sort()).toEqual(['Longsword', 'Maul']);
    // The server marks each held mastery answer as one.
    expect((await stored())!.build.classes[0].origin.applied).toContain('mastery.weapon-mastery-1');

    // The imported key: the Fighter's award is deleted and the class refreshed.
    // The imported awards are proficiency choices, which the editor input takes as they are.
    await replace(fighter, fighter.choices.filter(choice => choice.key !== 'weapon-mastery-1') as PcCatalogCreateInput['choices']);
    await refresh(`class:${FIGHTER}`);
    expect((await stored())!.build.classes[0].origin.choices).toEqual([]);
    expect((await read()).build.training.weapons.slice().sort()).toEqual(['Longsword', 'Maul']);

    // The editor's key: Field Master's Longsword, then its choice deleted and the feat refreshed.
    const free = await read();
    await put({ expectedRevision: free.revisions.build, build: free.build, acquire: [featTaken(fieldMaster, [pick('mastery-1', 'Longsword')])] }).expect(200);
    const field = (await read()).build.features.find(feature => feature.source.catalogId === fieldMaster.id)!;
    expect(field.source.applied).toContain('mastery.mastery-1');
    await replace(fieldMaster, []);
    await refresh(`feature:${field.id}`);
    expect((await stored())!.build.features.find(feature => feature.id === field.id)?.choices).toEqual([]);
    expect((await read()).build.training.weapons.slice().sort()).toEqual(['Longsword', 'Maul']);

    // The control: an ordinary typed weapon proficiency removed from its feat gives its training back.
    await replace(armsTraining, []);
    const arms = (await read()).build.features.find(feature => feature.source.catalogId === armsTraining.id)!;
    await refresh(`feature:${arms.id}`);
    expect((await read()).build.training.weapons).toEqual(['Longsword']);
  });

  test('06-R2: two new picks of one kind in one save are refused whatever the request order: Barbarian before Fighter, and a feat before a class', async () => {
    const { stored, fighter, barbarian, fieldMaster, start, classAnswer, refused, featTaken } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 3], [BARBARIAN, barbarian, 1]]);
    await refused({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-1', 'Greataxe', 'Longsword')]),
      classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')]),
    ] }, 'acquire.1.selections.0.selections.0.key', "The character already has this weapon's mastery: choose another.");
    await refused({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      featTaken(fieldMaster, [pick('mastery-1', 'Longsword')]),
      classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Javelin', 'Longsword', 'Greatsword')]),
    ] }, 'acquire.1.selections.0.selections.1.key', "The character already has this weapon's mastery: choose another.");
    expect((await stored())!.build.classes.map(entry => entry.origin.choices)).toEqual([[], []]);
  });

  test('06-R3: lowering Fighter 4 to 3 and sending its level 4 Longbow back in the same save is refused; the plain Undo saves', async () => {
    const { put, stored, fighter, start, classAnswer, refused, lowered } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 4]]);
    const answers = [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword'), pick('weapon-mastery-4', 'Longbow')];
    const four = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [classAnswer(fighter, FIGHTER, answers)] }).expect(200)).body as PcSheet;
    await refused({ expectedRevision: four.revisions.build, build: lowered(four.build, FIGHTER, 3), acquire: [classAnswer(fighter, FIGHTER, [answers[1]])] },
      'acquire.0.selections.0.selections.0.key', 'The character has not reached this award.');
    await put({ expectedRevision: four.revisions.build, build: lowered(four.build, FIGHTER, 3) }).expect(200);
    expect((await stored())!.build.classes[0].origin.choices).toEqual(answers.slice(0, 1));
  });

  test('06-R4: a Barbarian award posted as a new feature at Fighter 3 / Barbarian 1 is refused at its build path', async () => {
    const { read, stored, fighter, barbarian, start, refused } = await masterySetup();
    await start([[FIGHTER, fighter, 3], [BARBARIAN, barbarian, 1]]);
    const sheet = await read();
    const posed = { id: 'feature-posed', name: 'Barbarian', category: 'feat', source: { name: 'Barbarian', catalogId: barbarian.id }, choices: [pick('weapon-mastery-4', 'Battleaxe')], paragraphs: [] };
    const features = [...sheet.build.features, posed];
    await refused({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features } },
      `build.features.${features.length - 1}.choices.0.selections.0.key`, "This award is not this owner's to give.");
    expect((await stored())!.build.features.map(feature => feature.id)).not.toContain('feature-posed');
  });

  test('06-R5: a hidden Fighter 4 Undone to 3 by its player loses Longbow and its mark and keeps its level 1 picks; an unrelated redacted save keeps all', async () => {
    const { put, stored, fighter, start, classAnswer, hide, asPlayer } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 4]]);
    const answers = [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword'), pick('weapon-mastery-4', 'Longbow')];
    await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [classAnswer(fighter, FIGHTER, answers)] }).expect(200);
    await hide(fighter);
    // An unrelated save of the player's redacted read keeps everything stored.
    const before = (await stored())!.build;
    const seen = await asPlayer.read();
    expect(seen.build.classes[0].origin).not.toHaveProperty('catalogId');
    expect((await asPlayer.put({ expectedRevision: seen.revisions.build, build: { ...seen.build, story: { ...seen.build.story, notes: 'Grim.' } } })).status).toBe(200);
    expect((await stored())!.build.classes).toEqual(before.classes);

    const again = await asPlayer.read();
    const undo = resolveChangePlan(again, { kind: 'removeLevels', fromLevel: 4 }, new Map());
    const response = await asPlayer.put({ expectedRevision: again.revisions.build, build: undo.build, entity: undo.entity });
    expect(response.body.details ?? []).toEqual([]);
    expect(response.status).toBe(200);
    const after = (await stored())!.build.classes[0];
    expect(after).toMatchObject({ level: 3, origin: { catalogId: fighter.id, choices: answers.slice(0, 1) } });
    expect(after.origin.applied).toContain('mastery.weapon-mastery-1');
    expect(after.origin.applied).not.toContain('mastery.weapon-mastery-4');
    expect((await stored())!.build.training).toEqual(sheet.build.training);
  });

  test('06-R6: Undo to 4 keeps an editor-authored feat taken at 4 and its Glaive; its award at 5 loses Maul, in the preview and on a save that sends it back', async () => {
    const { put, read, stored, create, fighter, catalog, start, featTaken, lowered } = await masterySetup();
    const drillMaster = await create({ kind: 'feat', name: 'Drill Master', description: 'Drills.', choices: [
      { kind: 'proficiency', mastery: true, key: 'mastery-1', label: 'Weapon mastery', count: 1, values: ['Glaive', 'Maul'].map(label => ({ label, value: `weapon:${pcTrainingKey(label)}` })) },
      { kind: 'proficiency', mastery: true, key: 'mastery-2', level: 5, label: 'Weapon mastery', count: 1, values: ['Glaive', 'Maul'].map(label => ({ label, value: `weapon:${pcTrainingKey(label)}` })) },
    ] });
    const sheet = await start([[FIGHTER, fighter, 4]]);
    await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [featTaken(drillMaster, [pick('mastery-1', 'Glaive')])] }).expect(200);
    const four = await read();
    const five = (await put({ expectedRevision: four.revisions.build, build: {
      ...four.build, classes: [{ ...four.build.classes[0], level: 5 }], levels: [...four.build.levels!, { level: 5, classId: FIGHTER, spells: [] }],
    } }).expect(200)).body as PcSheet;
    const feat = five.build.features.find(feature => feature.source.catalogId === drillMaster.id)!;
    const answered = (await put({ expectedRevision: five.revisions.build, build: five.build, acquire: [
      { optionId: drillMaster.id, featureId: feat.id, selections: [pick('mastery-2', 'Maul')], keys: [] },
    ] }).expect(200)).body as PcSheet;
    const held = answered.build.features.find(feature => feature.id === feat.id)!;
    expect(held.choices).toEqual([pick('mastery-1', 'Glaive'), pick('mastery-2', 'Maul')]);

    // The preview: the feat stays (taken at 4) with Glaive only.
    const undo = resolveChangePlan(answered, { kind: 'removeLevels', fromLevel: 5 }, new Map(catalog).set(drillMaster.id, drillMaster));
    expect(undo.build.features.find(feature => feature.id === feat.id)?.choices).toEqual([pick('mastery-1', 'Glaive')]);
    // A save that sends the feat back as stored: the server drops Maul itself.
    await put({ expectedRevision: answered.revisions.build, build: lowered(answered.build, FIGHTER, 4) }).expect(200);
    const after = (await stored())!.build.features.find(feature => feature.id === feat.id)!;
    expect(after.choices).toEqual([pick('mastery-1', 'Glaive')]);
    expect(after.source.applied).toContain('mastery.mastery-1');
    expect(after.source.applied).not.toContain('mastery.mastery-2');
    expect((await read()).build.training).toEqual(sheet.build.training);
  });
});

describe('Divination Savant adds only the chosen spells to the Wizard book', () => {
  const classId = 'wizard' as PcClassId;
  const answer = (level: number, ...ids: number[]): PcFeatureChoice => ({
    key: `savant-${level}`, selections: ids.map((spellId, i) => ({ key: `new-${i}`, label: 'Client label', spellId })),
  });
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });

  async function jonas() {
    const world = await setup('Jonas');
    const { gm, http, read, save, url, command } = world;
    const create = async (input: PcCatalogCreateInput) =>
      (await asToken(http.post('/api/dnd5e/pc-options'), gm.token).send({ placement: 'global', ...input }).expect(201)).body as PcCatalogOptionDetail;
    const wizard = await create({ kind: 'class', name: 'Wizard', description: 'Spellbook.', metadata: {
      subclassEntryLevel: 3, spellcasting: { ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4, 5, 6, 7, 9],
        bookByLevel: [6, 2, 2, 2, 2], allowLowerBookLevels: true },
    } });
    const diviner = await create({ kind: 'subclass', name: 'Diviner', description: 'Divination Savant.', parentId: wizard.id,
      choices: [3, 5].map(level => ({
        kind: 'spell', destination: 'book', key: `savant-${level}`, label: 'Divination Savant', level, count: level === 3 ? 2 : 1,
        filter: { levels: level === 3 ? [1, 2] : [1, 2, 3], schools: ['divination'], classes: ['Wizard'] },
      })),
    });
    const spell = async (name: string, level: number, { school = 'divination', listed = true, hidden = false, ritual = false } = {}) => {
      const { id } = ((await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
        name, source: 'homebrew', level, school, ritual, concentration: false, castingTime: '1 action', castingUnit: 'action',
        range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false }, materialConsumed: false, duration: 'Instantaneous',
        description: `${name} rules.`, classes: ['Wizard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden },
      }).expect(201)).body as { spell: { id: number } }).spell;
      if (listed) await asToken(http.put(`/api/dnd5e/spells/${id}/lists`), gm.token).send({ optionIds: [wizard.id] }).expect(200);
      return id;
    };
    const comprehend = await spell('Comprehend Languages', 1, { ritual: true });
    const detect = await spell('Detect Thoughts', 2);
    const clairvoyance = await spell('Clairvoyance', 3);
    const start = async (level: number, ordinary: number[] = []) => {
      const first = await read();
      const build: PcBuild = {
        ...first.build, startingClassId: classId, classes: [{ id: classId, level, hitDie: 6, origin: pcBuildOrigin(wizard), subclass: pcBuildOrigin(diviner) }],
        levels: Array.from({ length: level }, (_, i) => ({
          level: i + 1, classId, spells: i === 0 ? ordinary.slice(0, 6) : ordinary.slice(4 + 2 * i, 6 + 2 * i),
        })),
        spellSources: ordinary.length ? [{ id: 'book' as PcBuild['spellSources'][number]['id'], classId, origin: { name: wizard.name, catalogId: wizard.id },
          spells: ordinary.map(spellId => ({ id: `ordinary-${spellId}` as PcBuild['spellSources'][number]['spells'][number]['id'],
            spellId, level: 1, name: 'Client label', availability: 'preparable' })) }] : [],
      };
      return { expectedRevision: first.revisions.build, build, acquire: [{ optionId: wizard.id, classId, keys: [`${wizard.id}:classRules:class`] }] };
    };
    const take = (build: PcBuild, ...selections: PcFeatureChoice[]): PcAcquireRequest => {
      const { lines } = resolveAcquirePlan(diviner, { build, classId, characterLevel: build.classes[0].level, selections });
      return { optionId: diviner.id, classId, selections, keys: lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key) };
    };
    const submit = (sheet: PcSheet, ...choices: PcFeatureChoice[]) =>
      save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [take(sheet.build, ...choices)] });
    const refuse = async (body: object, status = 400) => {
      const before = await read();
      await asToken(http.put(url('/build')), gm.token).send(body).expect(status);
      const after = await read();
      expect(after.revisions).toEqual(before.revisions);
      expect(after.build).toEqual(before.build);
      expect(after.play).toEqual(before.play);
    };
    const refresh = async (sheet: PcSheet) => (await command({
      kind: 'refreshOrigin', originRef: `subclass:${classId}`, expected: { build: sheet.revisions.build },
    }).expect(200)).body as PcSheet;
    return { ...world, create, start, take, submit, refuse, refresh, wizard, diviner, spell, comprehend, detect, clairvoyance };
  }

  test('Jonas keeps all twelve ordinary picks at four, his copy and his rituals through Undo and subclass loss', async () => {
    const { start, take, save, read, submit, command, wizard, diviner, spell, comprehend, detect, clairvoyance } = await jonas();
    const ordinary: number[] = [];
    for (let i = 1; i <= 14; i++) ordinary.push(await spell(`Ordinary ${i}`, 1, { ritual: i === 1 }));
    const first = await start(3, ordinary.slice(0, 10));
    const partial = await save({ ...first, acquire: [...first.acquire, take(first.build, answer(3, comprehend))] });
    const book = (sheet: PcSheet) => sheet.build.spellSources[0];
    const bonus = (sheet: PcSheet) => pcSpellMarks(sheet.build.classes[0].subclass).map(mark => mark.id);
    const languages = book(partial).spells.find(row => row.spellId === comprehend)!;
    expect(languages).toMatchObject({ name: 'Comprehend Languages', level: 1, ritual: true, availability: 'preparable', inSpellbook: true });
    expect(bonus(partial)).toEqual([languages.id]);
    const full = await submit(await read(), answer(3, comprehend, detect));
    const thoughts = book(full).spells.find(row => row.spellId === detect)!;
    expect(bonus(full)).toEqual([languages.id, thoughts.id]);
    expect(full.build.classes[0].subclass?.choices).toMatchObject([{ key: 'savant-3', selections: [
      { label: 'Comprehend Languages', spellId: comprehend }, { label: 'Detect Thoughts', spellId: detect },
    ] }]);
    expect(full.play.preparedSpellIds).toEqual([]);
    expect(full.calculated.spells.filter(row => bonus(full).includes(row.id))).toMatchObject([
      { prepared: false, canPrepare: true }, { prepared: false, canPrepare: true },
    ]);
    const again = await submit(full, ...full.build.classes[0].subclass!.choices!);
    expect(again.revisions).toEqual(full.revisions);
    expect(again.build).toEqual(full.build);
    await command({ kind: 'cast', sourceId: book(full).id, spellId: languages.id, payment: { kind: 'ritual' }, expected: expected(again) }).expect(200);
    const advance = async (sheet: PcSheet, level: number, ...choices: PcFeatureChoice[]) => {
      const source = book(sheet);
      const spells = ordinary.slice((level - 4) * 2 + 10, (level - 4) * 2 + 12);
      const build: PcBuild = {
        ...sheet.build, classes: [{ ...sheet.build.classes[0], level }], levels: [...sheet.build.levels!, { classId, level, spells }],
        spellSources: [{ ...source, spells: [...source.spells, ...spells.map(spellId => ({
          ...source.spells[0], id: `ordinary-${spellId}` as typeof languages.id, spellId,
        }))] }],
      };
      return save({ expectedRevision: sheet.revisions.build, build, acquire: [take(build, ...choices)] });
    };
    const four = await advance(await read(), 4);
    expect(four.build.spellSources).toHaveLength(1);
    expect(book(four).spells).toHaveLength(14);
    expect(four.build.levels?.flatMap(row => row.spells)).toEqual(ordinary.slice(0, 12));
    const copied = { ...languages, id: 'independent-copy' as typeof languages.id };
    const withCopy = await save({ expectedRevision: four.revisions.build, build: {
      ...four.build, spellSources: [{ ...book(four), spells: [...book(four).spells, copied] }],
    } });
    const five = await advance(withCopy, 5, answer(5, clairvoyance));
    expect(book(five).spells).toHaveLength(18);
    const sight = book(five).spells.find(row => row.spellId === clairvoyance)!;
    expect(bonus(five)).toEqual([languages.id, thoughts.id, sight.id]);
    expect(five.build.levels?.flatMap(row => row.spells)).toEqual(ordinary);
    let prepared = five;
    for (const spellId of [copied.id, thoughts.id, sight.id]) {
      prepared = (await command({ kind: 'setPrepared', sourceId: book(five).id, spellId, prepared: true, expected: expected(prepared) }).expect(200)).body as PcSheet;
    }
    const options = new Map([wizard, diviner].map(option => [option.id, option]));
    const undo = resolveChangePlan(prepared, { kind: 'removeLevels', fromLevel: 5 }, options);
    expect(undo.drops.preparedSpellIds).toEqual([sight.id]);
    expect(undo.build.spellSources).toEqual(withCopy.build.spellSources);
    await save({ expectedRevision: prepared.revisions.build, build: undo.build });
    const back = await read();
    expect(back.build.spellSources).toEqual(withCopy.build.spellSources);
    expect(bonus(back)).toEqual([languages.id, thoughts.id]);
    expect(back.play.preparedSpellIds).toEqual([copied.id, thoughts.id]);
    const remove = resolveChangePlan(back, { kind: 'subclass', classId }, options);
    expect(remove.drops.preparedSpellIds).toEqual([thoughts.id]);
    await save({ expectedRevision: back.revisions.build, build: remove.build });
    const left = await read();
    expect(book(left).spells).toEqual([...book(four).spells.filter(row => !bonus(four).includes(row.id)), copied]);
    expect(left.play.preparedSpellIds).toEqual([copied.id]);
    await command({ kind: 'cast', sourceId: book(left).id, spellId: copied.id, payment: { kind: 'ritual' }, expected: expected(left) }).expect(200);
  });

  test('a refused award leaves both revisions and the held book unchanged, including collisions with the same save', async () => {
    const { start, take, save, refuse, spell, comprehend, detect, clairvoyance, diviner } = await jonas();
    const copied = await spell('Copied', 1);
    const first = await start(4);
    const held = await save({ ...first, acquire: [...first.acquire, take(first.build, answer(3, comprehend))] });
    const source = held.build.spellSources[0];
    const copy = { ...source.spells[0], id: 'copy' as typeof source.spells[number]['id'], spellId: copied, name: 'Copied' };
    const sheet = await save({ expectedRevision: held.revisions.build, build: {
      ...held.build, spellSources: [{ ...source, spells: [...source.spells, copy] }],
    } });
    const { build, revisions } = sheet;
    const attempt = (...choices: PcFeatureChoice[]) => ({ expectedRevision: revisions.build, build, acquire: [take(build, ...choices)] });
    for (const id of [
      await spell('Other school', 1, { school: 'evocation' }), await spell('Off list', 1, { listed: false }),
      await spell('Secret', 1, { hidden: true }), await spell('Cantrip', 0), clairvoyance, copied, comprehend,
    ]) await refuse(attempt(answer(3, comprehend, id)));
    await refuse(attempt(answer(3, comprehend, detect, copied)));
    await refuse(attempt(answer(5, detect)));
    await refuse({ ...attempt(answer(3, comprehend, detect)), expectedRevision: held.revisions.build }, 409);
    const valid = attempt(answer(3, comprehend, detect));
    await refuse({ ...valid, acquire: [{ ...valid.acquire[0], keys: [] }] });
    const [book] = build.spellSources;
    await refuse({ ...valid, build: { ...build, spellSources: [book, { ...book, id: 'second', spells: [] }] } });
    await refuse({ ...valid, build: { ...build, spellSources: [{ ...book, origin: pcBuildOrigin(diviner) }] } });
    const five: PcBuild = { ...build, classes: [{ ...build.classes[0], level: 5 }],
      levels: [...build.levels!, { level: 5, classId, spells: [] }] };
    const later = take(five, answer(5, detect));
    await refuse({ ...valid, build: five, acquire: [...valid.acquire, later] });
    await refuse({ ...valid, build: five, acquire: [later, ...valid.acquire] });
    await refuse({ ...valid, build: five, acquire: [take(five, answer(3, comprehend, detect), answer(5, detect))] });
    const ordinary = { ...copy, id: 'ordinary' as typeof copy.id, spellId: detect, level: 2 };
    await refuse({ ...valid, build: { ...five, levels: [...build.levels!, { level: 5, classId, spells: [detect] }],
      spellSources: [{ ...book, spells: [...book.spells, ordinary] }] } });
    const retry = await save(valid);
    expect(retry.build.spellSources[0].spells.map(row => row.spellId)).toEqual([comprehend, copied, detect]);
  });

  test('a hidden subclass still releases only its lost award on a direct level decrease, even with the old book posted', async () => {
    const { start, take, save, read, player, hide, diviner, comprehend, clairvoyance } = await jonas();
    const first = await start(5);
    const full = await save({ ...first, acquire: [...first.acquire, take(first.build, answer(3, comprehend), answer(5, clairvoyance))] });
    await hide(diviner);
    const seen = await read(player.token);
    expect(seen.build.classes[0].subclass?.catalogId).toBeUndefined();
    expect(seen.build.classes[0].subclass?.applied).toBeUndefined();
    await save({ expectedRevision: seen.revisions.build, build: {
      ...seen.build, classes: [{ ...seen.build.classes[0], level: 4 }], levels: seen.build.levels!.slice(0, 4),
    } }, player.token);
    const lowered = await read();
    expect(lowered.build.spellSources[0].spells).toEqual([full.build.spellSources[0].spells[0]]);
    expect(lowered.build.classes[0].subclass?.choices).toMatchObject([{ key: 'savant-3' }]);
    expect(pcSpellMarks(lowered.build.classes[0].subclass).map(mark => mark.level)).toEqual([3]);
  });

  test('replacing and refreshing one answer preserves an independent grant and a hidden pick through a player save', async () => {
    const { http, gm, player, start, take, save, read, stored, submit, create, request, refresh, spell, comprehend, detect, wizard } = await jonas();
    const gift = await create({ kind: 'feat', name: 'Mind Reader', description: 'Granted separately.',
      choices: [{ kind: 'spell', key: 'gift', label: 'Spell', count: 1, filter: { levels: [2] } }] });
    const first = await start(3);
    const independent = request(gift, await read(), first.build, [{ ...answer(3, detect), key: 'gift' }]);
    const taken = await save({ ...first, acquire: [...first.acquire, independent, take(first.build, answer(3, comprehend, detect))] });
    const [feat, book] = taken.build.spellSources;
    expect(feat.featureId).toBe(taken.build.features[0].id);
    expect(feat.spells).toMatchObject([{ spellId: detect, availability: 'alwaysPrepared' }]);
    expect(book).toMatchObject({ classId, origin: { catalogId: wizard.id }, ritualFromSpellbook: true });
    expect(book.featureId).toBeUndefined();
    const replacement = await spell('Other Divination', 2);
    const swapped = await submit(taken, answer(3, comprehend, replacement));
    expect(swapped.build.spellSources[0]).toEqual(feat);
    expect(swapped.build.spellSources[1].spells).toEqual([book.spells[0], expect.objectContaining({ spellId: replacement })]);
    await asToken(http.put(`/api/dnd5e/spells/${comprehend}/visibility`), gm.token).send({ scope: 'library', hidden: true }).expect(200);
    const seen = await read(player.token);
    expect(seen.build.classes[0].subclass?.choices?.[0].selections[0].spellId).toBeUndefined();
    expect(seen.build.spellSources[1].spells[0].spellId).toBeUndefined();
    expect(seen.calculated.spells.find(row => row.id === book.spells[0].id)?.spellId).toBeUndefined();
    await save({ expectedRevision: seen.revisions.build, build: seen.build }, player.token);
    expect((await read()).revisions).toEqual(swapped.revisions);
    expect(await stored()).toEqual(swapped.build);
    await asToken(http.put(`/api/dnd5e/spells/${replacement}/lists`), gm.token).send({ optionIds: [] }).expect(200);
    const changed = await refresh(swapped);
    expect(changed.refreshIssues).toHaveLength(1);
    expect(changed.build.spellSources).toEqual([feat, { ...book, spells: [book.spells[0]] }]);
    expect(changed.build.classes[0].subclass?.choices).toMatchObject([{ key: 'savant-3', selections: [{ spellId: comprehend }] }]);
    expect(pcSpellMarks(changed.build.classes[0].subclass).map(mark => mark.id)).toEqual([book.spells[0].id]);
  });
});
