import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClass, PcFeatureChoice, PcFieldIssue, PcOriginRef, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan, type PcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID, setup } from '../../support/pcAcquireSetup.js';

// Update of a held option whose answer has a pick that no longer fits: the picks that still fit stay, one left out only
// for its printing stays, and any other goes alone and is named. Excerpts of the pinned 5etools records (01b77a4f):
// the XPHB Fighter and Barbarian, the AU Arcane Archer with three of its shots, and five base weapons.

const shot = (name: string, source: string) => ({ name, source, featureType: ['AS'], entries: [`${name}.`] });
const weapon = (name: string, type: string, mastery: string) =>
  ({ name, source: 'XPHB', type: `${type}|XPHB`, rarity: 'none', weapon: true, weaponCategory: name === 'Longbow' ? 'martial' : 'simple', mastery: [`${mastery}|XPHB`] });

const inputs = {
  classFiles: [
    { file: 'class-fighter.json', data: {
      class: [{ name: 'Fighter', source: 'XPHB', edition: 'one', hd: { number: 1, faces: 10 }, classFeatures: [] }],
      subclass: [{ name: 'Arcane Archer', shortName: 'Arcane Archer', source: 'AU', className: 'Fighter', classSource: 'XPHB', edition: 'one',
        optionalfeatureProgression: [{ name: 'Arcane Shots', featureType: ['AS'], progression: { 3: 2, 7: 3, 10: 4, 15: 5, 18: 6 } }], subclassFeatures: [] }],
    } },
    { file: 'class-barbarian.json', data: {
      class: [{ name: 'Barbarian', source: 'XPHB', edition: 'one', hd: { number: 1, faces: 12 }, classFeatures: [], itemMasteriesProgression: { 1: 2, 4: 3, 10: 4 } }],
    } },
  ],
  races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] },
  optionalFeatures: { optionalfeature: [shot('Grasping Arrow', 'XGE'), shot('Banishing Shot', 'AU'), shot('Seeking Shot', 'AU')] },
  itemsBase: { baseitem: [weapon('Longbow', 'R', 'Slow'), weapon('Handaxe', 'M', 'Vex'), weapon('Club', 'M', 'Slow'), weapon('Dagger', 'M', 'Nick'), weapon('Mace', 'M', 'Sap')] },
};
const converted = () => buildPcCatalogImportPlan(inputs, createSourceFilter({ exclude: [], includeReprinted: true }));

const ARCHER = 'subclass:arcane archer|fighter|xphb|au';
const FIGHTER = 'class:fighter|xphb';
const BARBARIAN = 'class:barbarian|xphb';
const ARROW = 'optionalFeature:grasping arrow|xge';
const BANISHING = 'optionalFeature:banishing shot|au';
const SEEKING = 'optionalFeature:seeking shot|au';
const SHOTS = 'optionalfeatureProgression-1-3';
const LONGBOW = { value: 'weapon:longbow', label: 'Longbow' };

/** The plan as an earlier import gave it: either book's shots, and every weapon for a Barbarian's mastery. */
const earlier = (plan: PcCatalogImportPlan): PcCatalogImportPlan => ({
  ...plan,
  rows: plan.rows.map(row => ({ ...row, content: { ...row.content, choices: row.content.choices.map(choice =>
    choice.kind === 'optionalFeature' ? { ...choice, filter: { families: choice.filter.families } }
      : choice.kind === 'proficiency' && choice.mastery ? { ...choice, values: [...choice.values, LONGBOW] } : choice) } })),
});

type Refreshed = PcSheet & { refreshIssues?: PcFieldIssue[] };

