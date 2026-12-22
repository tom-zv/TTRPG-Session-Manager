import { writeFile } from 'node:fs/promises';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { pcBuildOrigin, pcCatalogOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcTotalLevel } from 'shared/domain/encounters/dnd5e/pcLevels.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { REAL_OPTIONS, REAL_SHEETS } from '../../../../client/src/pages/Compendium/components/pcSheet/testSupport/realShapes.generated.js';
import { pcBuilderRealInputs } from '../../fixtures/5eToolsPcBuilder.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

// The client's real-shape fixtures (`testSupport/realShapes.generated.ts`) come from here: the real 5etools entries
// through the real importer and catalog read, and a character saved through the real build save and read back through
// the real player projection. This test regenerates them and fails when the committed file drifts. To rewrite the file
// after an intended change: `PC_REAL_SHAPES_WRITE=1 npm run test:int -- pcBuilderRealShapes`.

const OUTPUT = new URL('../../../../client/src/pages/Compendium/components/pcSheet/testSupport/realShapes.generated.ts', import.meta.url);
const ID_BASE = 9001;

type Ids = Map<number, number>;

/** Database IDs to stable ones (by kind, name and source), and generated local IDs to stable ones by first appearance. */
function normalizer(ids: Ids) {
  const local = new Map<string, string>();
  const counts = new Map<string, number>();
  const walk = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) return value.map(entry => walk(entry));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([field, entry]) => {
        // Record keys that are option IDs (`featureCatalog`) are renumbered too.
        const renamed = /^\d+$/.test(field) && ids.has(Number(field)) ? String(ids.get(Number(field))) : walk(field) as string;
        return [renamed, walk(entry, field)];
      }));
    }
    if (typeof value === 'number' && key !== undefined && ['id', 'catalogId', 'optionId', 'parentId'].includes(key) && ids.has(value)) return ids.get(value);
    if (typeof value === 'string') {
      return value.replace(/\b(feature|source|pool|spell)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, (found, prefix: string) => {
        let stable = local.get(found);
        if (!stable) {
          const next = (counts.get(prefix) ?? 0) + 1;
          counts.set(prefix, next);
          stable = `${prefix}-${next}`;
          local.set(found, stable);
        }
        return stable;
      });
    }
    return value;
  };
  return walk;
}

async function setup(plan = buildPcCatalogImportPlan(pcBuilderRealInputs(), createSourceFilter({ only: ['XPHB', 'SCAG'] }))) {
  expect(plan.invalid).toEqual([]);
  const result = await import5eToolsPcCatalog(plan, { revision: 'real-shapes', mode: 'upsert', continueOnError: false, force: false });
  expect(result.failed).toEqual([]);

  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, kind, name, source FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL');
  const keyOf = (row: RowDataPacket) => `${row.kind}|${row.name}|${row.source}`;
  const sorted = [...rows].sort((a, b) => keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);
  const ids: Ids = new Map(sorted.map((row, index) => [row.id as number, ID_BASE + index]));
  const idOf = (kind: string, name: string) => {
    const row = rows.find(entry => entry.kind === kind && entry.name === name);
    if (!row) throw new Error(`Missing ${kind} ${name}`);
    return row.id as number;
  };
  const detail = async (id: number) =>
    (await asToken(http.get(`/api/dnd5e/pc-options/${id}?campaignId=${campaign.id}`), player.token).expect(200)).body as PcCatalogOptionDetail;
  return { http, gm, player, campaign, ids, idOf, detail, sorted };
}

