import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan, type PcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { gainedFeatures, setup } from '../../support/pcAcquireSetup.js';

// The reviewed entries of the importer (fixed training, substitutes, mixed and save picks, defenses and senses) taken by
// a character through the sheet routes, from records shaped like the pinned ones. A character who held a feature before
// the re-import gets the new values only through Update.

const feature = (name: string, className: string, classSource: string, level: number, source: string) =>
  ({ name, className, classSource, level, source, entries: [name] });
const sub = (name: string, className: string, classSource: string, subclassShortName: string, subclassSource: string, level: number, source: string) =>
  ({ name, className, classSource, subclassShortName, subclassSource, level, source, entries: [name] });
const klass = (name: string, source: string, classFeatures: string[] = []) => ({ name, source, hd: { number: 1, faces: 8 }, classFeatures });
const subclass = (name: string, className: string, classSource: string, source: string, features: string[]) =>
  ({ name, shortName: name, className, classSource, source, subclassFeatures: features });

const classFiles = [
  { file: 'druid.json', data: { class: [klass('Druid', 'XPHB', ['Warden|Druid|XPHB|1'])], classFeature: [feature('Warden', 'Druid', 'XPHB', 1, 'XPHB')] } },
  { file: 'barbarian.json', data: { class: [klass('Barbarian', 'PHB')], subclass: [subclass('Giant', 'Barbarian', 'PHB', 'BGG', ['Giant Power|Barbarian|PHB|Giant|BGG|3'])],
    subclassFeature: [sub('Giant Power', 'Barbarian', 'PHB', 'Giant', 'BGG', 3, 'BGG')] } },
  { file: 'fighter.json', data: { class: [klass('Fighter', 'PHB')], subclass: [subclass('Cavalier', 'Fighter', 'PHB', 'XGE', ['Bonus Proficiency|Fighter|PHB|Cavalier|XGE|3'])],
    subclassFeature: [sub('Bonus Proficiency', 'Fighter', 'PHB', 'Cavalier', 'XGE', 3, 'XGE')] } },
  { file: 'sidekick.json', data: { class: [klass('Expert Sidekick', 'TCE', ['Sharp Mind|Expert Sidekick|TCE|18'])],
    classFeature: [feature('Sharp Mind', 'Expert Sidekick', 'TCE', 18, 'TCE')] } },
  { file: 'paladin.json', data: { class: [klass('Paladin', 'PHB', ['Aura of Courage|Paladin|PHB|10'])],
    classFeature: [feature('Aura of Courage', 'Paladin', 'PHB', 10, 'PHB')] } },
  { file: 'monk.json', data: { class: [klass('Monk', 'XPHB')], subclass: [subclass('Shadow', 'Monk', 'XPHB', 'XPHB', ['Darkvision|Monk|XPHB|Shadow|XPHB|3'])],
    subclassFeature: [sub('Darkvision', 'Monk', 'XPHB', 'Shadow', 'XPHB', 3, 'XPHB')] } },
];

const WARDEN = 'classFeature:warden|druid|xphb|1|xphb';
const GIANT = 'subclassFeature:giant power|barbarian|phb|giant|bgg|3|bgg';
const CAVALIER = 'subclassFeature:bonus proficiency|fighter|phb|cavalier|xge|3|xge';
const SHARP_MIND = 'classFeature:sharp mind|expert sidekick|tce|18|tce';
const COURAGE = 'classFeature:aura of courage|paladin|phb|10|phb';
const SHADOW = 'subclassFeature:darkvision|monk|xphb|shadow|xphb|3|xphb';
const KITHKIN = 'species:kithkin|lfl';

const reviewed = () => buildPcCatalogImportPlan({
  classFiles, races: { race: [{ name: 'Kithkin', source: 'LFL', edition: 'one', darkvision: 120, entries: ['Kithkin.'] }], subrace: [] },
  backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
}, createSourceFilter({ exclude: [], includeReprinted: true }));

