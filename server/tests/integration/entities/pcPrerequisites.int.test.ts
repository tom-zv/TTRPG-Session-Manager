import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcEligibilityPage } from 'shared/DTO/pcCatalog/eligibility.js';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcTotalLevel } from 'shared/domain/encounters/dnd5e/pcLevels.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { FreePickTracker } from 'src/api/pcSheets/pcBuildEligibility.js';
import { BuildResolver } from 'src/api/pcSheets/pcBuildResolver.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

// Catalog prerequisites, step 04. Saves never refuse an unmet prerequisite (D4): the picker leaves it out of the default
// list and tags it under search, and the server stores it like any other pick. The one new refusal is a free elemental
// discipline repeated in its progression (D5), judged against the locked stored build.
// Prerequisites and progressions below are copied from 5etools-src data/ at 01b77a4f43acd1de2822250d1046f1a4d83334ec
// (class-warlock.json XPHB, class-fighter.json PHB/TCE Rune Knight, class-monk.json PHB Four Elements, optionalfeatures.json,
// feats.json); entries are trimmed to one sentence.

const warlockLevel = (level: number) => ({ level: { level, class: { name: 'Warlock', source: 'XPHB', visibleStats: true } } });
const optional = (name: string, source: string, featureType: string[], prerequisite?: object[]) =>
  ({ name, source, featureType, ...(prerequisite ? { prerequisite } : {}), entries: [`${name}.`] });