describe('the PC builder real-shape fixtures', () => {
  test('the committed catalog options and player sheets are what the importer, the build save and the player read produce now', async () => {
    const { http, gm, player, campaign, ids, idOf, detail, sorted } = await setup();
    const normalize = normalizer(ids);

    // Every imported option as a player of the campaign reads it.
    const options = [];
    for (const row of sorted) options.push(normalize(await detail(row.id as number)) as PcCatalogOptionDetail);

    // A player's Elf with the High Elf lineage, Perception for Keen Senses and Intelligence for the lineage's spells,
    // saved as Origin saves it: the species with its answers, then the lineage's own answer once it is held.
    const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name: 'Sylwen', size: 'medium', ac: 12, hp: 8, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 15, wis: 13, cha: 10 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
    const read = async (token: string) => (await asToken(http.get(url()), token).expect(200)).body as PcSheet;
    const save = async (body: object) => {
      const response = await asToken(http.put(url('/build')), gm.token).send(body);
      expect(response.body.details ?? []).toEqual([]);
      expect(response.status).toBe(200);
      return response.body as PcSheet;
    };
    const keysOf = (option: PcCatalogOptionDetail, build: PcBuild, entity: DnD5eEntityDetails, selections: PcFeatureChoice[], featureId?: string) =>
      resolveAcquirePlan(option, { build, entity, characterLevel: 1, selections, ...(featureId ? { featureId: featureId as PcBuild['features'][number]['id'] } : {}) })
        .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);

    const skill = (key: string) => ({ key, label: key[0].toUpperCase() + key.slice(1) });
    const urlOf = (entity: number, path = '') => `/api/dnd5e/entities/${entity}/pc-sheet${path}?campaignId=${campaign.id}`;
    const readOf = async (entity: number, token: string) => (await asToken(http.get(urlOf(entity)), token).expect(200)).body as PcSheet;
    const saveOf = async (entity: number, body: object) => {
      const response = await asToken(http.put(urlOf(entity, '/build')), gm.token).send(body);
      expect(response.body.details ?? []).toEqual([]);
      expect(response.status).toBe(200);
      return response.body as PcSheet;
    };
    /** A player's new character, as the player's creation form makes it. */
    const character = async (name: string) => ({ id: ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name, size: 'medium', ac: 12, hp: 8, speed: 30, imageUrl: null, abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis: 13, cha: 15 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId });
    /** Origin's save as the client sends it: the species and background linked, each with its answers and every ticked line. */
    const originOf = async ({ id: entity }: { id: number }, parts: { species?: PcCatalogOptionDetail; background?: PcCatalogOptionDetail }, answers: [PcCatalogOptionDetail, PcFeatureChoice[]][]) => {
      const current = await readOf(entity, gm.token);
      const build: PcBuild = { ...current.build,
        ...(parts.species ? { species: pcBuildOrigin(parts.species) } : {}), ...(parts.background ? { background: pcBuildOrigin(parts.background) } : {}) };
      const saved = await saveOf(entity, { expectedRevision: current.revisions.build, build, acquire: answers.map(([option, selections]) =>
        ({ optionId: option.id, selections, keys: keysOf(option, build, current.entity, selections) }) satisfies PcAcquireRequest) });
      return { id: entity, sheet: saved };
    };
    /** Level 1 in a class as the Level stop saves it: the class, its record with hit points, its answers and every ticked line. */
    const levelOne = async ({ id: entity, sheet: current }: { id: number; sheet: PcSheet }, option: PcCatalogOptionDetail, hitDie: 8, selections: PcFeatureChoice[]) => {
      const classId = 'class-1' as PcBuild['classes'][number]['id'];
      const build: PcBuild = { ...current.build, startingClassId: classId, classes: [{ id: classId, origin: pcBuildOrigin(option), level: 1, hitDie }],
        levels: [{ level: 1, classId, hp: { method: 'max', value: hitDie }, spells: [] }] };
      const keys = resolveAcquirePlan(option, { build, entity: current.entity, classId, characterLevel: 1, selections })
        .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      const saved = await saveOf(entity, { expectedRevision: current.revisions.build, build,
        acquire: [{ optionId: option.id, classId, classLevel: 1, selections, keys } satisfies PcAcquireRequest] });
      return { id: entity, sheet: saved };
    };

    const elf = await detail(idOf('species', 'Elf'));
    const highElf = await detail(idOf('lineage', 'Elf – High Elf Lineage'));
    const first = await read(player.token);
    const withSpecies: PcBuild = { ...first.build, species: pcBuildOrigin(elf) };
    const speciesAnswers: PcFeatureChoice[] = [
      { key: 'lineage', selections: [{ key: `new-${highElf.id}`, label: highElf.name, catalogId: highElf.id }] },
      { key: 'skill-1', selections: [{ key: 'perception', label: 'Perception' }] },
    ];
    const acquired = await save({
      expectedRevision: first.revisions.build, build: withSpecies,
      acquire: [{ optionId: elf.id, selections: speciesAnswers, keys: keysOf(elf, withSpecies, first.entity, speciesAnswers) } satisfies PcAcquireRequest],
    });
    const lineage = acquired.build.features.find(feature => feature.source.catalogId === highElf.id)!;
    const ability: PcFeatureChoice[] = [{ key: 'spellcasting-ability', selections: [{ key: 'int', label: 'Intelligence' }] }];
    await save({
      expectedRevision: acquired.revisions.build, build: acquired.build,
      acquire: [{ optionId: highElf.id, featureId: lineage.id, selections: ability, keys: keysOf(highElf, acquired.build, acquired.entity, ability, lineage.id) } satisfies PcAcquireRequest],
    });
    const held = await read(player.token);
    // The GM hides the lineage for the campaign's players after it was taken.
    await asToken(http.put(`/api/dnd5e/pc-options/${highElf.id}/visibility`), gm.token).send({ hidden: true }).expect(200);
    const hidden = await read(player.token);

    // A Human Entertainer Bard 1 (P5-U3): Persuasion for the species' skill and Alert for its feat, then Deception,
    // Insight and Stealth for the class's skills.
    const human = await detail(idOf('species', 'Human'));
    const entertainer = await detail(idOf('background', 'Entertainer'));
    const alert = await detail(idOf('feat', 'Alert'));
    const bard = await detail(idOf('class', 'Bard'));
    const monk = await detail(idOf('class', 'Monk'));
    const bountyHunter = await detail(idOf('background', 'Urban Bounty Hunter'));
    const humanAnswers: PcFeatureChoice[] = [
      { key: 'skill-1', selections: [{ key: 'persuasion', label: 'Persuasion' }] },
      { key: 'feats-1', selections: [{ key: `new-${alert.id}`, label: alert.name, catalogId: alert.id }] },
    ];
    const lark = await character('Lark');
    const larkOrigin = await originOf(lark, { species: human, background: entertainer }, [[human, humanAnswers], [entertainer, []]]);
    const larkBard = await levelOne(larkOrigin, bard, 8, [{ key: 'starting-skill-1', selections: ['deception', 'insight', 'stealth'].map(skill) }]);

    // An Urban Bounty Hunter Monk 1 with each skill choice half answered (P5-U4): Stealth alone for the background,
    // Athletics alone for the class.
    const pell = await character('Pell');
    const pellOrigin = await originOf(pell, { background: bountyHunter }, [[bountyHunter, [{ key: 'skill-1', selections: [skill('stealth')] }]]]);
    const pellMonk = await levelOne(pellOrigin, monk, 8, [{ key: 'starting-skill-1', selections: [skill('athletics')] }]);
    const templates = await asToken(http.post("/api/dnd5e/entities/batch"), player.token)
      .send({ entityIds: [pellMonk.id] }).expect(200);
    expect(templates.body).toMatchObject({ entities: [{ iconKey: "ttrpg:class-monk" }] });

    // A Dragonborn with the Red lineage (P8-speed / X47).
    const dragonborn = await detail(idOf('species', 'Dragonborn'));
    const redLineage = await detail(idOf('lineage', 'Dragonborn (Red)'));
    const torinn = await character('Torinn');
    const torinnOrigin = await originOf(torinn, { species: dragonborn }, [[
      dragonborn, [{ key: 'lineage', selections: [{ key: `new-${redLineage.id}`, label: redLineage.name, catalogId: redLineage.id }] }],
    ]]);

    const sheet = (from: PcSheet) => {
      const { build, entity, play, featureCatalog, catalogStates } = normalize(from) as PcSheet;
      return { build, entity: { ...entity, templateId: 1, createdAt: '2026-12-12T00:00:00.000Z', controllerUserIds: [1] }, play, ...(featureCatalog ? { featureCatalog } : {}), ...(catalogStates ? { catalogStates } : {}) };
    };
    const sheets = {
      highElfHeld: sheet(held), highElfHidden: sheet(hidden),
      humanBard: sheet(await readOf(larkBard.id, player.token)), bountyHunterMonk: sheet(await readOf(pellMonk.id, player.token)),
      dragonbornRed: sheet(await readOf(torinnOrigin.id, player.token)),
    };

    const generated = { options, sheets };
    if (process.env.PC_REAL_SHAPES_WRITE === '1') {
      await writeFile(OUTPUT, [
        '// Generated by server/tests/integration/entities/pcBuilderRealShapes.int.test.ts from the real 5etools entries in',
        '// server/tests/fixtures/5eToolsPcBuilder.ts, through the real importer, build save and player read. Do not edit:',
        '// rewrite it with `PC_REAL_SHAPES_WRITE=1 npm run test:int -- pcBuilderRealShapes`. Read it through `realShapes.ts`.',
        'import type { PcRealOption, PcRealSheet } from "./realShapes.js";',
        '',
        `export const REAL_OPTIONS: PcRealOption[] = ${JSON.stringify(options, null, 1)};`,
        '',
        `export const REAL_SHEETS: Record<${Object.keys(sheets).map(name => JSON.stringify(name)).join(' | ')}, PcRealSheet> = ${JSON.stringify(sheets, null, 1)};`,
        '',
      ].join('\n'));
    }
    expect(generated).toEqual({ options: REAL_OPTIONS, sheets: REAL_SHEETS });
  });

  test('P8-speed: a slower species sets walking speed on the first build save, stores speed.walk.<distance>, and offers nothing on a second save', async () => {
    const { http, gm, player, campaign } = await setup();
    const dwarf = ((await asToken(http.post('/api/dnd5e/pc-options'), gm.token).send({
      kind: 'species', name: 'Hillfolk', description: 'Steady walkers.', metadata: { speeds: { walk: 25 } },
    }).expect(201)).body) as PcCatalogOptionDetail;
    const { templateId: entityId } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name: 'Bram', size: 'medium', ac: 12, hp: 10, speed: 30, imageUrl: null, abilityScores: { str: 14, dex: 10, con: 14, int: 10, wis: 12, cha: 8 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${entityId}/pc-sheet${path}?campaignId=${campaign.id}`;
    const first = (await asToken(http.get(url()), gm.token).expect(200)).body as PcSheet;
    expect(first.entity.speeds.walk).toBe(30);

    const withSpecies: PcBuild = { ...first.build, species: pcBuildOrigin(dwarf) };
    const keys = resolveAcquirePlan(dwarf, { build: withSpecies, entity: first.entity, characterLevel: 1 })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    expect(keys).toEqual([`${dwarf.id}:speed:walk`]);

    const saved = (await asToken(http.put(url('/build')), gm.token).send({
      expectedRevision: first.revisions.build, build: withSpecies, acquire: [{ optionId: dwarf.id, keys } satisfies PcAcquireRequest],
    }).expect(200)).body as PcSheet;
    expect(saved.entity.speeds.walk).toBe(25);
    expect(saved.build.species?.applied).toEqual(['speed.walk.25']);

    // A second plan and save offer nothing, and the mark persists through an unrelated build save.
    const secondLines = resolveAcquirePlan(dwarf, { build: saved.build, entity: saved.entity, characterLevel: 1 })
      .lines.filter(line => !line.alreadyPresent);
    expect(secondLines).toEqual([]);
    const resaved = (await asToken(http.put(url('/build')), gm.token).send({
      expectedRevision: saved.revisions.build, build: saved.build,
    }).expect(200)).body as PcSheet;
    expect(resaved.build.species?.applied).toEqual(['speed.walk.25']);
    expect(resaved.entity.speeds.walk).toBe(25);

    // Raising walk speed by hand still offers no walk line.
    const raisedLines = resolveAcquirePlan(dwarf, { build: resaved.build, entity: { ...resaved.entity, speeds: { walk: 40 } }, characterLevel: 1 })
      .lines.filter(line => !line.alreadyPresent);
    expect(raisedLines).toEqual([]);
  });
});

// Step 05. The pinned 5etools shapes of the XPHB Fighter, Champion and Battle Master (class-fighter.json subclass Battle
// Master|XPHB with MV:B 3/5/7/9 at 3/7/10/15, subclassFeature Maneuver Options|XPHB with options count 3), trimmed to
// what the converter reads, through the real converter and importer, then saved and read back as a player's sheet.
function battleMasterInputs() {
  const fighter = { className: 'Fighter', classSource: 'XPHB', source: 'XPHB' };
  const bm = { ...fighter, subclassShortName: 'Battle Master', subclassSource: 'XPHB' };
  const champion = { ...fighter, subclassShortName: 'Champion', subclassSource: 'XPHB' };
  const maneuvers = ['Ambush', 'Parry', 'Rally', 'Riposte', 'Trip Attack'];
  return {
    classFiles: [{ file: 'class/class-fighter.json', data: {
      class: [{
        name: 'Fighter', source: 'XPHB', edition: 'one', hd: { number: 1, faces: 10 }, proficiency: ['str', 'con'],
        classFeatures: [{ classFeature: 'Fighter Subclass|Fighter|XPHB|3', gainSubclassFeature: true }],
      }],
      subclass: [
        { ...fighter, name: 'Champion', shortName: 'Champion', edition: 'one', subclassFeatures: ['Champion|Fighter|XPHB|Champion|XPHB|3'] },
        {
          ...fighter, name: 'Battle Master', shortName: 'Battle Master', edition: 'one',
          optionalfeatureProgression: [{ name: 'Maneuvers', featureType: ['MV:B'], progression: { 3: 3, 7: 5, 10: 7, 15: 9 } }],
          subclassFeatures: ['Battle Master|Fighter|XPHB|Battle Master|XPHB|3'],
        },
      ],
      classFeature: [{ ...fighter, name: 'Fighter Subclass', level: 3, entries: ['You gain a Fighter subclass of your choice.'] }],
      subclassFeature: [
        { ...champion, name: 'Champion', level: 3, entries: ['Train for physical excellence.', { type: 'refSubclassFeature', subclassFeature: 'Improved Critical|Fighter|XPHB|Champion|XPHB|3' }] },
        { ...champion, name: 'Improved Critical', level: 3, entries: ['Your attack rolls can score a Critical Hit on a roll of 19 or 20 on the d20.'] },
        { ...bm, name: 'Battle Master', level: 3, entries: ['{@i Master Sophisticated Battle Maneuvers}',
          ...['Combat Superiority', 'Maneuver Options'].map(name => ({ type: 'refSubclassFeature', subclassFeature: `${name}|Fighter|XPHB|Battle Master|XPHB|3` }))] },
        { ...bm, name: 'Combat Superiority', level: 3, entries: ['You learn three maneuvers of your choice. You learn two additional maneuvers of your choice when you reach Fighter levels 7, 10, and 15.'] },
        { ...bm, name: 'Maneuver Options', level: 3, entries: ['The maneuvers are presented here in alphabetical order.',
          { type: 'options', count: 3, entries: maneuvers.map(name => ({ type: 'refOptionalfeature', optionalfeature: `${name}|XPHB` })) }] },
      ],
    } }],
    races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] },
    optionalFeatures: { optionalfeature: maneuvers.map(name => ({ name, source: 'XPHB', featureType: ['MV:B'], entries: [`${name}.`] })) },
  };
}

describe('05: a Battle Master asks its maneuvers once through the real import, build save and reload', () => {
  test('Champion to Battle Master with Ambush, Parry and Rally reloads with nothing open; 7 adds two, Undo 7 keeps three, Champion takes them all', async () => {
    const plan = buildPcCatalogImportPlan(battleMasterInputs(), createSourceFilter({ only: ['XPHB'] }));
    expect(plan.invalid).toEqual([]);
    const imported = await import5eToolsPcCatalog(plan, { revision: 'catalog-effects-05', mode: 'upsert', continueOnError: false, force: false });
    expect(imported.failed).toEqual([]);

    const http = createHttpAgent();
    const [gm, player] = await Promise.all([createGm(), createPlayer()]);
    const campaign = await createCampaign(gm.user, { members: [player.user] });
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, kind, name FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL');
    const detail = async (kind: string, name: string) => {
      const row = rows.find(entry => entry.kind === kind && entry.name === name);
      if (!row) throw new Error(`Missing ${kind} ${name}`);
      return (await asToken(http.get(`/api/dnd5e/pc-options/${row.id as number}?campaignId=${campaign.id}`), player.token).expect(200)).body as PcCatalogOptionDetail;
    };
    const fighter = await detail('class', 'Fighter');
    const champion = await detail('subclass', 'Champion');
    const master = await detail('subclass', 'Battle Master');
    const heading = await detail('subclassFeature', 'Battle Master');
    const championHeading = await detail('subclassFeature', 'Champion');
    const listed = await detail('subclassFeature', 'Maneuver Options');
    const [ambush, parry, rally, riposte, trip] = await Promise.all(['Ambush', 'Parry', 'Rally', 'Riposte', 'Trip Attack'].map(name => detail('optionalFeature', name)));
    const others = await Promise.all([['subclassFeature', 'Combat Superiority'], ['subclassFeature', 'Improved Critical'], ['classFeature', 'Fighter Subclass']].map(([kind, name]) => detail(kind, name)));
    const catalog = new Map([fighter, champion, master, heading, championHeading, listed, ambush, parry, rally, riposte, trip, ...others].map(option => [option.id, option]));
    const maneuverIds = new Set([ambush, parry, rally, riposte, trip].map(option => option.id));
    // As imported: the list asks nothing and links its maneuvers as mentions.
    expect(listed.choices).toEqual([]);
    expect(listed.references.filter(reference => maneuverIds.has(reference.option.id)).map(reference => reference.relation)).toEqual(Array(5).fill('mention'));

    const { templateId: entityId } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name: 'Brannoc', size: 'medium', ac: 16, hp: 28, speed: 30, imageUrl: null, abilityScores: { str: 16, dex: 12, con: 14, int: 10, wis: 12, cha: 8 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${entityId}/pc-sheet${path}?campaignId=${campaign.id}`;
    const read = async () => (await asToken(http.get(url()), player.token).expect(200)).body as PcSheet;
    await asToken(http.post(url('/commands')), gm.token).send({ kind: 'grantLevel', level: 7, expected: { play: 0 } }).expect(200);
    const put = (body: object, token = player.token) => asToken(http.put(url('/build')), token).send(body);
    const save = async (body: object) => {
      const response = await put(body);
      expect(response.body.details ?? []).toEqual([]);
      expect(response.status).toBe(200);
      return read();
    };
    const FIGHTER = 'fighter' as PcBuild['classes'][number]['id'];
    /** A request as the client sends it: the lines it would tick, against the build it saves. */
    const request = (option: PcCatalogOptionDetail, build: PcBuild, entity: DnD5eEntityDetails, extra: { selections?: PcFeatureChoice[]; featureId?: PcBuild['features'][number]['id']; classLevel?: number } = {}) => {
      const keys = resolveAcquirePlan(option, { build, entity, classId: FIGHTER, characterLevel: pcTotalLevel(build), ...extra })
        .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      return { optionId: option.id, classId: FIGHTER, keys, ...extra } as PcAcquireRequest;
    };
    const records = (count: number) => Array.from({ length: count }, (_, i) => ({ level: i + 1, classId: FIGHTER, hp: { method: 'average' as const, value: 6 }, spells: [] }));
    const held = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.source.catalogId !== undefined && maneuverIds.has(feature.source.catalogId)).map(feature => feature.name);
    const featureOf = (sheet: PcSheet, option: PcCatalogOptionDetail) => sheet.build.features.find(feature => feature.source.catalogId === option.id)!;
    /** Every choice line still open on the sheet: its class, subclass and each held catalog feature, as the Build track asks them. */
    const openChoices = (sheet: PcSheet, classLevel: number) => [
      ...[fighter, sheet.build.classes[0].subclass?.catalogId === master.id ? master : champion].flatMap(option => resolveAcquirePlan(option, {
        build: sheet.build, entity: sheet.entity, classId: FIGHTER, classLevel, characterLevel: classLevel,
        selections: option.kind === 'class' ? sheet.build.classes[0].origin.choices : sheet.build.classes[0].subclass?.choices,
      }).lines),
      ...sheet.build.features.flatMap(feature => {
        const option = feature.source.catalogId === undefined ? undefined : catalog.get(feature.source.catalogId);
        return option ? resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, classId: FIGHTER, characterLevel: classLevel, featureId: feature.id }).lines : [];
      }),
    ].filter(line => line.unticked === 'choice').map(line => line.label);

    // Fighter 3 · Champion.
    const first = await read();
    const three: PcBuild = { ...first.build, startingClassId: FIGHTER, levels: records(3),
      classes: [{ id: FIGHTER, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(champion), level: 3, hitDie: 10 }] };
    let sheet = await save({ expectedRevision: first.revisions.build, build: three,
      acquire: [request(fighter, three, first.entity, { classLevel: 3 }), request(champion, three, first.entity, { classLevel: 3 })] });
    sheet = await save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [request(championHeading, sheet.build, sheet.entity, { featureId: featureOf(sheet, championHeading).id })] });
    expect(sheet.build.features.map(feature => feature.name)).toEqual(['Fighter Subclass', 'Champion', 'Improved Critical']);

    // Switch to Battle Master with three picks, then take its nested features.
    const picks = (...targets: PcCatalogOptionDetail[]) => targets.map(target => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id }));
    const answer3 = [{ key: 'optionalfeatureProgression-1-3', selections: picks(ambush, parry, rally) }];
    const switchToMaster = (from: PcSheet) => {
      const change = resolveChangePlan(from, { kind: 'subclass', classId: FIGHTER, to: pcCatalogOrigin(master) }, catalog);
      return { expectedRevision: from.revisions.build, build: change.build, entity: change.entity,
        acquire: [request(master, change.build, from.entity, { classLevel: 3, selections: answer3 })] };
    };
    const pending = switchToMaster(sheet);
    const outsider = await createPlayer();
    await put(pending, outsider.token).expect(404);
    expect(await read()).toEqual(sheet);

    // The GM edits while the controller is choosing maneuvers. Rebuild the change from the scoped conflict sheet.
    await put({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, story: { ...sheet.build.story, notes: 'Keep the banner.' } },
      entity: { name: 'Sir Brannoc' } }, gm.token).expect(200);
    const current = await read();
    const conflict = await put(pending).expect(409);
    expect(conflict.body).toMatchObject({ reason: 'stale', domain: 'build', sheet: current });
    expect(await read()).toEqual(current);
    sheet = await save(switchToMaster(conflict.body.sheet as PcSheet));
    expect(sheet.build.story.notes).toBe('Keep the banner.');
    expect(sheet.entity.name).toBe('Sir Brannoc');
    sheet = await save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [request(heading, sheet.build, sheet.entity, { featureId: featureOf(sheet, heading).id })] });

    // The reload: three maneuvers, each once, from the one decision, and nothing open at Fighter 3.
    sheet = await read();
    expect(held(sheet)).toEqual(['Ambush', 'Parry', 'Rally']);
    expect(sheet.build.features.filter(feature => maneuverIds.has(feature.source.catalogId ?? -1)).map(feature => feature.from))
      .toEqual(Array(3).fill({ ref: `subclass:${FIGHTER}`, choice: 'optionalfeatureProgression-1-3' }));
    expect(sheet.build.features.map(feature => feature.name)).toEqual(['Fighter Subclass', 'Battle Master', 'Ambush', 'Parry', 'Rally', 'Combat Superiority', 'Maneuver Options']);
    expect(openChoices(sheet, 3)).toEqual([]);

    // Fighter 7: one Maneuvers decision of two.
    const seven: PcBuild = { ...sheet.build, levels: records(7), classes: sheet.build.classes.map(entry => ({ ...entry, level: 7 })) };
    expect(openChoices({ ...sheet, build: seven }, 7)).toEqual(['Maneuvers']);
    const answer7 = [...answer3, { key: 'optionalfeatureProgression-1-7', selections: picks(riposte, trip) }];
    sheet = await save({ expectedRevision: sheet.revisions.build, build: seven,
      acquire: [request(fighter, seven, sheet.entity, { classLevel: 7 }), request(master, seven, sheet.entity, { classLevel: 7, selections: answer7 })] });
    expect(held(sheet)).toEqual(['Ambush', 'Parry', 'Rally', 'Riposte', 'Trip Attack']);
    expect(openChoices(sheet, 7)).toEqual([]);

    // Undo 7: the first three stay.
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 7 }, catalog);
    sheet = await save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity });
    expect(sheet.build.classes[0].level).toBe(6);
    expect(held(sheet)).toEqual(['Ambush', 'Parry', 'Rally']);

    // Back to Champion: every maneuver goes with Battle Master.
    const back = resolveChangePlan(sheet, { kind: 'subclass', classId: FIGHTER, to: pcCatalogOrigin(champion) }, catalog);
    sheet = await save({ expectedRevision: sheet.revisions.build, build: back.build, entity: back.entity,
      acquire: [request(champion, back.build, sheet.entity, { classLevel: 6 })] });
    sheet = await save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [request(championHeading, sheet.build, sheet.entity, { featureId: featureOf(sheet, championHeading).id })] });
    expect(held(sheet)).toEqual([]);
    expect(sheet.build.features.map(feature => feature.name)).toEqual(['Fighter Subclass', 'Champion', 'Improved Critical']);
    expect(sheet.build.classes[0].subclass).toMatchObject({ catalogId: champion.id });
  });
});