/** The plan as the importer gave it before the reviewed entries: no grants, and the field's Darkvision on the Kithkin. */
const before = (plan: PcCatalogImportPlan): PcCatalogImportPlan => ({
  ...plan,
  rows: plan.rows.map(row => ({ ...row, content: { ...row.content, choices: [], metadata: row.key === KITHKIN ? { senses: { darkvision: 120 } } : {} } })),
});

async function load(plan: PcCatalogImportPlan, revision: string) {
  const result = await import5eToolsPcCatalog(plan, { revision, mode: 'upsert', continueOnError: false });
  expect(result.failed).toEqual([]);
}

async function start(plan: PcCatalogImportPlan = reviewed()) {
  const made = await setup();
  await load(plan, 'first');
  const option = async (key: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', [key]);
    return made.detail((rows[0] as { id: number }).id);
  };
  /** The build save a client sends: the option, its answers and every line its preview ticks. */
  const take = async (target: PcCatalogOptionDetail, selections: PcFeatureChoice[] = [], build?: PcBuild) => {
    const sheet = await made.read();
    const held = build ?? sheet.build;
    const request: PcAcquireRequest = {
      optionId: target.id, selections,
      keys: resolveAcquirePlan(target, { build: held, entity: sheet.entity, selections, characterLevel: 1 }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
    };
    await made.save({ expectedRevision: sheet.revisions.build, build: held, acquire: [request] }, made.owner.token).expect(200);
    return made.read();
  };
  /** The player's Undo of everything the option added. */
  const release = async () => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [] } }, made.owner.token).expect(200);
    return made.read();
  };
  const byHand = async (change: (build: PcBuild) => PcBuild) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: change(sheet.build) }, made.owner.token).expect(200);
    return made.read();
  };
  return { ...made, option, take, release, byHand };
}

const pick = (key: string, value: string): PcFeatureChoice => ({ key, selections: [{ key: value, label: value }] });
const training = (sheet: PcSheet) => ({ armor: sheet.build.training.armor, weapons: sheet.build.training.weapons, languages: sheet.build.training.languages });

