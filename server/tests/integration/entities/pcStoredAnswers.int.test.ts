import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAbility, PcBuild, PcClassId, PcFeatureChoice, PcFeatureId, PcOrigin, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin, pcBuildOrigins, pcCatalogOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcBackgroundGrantCounts, pcBranchChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/branches.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { asiFeatId } from 'shared/domain/encounters/dnd5e/pcLevels.js';
import { dnd5ePool } from 'src/db.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { finalScores, heldIncreases } from '../../../../client/src/pages/Compendium/components/pcSheet/build/scores.js';
import { accepted, setup, packages, XPHB_DEFAULT, EVERY_SOURCE, ok, feats, refresh } from '../../support/pcStoredAnswersSetup.js';

// Step 10-r7: a class's, subclass's, species' or background's answers are stored on it by the build save, with the choice
// key each answers; a feature acquired for a choice names it; a level record names its spells. On the real XPHB Elf.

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
      range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous',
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
      range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous',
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
  test('Rewarded on the XPHB default import offers the 2024 printings of its feats; a forged package is refused and writes nothing', async () => {
    const { read, detail, takeBackground, pick } = await packages(XPHB_DEFAULT());
    const rewarded = await detail('background', 'Rewarded');
    expect(pcBranchChoices(rewarded)).toEqual([expect.objectContaining({ key: 'branch.feats',
      values: ['Lucky', 'Magic Initiate', 'Skilled'].map(label => expect.objectContaining({ label })) })]);
    const taken = ok(await takeBackground(rewarded, [pick('branch.feats', 'feats-2')]));
    expect(feats(taken)).toEqual([['Magic Initiate', { ref: 'background', choice: 'feats-2' }]]);
    expect(taken.build.skills).toMatchObject({ insight: { rank: 'proficient' }, persuasion: { rank: 'proficient' } });

    const forged = await takeBackground(rewarded, [pick('branch.feats', 'feats-4')], taken);
    expect(forged.status).toBe(400);
    expect((await read()).revisions.build).toBe(taken.revisions.build);
  });

  test('Rewarded with PHB imported asks one question; Magic Initiate comes alone; a second package, two at once or a hidden feat are refused', async () => {
    const { read, detail, takeBackground, pick, linked, hide } = await packages(EVERY_SOURCE());
    const rewarded = await detail('background', 'Rewarded');
    const sheet = await read();
    const asked = pcAcquireChoices(rewarded, { build: { ...sheet.build, background: pcBuildOrigin(rewarded) }, characterLevel: 1 });
    // The substitutes for its fixed skills (C14-6) are asked only of a character who holds one.
    expect(asked.filter(choice => !(choice.kind === 'proficiency' && choice.substituteFor)).map(choice => [choice.key, 'values' in choice ? choice.values.map(value => value.label) : []]))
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
    expect(pcAcquireChoices(rewarded, { build: custom.build, characterLevel: 1 }).filter(choice => !(choice.kind === 'proficiency' && choice.substituteFor)).map(choice => choice.key)).toEqual([]);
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

  test('Ruined on the XPHB default import through the player API: one 2024 feat, and a forged one is refused', async () => {
    const xphb = await packages(XPHB_DEFAULT());
    const plain = await xphb.detail('background', 'Ruined');
    const taken = ok(await xphb.takeBackground(plain, [xphb.pick('branch.feats', 'feats-1')]));
    expect(feats(taken)).toEqual([['Alert', { ref: 'background', choice: 'feats-1' }]]);
    expect((await xphb.takeBackground(plain, [xphb.pick('branch.feats', 'feats-4')], taken)).status).toBe(400);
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

describe('a score maximum arriving on increases a character already holds', () => {
  const values = ['str', 'dex', 'int', 'wis'].map(value => ({ value, label: value.toUpperCase() }));
  const half = (name: string) => ({ kind: 'feat' as const, name, description: name,
    choices: [{ key: 'boost', label: 'Increase', kind: 'ability' as const, count: 1, amount: 1, values }] });
  const upbringing = { kind: 'background' as const, name: 'Old Upbringing', description: 'Old.', metadata: { abilityIncreases: [{ ability: 'con', amount: 2 }] },
    choices: [{ key: 'split', label: 'Increases', kind: 'weightedAbility' as const, distributions: [[1, 1]], values }] };
  /** The same options as the next import writes them: every increase now stops at 20. */
  const capped = <T extends { choices: readonly object[]; metadata?: { abilityIncreases?: readonly object[] } }>(input: T) => ({
    ...input, choices: input.choices.map(choice => ({ ...choice, ceiling: 20 })),
    ...(input.metadata ? { metadata: { abilityIncreases: input.metadata.abilityIncreases!.map(entry => ({ ...entry, ceiling: 20 })) } } : {}),
  });
  const boost = (ability: string): PcFeatureChoice => ({ key: 'boost', selections: [{ key: ability, label: ability.toUpperCase() }] });

  /** A background's two kinds of increase, a half feat taken at level 1 and one whose increase was left unticked. */
  async function held() {
    const made = await packages(XPHB_DEFAULT());
    const [background, stout, idle] = [await made.create(upbringing), await made.create(half('Stout Feat')), await made.create(half('Idle Feat'))];
    const split = { key: 'split', distribution: [1, 1], selections: ['int', 'wis'].map(value => ({ key: value, label: value.toUpperCase(), weight: 1 })) };
    const first = await made.read();
    let sheet = ok(await made.takeBackground(background, [split]));
    const at1 = { id: asiFeatId(1) as PcFeatureId, name: stout.name, source: pcCatalogOrigin(stout), category: 'feat' as const, paragraphs: [], choices: [], acquiredAtLevel: 1 };
    const build: PcBuild = { ...first.build, ...sheet.build, startingClassId: 'typed' as PcClassId,
      classes: [{ id: 'typed' as PcClassId, origin: { name: 'Fighter' }, level: 1, hitDie: 10 }],
      levels: [{ level: 1, classId: 'typed' as PcClassId, hp: { method: 'max', value: 10 }, spells: [] }], features: [...sheet.build.features, at1] };
    sheet = await made.save({ expectedRevision: sheet.revisions.build, build,
      acquire: [{ ...made.request(stout, sheet, build, [boost('str')]), featureId: at1.id,
        keys: resolveAcquirePlan(stout, { build, entity: sheet.entity, characterLevel: 1, featureId: at1.id, selections: [boost('str')] }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key) }] });
    const request = made.request(idle, sheet, sheet.build, [boost('str')]);
    sheet = await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ ...request, keys: request.keys.filter(key => !key.includes(':abilityIncrease:')) }] });
    expect(sheet.entity.abilityScores).toMatchObject({ str: 9, con: 14, int: 16, wis: 14 });
    // Raised by hand past what the increases will allow.
    sheet = await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { abilityScores: { ...sheet.entity.abilityScores, str: 21, con: 21, int: 21 } } });
    await made.replace(background.id, capped(upbringing));
    await made.replace(stout.id, capped(half('Stout Feat')));
    await made.replace(idle.id, capped(half('Idle Feat')));
    const featureOf = (sheet: PcSheet, id: number) => sheet.build.features.find(feature => feature.source.catalogId === id)!;
    return { ...made, sheet, stout, idle, featureOf };
  }
  const raised = { str: 21, dex: 14, con: 21, int: 21, wis: 14 };

  test('an unrelated save and a refresh of each option keep a score above 20 and add nothing for the unticked increase', async () => {
    const made = await held();
    let sheet = await made.save({ expectedRevision: made.sheet.revisions.build, build: { ...made.sheet.build, story: { notes: 'Old hand.' } } });
    expect(sheet.entity.abilityScores).toMatchObject(raised);
    for (const ref of ['background', `feature:${made.featureOf(sheet, made.stout.id).id}`, `feature:${made.featureOf(sheet, made.idle.id).id}`]) {
      sheet = ok(await made.command(refresh(ref, sheet)));
      expect(sheet.entity.abilityScores).toMatchObject(raised);
    }
    // With room again the unticked increase still waits for the player.
    sheet = await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { abilityScores: { ...sheet.entity.abilityScores, str: 12 } } });
    expect(ok(await made.command(refresh(`feature:${made.featureOf(sheet, made.idle.id).id}`, sheet))).entity.abilityScores.str).toBe(12);
  });

  test('Undo and removal give each point back once, and the unticked increase gives none', async () => {
    const made = await held();
    const undo = resolveChangePlan(made.sheet, { kind: 'removeLevels', fromLevel: 1 }, new Map([[made.stout.id, made.stout]]));
    let sheet = await made.save({ expectedRevision: made.sheet.revisions.build, build: undo.build, entity: undo.entity });
    expect(sheet.entity.abilityScores).toMatchObject({ ...raised, str: 20 });
    sheet = await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [] } });
    expect(sheet.entity.abilityScores).toMatchObject({ ...raised, str: 20 });
    const gone = resolveChangePlan(sheet, { kind: 'background' }, new Map([[sheet.build.background!.catalogId!, await made.detailOf(sheet.build.background!.catalogId)]]));
    sheet = await made.save({ expectedRevision: sheet.revisions.build, build: gone.build, entity: gone.entity });
    expect(sheet.entity.abilityScores).toMatchObject({ str: 20, con: 19, int: 20, wis: 13 });
  });

  test('a new +2 that would pass 20 is refused, for a feat and for a background\'s own split', async () => {
    const made = await packages(XPHB_DEFAULT());
    const award = await made.create(capped({ ...half('Heavy Feat'), choices: [{ ...half('Heavy Feat').choices[0], amount: 2 }] }));
    let sheet = await made.save({ expectedRevision: (await made.read()).revisions.build, build: (await made.read()).build,
      entity: { abilityScores: { ...(await made.read()).entity.abilityScores, str: 19 } } });
    const refused = await made.put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [made.request(award, sheet, sheet.build, [boost('str')])] });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body.details)).toContain('above 20');

    const custom = (abilities: { ability: PcAbility; amount: 1 | 2 }[]) => ({ ...sheet.build, background: { name: 'Drifter', custom: { abilities } } });
    const over = await made.put({ expectedRevision: sheet.revisions.build, build: custom([{ ability: 'str', amount: 2 }, { ability: 'dex', amount: 1 }]) });
    expect(over.status).toBe(400);
    expect(JSON.stringify(over.body.details)).toContain('above 20');
    sheet = await made.save({ expectedRevision: sheet.revisions.build, build: custom([{ ability: 'str', amount: 1 }, { ability: 'dex', amount: 2 }]) });
    expect(sheet.entity.abilityScores).toMatchObject({ str: 20, dex: 16 });
  });

  describe('a custom background increase is judged by the scores this save types (C2-R1)', () => {
    type Custom = { ability: PcAbility; amount: 1 | 2 }[];
    /** A level 1 Fighter with these scores and a typed background, whose own increases are in the scores already. */
    async function typed(scores: Partial<Record<PcAbility, number>>, base: Partial<Record<PcAbility, number>>, abilities?: Custom) {
      const made = await packages(XPHB_DEFAULT());
      const first = await made.read();
      const background = { name: 'Drifter', ...(abilities ? { custom: { abilities } } : {}) };
      const start = { ...first.entity.abilityScores, str: 10, dex: 14, con: 14, ...scores };
      const build: PcBuild = { ...first.build, background, startingClassId: 'typed' as PcClassId,
        classes: [{ id: 'typed' as PcClassId, origin: { name: 'Fighter' }, level: 1, hitDie: 10 }],
        levels: [{ level: 1, classId: 'typed' as PcClassId, hp: { method: 'max', value: 10 }, spells: [] }],
        originScores: { method: 'manual', base: { ...start, ...Object.fromEntries((abilities ?? []).map(({ ability, amount }) => [ability, start[ability] - amount])), ...base } } };
      // The increases go on at legal scores. The totals above 20 are raised by hand after that.
      const placed = await made.save({ expectedRevision: first.revisions.build, build });
      const sheet = await made.save({ expectedRevision: placed.revisions.build, build: placed.build, entity: { abilityScores: start } });
      expect(sheet.entity.abilityScores).toMatchObject(start);
      return { ...made, sheet, build: sheet.build };
    }
    const strength: Custom = [{ ability: 'str', amount: 2 }, { ability: 'dex', amount: 1 }];
    const drifter = (abilities: Custom, name = 'Drifter') => ({ name, custom: { abilities } });

    test('a lower base typed in the same save does not make room past 20, and nothing is stored', async () => {
      const made = await typed({ str: 21 }, { str: 20 });
      const edit = (base: number) => ({ expectedRevision: made.sheet.revisions.build,
        build: { ...made.build, background: drifter(strength), originScores: { method: 'manual' as const, base: { ...made.build.originScores!.base, str: base } } },
        entity: { abilityScores: { ...made.sheet.entity.abilityScores, str: base + 1 } } });
      const over = await made.put(edit(18));
      expect(over.status).toBe(400);
      expect(JSON.stringify(over.body.details)).toContain('above 20');
      const stored = await made.read();
      expect(stored.revisions.build).toBe(made.sheet.revisions.build);
      expect(stored.entity.abilityScores).toMatchObject({ str: 21, dex: 14 });
      expect((await made.save(edit(17))).entity.abilityScores).toMatchObject({ str: 20, dex: 15 });
    });

    test('an unchanged increase above 20 saves, with a score raised by hand too', async () => {
      const made = await typed({ str: 21, dex: 15 }, { str: 19, dex: 14 }, strength);
      let sheet = await made.save({ expectedRevision: made.sheet.revisions.build, build: { ...made.build, story: { notes: 'Old hand.' } } });
      expect(sheet.entity.abilityScores).toMatchObject({ str: 21, dex: 15 });
      sheet = await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { abilityScores: { ...sheet.entity.abilityScores, str: 23 } } });
      expect(sheet.entity.abilityScores).toMatchObject({ str: 23, dex: 15 });
      sheet = await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: drifter([{ ability: 'str', amount: 1 }, { ability: 'dex', amount: 2 }]) } });
      expect(sheet.entity.abilityScores).toMatchObject({ str: 22, dex: 16 });
    });

    // Two typed backgrounds link nothing: only their names tell that the first one's increases are gone.
    test.each<[string, Partial<Record<PcAbility, number>>, Custom]>([
      ['a score above 20', { str: 21, dex: 15 }, strength],
      ['the maximum HP', { con: 16, dex: 15 }, [{ ability: 'con', amount: 2 }, { ability: 'dex', amount: 1 }]],
    ])('another typed background with the same increases keeps %s', async (_, scores, abilities) => {
      const made = await typed(scores, {}, abilities);
      const gone = resolveChangePlan(made.sheet, { kind: 'background' }, new Map());
      for (const { ability, amount } of abilities) expect(gone.entity.abilityScores[ability]).toBe(scores[ability]! - amount);
      const sheet = await made.save({ expectedRevision: made.sheet.revisions.build, entity: gone.entity,
        build: { ...gone.build, background: drifter(abilities, 'Wanderer') } });
      expect(sheet.entity.abilityScores).toMatchObject(scores);
      expect(sheet.entity.hp).toBe(made.sheet.entity.hp);
    });
  });
});