// Step 05-R1, owner decision on 05-Q1: the verified duplicate's answer is the whole MV:B family at every level. Tasha's
// Brace and Grappling Strike are imported beside the XPHB maneuvers but not on Maneuver Options' printed list.
describe('05-R1: a Battle Master picks from the whole visible maneuver family at Fighter 3 and later', () => {
  test('Brace (TCE) is saved at 3 and Grappling Strike (TCE) at 7; an arcane shot and a maneuver hidden from players are refused', async () => {
    const inputs = battleMasterInputs();
    inputs.optionalFeatures.optionalfeature.push(
      ...['Brace', 'Grappling Strike'].map(name => ({ name, source: 'TCE', featureType: ['MV:B'], entries: [`${name}.`] })),
      { name: 'Banishing Arrow', source: 'XGE', featureType: ['AS'], entries: ['Banishing Arrow.'] },
    );
    const plan = buildPcCatalogImportPlan(inputs, createSourceFilter({ exclude: [], only: ['XPHB', 'TCE', 'XGE'] }));
    expect(plan.invalid).toEqual([]);
    const imported = await import5eToolsPcCatalog(plan, { revision: 'catalog-effects-05-r1', mode: 'upsert', continueOnError: false, force: false });
    expect(imported.failed).toEqual([]);

    const http = createHttpAgent();
    const [gm, player] = await Promise.all([createGm(), createPlayer()]);
    const campaign = await createCampaign(gm.user, { members: [player.user] });
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, kind, name, source FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL');
    const idOf = (kind: string, name: string, source: string) => {
      const row = rows.find(entry => entry.kind === kind && entry.name === name && entry.source === source);
      if (!row) throw new Error(`Missing ${kind} ${name} ${source}`);
      return row.id as number;
    };
    const detail = async (kind: string, name: string, source = 'XPHB') =>
      (await asToken(http.get(`/api/dnd5e/pc-options/${idOf(kind, name, source)}?campaignId=${campaign.id}`), player.token).expect(200)).body as PcCatalogOptionDetail;
    const fighter = await detail('class', 'Fighter');
    const master = await detail('subclass', 'Battle Master');
    const [brace, grappling] = await Promise.all(['Brace', 'Grappling Strike'].map(name => detail('optionalFeature', name, 'TCE')));
    const [parry, rally, riposte, trip] = await Promise.all(['Parry', 'Rally', 'Riposte', 'Trip Attack'].map(name => detail('optionalFeature', name)));
    const banishing = await detail('optionalFeature', 'Banishing Arrow', 'XGE');
    // As read: Maneuvers is the family at every level, with no book or printing filter; Maneuver Options asks nothing.
    expect(master.choices.map(choice => [choice.kind, choice.level, 'filter' in choice ? choice.filter : undefined])).toEqual([3, 7, 10, 15].map(level => ['optionalFeature', level, { families: ['MV:B'] }]));
    expect((await detail('subclassFeature', 'Maneuver Options')).choices).toEqual([]);

    const { templateId: entityId } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name: 'Odile', size: 'medium', ac: 16, hp: 28, speed: 30, imageUrl: null, abilityScores: { str: 16, dex: 12, con: 14, int: 10, wis: 12, cha: 8 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${entityId}/pc-sheet${path}?campaignId=${campaign.id}`;
    const read = async () => (await asToken(http.get(url()), player.token).expect(200)).body as PcSheet;
    await asToken(http.post(url('/commands')), gm.token).send({ kind: 'grantLevel', level: 7, expected: { play: 0 } }).expect(200);
    const put = (body: object) => asToken(http.put(url('/build')), player.token).send(body);
    const FIGHTER = 'fighter' as PcBuild['classes'][number]['id'];
    const request = (option: PcCatalogOptionDetail, build: PcBuild, entity: DnD5eEntityDetails, extra: { selections?: PcFeatureChoice[]; classLevel?: number } = {}) => {
      const keys = resolveAcquirePlan(option, { build, entity, classId: FIGHTER, characterLevel: pcTotalLevel(build), ...extra })
        .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      return { optionId: option.id, classId: FIGHTER, keys, ...extra } as PcAcquireRequest;
    };
    const records = (count: number) => Array.from({ length: count }, (_, i) => ({ level: i + 1, classId: FIGHTER, hp: { method: 'average' as const, value: 6 }, spells: [] }));
    const answer = (level: number, ...targets: PcCatalogOptionDetail[]) =>
      ({ key: `optionalfeatureProgression-1-${level}`, selections: targets.map(target => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id })) });
    const body = (sheet: PcSheet, level: number, selections: PcFeatureChoice[]) => {
      const build: PcBuild = { ...sheet.build, startingClassId: FIGHTER, levels: records(level),
        classes: [{ id: FIGHTER, origin: sheet.build.classes[0]?.origin ?? pcBuildOrigin(fighter), subclass: sheet.build.classes[0]?.subclass ?? pcBuildOrigin(master), level, hitDie: 10 }] };
      return { expectedRevision: sheet.revisions.build, build,
        acquire: [request(fighter, build, sheet.entity, { classLevel: level }), request(master, build, sheet.entity, { classLevel: level, selections })] };
    };
    const refused = async (request: object) => {
      const response = await put(request);
      expect(response.status).toBe(400);
      expect((response.body.details as Array<{ message: string }>).map(issue => issue.message)).toEqual(['The option is not available.']);
    };
    const maneuvers = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.from?.ref === `subclass:${FIGHTER}`).map(feature => feature.name);

    // Fighter 3: another family is refused; Brace with two listed maneuvers is saved.
    let sheet = await read();
    await refused(body(sheet, 3, [answer(3, banishing, parry, rally)]));
    const at3 = answer(3, brace, parry, rally);
    const saved = await put(body(sheet, 3, [at3]));
    expect(saved.body.details ?? []).toEqual([]);
    expect(saved.status).toBe(200);
    sheet = await read();
    expect(maneuvers(sheet)).toEqual(['Brace', 'Parry', 'Rally']);

    // Fighter 7: a maneuver hidden from players is refused for the player; Grappling Strike and Riposte are saved.
    await asToken(http.put(`/api/dnd5e/pc-options/${trip.id}/visibility`).query({ campaignId: campaign.id }), gm.token).send({ scope: 'campaign', hidden: true }).expect(200);
    await refused(body(sheet, 7, [at3, answer(7, trip, riposte)]));
    const seven = await put(body(sheet, 7, [at3, answer(7, grappling, riposte)]));
    expect(seven.body.details ?? []).toEqual([]);
    expect(seven.status).toBe(200);
    expect(maneuvers(await read())).toEqual(['Brace', 'Parry', 'Rally', 'Grappling Strike', 'Riposte']);
  });
});

// Step 05-R4. The pinned 2014 Way of the Four Elements (class-monk.json: Elemental Disciplines ED 2/3/4/5 at 3/6/11/17,
// required Elemental Attunement at 3; subclassFeature Elemental Disciplines lists the disciplines, count 2), trimmed.
/** `disciplines`: the ED options the input has (by default all four; Elemental Attunement stays required and listed either way). */
/** `granting: false`: an earlier version of the tradition without the required Attunement, whose first pick is two free disciplines. */
function fourElementsInputs(disciplines = ['Elemental Attunement', 'Fangs of the Fire Snake', 'Fist of Unbroken Air', 'Water Whip'], granting = true) {
  const fe = { className: 'Monk', classSource: 'PHB', subclassShortName: 'Four Elements', subclassSource: 'PHB', source: 'PHB' };
  const listed = ['Elemental Attunement', 'Fangs of the Fire Snake', 'Fist of Unbroken Air', 'Water Whip'];
  return {
    classFiles: [{ file: 'class/class-monk.json', data: {
      class: [{ name: 'Monk', source: 'PHB', hd: { number: 1, faces: 8 }, proficiency: ['str', 'dex'],
        classFeatures: [{ classFeature: 'Monastic Tradition|Monk||3', gainSubclassFeature: true }] }],
      subclass: [{
        name: 'Way of the Four Elements', shortName: 'Four Elements', source: 'PHB', className: 'Monk', classSource: 'PHB',
        optionalfeatureProgression: [{ name: 'Elemental Disciplines', featureType: ['ED'], progression: { 3: 2, 6: 3, 11: 4, 17: 5 },
          ...(granting ? { required: { 3: ['Elemental Attunement|PHB'] } } : {}) }],
        subclassFeatures: ['Way of the Four Elements|Monk||Four Elements||3'],
      }],
      classFeature: [{ name: 'Monastic Tradition', source: 'PHB', className: 'Monk', classSource: 'PHB', level: 3, entries: ['Choose a monastic tradition.'] }],
      subclassFeature: [
        { ...fe, name: 'Way of the Four Elements', level: 3, entries: ['You follow a monastic tradition that teaches you to harness the elements.',
          { type: 'refSubclassFeature', subclassFeature: 'Elemental Disciplines|Monk||Four Elements||3' }] },
        { ...fe, name: 'Elemental Disciplines', level: 3, entries: ['The elemental disciplines are presented in alphabetical order.',
          { type: 'options', count: 2, entries: listed.map(name => ({ type: 'refOptionalfeature', optionalfeature: `${name}|PHB` })) }] },
      ],
    } }],
    races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] },
    optionalFeatures: { optionalfeature: disciplines.map(name => ({ name, source: 'PHB', featureType: ['ED'], entries: [`${name}.`] })) },
  };
}

const MONK = 'monk' as PcBuild['classes'][number]['id'];
const FAMILY_PICKS = [3, 6, 11, 17].map(level => [`optionalfeatureProgression-1-${level}`, 'optionalFeature', 1, ['ED']]);
const GRANTED = 'Way of the Four Elements grants Elemental Attunement already: choose another.';
const UNAVAILABLE = 'The option is not available.';

/** The Four Elements import in a fresh campaign, a player's Monk to save (as the GM) and read back, and what a test needs around them. */
async function fourElementsWorld(disciplines?: string[], granting = true) {
  /** An unforced upsert of the tradition as given, as a later catalog update would bring it. */
  const importTradition = async (grants: boolean, revision: string) => {
    const plan = buildPcCatalogImportPlan(fourElementsInputs(disciplines, grants), createSourceFilter({ exclude: [], only: ['PHB'] }));
    expect(plan.invalid).toEqual([]);
    const imported = await import5eToolsPcCatalog(plan, { revision, mode: 'upsert', continueOnError: false, force: false });
    expect(imported.failed).toEqual([]);
  };
  await importTradition(granting, 'catalog-effects-05-r5');

  const http = createHttpAgent();
  const [gm, player] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id, kind, name FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL AND source = 'PHB'");
  const idOf = (kind: string, name: string) => {
    const row = rows.find(entry => entry.kind === kind && entry.name === name);
    if (!row) throw new Error(`Missing ${kind} ${name}`);
    return row.id as number;
  };
  const byId = async (id: number, token = player.token) =>
    (await asToken(http.get(`/api/dnd5e/pc-options/${id}?campaignId=${campaign.id}`), token).expect(200)).body as PcCatalogOptionDetail;
  const detail = (kind: string, name: string, token?: string) => byId(idOf(kind, name), token);
  const hide = (id: number) => asToken(http.put(`/api/dnd5e/pc-options/${id}/visibility`).query({ campaignId: campaign.id }), gm.token)
    .send({ scope: 'campaign', hidden: true }).expect(200);
  /** A homebrew option the GM adds after the import, visible in every campaign. */
  const homebrew = async (body: object) => (await asToken(http.post('/api/dnd5e/pc-options'), gm.token)
    .send({ description: 'Homebrew.', placement: 'global', ...body }).expect(201)).body as PcCatalogOptionDetail;
  const discipline = (name: string, families = ['ED']) => homebrew({ kind: 'optionalFeature', name, families });

  const { templateId: entityId } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
    name: 'Ilse', size: 'medium', ac: 15, hp: 24, speed: 40, imageUrl: null, abilityScores: { str: 10, dex: 16, con: 14, int: 10, wis: 15, cha: 8 },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const url = (path = '') => `/api/dnd5e/entities/${entityId}/pc-sheet${path}?campaignId=${campaign.id}`;
  const read = async () => (await asToken(http.get(url()), player.token).expect(200)).body as PcSheet;
  await asToken(http.post(url('/commands')), gm.token).send({ kind: 'grantLevel', level: 17, expected: { play: 0 } }).expect(200);
  const put = (body: object) => asToken(http.put(url('/build')), player.token).send(body);
  const save = async (body: object) => {
    const response = await put(body);
    expect(response.body.details ?? []).toEqual([]);
    expect(response.status).toBe(200);
    return read();
  };
  const refused = async (body: object, message: string) => {
    const response = await put(body);
    expect(response.status).toBe(400);
    expect((response.body.details as Array<{ message: string }>).map(issue => issue.message)).toEqual([message]);
  };
  const command = (body: object) => asToken(http.post(url('/commands')), player.token).send(body);
  const request = (option: PcCatalogOptionDetail, build: PcBuild, entity: DnD5eEntityDetails, extra: { selections?: PcFeatureChoice[]; classLevel?: number; classId?: typeof MONK } = { classId: MONK }) => {
    const keys = resolveAcquirePlan(option, { build, entity, characterLevel: pcTotalLevel(build), ...extra })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    return { optionId: option.id, keys, ...extra } as PcAcquireRequest;
  };
  const records = (count: number) => Array.from({ length: count }, (_, i) => ({ level: i + 1, classId: MONK, hp: { method: 'average' as const, value: 5 }, spells: [] }));
  const answer = (level: number | '*', target: PcCatalogOptionDetail) =>
    ({ key: `optionalfeatureProgression-1-${level}`, selections: [{ key: `new-${target.id}`, label: target.name, catalogId: target.id }] });
  const disciplinesOf = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.category !== 'feat' && feature.source.catalogId !== undefined
    && !['Way of the Four Elements', 'Elemental Disciplines', 'Monastic Tradition'].includes(feature.name))
    .map(feature => [feature.name, feature.from?.choice ?? 'granted']);
  const monk = await detail('class', 'Monk');
  const tradition = await detail('subclass', 'Way of the Four Elements');
  /** The Monk at `level` with the tradition (`owner`, its current read), answering `selections`: the save body for the build `from`. */
  const atLevel = (from: PcSheet, level: number, selections: PcFeatureChoice[], owner = tradition) => {
    const build: PcBuild = { ...from.build, startingClassId: MONK, levels: records(level),
      classes: [{ id: MONK, origin: from.build.classes[0]?.origin ?? pcBuildOrigin(monk), subclass: from.build.classes[0]?.subclass ?? pcBuildOrigin(tradition), level, hitDie: 8 }] };
    return { expectedRevision: from.revisions.build, build, acquire: [
      request(monk, build, from.entity, { classId: MONK, classLevel: level }),
      request(owner, build, from.entity, { classId: MONK, classLevel: level, ...(selections.length ? { selections } : {}) }),
    ] };
  };
  return { http, gm, player, campaign, idOf, byId, detail, hide, homebrew, discipline, read, save, refused, command, request, answer, disciplinesOf, monk, tradition, atLevel, importTradition };
}

const shapeOf = (option: PcCatalogOptionDetail) => ({
  grants: option.references.filter(reference => reference.relation === 'grant').map(reference => [reference.option.name, reference.level]),
  picks: option.choices.map(choice => [choice.key, choice.kind, 'count' in choice ? choice.count : undefined, 'filter' in choice && 'families' in choice.filter ? choice.filter.families : undefined]),
});

describe('05-R4/R5/R6: Way of the Four Elements grants Elemental Attunement once; every free pick is the live ED family without it', () => {
  test('an unforced update keeps a hidden class, the edited tradition and a homebrew discipline at their original IDs', async () => {
    const world = await fourElementsWorld(undefined, false);
    const { http, gm, campaign, player, byId, monk, tradition } = world;
    const mist = await world.discipline('Mist Stance');
    const path = `/api/dnd5e/pc-options/${tradition.id}`;
    const original = (await byId(tradition.id, gm.token)).authoring!;
    await asToken(http.put(path), gm.token).send({ ...original, sections: [{ text: 'Choose freely.' }] }).expect(200);
    await world.hide(monk.id);
    await world.importTradition(true, 'new-grant');

    for (const id of [monk.id, tradition.id]) {
      await asToken(http.get(`/api/dnd5e/pc-options/${id}?campaignId=${campaign.id}`), player.token).expect(404);
    }
    expect(await byId(monk.id, gm.token)).toMatchObject({ name: 'Monk', placement: { hidden: true } });
    const edited = await byId(tradition.id, gm.token);
    expect(edited).toMatchObject({ origin: 'edited', sections: [{ text: 'Choose freely.' }] });
    expect(shapeOf(edited).grants).toEqual([]);
    const official = await asToken(http.get(`${path}/official`), gm.token).expect(200);
    expect(official.body.references).toContainEqual(expect.objectContaining({
      relation: 'grant', optionId: world.idOf('optionalFeature', 'Elemental Attunement'), level: 3,
    }));
    expect(await byId(mist.id)).toMatchObject({ name: 'Mist Stance', origin: 'homebrew', families: ['ED'] });
  });

  test('as imported: Attunement refused at 3 (with its grant), 6, 11 and 17; Fangs, Water Whip and Fist save at 3, 6 and 11; Undo to 3 and removal', async () => {
    const world = await fourElementsWorld();
    const { detail, save, refused, answer, disciplinesOf, tradition, atLevel } = world;
    const [attunement, fangs, fist, whip] = await Promise.all(['Elemental Attunement', 'Fangs of the Fire Snake', 'Fist of Unbroken Air', 'Water Whip'].map(name => detail('optionalFeature', name)));
    const catalog = new Map([world.monk, tradition, attunement, fangs, fist, whip,
      ...await Promise.all([['subclassFeature', 'Way of the Four Elements'], ['subclassFeature', 'Elemental Disciplines'], ['classFeature', 'Monastic Tradition']].map(([kind, name]) => detail(kind, name)))]
      .map(option => [option.id, option]));
    expect(shapeOf(tradition)).toEqual({ grants: [['Elemental Attunement', 3]], picks: FAMILY_PICKS });

    const first = await world.read();
    await refused(atLevel(first, 3, [answer(3, attunement)]), GRANTED);
    const at3 = [answer(3, fangs)];
    let sheet = await save(atLevel(first, 3, at3));
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted'], ['Fangs of the Fire Snake', 'optionalfeatureProgression-1-3']]);

    await refused(atLevel(sheet, 6, [...at3, answer(6, attunement)]), GRANTED);
    const at6 = [...at3, answer(6, whip)];
    sheet = await save(atLevel(sheet, 6, at6));
    await refused(atLevel(sheet, 17, [...at6, answer(11, attunement)]), GRANTED);
    await refused(atLevel(sheet, 17, [...at6, answer(11, fist), answer(17, attunement)]), GRANTED);
    // With every other discipline held, nothing answers 17: it stays open and the save goes through.
    sheet = await save(atLevel(sheet, 17, [...at6, answer(11, fist)]));
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted'], ['Fangs of the Fire Snake', 'optionalfeatureProgression-1-3'],
      ['Water Whip', 'optionalfeatureProgression-1-6'], ['Fist of Unbroken Air', 'optionalfeatureProgression-1-11']]);
    expect(sheet.build.classes[0].subclass?.choices?.map(choice => choice.key)).toEqual(['optionalfeatureProgression-1-3', 'optionalfeatureProgression-1-6', 'optionalfeatureProgression-1-11']);

    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 4 }, catalog);
    sheet = await save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity });
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted'], ['Fangs of the Fire Snake', 'optionalfeatureProgression-1-3']]);
    const removed = resolveChangePlan(sheet, { kind: 'subclass', classId: MONK }, catalog);
    sheet = await save({ expectedRevision: sheet.revisions.build, build: removed.build, entity: removed.entity });
    expect(disciplinesOf(sheet)).toEqual([]);
  });

  test('with only Attunement imported nothing can answer a free pick; homebrew disciplines added later save at 3 and 6, a hidden one or a maneuver does not', async () => {
    const world = await fourElementsWorld(['Elemental Attunement']);
    const { detail, save, refused, answer, disciplinesOf, tradition, atLevel } = world;
    const attunement = await detail('optionalFeature', 'Elemental Attunement');
    expect(shapeOf(tradition)).toEqual({ grants: [['Elemental Attunement', 3]], picks: FAMILY_PICKS });

    const first = await world.read();
    await refused(atLevel(first, 3, [answer(3, attunement)]), GRANTED);
    // An empty pool leaves the pick open: the level saves with Attunement granted and nothing answered.
    const level = atLevel(first, 3, []);
    const heading = await detail('subclassFeature', 'Way of the Four Elements');
    const list = await detail('subclassFeature', 'Elemental Disciplines');
    level.acquire.push(world.request(heading, level.build, first.entity), world.request(list, level.build, first.entity));
    let sheet = await save(level);
    expect(sheet.build.features.filter(feature => feature.source.catalogId === list.id)).toHaveLength(1);
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted']]);
    expect(sheet.build.classes[0].subclass?.choices ?? []).toEqual([]);
    await refused(atLevel(sheet, 6, [answer(6, attunement)]), GRANTED);

    // 05-R5: added after the import, with no reimport.
    const [mist, ember, gong, parry] = [await world.discipline('Mist Stance'), await world.discipline('Ember Step'),
      await world.discipline('Gong of the Summit'), await world.discipline('Precise Parry', ['MV:B'])];
    await world.hide(gong.id);
    await refused(atLevel(sheet, 6, [answer(3, gong)]), UNAVAILABLE);
    await refused(atLevel(sheet, 6, [answer(3, parry)]), UNAVAILABLE);
    sheet = await save(atLevel(sheet, 6, [answer(3, mist), answer(6, ember)]));
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted'], ['Mist Stance', 'optionalfeatureProgression-1-3'], ['Ember Step', 'optionalfeatureProgression-1-6']]);
  });

  test('a hidden Elemental Attunement is never named to the player, and the save refuses it as unavailable', async () => {
    const world = await fourElementsWorld();
    const attunementId = world.idOf('optionalFeature', 'Elemental Attunement');
    const gmAttunement = await world.byId(attunementId, world.gm.token);
    await world.hide(attunementId);
    const seen = await world.detail('subclass', 'Way of the Four Elements');
    expect(JSON.stringify(seen)).not.toContain('Elemental Attunement');
    expect(shapeOf(seen)).toEqual({ grants: [], picks: FAMILY_PICKS });
    const gmRead = await world.detail('subclass', 'Way of the Four Elements', world.gm.token);
    expect(gmRead.references.filter(reference => reference.relation === 'grant').map(reference => [reference.option.name, reference.option.hidden])).toEqual([['Elemental Attunement', true]]);
    await world.refused(world.atLevel(await world.read(), 3, [world.answer(3, gmAttunement)]), UNAVAILABLE);
  });

  test('with Elemental Attunement missing from the input there is no grant to leave out, and one pick still completes level 3', async () => {
    const world = await fourElementsWorld(['Fangs of the Fire Snake', 'Fist of Unbroken Air', 'Water Whip']);
    expect(shapeOf(world.tradition)).toEqual({ grants: [], picks: FAMILY_PICKS });
    const fangs = await world.detail('optionalFeature', 'Fangs of the Fire Snake');
    const sheet = await world.save(world.atLevel(await world.read(), 3, [world.answer(3, fangs)]));
    expect(world.disciplinesOf(sheet)).toEqual([['Fangs of the Fire Snake', 'optionalfeatureProgression-1-3']]);
  });

  test('05-R4: an explicit subclass refresh to a version granting a held free Attunement keeps it once as the grant and reopens level 3', async () => {
    // Revision 1 grants nothing: Attunement is a valid free pick at 3 (one of two), Water Whip answers 6.
    const world = await fourElementsWorld(undefined, false);
    const { detail, save, refused, answer, disciplinesOf, atLevel } = world;
    const [attunement, fangs, whip] = await Promise.all(['Elemental Attunement', 'Fangs of the Fire Snake', 'Water Whip'].map(name => detail('optionalFeature', name)));
    expect(shapeOf(world.tradition)).toEqual({ grants: [], picks: [['optionalfeatureProgression-1-3', 'optionalFeature', 2, ['ED']], ...FAMILY_PICKS.slice(1)] });
    let sheet = await save(atLevel(await world.read(), 6, [answer(3, attunement), answer(6, whip)]));
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'optionalfeatureProgression-1-3'], ['Water Whip', 'optionalfeatureProgression-1-6']]);
    // Another owner's answer naming Attunement (a homebrew feat's own pick) is independent of the tradition.
    const student = await world.homebrew({ kind: 'feat', name: 'Element Student',
      choices: [{ kind: 'optionalFeature', key: 'optionalfeatureProgression-1-*', label: 'Elemental Disciplines', count: 1, filter: { families: ['ED'] } }] });
    sheet = await save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [world.request(student, sheet.build, sheet.entity, { selections: [answer('*', attunement)] })] });
    const studentAnswers = (from: PcSheet) => from.build.features.find(feature => feature.source.catalogId === student.id)?.choices
      .map(choice => [choice.key, choice.selections.map(selection => selection.label)]);
    expect(studentAnswers(sheet)).toEqual([['optionalfeatureProgression-1-*', ['Elemental Attunement']]]);
    const chosen = sheet.build.features.find(feature => feature.source.catalogId === attunement.id)!;
    const edited = { ...chosen, sourceParagraphs: chosen.paragraphs, paragraphs: ['Light a candle.'] };
    sheet = await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      features: sheet.build.features.map(feature => feature.id === chosen.id ? edited : feature) } });
    const picked = sheet.build.features.find(feature => feature.id === chosen.id)!;
    expect(picked.paragraphs).toEqual(['Light a candle.']);

    // The catalog update: Attunement becomes the tradition's required level-3 grant, one free pick at 3.
    await world.importTradition(true, 'catalog-effects-05-r4-final');
    const tradition = await detail('subclass', 'Way of the Four Elements');
    expect(shapeOf(tradition)).toEqual({ grants: [['Elemental Attunement', 3]], picks: FAMILY_PICKS });
    sheet = await world.read();
    expect(sheet.catalogStates?.[`subclass:${MONK}`]).toBe('changed');

    const refresh = async (from: PcSheet) => {
      const response = await world.command({ kind: 'refreshOrigin', originRef: `subclass:${MONK}`, expected: { build: from.revisions.build } });
      expect(response.body.details ?? []).toEqual([]);
      expect(response.status).toBe(200);
      return response.body as PcSheet;
    };
    const answered = await refresh(sheet);
    expect(answered.refreshIssues).toEqual([{ field: 'choices.optionalfeatureProgression-1-3',
      message: 'Elemental Disciplines: Way of the Four Elements now grants Elemental Attunement, which stays as that grant and no longer counts as a pick. Choose another.' }]);
    expect(disciplinesOf(answered)).toEqual([['Elemental Attunement', 'granted'], ['Water Whip', 'optionalfeatureProgression-1-6']]);

    // The player's scoped read: one copy, the same feature, its answer gone and level 3 open again; the other owner's answer stays.
    sheet = await world.read();
    expect(sheet).not.toHaveProperty('refreshIssues');
    expect(sheet.catalogStates?.[`subclass:${MONK}`]).not.toBe('changed');
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted'], ['Water Whip', 'optionalfeatureProgression-1-6']]);
    expect(sheet.build.features.find(feature => feature.id === picked.id)).toEqual({ ...picked, from: undefined });
    expect(sheet.build.features.find(feature => feature.id === picked.id)).not.toHaveProperty('from');
    expect(sheet.build.classes[0].subclass?.choices?.map(choice => choice.key)).toEqual(['optionalfeatureProgression-1-6']);
    expect(studentAnswers(sheet)).toEqual([['optionalfeatureProgression-1-*', ['Elemental Attunement']]]);
    const lines = resolveAcquirePlan(tradition, { build: sheet.build, entity: sheet.entity, classId: MONK, characterLevel: 6, selections: sheet.build.classes[0].subclass?.choices }).lines;
    expect(lines.find(line => line.key === `${tradition.id}:feature:${attunement.id}`)).toMatchObject({ alreadyPresent: true });
    expect(lines.filter(line => line.key.includes('choice.optionalfeatureProgression')).map(line => [line.key.split(':').pop(), line.unticked ?? line.alreadyPresent])).toEqual([
      ['choice.optionalfeatureProgression-1-3', 'choice'], [`choice.optionalfeatureProgression-1-6.${whip.id}`, true],
    ]);

    // A repeat refresh reports and adds nothing.
    const again = await refresh(sheet);
    expect(again).not.toHaveProperty('refreshIssues');
    sheet = await world.read();
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted'], ['Water Whip', 'optionalfeatureProgression-1-6']]);

    // Attunement cannot answer level 3 again; a different discipline can.
    await refused(atLevel(sheet, 6, [answer(3, attunement), answer(6, whip)], tradition), GRANTED);
    sheet = await save(atLevel(sheet, 6, [answer(3, fangs), answer(6, whip)], tradition));
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted'], ['Water Whip', 'optionalfeatureProgression-1-6'], ['Fangs of the Fire Snake', 'optionalfeatureProgression-1-3']]);
    expect(sheet.build.features.filter(feature => feature.source.catalogId === attunement.id).map(feature => feature.id)).toEqual([picked.id]);

    // Restore the printed text so the customized-copy exception does not protect it on removal.
    const restored = structuredClone(sheet.build);
    delete restored.features.find(feature => feature.id === picked.id)!.sourceParagraphs;
    sheet = await save({ expectedRevision: sheet.revisions.build, build: restored });
    expect(sheet.build.features.find(feature => feature.id === picked.id)?.paragraphs).toEqual(chosen.paragraphs);

    // Grant timing: Undo to 3 keeps the grant and the level-3 pick; removing the tradition takes all of them.
    const catalog = new Map([world.monk, tradition, attunement, fangs, whip, student,
      ...await Promise.all([['subclassFeature', 'Way of the Four Elements'], ['subclassFeature', 'Elemental Disciplines'], ['classFeature', 'Monastic Tradition']].map(([kind, name]) => detail(kind, name)))]
      .map(option => [option.id, option]));
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 4 }, catalog);
    sheet = await save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity });
    expect(disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'granted'], ['Fangs of the Fire Snake', 'optionalfeatureProgression-1-3']]);
    const removed = resolveChangePlan(sheet, { kind: 'subclass', classId: MONK }, catalog);
    sheet = await save({ expectedRevision: sheet.revisions.build, build: removed.build, entity: removed.entity });
    expect(disciplinesOf(sheet)).toEqual([]);
    expect(studentAnswers(sheet)).toEqual([['optionalfeatureProgression-1-*', ['Elemental Attunement']]]);
  });

  test('05-R4: when the new grant is hidden from the campaign, the refresh names nothing and keeps the pick and its answer', async () => {
    const world = await fourElementsWorld(undefined, false);
    const attunement = await world.detail('optionalFeature', 'Elemental Attunement');
    let sheet = await world.save(world.atLevel(await world.read(), 3, [world.answer(3, attunement)]));
    await world.importTradition(true, 'catalog-effects-05-r4-final');
    await world.hide(attunement.id);
    const response = await world.command({ kind: 'refreshOrigin', originRef: `subclass:${MONK}`, expected: { build: sheet.revisions.build } }).expect(200);
    expect(response.body).not.toHaveProperty('refreshIssues');
    expect(JSON.stringify(response.body)).not.toContain('now grants');
    // The GM's read shows what is stored (a player's read redacts the hidden link).
    sheet = (await asToken(world.http.get(`/api/dnd5e/entities/${sheet.entity.templateId}/pc-sheet?campaignId=${world.campaign.id}`), world.gm.token).expect(200)).body as PcSheet;
    expect(world.disciplinesOf(sheet)).toEqual([['Elemental Attunement', 'optionalfeatureProgression-1-3']]);
    expect(sheet.build.classes[0].subclass?.choices?.map(choice => [choice.key, choice.selections.map(selection => selection.catalogId)]))
      .toEqual([['optionalfeatureProgression-1-3', [attunement.id]]]);
  });

  test('a refresh drops a held pick its option has since granted outright, and a new save refuses it', async () => {
    const world = await fourElementsWorld();
    const [attunement, fangs] = await Promise.all(['Elemental Attunement', 'Fangs of the Fire Snake'].map(name => world.detail('optionalFeature', name)));
    const student = await world.homebrew({ kind: 'feat', name: 'Element Student',
      choices: [{ kind: 'optionalFeature', key: 'optionalfeatureProgression-1-*', label: 'Elemental Disciplines', count: 1, filter: { families: ['ED'] } }] });
    const first = await world.read();
    let sheet = await world.save({ expectedRevision: first.revisions.build, build: first.build,
      acquire: [world.request(student, first.build, first.entity, { selections: [world.answer('*', attunement)] })] });
    const held = sheet.build.features.find(feature => feature.source.catalogId === student.id)!;
    expect(held.choices.map(choice => choice.selections.map(selection => selection.label))).toEqual([['Elemental Attunement']]);

    // The GM gives the feat Elemental Attunement outright.
    const authoring = (await world.byId(student.id, world.gm.token)).authoring!;
    await asToken(world.http.put(`/api/dnd5e/pc-options/${student.id}`), world.gm.token)
      .send({ ...authoring, references: [...authoring.references, { relation: 'grant', optionId: attunement.id }] }).expect(200);
    const refreshed = (await world.command({ kind: 'refreshOrigin', originRef: `feature:${held.id}`, expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues?.map(issue => issue.message)).toEqual(['Elemental Disciplines no longer fits and was removed: Elemental Attunement.']);
    sheet = await world.read();
    expect(sheet.build.features.find(feature => feature.id === held.id)?.choices).toEqual([]);

    const updated = await world.byId(student.id);
    await world.refused({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [{ ...world.request(updated, sheet.build, sheet.entity, { selections: [world.answer('*', attunement)] }), featureId: held.id }] },
    'Element Student grants Elemental Attunement already: choose another.');
    sheet = await world.save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [{ ...world.request(updated, sheet.build, sheet.entity, { selections: [world.answer('*', fangs)] }), featureId: held.id }] });
    expect(sheet.build.features.find(feature => feature.id === held.id)?.choices.map(choice => choice.selections.map(selection => selection.label))).toEqual([['Fangs of the Fire Snake']]);
  });
});

test.each([
  ['Paladin', 'FS:P', 'Blessed Warrior', 'Cleric', 'cha'],
  ['Ranger', 'FS:R', 'Druidic Warrior', 'Druid', 'wis'],
])('%s takes one style, replaces it and undoes level two without losing earlier work', async (name, family, warrior, list, ability) => {
  const source = 'XPHB';
  const plan = buildPcCatalogImportPlan({
    races: { race: [] }, backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
    feats: { feat: [
      { name: 'Defense', source, category: 'FS' },
      { name: warrior, source, category: family, entries: ['Secret cantrip rules.'],
        additionalSpells: [{ ability, known: { _: [{ choose: `level=0|class=${list}`, count: 2 }] } }] },
    ] },
    classFiles: [{ file: 'class/styles.json', data: {
      class: [{ name, source, classFeatures: [`Fighting Style|${name}|XPHB|2`],
        featProgression: [{ name: 'Fighting Style', category: ['FS', family], progression: { 2: 1 } }] }],
      classFeature: [{ name: 'Fighting Style', source, className: name, classSource: source, level: 2,
        entries: [`Alternatively, choose {@feat ${warrior}|XPHB}.`, { type: 'entries', entries: [{ type: 'refFeat', feat: `${warrior}|XPHB` }] }] }],
    } }],
  }, createSourceFilter({ only: [source] }));
  const { http, gm, player, campaign, idOf, detail } = await setup(plan);
  const owner = await detail(idOf('class', name));
  const heading = await detail(idOf('classFeature', 'Fighting Style'));
  const defense = await detail(idOf('feat', 'Defense'));
  const caster = await detail(idOf('feat', warrior));
  const catalog = new Map([owner, heading, defense, caster].map(option => [option.id, option]));
  const spell = async (label: string) => {
    const response = await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
      name: label, source: 'homebrew', level: 0, school: 'evocation', ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
      range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false }, materialConsumed: false, duration: 'Instantaneous',
      description: 'A spark.', classes: [list], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
    }).expect(201);
    const spellId = (response.body as { spell: { id: number } }).spell.id;
    return { key: `new-${spellId}`, label, spellId };
  };
  const picks = [await spell('Spark'), await spell('Glow')];
  const created = await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
    name: 'Ari', size: 'medium', ac: 12, hp: 10, speed: 30, imageUrl: null, abilityScores: { str: 15, dex: 14, con: 10, int: 8, wis: 13, cha: 13 },
  }).expect(201);
  const id = (created.body as { entity: DnD5eEntityDetails }).entity.templateId;
  const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
  const read = async () => (await asToken(http.get(url()), player.token).expect(200)).body as PcSheet;
  await asToken(http.post(url('/commands')), gm.token).send({ kind: 'grantLevel', level: 2, expected: { play: 0 } }).expect(200);
  let sheet = await read();
  const classId = 'class-1' as PcBuild['classes'][number]['id'];
  const save = async (build: PcBuild, acquire: PcAcquireRequest[] = [], entity?: object) => {
    const response = await asToken(http.put(url('/build')), player.token).send({ expectedRevision: sheet.revisions.build, build, acquire, entity });
    expect(response.body.details ?? []).toEqual([]);
    expect(response.status).toBe(200);
    sheet = await read();
  };
  const request = (option: PcCatalogOptionDetail, selections: PcFeatureChoice[] = []): PcAcquireRequest => {
    const featureId = sheet.build.features.find(feature => feature.source.catalogId === option.id)?.id;
    const context = { classId, featureId, selections, characterLevel: 2, classLevel: 2 };
    const keys = resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, ...context })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    return { optionId: option.id, classId, featureId, selections, keys };
  };
  const choose = (option: PcCatalogOptionDetail) => request(owner, [{ key: 'featProgression-1-2',
    selections: [{ key: `new-${option.id}`, label: option.name, catalogId: option.id }] }]);
  const feats = () => sheet.build.features.filter(feature => feature.category === 'feat');
  const manual: PcBuild['spellSources'][number] = {
    id: 'independent' as PcBuild['spellSources'][number]['id'], origin: { name: 'Training' },
    spells: [{ id: 'manual' as PcBuild['spellSources'][number]['spells'][number]['id'], spellId: picks[0].spellId,
      name: 'Spark', note: 'My earlier edit', level: 0, availability: 'learned' }],
  };
  await save({ ...sheet.build, startingClassId: classId, classes: [{ id: classId, origin: pcBuildOrigin(owner), level: 1, hitDie: 10 }],
    levels: [{ level: 1, classId, hp: { method: 'max', value: 10 }, spells: [] }], spellSources: [manual] });
  const earlier = sheet.build.spellSources;
  expect(earlier[0].spells[0].note).toBe('My earlier edit');
  await save({ ...sheet.build, classes: [{ ...sheet.build.classes[0], level: 2 }],
    levels: [...sheet.build.levels!, { level: 2, classId, hp: { method: 'average', value: 6 }, spells: [] }] });
  await save(sheet.build, [choose(defense)]);
  await save(sheet.build, [request(heading)]);
  expect(feats().map(feature => feature.name)).toEqual(['Defense']);
  expect(sheet.build.spellSources).toEqual(earlier);

  await save(withoutFeature(sheet.build, feats()[0].id));
  await save(sheet.build, [choose(caster)]);
  expect(feats().map(feature => feature.name)).toEqual([warrior]);
  await save(sheet.build, [request(caster, [{ key: caster.choices[0].key, selections: picks }])]);
  expect(sheet.build.spellSources.flatMap(entry => entry.spells.map(value => value.spellId)).sort())
    .toEqual([picks[0].spellId, picks[0].spellId, picks[1].spellId].sort());
  const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 }, catalog);
  await save(undo.build, [], undo.entity);
  expect(feats()).toEqual([]);
  expect(sheet.build.spellSources).toEqual(earlier);

  await asToken(http.put(`/api/dnd5e/pc-options/${caster.id}/visibility`).query({ campaignId: campaign.id }), gm.token)
    .send({ scope: 'campaign', hidden: true }).expect(200);
  expect(JSON.stringify(heading)).toContain(warrior);
  const visible = JSON.stringify([await detail(heading.id), await detail(owner.id)]);
  expect(visible).not.toContain(warrior);
  expect(visible).not.toContain('Secret cantrip rules.');
});

test('a WoW-only import hides a Demon Hunter style paragraph naming a filtered feat', async () => {
  const source = 'WoW';
  const name = 'Demon Hunter';
  const plan = buildPcCatalogImportPlan({
    races: { race: [] }, backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
    feats: { feat: [{ name: 'Druidic Warrior', source: 'XPHB', category: 'FS:R' }] },
    classFiles: [{ file: 'class/styles.json', data: {
      class: [{ name, source, classFeatures: ['Fighting Style|Demon Hunter|WoW|2'],
        featProgression: [{ name: 'Fighting Style', category: ['FS', 'FS:R'], progression: { 2: 1 } }] }],
      classFeature: [{ name: 'Fighting Style', source, className: name, classSource: source, level: 2,
        entries: ['Choose a style.', 'Or take {@feat Druidic Warrior|XPHB} for cantrips.', { type: 'refFeat', feat: 'Druidic Warrior|XPHB' }] }],
    } }],
  }, createSourceFilter({ only: [source] }));
  const { detail, idOf } = await setup(plan);
  const heading = await detail(idOf('classFeature', 'Fighting Style'));
  expect(heading.sections.map(section => section.text)).toEqual(['Choose a style.']);
  expect(JSON.stringify(heading)).not.toContain('Druidic Warrior');
});