describe('reviewed importer entries on a character', () => {
  test('fixed training: the Warden gives Martial weapons and Medium armor, and Undo takes only those', async () => {
    const { option, take, release, byHand } = await start();
    await byHand(build => ({ ...build, training: { ...build.training, weapons: ['Simple'] } }));
    const taken = await take(await option(WARDEN));
    expect(training(taken)).toMatchObject({ armor: ['Medium'], weapons: ['Simple', 'Martial'] });
    expect(training(await release())).toMatchObject({ armor: [], weapons: ['Simple'] });
  });

  test('substitute: Giant held already asks for another language, and Undo keeps the Giant the player had', async () => {
    const { option, take, release, byHand } = await start();
    await byHand(build => ({ ...build, training: { ...build.training, languages: ['Giant'] } }));
    const taken = await take(await option(GIANT), [pick('language-instead', 'language:elvish')]);
    expect(training(taken).languages).toEqual(['Giant', 'Elvish']);
    expect(training(await release()).languages).toEqual(['Giant']);
  });

  test('mixed pick: the Cavalier takes a language in place of a skill', async () => {
    const { option, take, release } = await start();
    const taken = await take(await option(CAVALIER), [pick('skill-language-1', 'language:dwarvish')]);
    expect(training(taken).languages).toEqual(['Dwarvish']);
    expect(Object.values(taken.build.skills).filter(skill => skill.rank === 'proficient')).toEqual([]);
    expect(training(await release()).languages).toEqual([]);
  });

  test('save pick: Sharp Mind refuses a save already held and gives another', async () => {
    const { option, take, release, byHand, read, save, owner } = await start();
    const held = await byHand(build => ({ ...build, saves: { wis: { rank: 'proficient' } } }));
    const sharp = await option(SHARP_MIND);
    await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [
      { optionId: sharp.id, selections: [pick('save-1', 'save:wis')], keys: [] },
    ] }, owner.token).expect(400);
    expect((await read()).revisions.build).toBe(held.revisions.build);
    const taken = await take(sharp, [pick('save-1', 'save:int')]);
    expect([taken.build.saves.wis?.rank, taken.build.saves.int?.rank]).toEqual(['proficient', 'proficient']);
    const left = await release();
    expect([left.build.saves.wis?.rank, left.build.saves.int?.rank ?? 'none']).toEqual(['proficient', 'none']);
  });

  test('conditional defense: Aura of Courage records the immunity with its note', async () => {
    const { option, take, release } = await start();
    const taken = await take(await option(COURAGE));
    expect(taken.entity.conditionImmunities).toEqual([{ conditionName: 'frightened', conditionNote: 'While conscious' }]);
    expect((await release()).entity.conditionImmunities).toEqual([]);
  });

  test('added sense: Shadow adds 60 feet to a species Darkvision, and Undo returns the species range', async () => {
    const { option, take, release, read, create } = await start();
    const dwarf = await create({ kind: 'species', name: 'Dwarf', description: 'Night vision.', metadata: { senses: { darkvision: 120 } } });
    const sheet = await read();
    await take(dwarf, [], { ...sheet.build, species: pcBuildOrigin(dwarf) });
    const taken = await take(await option(SHADOW));
    expect(taken.entity.senses).toEqual(['darkvision 180 ft.']);
    expect((await release()).entity.senses).toEqual(['darkvision 120 ft.']);
  });

  test('a feature held before the re-import changes only on Update, which keeps what another owner and the player gave', async () => {
    const plan = reviewed();
    const { option, take, release, byHand, read, command, create } = await start(before(plan));
    const soldier = await create({ kind: 'background', name: 'Soldier', description: 'Drilled.', metadata: {
      proficiencies: [{ kind: 'armor', value: 'medium', label: 'Medium', grantId: 'armor-medium' }],
    } });
    const sheet = await read();
    await take(soldier, [], { ...sheet.build, background: pcBuildOrigin(soldier) });
    await byHand(build => ({ ...build, training: { ...build.training, weapons: ['Simple'] } }));
    const held = await take(await option(WARDEN));
    await load(plan, 'second');
    expect(training(await read())).toEqual(training(held));

    const warden = await option(WARDEN);
    const [added] = gainedFeatures(held.build);
    const offered = resolveAcquirePlan(warden, { build: held.build, entity: held.entity, featureId: added.id, characterLevel: 1 }).lines
      .filter(line => line.apply && !line.alreadyPresent);
    expect(offered.map(line => line.label)).toEqual(['Martial']);
    await command({ kind: 'refreshOrigin', originRef: `feature:${added.id}`, keys: offered.map(line => line.key), expected: { build: held.revisions.build } }).expect(200);
    expect(training(await read())).toMatchObject({ armor: ['Medium'], weapons: ['Simple', 'Martial'] });
    expect(training(await release())).toMatchObject({ armor: ['Medium'], weapons: ['Simple'] });
  });

  test('a corrected record takes its wrong Darkvision back on Update, and a range typed by hand stays', async () => {
    const plan = reviewed();
    for (const typed of [undefined, 'darkvision 90 ft.']) {
      const { option, take, read, save, command, owner } = await start(before(plan));
      const sheet = await read();
      const kithkin = await option(KITHKIN);
      let held = await take(kithkin, [], { ...sheet.build, species: pcBuildOrigin(kithkin) });
      expect(held.entity.senses).toEqual(['darkvision 120 ft.']);
      if (typed) {
        await save({ expectedRevision: held.revisions.build, build: held.build, entity: { senses: [typed] } }, owner.token).expect(200);
        held = await read();
      }
      await load(plan, 'second');
      expect((await read()).entity.senses).toEqual(held.entity.senses);
      await command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: held.revisions.build } }).expect(200);
      expect((await read()).entity.senses).toEqual(typed ? [typed] : []);
    }
  });
});