function inputs() {
  const fe = { className: 'Monk', classSource: 'PHB', subclassShortName: 'Four Elements', subclassSource: 'PHB', source: 'PHB' };
  const disciplines = ['Elemental Attunement', 'Fangs of the Fire Snake', 'Clench of the North Wind', 'Water Whip', 'Fist of Unbroken Air'];
  return {
    classFiles: [
      { file: 'class/class-warlock.json', data: {
        class: [{ name: 'Warlock', source: 'XPHB', hd: { number: 1, faces: 8 }, proficiency: ['wis', 'cha'],
          optionalfeatureProgression: [{ name: 'Eldritch Invocations', featureType: ['EI'], progression: [1, 3, 3, 3, 5, 5, 6, 6, 7, 7, 7, 8, 8, 8, 9, 9, 9, 10, 10, 10] }],
          classFeatures: ['Eldritch Invocations|Warlock|XPHB|1'] }],
        classFeature: [{ name: 'Eldritch Invocations', source: 'XPHB', className: 'Warlock', classSource: 'XPHB', level: 1, entries: ['You have unearthed Eldritch Invocations.'] }],
      } },
      { file: 'class/class-fighter.json', data: {
        class: [{ name: 'Fighter', source: 'PHB', hd: { number: 1, faces: 10 }, proficiency: ['str', 'con'],
          classFeatures: [{ classFeature: 'Martial Archetype|Fighter||3', gainSubclassFeature: true }] }],
        subclass: [
          { name: 'Champion', shortName: 'Champion', source: 'PHB', className: 'Fighter', classSource: 'PHB', subclassFeatures: ['Improved Critical|Fighter||Champion||3'] },
          { name: 'Rune Knight', shortName: 'Rune Knight', source: 'TCE', className: 'Fighter', classSource: 'PHB',
            optionalfeatureProgression: [{ name: 'Runes', featureType: ['RN'], progression: { 3: 2, 7: 3, 10: 4, 15: 5 } }],
            subclassFeatures: ['Rune Knight|Fighter||Rune Knight|TCE|3'] },
        ],
        classFeature: [{ name: 'Martial Archetype', source: 'PHB', className: 'Fighter', classSource: 'PHB', level: 3, entries: ['Choose an archetype.'] }],
        subclassFeature: [
          { name: 'Improved Critical', source: 'PHB', className: 'Fighter', classSource: 'PHB', subclassShortName: 'Champion', subclassSource: 'PHB', level: 3, entries: ['Your weapon attacks score a critical hit on a roll of 19 or 20.'] },
          { name: 'Rune Knight', source: 'TCE', className: 'Fighter', classSource: 'PHB', subclassShortName: 'Rune Knight', subclassSource: 'TCE', level: 3, entries: ['Rune Knights enhance their martial prowess.'] },
        ],
      } },
      { file: 'class/class-wizard.json', data: {
        class: [{ name: 'Wizard', source: 'XPHB', hd: { number: 1, faces: 6 }, proficiency: ['int', 'wis'], primaryAbility: [{ int: true }] }],
      } },
      { file: 'class/class-monk.json', data: {
        class: [{ name: 'Monk', source: 'PHB', hd: { number: 1, faces: 8 }, proficiency: ['str', 'dex'],
          classFeatures: [{ classFeature: 'Monastic Tradition|Monk||3', gainSubclassFeature: true }] }],
        subclass: [{
          name: 'Way of the Four Elements', shortName: 'Four Elements', source: 'PHB', className: 'Monk', classSource: 'PHB',
          optionalfeatureProgression: [{ name: 'Elemental Disciplines', featureType: ['ED'], progression: { 3: 2, 6: 3, 11: 4, 17: 5 },
            required: { 3: ['Elemental Attunement|PHB'] } }],
          subclassFeatures: ['Way of the Four Elements|Monk||Four Elements||3'],
        }],
        classFeature: [{ name: 'Monastic Tradition', source: 'PHB', className: 'Monk', classSource: 'PHB', level: 3, entries: ['Choose a monastic tradition.'] }],
        subclassFeature: [{ ...fe, name: 'Way of the Four Elements', level: 3, entries: ['You follow a monastic tradition that teaches you to harness the elements.'] }],
      } },
    ],
    races: { race: [] }, backgrounds: { background: [] },
    feats: { feat: [
      { name: 'War Caster', source: 'XPHB', category: 'G', prerequisite: [{ level: 4, spellcasting2020: true }], entries: ['You gain the following benefits.'] },
    ] },
    optionalFeatures: { optionalfeature: [
      optional('Ascendant Step', 'XPHB', ['EI'], [warlockLevel(5)]),
      optional('Pact of the Blade', 'XPHB', ['EI']),
      optional("Devil's Sight", 'XPHB', ['EI'], [warlockLevel(2)]),
      optional('Cloud Rune', 'TCE', ['RN']),
      optional('Hill Rune', 'TCE', ['RN'], [{ level: { level: 7, class: { name: 'Fighter' }, subclass: { name: 'Rune Knight', source: 'TCE' } } }]),
      ...disciplines.map(name => optional(name, 'PHB', ['ED'], name === 'Clench of the North Wind'
        ? [{ level: { level: 6, class: { name: 'Monk' }, subclass: { name: 'Four Elements' } } }] : undefined)),
    ] },
  };
}

const C = 'c1' as PcClassId;
const UNAVAILABLE = 'The option is not available.';
const records = (count: number) => Array.from({ length: count }, (_, i) => ({ level: i + 1, classId: C, hp: { method: 'average' as const, value: 5 }, spells: [] }));
const key = (level: number | string) => `optionalfeatureProgression-1-${level}`;
const answer = (choice: string, ...targets: PcCatalogOptionDetail[]): PcFeatureChoice =>
  ({ key: choice, selections: targets.map(target => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id })) });