async function world() {
  const made = await setup();
  const load = async (plan: PcCatalogImportPlan, revision: string) => {
    expect(plan.invalid).toEqual([]);
    expect((await import5eToolsPcCatalog(plan, { revision, mode: 'upsert', continueOnError: false })).failed).toEqual([]);
  };
  await load(earlier(converted()), 'earlier');
  const option = async (key: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', [key]);
    if (!rows[0]) throw new Error(`Missing ${key}`);
    return made.detail((rows[0] as { id: number }).id);
  };
  /** A character of these levels in the class, saved with its and its subclass's answers and every ticked line. */
  const start = async (level: number, klass: PcCatalogOptionDetail, answers: PcFeatureChoice[], subclass?: PcCatalogOptionDetail) => {
    const sheet = await made.read();
    const entry: PcClass = { id: ID, origin: pcBuildOrigin(klass), ...(subclass ? { subclass: pcBuildOrigin(subclass) } : {}), level, hitDie: 10 };
    const build: PcBuild = { ...sheet.build, startingClassId: ID, classes: [entry],
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) };
    const request = (target: PcCatalogOptionDetail, selections: PcFeatureChoice[]): PcAcquireRequest => ({
      optionId: target.id, classId: ID, classLevel: level, ...(selections.length ? { selections } : {}),
      keys: resolveAcquirePlan(target, { build, entity: sheet.entity, classId: ID, classLevel: level, characterLevel: level, selections }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
    });
    const response = await made.save({ expectedRevision: sheet.revisions.build, build,
      acquire: subclass ? [request(klass, []), request(subclass, answers)] : [request(klass, answers)] });
    expect(response.body.details ?? []).toEqual([]);
    expect(response.status).toBe(200);
    return made.read();
  };
  const update = async (originRef: PcOriginRef) => (await made.command({
    kind: 'refreshOrigin', originRef, expected: { build: (await made.read()).revisions.build },
  }).expect(200)).body as Refreshed;
  /** Update, then an unchanged save of what it left, then a fresh read. */
  const updateSaveReload = async (originRef: PcOriginRef) => {
    const updated = await update(originRef);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build }, made.owner.token).expect(200);
    return { issues: updated.refreshIssues ?? [], sheet: await made.read() };
  };
  const reimport = () => load(converted(), 'now');
  /** An Arcane Archer 3 with these two shots. */
  const archer = async (...keys: [string, string]) => {
    const targets = [await option(keys[0]), await option(keys[1])];
    const sheet = await start(3, await option(FIGHTER), [{ key: SHOTS, selections: targets.map(target => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id })) }], await option(ARCHER));
    const names = targets.map(target => target.name);
    expect(shots(sheet)).toEqual({ picks: names, held: [...names].sort() });
    return sheet;
  };
  return { ...made, option, start, updateSaveReload, reimport, archer };
}

/** The Arcane Archer's saved picks and the shots it holds as features. */
const shots = ({ build }: PcSheet) => ({
  picks: build.classes[0].subclass?.choices?.flatMap(choice => choice.selections.map(pick => pick.label)) ?? [],
  held: build.features.map(feature => feature.name).filter(name => /Arrow|Shot/.test(name)).sort(),
});
const masteries = ({ build }: PcSheet) => build.classes[0].origin.choices?.map(choice => choice.selections.map(pick => pick.label)) ?? [];
const pair = (...labels: string[]): PcFeatureChoice => ({ key: 'weapon-mastery-1', selections: labels.map(label => ({ key: `weapon:${label.toLowerCase()}`, label })) });

const BOTH = { picks: ['Grasping Arrow', 'Banishing Shot'], held: ['Banishing Shot', 'Grasping Arrow'] };
const gone = (...names: string[]) => [{ field: `choices.${SHOTS}`, message: `Arcane Shots no longer fits and was removed: ${names.join(', ')}.` }];