async function world() {
  const plan = buildPcCatalogImportPlan(inputs(), createSourceFilter({ exclude: [], only: ['PHB', 'XPHB', 'TCE'] }));
  expect(plan.invalid).toEqual([]);
  expect((await import5eToolsPcCatalog(plan, { revision: 'prerequisites-04', mode: 'upsert', continueOnError: false, force: false })).failed).toEqual([]);
  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, kind, name, source FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL');
  const options = new Map<number, PcCatalogOptionDetail>();
  const byId = async (id: number) => {
    const found = (await asToken(http.get(`/api/dnd5e/pc-options/${id}?campaignId=${campaign.id}`), player.token).expect(200)).body as PcCatalogOptionDetail;
    options.set(id, found);
    return found;
  };
  const detail = (kind: string, name: string) => {
    const row = rows.find(entry => entry.kind === kind && entry.name === name);
    if (!row) throw new Error(`Missing ${kind} ${name}`);
    return byId(row.id as number);
  };
  const hide = (id: number, hidden = true) => asToken(http.put(`/api/dnd5e/pc-options/${id}/visibility`).query({ campaignId: campaign.id }), gm.token)
    .send({ scope: 'campaign', hidden }).expect(200);
  const preview = async (body: object) => (await asToken(http.post(`/api/dnd5e/pc-options/eligible?campaignId=${campaign.id}`), player.token)
    .send(body).expect(200)).body as PcEligibilityPage;
  const homebrew = async (body: object) => (await asToken(http.post('/api/dnd5e/pc-options'), gm.token)
    .send({ description: 'Homebrew.', placement: 'global', ...body }).expect(201)).body as PcCatalogOptionDetail;

  /** A player's new character, granted level 17 by the GM. Saves and reads go as `token` (the player unless given). */
  const character = async (name: string) => {
    const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name, size: 'medium', ac: 14, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 14, dex: 14, con: 14, int: 10, wis: 14, cha: 14 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
    await asToken(http.post(url('/commands')), gm.token).send({ kind: 'grantLevel', level: 17, expected: { play: 0 } }).expect(200);
    const read = async (token = player.token) => (await asToken(http.get(url()), token).expect(200)).body as PcSheet;
    const put = (body: object, token = player.token) => asToken(http.put(url('/build')), token).send(body);
    const save = async (body: object, token = player.token) => {
      const response = await put(body, token);
      expect(response.body.details ?? []).toEqual([]);
      expect(response.status).toBe(200);
      return read(token);
    };
    /** Everything a refused write must leave as it was: the stored sheet row (build, revisions), the stat block and the read. */
    const snapshot = async () => {
      const [[sheet], [entity]] = await Promise.all([
        dnd5ePool.execute<RowDataPacket[]>('SELECT * FROM dnd5e.pc_sheets WHERE entity_id = ?', [id]).then(([found]) => found),
        dnd5ePool.execute<RowDataPacket[]>('SELECT * FROM dnd5e.entities WHERE id = ?', [id]).then(([found]) => found),
      ]);
      return { sheet, entity, read: await read(gm.token) };
    };
    const refused = async (body: { expectedRevision: number; build?: PcBuild; acquire?: PcAcquireRequest[] }, path: string, token = player.token) => {
      const before = await snapshot();
      const stale = await put({ ...body, expectedRevision: body.expectedRevision - 1 }, token);
      expect(stale.status).toBe(409);
      const response = await put(body, token);
      expect(response.status).toBe(400);
      expect(response.body.details).toEqual([{ path, message: UNAVAILABLE }]);
      expect(await snapshot()).toEqual(before);
    };
    const command = (body: object, token = player.token) => asToken(http.post(url('/commands')), token).send(body);
    const stored = async () => {
      const [found] = await dnd5ePool.execute<RowDataPacket[]>('SELECT build FROM dnd5e.pc_sheets WHERE entity_id = ?', [id]);
      const build = found[0].build as PcBuild | string;
      return (typeof build === 'string' ? JSON.parse(build) : build) as PcBuild;
    };
    /** Writes a stored build as an earlier version of the app could have left it (test setup only). */
    const store = (build: PcBuild) => dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = ? WHERE entity_id = ?', [JSON.stringify(build), id]);
    return { id, read, put, save, refused, command, stored, store };
  };

  const request = (option: PcCatalogOptionDetail, build: PcBuild, entity: DnD5eEntityDetails, extra: Partial<PcAcquireRequest> = {}): PcAcquireRequest => {
    const keys = resolveAcquirePlan(option, { build, entity, characterLevel: pcTotalLevel(build), ...extra })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    return { optionId: option.id, keys, ...extra };
  };
  /** The single class `C` at `level` (with `subclass`), keeping the links `from` holds. */
  const classBuild = (from: PcSheet, cls: PcCatalogOptionDetail, level: number, subclass?: PcCatalogOptionDetail, hitDie: 8 | 10 = 8): PcBuild => ({
    ...from.build, startingClassId: C, levels: records(level),
    classes: [{ id: C, origin: from.build.classes[0]?.origin ?? pcBuildOrigin(cls),
      ...(subclass ? { subclass: from.build.classes[0]?.subclass ?? pcBuildOrigin(subclass) } : {}), level, hitDie }],
  });
  /** A Compendium feature added as a build field (a direct add, an outside pick or a level-up feat), with no acquire request. */
  const direct = (option: PcCatalogOptionDetail, level: number): PcFeature => ({
    id: `feature-${option.id}-${level}` as PcFeatureId, name: option.name, category: option.kind === 'feat' ? 'feat' : 'class',
    source: { name: option.name, catalogId: option.id }, choices: [], paragraphs: [], level, acquiredAtLevel: level,
  });
  const linked = (sheet: PcSheet, option: PcCatalogOptionDetail) => sheet.build.features.filter(feature => feature.source.catalogId === option.id)
    .map(feature => feature.from?.choice ?? 'direct');
  return { http, gm, player, campaign, options, detail, hide, preview, homebrew, character, request, classBuild, direct, linked };
}