describe('Update of an Arcane Archer holding a shot of each book', () => {
  test('keeps both, and again: the other book\'s shot is left out only for its printing', async () => {
    const { reimport, archer, option, updateSaveReload } = await world();
    await archer(ARROW, BANISHING);
    await reimport();
    expect((await option(ARCHER)).choices[0]).toMatchObject({ filter: { sources: ['AU'] } });

    for (let time = 0; time < 2; time += 1) {
      const { issues, sheet } = await updateSaveReload(`subclass:${ID}`);
      expect(shots(sheet)).toEqual(BOTH);
      expect(issues).toEqual([]);
    }
  });

  test('changes nothing when every pick fits', async () => {
    const { reimport, archer, updateSaveReload } = await world();
    const before = await archer(BANISHING, SEEKING);
    await reimport();
    const { issues, sheet } = await updateSaveReload(`subclass:${ID}`);
    expect(issues).toEqual([]);
    expect(sheet.build.classes[0].subclass?.choices).toEqual(before.build.classes[0].subclass?.choices);
    expect(sheet.build.features).toEqual(before.build.features);
  });

  test('takes a shot that is no Arcane Shot any more alone, names it and reopens its place', async () => {
    const { reimport, archer, option, edit, updateSaveReload } = await world();
    await archer(ARROW, BANISHING);
    await reimport();
    await edit((await option(BANISHING)).id, { families: ['MM'] });
    const { issues, sheet } = await updateSaveReload(`subclass:${ID}`);
    expect(shots(sheet).picks).toEqual(['Grasping Arrow']);
    expect(issues).toEqual(gone('Banishing Shot'));
    const { subclass } = sheet.build.classes[0];
    const { lines } = resolveAcquirePlan(await option(ARCHER), { build: sheet.build, classId: ID, characterLevel: 3, selections: subclass?.choices });
    expect(lines).toContainEqual(expect.objectContaining({ key: expect.stringMatching(`:choice.${SHOTS}$`), unticked: 'choice' }));
  });

  test('takes both when neither fits, naming both', async () => {
    const { reimport, archer, option, edit, updateSaveReload } = await world();
    await archer(ARROW, BANISHING);
    await reimport();
    for (const key of [ARROW, BANISHING]) await edit((await option(key)).id, { families: ['MM'] });
    const { issues, sheet } = await updateSaveReload(`subclass:${ID}`);
    expect(shots(sheet).picks).toEqual([]);
    expect(issues).toEqual(gone('Grasping Arrow', 'Banishing Shot'));
  });

  test('keeps a shot the campaign hides, unnamed, beside one that goes', async () => {
    const { reimport, archer, option, edit, hide, updateSaveReload, stored } = await world();
    await archer(ARROW, BANISHING);
    await reimport();
    const arrow = await option(ARROW);
    await edit((await option(BANISHING)).id, { families: ['MM'] });
    await hide(arrow.id);
    const { issues } = await updateSaveReload(`subclass:${ID}`);
    expect(issues).toEqual(gone('Banishing Shot'));
    expect((await stored())?.build.classes[0].subclass?.choices).toMatchObject([{ key: SHOTS, selections: [{ catalogId: arrow.id }] }]);
  });
});

describe('Update of a Barbarian\'s weapon masteries', () => {
  test('takes a Longbow alone and names it; the Handaxe stays', async () => {
    const { reimport, option, start, updateSaveReload } = await world();
    await start(1, await option(BARBARIAN), [pair('Longbow', 'Handaxe')]);
    await reimport();

    const { issues, sheet } = await updateSaveReload(`class:${ID}`);
    expect(masteries(sheet)).toEqual([['Handaxe']]);
    expect(issues).toEqual([{ field: 'choices.weapon-mastery-1', message: 'Weapon Mastery no longer fits and was removed: Longbow.' }]);
  });
});