describe('an unmet prerequisite never blocks a save (D4)', () => {
  test.each(['player', 'gm'] as const)('as %s: Ascendant Step at the level 2 Warlock pick saves, stays through refresh, an unrelated save and a level increase, and goes with deletion and Undo', async role => {
    const w = await world();
    const token = role === 'gm' ? w.gm.token : w.player.token;
    const [warlock, ascendant, pact, sight] = await Promise.all([w.detail('class', 'Warlock'), w.detail('optionalFeature', 'Ascendant Step'),
      w.detail('optionalFeature', 'Pact of the Blade'), w.detail('optionalFeature', "Devil's Sight")]);
    await w.detail('classFeature', 'Eldritch Invocations');
    // The fixture is unmet where it is picked: at the second Warlock award the character has Warlock 2.
    const at2 = { classes: [{ id: C, level: 2, catalogId: warlock.id }], levels: records(2).map(({ level, classId }) => ({ level, classId })),
      choice: { owner: `class:${C}`, optionId: warlock.id, key: key(2) } };
    expect(await w.preview({ ...at2, ids: [ascendant.id, pact.id, sight.id], includeUnmet: true })).toMatchObject({ unmetIds: [ascendant.id] });
    expect(await w.preview({ ...at2, ids: [ascendant.id] })).toMatchObject({ total: 0, unmetHidden: true });

    const pc = await w.character('Vex');
    const first = await pc.read(token);
    let build = w.classBuild(first, warlock, 2);
    let sheet = await pc.save({ expectedRevision: first.revisions.build, build, acquire: [
      w.request(warlock, build, first.entity, { classId: C, classLevel: 2, selections: [answer(key(1), pact), answer(key(2), ascendant)] }),
    ] }, token);
    expect(w.linked(sheet, ascendant)).toEqual([key(2)]);
    expect((await pc.stored()).classes[0].origin.choices?.find(choice => choice.key === key(2))?.selections.map(pick => pick.catalogId)).toEqual([ascendant.id]);

    // A multi-answer edit keeps the unmet member beside a met one.
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      w.request(warlock, sheet.build, sheet.entity, { classId: C, classLevel: 2, selections: [answer(key(2), sight, ascendant)] }),
    ] }, token);
    expect([w.linked(sheet, sight), w.linked(sheet, ascendant)]).toEqual([[key(2)], [key(2)]]);
    // D2: an unrelated save, a refresh, a level increase and a reload keep it.
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { name: 'Vex the Bold' } }, token);
    expect(w.linked(sheet, ascendant)).toEqual([key(2)]);
    await pc.command({ kind: 'refreshOrigin', originRef: `class:${C}`, expected: { build: sheet.revisions.build } }, token).expect(200);
    sheet = await pc.read(token);
    expect(w.linked(sheet, ascendant)).toEqual([key(2)]);
    build = w.classBuild(sheet, warlock, 3);
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build, acquire: [w.request(warlock, build, sheet.entity, { classId: C, classLevel: 3 })] }, token);
    expect(w.linked(await pc.read(token), ascendant)).toEqual([key(2)]);

    // Deleting a pick's feature releases that pick only; Undo to Warlock 1 releases the level 2 award.
    sheet = await pc.save({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, features: sheet.build.features.filter(feature => feature.source.catalogId !== sight.id) } }, token);
    expect((await pc.stored()).classes[0].origin.choices?.find(choice => choice.key === key(2))?.selections.map(pick => pick.catalogId)).toEqual([ascendant.id]);
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 }, w.options);
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }, token);
    expect([w.linked(sheet, ascendant), w.linked(sheet, pact)]).toEqual([[], [key(1)]]);
    expect((await pc.stored()).classes[0].origin.choices?.map(choice => choice.key)).toEqual([key(1)]);
  });

  test.each(['player', 'gm'] as const)('as %s: War Caster at level 1, Ascendant Step outside the list at Warlock 2 and Hill Rune on Fighter 7 Champion save as build fields or acquisitions', async role => {
    const w = await world();
    const token = role === 'gm' ? w.gm.token : w.player.token;
    const [warlock, ascendant, warCaster, fighter, champion, hill, cloud] = await Promise.all([w.detail('class', 'Warlock'),
      w.detail('optionalFeature', 'Ascendant Step'), w.detail('feat', 'War Caster'), w.detail('class', 'Fighter'),
      w.detail('subclass', 'Champion'), w.detail('optionalFeature', 'Hill Rune'), w.detail('optionalFeature', 'Cloud Rune')]);
    const one = { classes: [{ id: C, level: 1, catalogId: warlock.id }] };
    expect(await w.preview({ ...one, kind: 'feat', ids: [warCaster.id], includeUnmet: true })).toMatchObject({ total: 1, unmetIds: [warCaster.id] });
    expect(await w.preview({ ...one, kind: 'optionalFeature', ids: [ascendant.id], includeUnmet: true, classes: [{ id: C, level: 2, catalogId: warlock.id }] }))
      .toMatchObject({ unmetIds: [ascendant.id] });
    expect(await w.preview({ classes: [{ id: C, level: 7, catalogId: fighter.id, subclassId: champion.id }], ids: [hill.id, cloud.id], includeUnmet: true }))
      .toMatchObject({ total: 2, unmetIds: [hill.id] });

    // Direct War Caster at level 1 without an acquire request (an Origin or Features add), then Ascendant Step at Warlock 2 as an outside pick.
    const pc = await w.character('Ash');
    let sheet = await pc.read(token);
    let build = w.classBuild(sheet, warlock, 1);
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: { ...build, features: [...build.features, w.direct(warCaster, 1)] } }, token);
    expect(w.linked(sheet, warCaster)).toEqual(['direct']);
    build = w.classBuild(sheet, warlock, 2);
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: { ...build, features: [...build.features, w.direct(ascendant, 2)] } }, token);
    expect([w.linked(sheet, warCaster), w.linked(sheet, ascendant)]).toEqual([['direct'], ['direct']]);
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { name: 'Ash Again' } }, token);
    expect([w.linked(await pc.read(token), warCaster), w.linked(sheet, ascendant)]).toEqual([['direct'], ['direct']]);

    // War Caster through its own acquisition at level 1.
    const other = await w.character('Bramble');
    sheet = await other.read(token);
    build = w.classBuild(sheet, warlock, 1);
    sheet = await other.save({ expectedRevision: sheet.revisions.build, build, acquire: [w.request(warCaster, build, sheet.entity)] }, token);
    expect(w.linked(sheet, warCaster)).toEqual(['direct']);

    // Hill Rune added directly to a Fighter 7 Champion.
    const knight = await w.character('Hild');
    sheet = await knight.read(token);
    build = w.classBuild(sheet, fighter, 7, champion, 10);
    sheet = await knight.save({ expectedRevision: sheet.revisions.build, build: { ...build, features: [...build.features, w.direct(hill, 7)] } }, token);
    expect(w.linked(await knight.read(token), hill)).toEqual(['direct']);
  });
});