describe('Update of a feature with other kinds of answers', () => {
  /** A held feat with its answer, taken with every line its choice makes. */
  const holding = async (made: Awaited<ReturnType<typeof setup>>, feat: PcCatalogOptionDetail, answer: PcFeatureChoice) => {
    const sheet = await made.read();
    const keys = resolveAcquirePlan(feat, { build: sheet.build, entity: sheet.entity, characterLevel: 1, selections: [answer] }).lines
      .filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key);
    const response = await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: feat.id, selections: [answer], keys }] });
    expect(response.body.details ?? []).toEqual([]);
    return made.read();
  };
  const update = async (made: Awaited<ReturnType<typeof setup>>, featId: number) => {
    const sheet = await made.read();
    const ref = `feature:${sheet.build.features.find(feature => feature.source.catalogId === featId)!.id}`;
    const { refreshIssues } = (await made.command({ kind: 'refreshOrigin', originRef: ref, expected: { build: sheet.revisions.build } }).expect(200)).body as Refreshed;
    const updated = await made.read();
    await made.save({ expectedRevision: updated.revisions.build, build: updated.build }).expect(200);
    const saved = await made.read();
    return { issues: (refreshIssues ?? []).map(issue => issue.message), sheet: saved, feat: saved.build.features.find(feature => feature.source.catalogId === featId)! };
  };

  test('a split increase keeps the ability still offered with its point, and gives back only the other', async () => {
    const made = await setup();
    const values = [{ value: 'str', label: 'Strength' }, { value: 'dex', label: 'Dexterity' }, { value: 'con', label: 'Constitution' }];
    const choice = { kind: 'weightedAbility' as const, key: 'split', label: 'Scores', values, distributions: [[2], [1, 1]] };
    const feat = await made.create({ kind: 'feat', name: 'Split', description: 'Increase scores.', choices: [choice] });
    const before = (await made.read()).entity.abilityScores;
    const held = await holding(made, feat, { key: 'split', distribution: [1, 1],
      selections: [{ key: 'str', label: 'Strength', weight: 1 }, { key: 'con', label: 'Constitution', weight: 1 }] });
    expect(held.entity.abilityScores).toEqual({ ...before, str: before.str + 1, con: before.con + 1 });

    await made.edit(feat.id, { choices: [{ ...choice, values: values.slice(1) }] });
    const once = await update(made, feat.id);
    expect(once.issues).toEqual(['Scores no longer fits and was removed: Strength.']);
    expect(once.sheet.entity.abilityScores).toEqual({ ...before, con: before.con + 1 });
    expect(once.feat.choices).toEqual([{ key: 'split', distribution: [1], selections: [{ key: 'con', label: 'Constitution', weight: 1 }] }]);
    const twice = await update(made, feat.id);
    expect(twice).toMatchObject({ issues: [], feat: { choices: once.feat.choices } });

    // The other point placed again: the kept one is not added twice.
    const answer: PcFeatureChoice = { key: 'split', distribution: [1, 1],
      selections: [{ key: 'con', label: 'Constitution', weight: 1 }, { key: 'dex', label: 'Dexterity', weight: 1 }] };
    await made.save({ expectedRevision: twice.sheet.revisions.build, build: twice.sheet.build, acquire: [{ optionId: feat.id, featureId: once.feat.id, selections: [answer],
      keys: ['con', 'dex'].map(ability => `${feat.id}:abilityIncrease:choice.split.${ability}`) }] }).expect(200);
    expect((await made.read()).entity.abilityScores).toEqual({ ...before, con: before.con + 1, dex: before.dex + 1 });
  });

  test('a spell left out only for its book stays with its copy; one of another level goes', async () => {
    const made = await setup();
    const [near, far] = [await made.createSpell('Near', false, 1, false, 'OLD'), await made.createSpell('Far', false, 2, false, 'NEW')];
    const choice = { kind: 'spell' as const, key: 'known', label: 'Spells', count: 2, filter: { levels: [1, 2] } };
    const feat = await made.create({ kind: 'feat', name: 'Reader', description: 'Two spells.', choices: [choice] });
    await holding(made, feat, { key: 'known', selections: [{ key: 'new-1', label: 'Near', spellId: near }, { key: 'new-2', label: 'Far', spellId: far }] });
    await made.edit(feat.id, { choices: [{ ...choice, filter: { levels: [1], sources: ['NEW'] } }] });
    const { issues, sheet, feat: held } = await update(made, feat.id);
    expect(issues).toEqual(['Spells no longer fits and was removed: Far.']);
    expect(held.choices[0].selections.map(pick => pick.label)).toEqual(['Near']);
    expect(sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.name))).toEqual(['Near']);
  });

  test('a listed feature reprinted in another book stays with what it holds; one no longer listed goes with its feature', async () => {
    const made = await setup();
    const part = (name: string, source: string) => made.create({ kind: 'classFeature', name, source, description: `${name}.`, level: 1 });
    const [ward, wall, reprint, moat] = [await part('Ward', 'OLD'), await part('Wall', 'OLD'), await part('Ward', 'NEW'), await part('Moat', 'NEW')];
    const choice = { kind: 'catalog' as const, key: 'parts', label: 'Parts', count: 2, optionIds: [ward.id, wall.id] };
    const parent = await made.create({ kind: 'classFeature', name: 'Defenses', description: 'Choose two.', level: 1, choices: [choice] });
    await holding(made, await made.detail(parent.id), { key: 'parts', selections: [ward, wall].map(target => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id })) });
    expect((await made.read()).build.features.map(feature => feature.name)).toEqual(['Defenses', 'Ward', 'Wall']);
    await made.edit(parent.id, { choices: [{ ...choice, optionIds: [reprint.id, moat.id] }] });
    const { issues, sheet } = await update(made, parent.id);
    expect(issues).toEqual(['Parts no longer fits and was removed: Wall.']);
    expect(sheet.build.features.map(feature => [feature.name, feature.source.catalogId])).toEqual([['Defenses', parent.id], ['Ward', ward.id]]);
  });
});