describe('an unmet multiclass requirement is read and never blocks a save (C8c)', () => {
  test('Int 10 takes a Wizard level beside Fighter, as player, and keeps it through an unrelated save', async () => {
    const w = await world();
    const [fighter, wizard] = await Promise.all([w.detail('class', 'Fighter'), w.detail('class', 'Wizard')]);
    expect(wizard.metadata.multiclassRequirements).toEqual([{ int: 13 }]);
    const pc = await w.character('Ash');
    let sheet = await pc.read();
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: w.classBuild(sheet, fighter, 1, undefined, 10) });
    const second = 'c2' as PcClassId;
    const build: PcBuild = { ...sheet.build,
      classes: [...sheet.build.classes, { id: second, origin: pcBuildOrigin(wizard), level: 1, hitDie: 6 }],
      levels: [...sheet.build.levels!, { level: 2, classId: second, hp: { method: 'average', value: 4 }, spells: [] }] };
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build });
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { name: 'Ash Again' } });
    expect(sheet.build.classes.map(entry => [entry.origin.name, entry.level])).toEqual([['Fighter', 1], ['Wizard', 1]]);
  });
});

describe('a free discipline repeated in its progression is refused (D5)', () => {
  /** A Monk with Way of the Four Elements (subclass of `C`): `at(level, answers)` is the save body leveling it there. */
  async function monkWorld() {
    const w = await world();
    const [monk, tradition, fangs, clench, whip, fist] = await Promise.all([w.detail('class', 'Monk'), w.detail('subclass', 'Way of the Four Elements'),
      ...['Fangs of the Fire Snake', 'Clench of the North Wind', 'Water Whip', 'Fist of Unbroken Air'].map(name => w.detail('optionalFeature', name))]);
    await Promise.all([w.detail('optionalFeature', 'Elemental Attunement'), w.detail('subclassFeature', 'Way of the Four Elements'), w.detail('classFeature', 'Monastic Tradition')]);
    const pc = await w.character('Ilse');
    const at = (from: PcSheet, level: number, selections: PcFeatureChoice[], more: PcAcquireRequest[] = []) => {
      const build = w.classBuild(from, monk, level, tradition);
      return { expectedRevision: from.revisions.build, build, acquire: [
        w.request(monk, build, from.entity, { classId: C, classLevel: level }),
        w.request(tradition, build, from.entity, { classId: C, classLevel: level, ...(selections.length ? { selections } : {}) }),
        ...more,
      ] };
    };
    const held = async () => (await pc.stored()).classes[0].subclass?.choices?.map(choice => [choice.key, choice.selections.map(pick => pick.catalogId)]);
    const sheet = await pc.save(at(await pc.read(), 3, [answer(key(3), fangs)]));
    return { w, pc, monk, tradition, fangs, clench, whip, fist, at, held, sheet };
  }
  const refusedAt = (request: number, answerAt: number) => `acquire.${request}.selections.${answerAt}.selections.0.catalogId`;

  test('through a level-up acquisition, a choice-only request, forged marks and a final request after a valid one, for player and GM, stale revision first', async () => {
    const { w, pc, tradition, fangs, clench, whip, at, held, sheet } = await monkWorld();
    await pc.refused(at(sheet, 6, [answer(key(3), fangs), answer(key(6), fangs)]), refusedAt(1, 1));
    await pc.refused(at(sheet, 6, [answer(key(6), fangs)]), refusedAt(1, 0), w.gm.token);
    // Choice only: the answer with no lines confirmed.
    const choiceOnly = at(sheet, 6, []);
    choiceOnly.acquire.push({ optionId: tradition.id, classId: C, keys: [], selections: [answer(key(6), fangs)] });
    await pc.refused(choiceOnly, refusedAt(2, 0));
    // Forged server-owned answers and award marks claiming the repeat is held change nothing.
    const forged = at(sheet, 6, [answer(key(6), fangs)]);
    const copy = sheet.build.features.find(feature => feature.source.catalogId === fangs.id)!;
    forged.build = { ...forged.build,
      classes: [{ ...forged.build.classes[0], subclass: { ...forged.build.classes[0].subclass!, choices: [answer(key(3), fangs), answer(key(6), fangs)] } as PcBuild['classes'][number]['subclass'] }],
      features: [...forged.build.features, { ...copy, id: 'feature-forged' as PcFeatureId, from: { ref: `subclass:${C}`, choice: key(6) },
        source: { ...copy.source, applied: [`award.subclass:${C}`] } }] };
    await pc.refused(forged, refusedAt(1, 0));
    // An illegal final request after a valid earlier one in the same save.
    await pc.refused(at(sheet, 6, [answer(key(6), whip)], [{ optionId: tradition.id, classId: C, keys: [], selections: [answer(key(6), fangs)] }]), refusedAt(2, 0));
    // Both colliding picks new: Water Whip replaces Fangs at 3 (legal), then Water Whip at 6 repeats it and is the one reported.
    await pc.refused(at(sheet, 6, [answer(key(3), whip)], [{ optionId: tradition.id, classId: C, keys: [], selections: [answer(key(6), whip)] }]), refusedAt(2, 0));
    expect(await held()).toEqual([[key(3), [fangs.id]]]);

    // An eligible replacement saves, including Clench of the North Wind at its own award.
    const six = await pc.save(at(sheet, 6, [answer(key(6), clench)]));
    expect(await held()).toEqual([[key(3), [fangs.id]], [key(6), [clench.id]]]);
    // Swapping two slots in one save is no repeat: each is judged against the other's new answer.
    await pc.save(at(six, 6, [answer(key(3), clench), answer(key(6), fangs)]));
    expect(await held()).toEqual([[key(3), [clench.id]], [key(6), [fangs.id]]]);
  });

  test('a held repeat survives unrelated saves, refresh, its own replay and a hidden replay; Undo and a retake are judged afresh', async () => {
    const { w, pc, tradition, fangs, clench, whip, at, held, sheet: three } = await monkWorld();
    let sheet = await pc.save(at(three, 6, [answer(key(6), clench)]));
    // Setup: an earlier version stored Fangs at 3 and at 6.
    const legacy = await pc.stored();
    const subclass = legacy.classes[0].subclass!;
    const fangsAt3 = subclass.choices!.find(choice => choice.key === key(3))!;
    await pc.store({ ...legacy,
      classes: [{ ...legacy.classes[0], subclass: { ...subclass, choices: [fangsAt3, { ...fangsAt3, key: key(6) }] } as typeof subclass }],
      features: legacy.features.filter(feature => feature.source.catalogId !== clench.id) });
    const repeat = [[key(3), [fangs.id]], [key(6), [fangs.id]]];
    expect(await held()).toEqual(repeat);

    sheet = await pc.read();
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { name: 'Ilse of the Mountain' } });
    expect(await held()).toEqual(repeat);
    await pc.command({ kind: 'refreshOrigin', originRef: `subclass:${C}`, expected: { build: sheet.revisions.build } }).expect(200);
    expect(await held()).toEqual(repeat);
    // The slot's own pick sent again, and a level increase answering another slot.
    sheet = await pc.read();
    const own = sheet.build.classes[0].subclass!.choices!;
    sheet = await pc.save(at(sheet, 11, [...own, answer(key(11), whip)]));
    expect(await held()).toEqual([...repeat, [key(11), [whip.id]]]);
    // Hidden from the player now: their read omits the link, and saving that read back keeps both.
    await w.hide(fangs.id);
    sheet = await pc.read();
    const redacted = sheet.build.classes[0].subclass!.choices!;
    expect(redacted.flatMap(choice => choice.selections).filter(pick => pick.label === fangs.name && pick.catalogId === undefined)).toHaveLength(2);
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      { optionId: sheet.build.classes[0].subclass!.catalogId!, classId: C, keys: [], selections: redacted },
    ] });
    expect(await held()).toEqual([...repeat, [key(11), [whip.id]]]);
    await w.hide(fangs.id, false);

    // A held repeat released or replaced in a save and taken again in that same save is new (04-R1).
    sheet = await pc.read();
    const withoutFangsAt3 = { ...sheet, build: { ...sheet.build,
      features: sheet.build.features.filter(feature => !(feature.source.catalogId === fangs.id && feature.from?.choice === key(3))) } };
    expect(withoutFangsAt3.build.features).toHaveLength(sheet.build.features.length - 1);
    await pc.refused(at(withoutFangsAt3, 11, [answer(key(3), fangs)]), refusedAt(1, 0));
    await pc.refused(at(sheet, 11, [], [
      { optionId: tradition.id, classId: C, keys: [], selections: [answer(key(3), whip)] },
      { optionId: tradition.id, classId: C, keys: [], selections: [answer(key(3), fangs)] },
    ]), refusedAt(3, 0));
    expect(await held()).toEqual([...repeat, [key(11), [whip.id]]]);

    // Undo to 5 releases the held repeat; taking it again at 6 is new and refused, an eligible pick saves.
    sheet = await pc.read();
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 6 }, w.options);
    sheet = await pc.save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity });
    expect(await held()).toEqual([[key(3), [fangs.id]]]);
    await pc.refused(at(sheet, 6, [answer(key(6), fangs)]), refusedAt(1, 0));
    await pc.save(at(sheet, 6, [answer(key(6), whip)]));
    expect(await held()).toEqual([[key(3), [fangs.id]], [key(6), [whip.id]]]);
  });

  test('a feature\'s own progression picks (owner `feature:`) are refused through a build field edit and an acquisition', async () => {
    const { w, pc, fangs, whip, sheet: three } = await monkWorld();
    const student = await w.homebrew({ kind: 'feat', name: 'Element Student', choices: [1, 4].map(level =>
      ({ kind: 'optionalFeature', key: key(level), label: 'Elemental Disciplines', count: 1, filter: { families: ['ED'] } })) });
    let sheet = await pc.save({ expectedRevision: three.revisions.build, build: three.build,
      acquire: [w.request(student, three.build, three.entity, { selections: [answer(key(1), fangs)] })] });
    const index = sheet.build.features.findIndex(feature => feature.source.catalogId === student.id);
    const feat = sheet.build.features[index];
    const edited = (choices: PcFeatureChoice[]) => ({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, features: sheet.build.features.map(feature => feature === feat ? { ...feature, choices } : feature) } });
    await pc.refused(edited([...feat.choices, answer(key(4), fangs)]), `build.features.${index}.choices.1.selections.0.catalogId`);
    await pc.refused({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [w.request(student, sheet.build, sheet.entity, { featureId: feat.id, selections: [answer(key(4), fangs)] })] }, refusedAt(0, 0));
    // The subclass already holds Fangs at 3: another owner's progression is independent.
    sheet = await pc.save(edited([...feat.choices, answer(key(4), whip)]));
    expect(sheet.build.features[index].choices.map(choice => choice.selections.map(pick => pick.catalogId))).toEqual([[fangs.id], [whip.id]]);
  });

  test('both sides of the check read one definition of the owner, even when the GM hides it during the write (04-R2)', async () => {
    const { w, pc, tradition, fangs } = await monkWorld();
    const stored = await pc.stored();
    const subclass = stored.classes[0].subclass!;
    const final: PcBuild = { ...stored, classes: [{ ...stored.classes[0], subclass: { ...subclass, choices: [...subclass.choices!, answer(key(6), fangs)] } as typeof subclass }] };
    const connection = await dnd5ePool.getConnection();
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.beginTransaction();
      // The write has resolved the subclass; the GM then hides it, committed before the check reads its definitions.
      const resolver = new BuildResolver(connection, { isGm: false, userId: w.player.user.id, campaignId: w.campaign.id });
      expect(await resolver.option(tradition.id)).not.toBeNull();
      await w.hide(tradition.id);
      await expect(new FreePickTracker(stored).refuse(resolver, final)).rejects.toMatchObject({
        statusCode: 400, details: [{ path: 'build.classes.0.subclass.choices.1.selections.0.catalogId', message: UNAVAILABLE }] });
    } finally {
      await connection.rollback();
      connection.release();
    }
  });
});
