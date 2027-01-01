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
import { asiFeatId, pcTotalLevel } from 'shared/domain/encounters/dnd5e/pcLevels.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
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
  return { http, gm, player, campaign, ids, idOf, detail, sorted, plan };
}

/** Every spell the imported options grant: a player's record names only those the campaign can use. */
async function importGrantedSpells(plan: ReturnType<typeof buildPcCatalogImportPlan>) {
  const granted = plan.rows.flatMap(row => row.content.metadata.spellSuggestions ?? []);
  const spells = [...new Map(granted.map(({ name, source }) => [`${name}|${source}`.toLowerCase(), { name, source: source.toUpperCase() }])).values()];
  const { results } = await import5eToolsSpells(spells.map(({ name, source }) => ({
    name, source, level: 1, school: 'V', time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
    components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
  })) as Parameters<typeof import5eToolsSpells>[0]);
  expect(results.filter(result => result.status !== 'inserted')).toEqual([]);
}

describe('the PC builder real-shape fixtures', () => {
  test('the committed catalog options and player sheets are what the importer, the build save and the player read produce now', async () => {
    const { http, gm, player, campaign, ids, idOf, detail, sorted, plan } = await setup();
    const normalize = normalizer(ids);
    await importGrantedSpells(plan);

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
    const original = await byId(tradition.id, gm.token);
    await asToken(http.put(path), gm.token).send({ ...original.authoring, expectedRevision: original.revision, sections: [{ text: 'Choose freely.' }] }).expect(200);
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
    const { authoring, revision } = await world.byId(student.id, world.gm.token);
    await asToken(world.http.put(`/api/dnd5e/pc-options/${student.id}`), world.gm.token)
      .send({ ...authoring, expectedRevision: revision, references: [...authoring!.references, { relation: 'grant', optionId: attunement.id }] }).expect(200);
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
      range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous',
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

// Entries trimmed to what the importer reads, with the pinned 5etools improvement texts (01b77a4f).
const IMPROVE = 'you can increase one ability score of your choice by 2, or you can increase two ability scores of your choice by 1. As normal, you can\'t increase an ability score above 20 using this feature.';
const awardInputs = () => {
  const asi = (className: string, classSource: string, levels: number[], entries: (level: number) => string[], source = classSource) =>
    levels.map(level => ({ name: 'Ability Score Improvement', source, className, classSource, level, entries: entries(level) }));
  const classOf = (name: string, source: string, levels: number[], extra: Record<string, unknown> = {}) => ({
    name, source, hd: { number: 1, faces: 8 }, classFeatures: levels.map(level => `Ability Score Improvement|${name}|${source}|${level}`), ...extra,
  });
  const from = ['str', 'dex', 'con'];
  return {
    optionalFeatures: { optionalfeature: [] }, itemsBase: { baseitem: [] }, items: { item: [] },
    races: { race: [{ name: 'Dwarf', source: 'XPHB', edition: 'one', size: ['M'], speed: 30, entries: [{ name: 'Dwarven Toughness', entries: ['Hardy.'] }] }] },
    backgrounds: { background: [{ name: 'Soldier', source: 'XPHB', edition: 'one', ability: [{ choose: { weighted: { from, weights: [2, 1] } } }] }] },
    feats: { feat: [
      { name: 'Ability Score Improvement', source: 'XPHB', category: 'G', entries: ['Increase your scores.'] },
      { name: 'Actor', source: 'XPHB', category: 'G', ability: [{ cha: 1 }], entries: ['Mimicry.'] },
      { name: 'Boon of Fate', source: 'XPHB', category: 'EB', ability: [{ choose: { from }, max: 30 }], entries: ['Fate.'] },
      { name: 'Lucky', source: 'XPHB', category: 'O', entries: ['You gain the following benefits.', { type: 'entries', name: 'Luck Points', entries: [
        'You have a number of Luck Points equal to your {@variantrule Proficiency|XPHB|Proficiency Bonus} and can spend the points on the benefits below. You regain your expended Luck Points when you finish a {@variantrule Long Rest|XPHB}.'] }] },
      { name: 'Fey-Touched', source: 'XPHB', category: 'G', prerequisite: [{ level: 4 }], ability: [{ choose: { from: ['int', 'wis', 'cha'] } }],
        additionalSpells: [{ ability: 'inherit', innate: { _: { daily: { '1e': ['misty step|xphb', { choose: 'level=1|school=E;D' }] } } } }], entries: ['Fey Magic.'] },
    ] },
    classFiles: [
      { file: 'class/fighter.json', data: { class: [classOf('Fighter', 'PHB', [4, 6, 8])],
        classFeature: asi('Fighter', 'PHB', [4, 6, 8], level => [`When you reach ${level}th level, ${IMPROVE}`]) } },
      { file: 'class/wizard.json', data: { class: [classOf('Wizard', 'PHB', [4, 8])],
        classFeature: asi('Wizard', 'PHB', [4, 8], level => [`When you reach ${level}th level, ${IMPROVE}`]) } },
      { file: 'class/cleric.json', data: {
        class: [
          classOf('Cleric', 'PHB', [4, 8]),
          classOf('Cleric', 'XPHB', [4], { edition: 'one',
            classFeatures: ['Ability Score Improvement|Cleric|XPHB|4', 'Epic Boon|Cleric|XPHB|19'],
            featProgression: [{ name: 'Epic Boon', category: ['EB'], progression: { 19: 1 } }] }),
        ],
        classFeature: [
          ...asi('Cleric', 'PHB', [4, 8], level => [`When you reach ${level}th level, ${IMPROVE}`, 'If your DM allows the use of feats, you may instead take a {@5etools feat|feats.html}.']),
          ...asi('Cleric', 'XPHB', [4], () => ['You gain the {@feat Ability Score Improvement|XPHB} feat or another feat of your choice for which you qualify.']),
          { name: 'Epic Boon', source: 'XPHB', className: 'Cleric', classSource: 'XPHB', level: 19, entries: ['You gain an Epic Boon feat or another feat of your choice for which you qualify.'] },
        ],
      } },
      { file: 'class/sidekick.json', data: {
        class: [classOf('Expert Sidekick', 'TCE', [4])],
        classFeature: asi('Expert Sidekick', 'TCE', [4], level => [`{@i ${level}th-level Expert feature}`,
          'At 4th level and again at 8th, 10th, 12th, 16th, and 19th level, the sidekick increases one ability score of your choice by 2.']),
      } },
      { file: 'class/mystic.json', data: {
        class: [classOf('Mystic', 'UATheMysticClass', [4])],
        classFeature: asi('Mystic', 'UATheMysticClass', [4], () => [`When you reach 4th level, and again at 8th, 12th, 16th, and 19th level, ${IMPROVE}`]),
      } },
    ],
  };
};

describe('score awards through the real import, build save and reload', () => {
  type Raise = Partial<Record<'str' | 'dex' | 'con' | 'wis', number>>;

  async function awards(scores: Partial<DnD5eEntityDetails['abilityScores']> = {}) {
    const plan = buildPcCatalogImportPlan(awardInputs(), createSourceFilter({ exclude: [], includeReprinted: true }));
    const made = await setup(plan);
    const { http, gm, player, campaign, detail, sorted } = made;
    const optionOf = (kind: string, name: string, source: string) => {
      const row = sorted.find(entry => entry.kind === kind && entry.name === name && entry.source === source)!;
      return detail(row.id as number);
    };
    const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name: 'Oren', size: 'medium', ac: 18, hp: 10, speed: 30, imageUrl: null,
      abilityScores: { str: 15, dex: 10, con: 15, int: 8, wis: 15, cha: 12, ...scores },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
    const read = async () => (await asToken(http.get(url()), gm.token).expect(200)).body as PcSheet;
    let sheet = await read();
    const put = (body: object) => asToken(http.put(url('/build')), gm.token).send({ expectedRevision: sheet.revisions.build, ...body });
    const save = async (body: object) => {
      const response = await put(body);
      expect(response.body.details ?? []).toEqual([]);
      expect(response.status).toBe(200);
      sheet = await read();
      return sheet;
    };
    const feat = await optionOf('feat', 'Ability Score Improvement', 'XPHB');
    const catalog = new Map<number, PcCatalogOptionDetail>();
    for (const row of sorted) catalog.set(row.id as number, await detail(row.id as number));
    /** Whether the level's feature links the feat, which makes the Level stop ask for one in its place. */
    const linksFeat = (optionId: number) => catalog.get(optionId)?.references.some(reference => reference.option.id === feat.id) ?? false;

    /** One level as the Level stop saves it: the class line and everything it gives but the improvement itself. */
    const levelUp = async (option: PcCatalogOptionDetail) => {
      const classes = sheet.build.classes;
      const held = classes.find(entry => entry.origin.catalogId === option.id);
      const classId = held?.id ?? `class-${classes.length + 1}` as PcBuild['classes'][number]['id'];
      const total = pcTotalLevel(sheet.build) + 1;
      const level = (held?.level ?? 0) + 1;
      const build: PcBuild = {
        ...sheet.build, startingClassId: sheet.build.startingClassId ?? classId,
        classes: held ? classes.map(entry => entry.id === classId ? { ...entry, level } : entry)
          : [...classes, { id: classId, origin: pcBuildOrigin(option), level, hitDie: 8 }],
        levels: [...sheet.build.levels ?? [], { level: total, classId, hp: total === 1 ? { method: 'max', value: 8 } : { method: 'average', value: 5 }, spells: [] }],
      };
      const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, classId, characterLevel: total })
        .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked
          && !(line.apply.kind === 'feature' && linksFeat(line.apply.optionId))).map(line => line.key);
      const con = Math.floor((sheet.entity.abilityScores.con - 10) / 2);
      await save({ build, entity: { hp: total === 1 ? 8 + con : sheet.entity.hp + 5 + con }, acquire: [{ optionId: option.id, classId, classLevel: level, keys }] });
    };
    /** The improvement taken at the level just reached, as the "Choose a feat" row saves it. */
    const improve = (raise: Raise) =>
      take(feat, [{ key: 'ability-1', distribution: Object.values(raise), selections: Object.entries(raise).map(([key, weight]) => ({ key, label: key, weight })) }]);
    /** Another feat in the improvement's place, picked in the same row. */
    const take = async (feat: PcCatalogOptionDetail, selections: PcFeatureChoice[]) => {
      const total = pcTotalLevel(sheet.build);
      const featureId = asiFeatId(total) as PcBuild['features'][number]['id'];
      const build: PcBuild = { ...sheet.build, features: [...sheet.build.features,
        { id: featureId, name: feat.name, source: pcCatalogOrigin(feat), category: 'feat', paragraphs: [], choices: [], acquiredAtLevel: total }] };
      const keys = resolveAcquirePlan(feat, { build, entity: sheet.entity, characterLevel: total, featureId, selections })
        .lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      await save({ build, acquire: [{ optionId: feat.id, featureId, selections, keys }] });
    };
    const undo = async (fromLevel: number) => {
      const plan = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel }, catalog);
      await save({ build: plan.build, entity: plan.entity });
    };
    /** A recorded level to another class of the build, as its preview saves it. Answers the plan. */
    const move = async (level: number, option: PcCatalogOptionDetail) => {
      const toClassId = sheet.build.classes.find(entry => entry.origin.catalogId === option.id)!.id;
      const plan = resolveChangePlan(sheet, { kind: 'class', level, toClassId }, catalog);
      await save({ build: plan.build, entity: plan.entity });
      return plan;
    };
    /** Takes these classes' levels in order. */
    const reach = async (...order: PcCatalogOptionDetail[]) => {
      for (const option of order) await levelUp(option);
    };
    const command = async (body: object) => {
      await asToken(http.post(url('/commands')), gm.token).send({ ...body, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200);
      sheet = await read();
      return sheet;
    };
    const hide = (optionId: number) => asToken(http.put(`/api/dnd5e/pc-options/${optionId}/visibility?campaignId=${campaign.id}`), gm.token)
      .send({ scope: 'campaign', hidden: true }).expect(200);
    return { sheet: () => sheet, read, put, save, levelUp, improve, take, undo, move, reach, command, linksFeat, optionOf, hide };
  }

  test('Oren, a 2014 Cleric, takes it at 4 and 8, keeps each increase through a reload, and Undo takes back only the latest', async () => {
    const made = await awards();
    const [cleric, dwarf] = [await made.optionOf('class', 'Cleric', 'PHB'), await made.optionOf('species', 'Dwarf', 'XPHB')];
    await made.save({ build: { ...made.sheet().build, species: pcBuildOrigin(dwarf) }, acquire: [{ optionId: dwarf.id, keys: resolveAcquirePlan(dwarf,
      { build: { ...made.sheet().build, species: pcBuildOrigin(dwarf) }, entity: made.sheet().entity, characterLevel: 1 }).lines.filter(line => line.apply && !line.unticked).map(line => line.key) }] });
    for (let level = 1; level <= 4; level++) await made.levelUp(cleric);

    await made.improve({ con: 1, wis: 1 });
    // d8: 8 + 3 × 5 = 23, Constitution 16 gives +3 at 4 levels = 12, Dwarven Toughness +4.
    expect((await made.read()).entity).toMatchObject({ hp: 39, abilityScores: { con: 16, wis: 16 } });

    for (let level = 5; level <= 8; level++) await made.levelUp(cleric);
    await made.improve({ wis: 2 });
    expect((await made.read()).entity.abilityScores).toMatchObject({ con: 16, wis: 18 });

    await made.undo(8);
    expect(made.sheet().entity.abilityScores).toMatchObject({ con: 16, wis: 16 });
    await made.undo(4);
    expect(made.sheet().entity).toMatchObject({ hp: 27, abilityScores: { con: 15, wis: 15 } });
  });

  test('a level moved to a class level with no improvement gives up its feat and increase, on the save and after a reload', async () => {
    const made = await awards();
    const [cleric, sidekick] = [await made.optionOf('class', 'Cleric', 'PHB'), await made.optionOf('class', 'Expert Sidekick', 'TCE')];
    for (let level = 1; level <= 3; level++) await made.levelUp(cleric);
    await made.levelUp(sidekick);
    await made.levelUp(cleric);
    await made.improve({ con: 1, wis: 1 });
    // d8: 8 + 4 × 5 = 28, Constitution 16 gives +3 at 5 levels.
    expect((await made.read()).entity).toMatchObject({ hp: 43, abilityScores: { con: 16, wis: 16 } });

    // As the preview reads them: the options the character holds.
    const held = new Map([cleric, sidekick].map(option => [option.id, option]));
    const sidekickId = made.sheet().build.classes[1].id;
    const plan = resolveChangePlan(made.sheet(), { kind: 'class', level: 5, toClassId: sidekickId }, held);
    expect(plan.removes.map(row => row.label)).toContain('Ability Score Improvement');
    await made.save({ build: plan.build, entity: plan.entity });

    const saved = await made.read();
    expect(saved.build.features.filter(feature => feature.category === 'feat')).toEqual([]);
    // The moved level's die waits to be rolled again: 8 + 3 × 5 = 23 at Constitution +2 on those 4 levels.
    expect(saved.entity).toMatchObject({ hp: 31, abilityScores: { con: 15, wis: 15 } });
  });

  describe('an improvement feat follows its class level when another level changes class', () => {
    /** Each feat with its level's id, its stamp and its answers' first pick. */
    const feats = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.category === 'feat')
      .map(({ id, name, acquiredAtLevel, choices }) => [id, name, acquiredAtLevel, choices[0]?.selections[0]?.key]);
    const asi = (level: number, raised: string) => [asiFeatId(level), 'Ability Score Improvement', level, raised];
    const world = async () => {
      const made = await awards();
      return { ...made, fighter: await made.optionOf('class', 'Fighter', 'PHB'), wizard: await made.optionOf('class', 'Wizard', 'PHB') };
    };

    test('Fighter 4 and 6 both shift one level on, into an id the other leaves too, and Undo takes the one that stands there', async () => {
      const { reach, improve, move, undo, sheet, fighter, wizard } = await world();
      await reach(fighter, fighter, fighter, fighter);
      await improve({ str: 2 });
      await reach(fighter, fighter);
      await improve({ dex: 2 });
      await reach(fighter, wizard);
      const before = sheet();
      const marks = before.build.features.map(feature => feature.source.applied);

      const plan = await move(2, wizard);
      expect(plan.removes.filter(row => row.what === 'feature' || row.what === 'abilityIncrease')).toEqual([]);
      expect(feats(sheet())).toEqual([asi(5, 'str'), asi(7, 'dex')]);
      expect(sheet().build.features.map(feature => feature.source.applied)).toEqual(marks);
      expect(sheet().entity.abilityScores).toEqual(before.entity.abilityScores);

      await undo(7);
      expect(feats(sheet())).toEqual([asi(5, 'str')]);
      expect(sheet().entity.abilityScores).toMatchObject({ str: 17, dex: 10 });
    });

    test('the repair of a wrong multiclass level keeps a Constitution increase, and no hit points move for it', async () => {
      const { reach, improve, move, undo, sheet, fighter, wizard } = await world();
      await reach(fighter, fighter, fighter, wizard, fighter);
      await improve({ con: 1, str: 1 });
      await reach(fighter, fighter, fighter, wizard);
      // 8 + 8 × 5 and Constitution 16 at 9 levels.
      expect(sheet().entity).toMatchObject({ hp: 75, abilityScores: { con: 16, str: 16 } });

      await move(4, fighter);
      expect(feats(sheet())).toEqual([asi(4, 'con')]);
      // Only the moved level's own 5 + 3 come off, to be rolled again.
      expect(sheet().entity).toMatchObject({ hp: 67, abilityScores: { con: 16, str: 16 } });
      expect((await undo(9), feats(sheet()))).toEqual([asi(4, 'con')]);
      await undo(4);
      expect([feats(sheet()), sheet().entity.abilityScores.con]).toEqual([[], 15]);
    });

    test('a feat with spells and one with a counter keep them, spent uses included', async () => {
      const { reach, take, move, command, undo, sheet, optionOf, fighter, wizard } = await world();
      const { results } = await import5eToolsSpells([['Misty Step', 2, 'C'], ['Bless', 1, 'E']].map(([name, level, school]) => ({
        name, source: 'XPHB', level, school, time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
        components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
      })) as Parameters<typeof import5eToolsSpells>[0]);
      expect(results.map(result => result.status)).toEqual(['inserted', 'inserted']);
      const [touched, lucky] = [await optionOf('feat', 'Fey-Touched', 'XPHB'), await optionOf('feat', 'Lucky', 'XPHB')];
      await reach(fighter, fighter, fighter, fighter);
      const spell = touched.choices.find(choice => choice.kind === 'spell')!;
      const [[bless]] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.spells WHERE name = ?', ['Bless']);
      await take(touched, [{ key: 'ability-1', selections: [{ key: 'wis', label: 'Wisdom' }] },
        { key: spell.key, selections: [{ key: `spell-${bless.id}`, label: 'Bless', spellId: bless.id as number }] }]);
      await reach(fighter, fighter);
      await take(lucky, []);
      await reach(fighter, wizard);
      const source = sheet().build.spellSources.find(entry => entry.featureId === asiFeatId(4))!;
      expect(source.spells.map(entry => entry.name).sort()).toEqual(['Bless', 'Misty Step']);
      const pool = sheet().build.pools.find(entry => entry.source.name === 'Lucky')!;
      await command({ kind: 'cast', sourceId: source.id, spellId: source.spells[0].id, payment: { kind: 'freeUse', poolId: source.spells[0].freeUsePoolId } });
      await command({ kind: 'spendPool', poolId: pool.id, amount: 1 });
      const before = sheet();
      expect(Object.keys(before.play.spent)).toHaveLength(2);

      await move(2, wizard);
      expect(feats(sheet())).toEqual([[asiFeatId(5), 'Fey-Touched', 5, 'wis'], [asiFeatId(7), 'Lucky', 7, undefined]]);
      expect(sheet().build.spellSources).toEqual(before.build.spellSources.map(entry => entry === source || entry.id === source.id ? { ...entry, featureId: asiFeatId(5) } : entry));
      expect(sheet().build.pools).toEqual(before.build.pools);
      expect(sheet().play).toEqual(before.play);
      expect(sheet().build.features.map(feature => [feature.source, feature.poolIds])).toEqual(before.build.features.map(feature => [feature.source, feature.poolIds]));

      await undo(7);
      expect(feats(sheet())).toEqual([[asiFeatId(5), 'Fey-Touched', 5, 'wis']]);
      expect(sheet().build.pools.some(entry => entry.id === pool.id)).toBe(false);
    });

    test('the feat of the class level that is gone goes, also where another feat takes its id', async () => {
      const { reach, improve, move, sheet, fighter, wizard } = await world();
      await reach(wizard, wizard, wizard, fighter, fighter, fighter, fighter);
      await improve({ con: 1, str: 1 });
      await reach(wizard);
      await improve({ dex: 2 });
      // Fighter 4 is gone, and Wizard 4 stands on its record now.
      const plan = await move(7, wizard);
      expect(plan.removes.filter(row => row.what === 'feature')).toHaveLength(1);
      expect(feats(sheet())).toEqual([asi(7, 'dex')]);
      expect(sheet().entity.abilityScores).toMatchObject({ str: 15, con: 15, dex: 12 });
      // 8 + 6 × 5 and Constitution 15 at 7 levels: the moved level is to be rolled again.
      expect(sheet().entity.hp).toBe(52);
    });
  });

  test('two classes reaching their improvement at different character levels keep an increase each', async () => {
    const made = await awards();
    const [cleric, sidekick] = [await made.optionOf('class', 'Cleric', 'PHB'), await made.optionOf('class', 'Expert Sidekick', 'TCE')];
    for (let level = 1; level <= 4; level++) await made.levelUp(cleric);
    await made.improve({ str: 2 });
    for (let level = 1; level <= 4; level++) await made.levelUp(sidekick);
    await made.improve({ str: 1, dex: 1 });
    expect((await made.read()).entity.abilityScores).toMatchObject({ str: 18, dex: 11 });
    await made.undo(8);
    expect(made.sheet().entity.abilityScores).toMatchObject({ str: 17, dex: 10 });
  });

  test('the sidekick\'s and Mystic\'s features link the feat', async () => {
    const made = await awards();
    const mystic = await made.optionOf('class', 'Mystic', 'UATheMysticClass');
    const link = async (name: string, source: string) => (await made.optionOf('classFeature', name, source)).id;
    for (const source of ['PHB', 'TCE', 'UATheMysticClass']) expect(made.linksFeat(await link('Ability Score Improvement', source))).toBe(true);
    for (let level = 1; level <= 4; level++) await made.levelUp(mystic);
    await made.improve({ wis: 2 });
    expect((await made.read()).entity.abilityScores.wis).toBe(17);
    // Hidden from the campaign, the feat is neither linked nor named to the player.
    const feat = await made.optionOf('feat', 'Ability Score Improvement', 'XPHB');
    await made.hide(feat.id);
    const seen = await made.optionOf('classFeature', 'Ability Score Improvement', 'PHB');
    expect(seen.references).toEqual([]);
  });

  test('a character already holding the improvement as a class feature keeps its raised score through later levels', async () => {
    const made = await awards({ wis: 18 });
    const cleric = await made.optionOf('class', 'Cleric', 'PHB');
    for (let level = 1; level <= 4; level++) await made.levelUp(cleric);
    // What an older Level stop saved: the class feature itself, the scores raised by hand.
    const line = resolveAcquirePlan(cleric, { build: made.sheet().build, entity: made.sheet().entity, classId: made.sheet().build.classes[0].id, characterLevel: 4 })
      .lines.find(entry => entry.apply?.kind === 'feature' && !entry.alreadyPresent)!;
    await made.save({ build: made.sheet().build, acquire: [{ optionId: cleric.id, classId: made.sheet().build.classes[0].id, classLevel: 4, keys: [line.key] }] });
    for (let level = 5; level <= 8; level++) await made.levelUp(cleric);
    expect(made.sheet().entity.abilityScores.wis).toBe(18);
  });

  test('a background +2 that would pass 20 is refused and the soldier takes it on a lower score', async () => {
    const made = await awards({ str: 19 });
    const soldier = await made.optionOf('background', 'Soldier', 'XPHB');
    const origin = (first: string, second: string) => {
      const build = { ...made.sheet().build, background: pcBuildOrigin(soldier) };
      const selections = [{ key: soldier.choices[0].key, distribution: [2, 1], selections: [{ key: first, label: first, weight: 2 }, { key: second, label: second, weight: 1 }] }];
      return { build, acquire: [{ optionId: soldier.id, selections, keys: resolveAcquirePlan(soldier, { build, entity: made.sheet().entity, characterLevel: 1, selections })
        .lines.filter(entry => entry.apply).map(entry => entry.key).concat(`${soldier.id}:abilityIncrease:choice.${soldier.choices[0].key}.${first}`) }] };
    };
    const refused = await made.put(origin('str', 'con'));
    expect(refused.status).toBe(400);
    const saved = await made.save(origin('con', 'str'));
    expect(saved.entity.abilityScores).toMatchObject({ str: 20, con: 17 });
  });

  test('Bruna at 19 takes an ordinary feat at the Epic Boon award, and it holds through a reload and Undo', async () => {
    const made = await awards({ cha: 12 });
    const cleric = await made.optionOf('class', 'Cleric', 'XPHB');
    const actor = await made.optionOf('feat', 'Actor', 'XPHB');
    for (let level = 1; level <= 19; level++) await made.levelUp(cleric);
    const classId = made.sheet().build.classes[0].id;
    const award = cleric.choices.find(choice => choice.kind === 'feat')!;
    const selections = [{ key: award.key, selections: [{ key: `new-${actor.id}`, label: actor.name, catalogId: actor.id }] }];
    const keys = resolveAcquirePlan(cleric, { build: made.sheet().build, entity: made.sheet().entity, classId, characterLevel: 19, selections })
      .lines.filter(entry => entry.apply && !entry.alreadyPresent && entry.key.includes(`choice.${award.key}`)).map(entry => entry.key);
    await made.save({ build: made.sheet().build, acquire: [{ optionId: cleric.id, classId, classLevel: 19, selections, keys }] });
    const reloaded = await made.read();
    expect(reloaded.build.features.find(feature => feature.source.catalogId === actor.id)).toBeDefined();
    expect(reloaded.build.classes[0].origin.choices).toEqual([expect.objectContaining({ key: award.key })]);
    await made.undo(19);
    expect(made.sheet().build.features.some(feature => feature.source.catalogId === actor.id)).toBe(false);
  });
});

/** The pinned level 20 capstones on three classes and the Shaman, which refers to the Barbarian's own record. */
const capstoneInputs = () => {
  const capstone = (name: string, className: string, source: string, entries: string[]) => ({ name, source, className, classSource: source, level: 20, entries });
  const classOf = (name: string, source: string, faces: number, feature: string, extra: Record<string, unknown> = {}) =>
    ({ name, source, hd: { number: 1, faces }, classFeatures: [feature], ...(source === 'PHB' ? {} : { edition: 'one' }), ...extra });
  const boon = { featProgression: [{ name: 'Epic Boon', category: ['EB'], progression: { 19: 1 } }] };
  return {
    optionalFeatures: { optionalfeature: [] }, itemsBase: { baseitem: [] }, items: { item: [] }, races: { race: [] }, backgrounds: { background: [] },
    feats: { feat: [{ name: 'Boon of Fate', source: 'XPHB', category: 'EB', ability: [{ choose: { from: ['str', 'dex', 'con'] }, max: 30 }], entries: ['Fate.'] }] },
    classFiles: [{ file: 'class/capstones.json', data: {
      class: [
        classOf('Barbarian', 'XPHB', 12, 'Primal Champion|Barbarian|XPHB|20', boon), classOf('Barbarian', 'PHB', 12, 'Primal Champion|Barbarian||20'),
        classOf('Monk', 'XPHB', 8, 'Body and Mind|Monk|XPHB|20'), classOf('Shaman', 'WoW', 12, 'Primal Champion|Barbarian|XPHB|20|XPHB'),
      ],
      classFeature: [
        capstone('Primal Champion', 'Barbarian', 'XPHB', ['Your Strength and Constitution scores increase by 4, to a maximum of 25.']),
        capstone('Primal Champion', 'Barbarian', 'PHB', ['Your Strength and Constitution scores increase by 4. Your maximum for those scores is now 24.']),
        capstone('Body and Mind', 'Monk', 'XPHB', ['Your Dexterity and Wisdom scores increase by 4, to a maximum of 25.']),
      ],
    } }],
  };
};

describe('level 20 score capstones through the real import, build save, reload and Undo', () => {
  type Scores = Partial<DnD5eEntityDetails['abilityScores']>;
  /** An unarmored defense: 10 + Dexterity + this ability. */
  const unarmored = (scores: DnD5eEntityDetails['abilityScores'], second: 'con' | 'wis') =>
    10 + Math.floor((scores.dex - 10) / 2) + Math.floor((scores[second] - 10) / 2);

  /** A character at level 19 of one class: the average of every die after the first, at the Constitution held. */
  async function nineteen(name: string, source: string, faces: 8 | 12, scores: Scores, level = 19) {
    const made = await setup(buildPcCatalogImportPlan(capstoneInputs(), createSourceFilter({ exclude: [], includeReprinted: true })));
    const { http, gm, player, campaign, detail, sorted } = made;
    const optionOf = (kind: string, wanted: string, from: string) => detail(sorted.find(row => row.kind === kind && row.name === wanted && row.source === from)!.id as number);
    const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name: 'Korg', size: 'medium', ac: 10, hp: 10, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 10, con: 10, int: 8, wis: 10, cha: 10, ...scores },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
    const read = async () => (await asToken(http.get(url()), gm.token).expect(200)).body as PcSheet;
    const put = (sheet: PcSheet, body: object) => asToken(http.put(url('/build')), gm.token).send({ expectedRevision: sheet.revisions.build, ...body });
    /** Saves, then answers what a reload reads. */
    const save = async (sheet: PcSheet, body: object) => {
      const response = await put(sheet, body);
      expect([response.status, response.body.details ?? []]).toEqual([200, []]);
      return read();
    };
    const klass = await optionOf('class', name, source);
    const classId = 'main' as PcBuild['classes'][number]['id'];
    const average = faces / 2 + 1;
    const levels = (count: number) => Array.from({ length: count }, (_, index) =>
      ({ level: index + 1, classId, spells: [], hp: index === 0 ? { method: 'max' as const, value: faces } : { method: 'average' as const, value: average } }));
    const atLevel = (build: PcBuild, count: number): PcBuild => ({ ...build, startingClassId: classId, levels: levels(count),
      classes: [{ ...(build.classes[0] ?? { id: classId, origin: pcBuildOrigin(klass), hitDie: faces }), level: count }] });
    const start = await read();
    const con = Math.floor((start.entity.abilityScores.con - 10) / 2);
    const sheet = await save(start, { build: atLevel(start.build, level), entity: { hp: faces + (level - 1) * average + level * con } });
    const feature = await optionOf('classFeature', name === 'Monk' ? 'Body and Mind' : 'Primal Champion', name === 'Shaman' ? 'XPHB' : source);
    const catalog = new Map([klass, feature].map(entry => [entry.id, entry]));

    /** The capstone's lines on top of `build` and the scores it will find, as the preview ticks them. */
    const increase = (build: PcBuild, entity: DnD5eEntityDetails) => {
      const keys = resolveAcquirePlan(feature, { build, entity, classId, characterLevel: 20 }).lines
        .filter(line => line.kind === 'abilityIncrease').map(line => line.key);
      return { optionId: feature.id, classId, keys };
    };
    const grant = { optionId: klass.id, classId, classLevel: 20, keys: [`${klass.id}:feature:${feature.id}`] };
    /** Level 20 as the Level stop saves it: its die at the Constitution held, the capstone and its increases. */
    const twenty = (from: PcSheet) => {
      const build = atLevel(from.build, 20);
      const mod = Math.floor((from.entity.abilityScores.con - 10) / 2);
      return save(from, { build, entity: { hp: from.entity.hp + average + mod }, acquire: [grant, increase(build, from.entity)] });
    };
    const undo = (from: PcSheet, fromLevel = 20) => {
      const plan = resolveChangePlan(from, { kind: 'removeLevels', fromLevel }, catalog);
      return save(from, { build: plan.build, entity: plan.entity });
    };
    /** The GM edits the capstone's rules after the character took it. */
    const edit = async (metadata: PcCatalogOptionDetail['metadata']) => {
      await asToken(http.put(`/api/dnd5e/pc-options/${feature.id}`), gm.token).send({ expectedRevision: feature.revision, kind: 'classFeature', name: feature.name, level: 20, description: 'Edited.', metadata }).expect(200);
      const edited = await detail(feature.id);
      expect(edited.metadata).toEqual(metadata);
      catalog.set(feature.id, edited);
    };
    const marks = (of: PcSheet) => of.build.features.filter(entry => entry.source.catalogId === feature.id).map(entry => entry.source.applied?.filter(mark => /^(fixed|capped)\./.test(mark)));
    return { edit, sheet, feature, klass, classId, atLevel, read, put, save, twenty, undo, marks, increase, grant, optionOf, average };
  }

  // Maximum HP: the first die whole, 19 averages, 20 times the new modifier.
  test.each([
    // 12 + 19 × 7 = 145, and 20 × 7 = 140. At 19: 138 + 19 × 5 = 233.
    { who: 'Korg, a 2024 Barbarian', name: 'Barbarian', source: 'XPHB', faces: 12, second: 'con', scores: { str: 21, dex: 13, con: 20 }, was: [233, 16], hp: 285, ac: 18, after: { str: 25, con: 24 } },
    // 145 + 20 × 6. At 19: 138 + 19 × 4 = 214.
    { who: 'Rok, a Shaman', name: 'Shaman', source: 'WoW', faces: 12, second: 'con', scores: { str: 21, dex: 14, con: 18 }, was: [214, 16], hp: 265, ac: 18, after: { str: 25, con: 22 } },
    // 145 + 20 × 5. At 19: 138 + 19 × 3 = 195. The 2014 maximum is 24.
    { who: 'Atlas14, a 2014 Barbarian', name: 'Barbarian', source: 'PHB', faces: 12, second: 'con', scores: { str: 20, dex: 13, con: 16 }, was: [195, 14], hp: 245, ac: 16, after: { str: 24, con: 20 } },
    // 8 + 19 × 5 = 103, and 20 × 3. At 19: 98 + 57 = 155. No Constitution moves.
    { who: 'Kiri, a 2024 Monk', name: 'Monk', source: 'XPHB', faces: 8, second: 'wis', scores: { dex: 20, con: 16, wis: 19 }, was: [155, 19], hp: 163, ac: 23, after: { dex: 24, wis: 23 } },
  ] as const)('$who gains 4 in both scores at 20, keeps them through a reload and an unrelated save, and Undo returns level 19', async ({ name, source, faces, second, scores, was, hp, ac, after }) => {
    const made = await nineteen(name, source, faces, scores);
    const shown = (sheet: PcSheet) => [sheet.vitals.fullHp, unarmored(sheet.entity.abilityScores, second)];
    expect(shown(made.sheet)).toEqual(was);
    const raised = await made.twenty(made.sheet);
    expect(shown(raised)).toEqual([hp, ac]);
    expect(raised.entity.abilityScores).toMatchObject(after);
    expect(made.marks(raised)).toEqual([Object.keys(after).map(ability => `fixed.${ability}`)]);
    const saved = await made.save(raised, { build: { ...raised.build, progressionNotes: 'Rests at the ford.' } });
    expect([shown(saved), saved.entity.abilityScores]).toEqual([[hp, ac], raised.entity.abilityScores]);
    const undone = await made.undo(saved);
    expect(shown(undone)).toEqual(was);
    expect(undone.entity.abilityScores).toEqual(made.sheet.entity.abilityScores);
    expect(made.marks(undone)).toEqual([]);
  });

  test('Strength 23 stops at 25 and Undo returns 23; the record of it is the server\'s, also after the GM edits the increase', async () => {
    const made = await nineteen('Barbarian', 'XPHB', 12, { str: 23, dex: 13, con: 20 });
    const raised = await made.twenty(made.sheet);
    expect(raised.entity.abilityScores).toMatchObject({ str: 25, con: 24 });
    expect(made.marks(raised)).toEqual([['fixed.str', 'capped.str=2', 'fixed.con']]);

    // A request can neither drop the record nor write another one.
    const forged = (applied: string[]) => ({ ...raised.build, features: raised.build.features.map(entry =>
      entry.source.catalogId === made.feature.id ? { ...entry, source: { ...entry.source, applied } } : entry) });
    for (const applied of [['fixed.str', 'fixed.con'], ['fixed.str', 'fixed.con', 'capped.str=2', 'capped.con=1']]) {
      const kept = await made.save(await made.read(), { build: forged(applied) });
      expect(made.marks(kept)[0]?.filter(mark => mark.startsWith('capped.'))).toEqual(['capped.str=2']);
    }

    await made.edit({ abilityIncreases: [{ ability: 'str', amount: 6, ceiling: 30 }, { ability: 'con', amount: 4, ceiling: 25 }] });
    const held = await made.save(await made.read(), { build: { ...(await made.read()).build, progressionNotes: 'Unchanged.' } });
    expect(held.entity.abilityScores).toMatchObject({ str: 25, con: 24 });
    const undone = await made.undo(held);
    expect(undone.entity.abilityScores).toMatchObject({ str: 23, con: 20 });
    expect(undone.vitals.fullHp).toBe(233);
  });

  test('a score already at the maximum gains nothing and one raised above it by hand is not lowered, while the other still rises', async () => {
    for (const str of [25, 27]) {
      const made = await nineteen('Barbarian', 'XPHB', 12, { str, dex: 13, con: 22 });
      const raised = await made.twenty(made.sheet);
      expect(raised.entity.abilityScores).toMatchObject({ str, con: 25 });
      expect(made.marks(raised)).toEqual([['fixed.con', 'capped.con=3']]);
      // Constitution 22 to 25 is +6 to +7: 145 + 140, and 138 + 19 × 6 again after Undo.
      expect(raised.vitals.fullHp).toBe(285);
      const undone = await made.undo(raised);
      expect([undone.vitals.fullHp, undone.entity.abilityScores.str, undone.entity.abilityScores.con]).toEqual([252, str, 22]);
    }
  });

  test('the Epic Boon left open at 19 and the capstone taken in one save reach the scores of two saves', async () => {
    const boonOf = async (made: Awaited<ReturnType<typeof nineteen>>) => {
      const boon = await made.optionOf('feat', 'Boon of Fate', 'XPHB');
      const award = made.klass.choices.find(choice => choice.kind === 'feat')!;
      const selections = [{ key: award.key, selections: [{ key: `new-${boon.id}`, label: boon.name, catalogId: boon.id }] }];
      const pick = [{ key: boon.choices[0].key, selections: [{ key: 'str', label: 'Strength' }] }];
      return { selections, key: `${made.klass.id}:feature:choice.${award.key}.${boon.id}`,
        raise: { optionId: boon.id, classId: made.classId, selections: pick, keys: [`${boon.id}:abilityIncrease:choice.${boon.choices[0].key}.str`] } };
    };
    const base = { str: 22, dex: 13, con: 20 };
    const two = await nineteen('Barbarian', 'XPHB', 12, base);
    const first = await boonOf(two);
    const nine = await two.save(two.sheet, { build: two.sheet.build, acquire: [
      { optionId: two.klass.id, classId: two.classId, classLevel: 19, selections: first.selections, keys: [first.key] }, first.raise,
    ] });
    expect(nine.entity.abilityScores.str).toBe(23);
    const apart = await two.twenty(nine);

    const one = await nineteen('Barbarian', 'XPHB', 12, base);
    const both = await boonOf(one);
    const build = one.atLevel(one.sheet.build, 20);
    const boosted = { ...one.sheet.entity, abilityScores: { ...one.sheet.entity.abilityScores, str: 23 } };
    const together = await one.save(one.sheet, { build, entity: { hp: one.sheet.entity.hp + one.average + 5 }, acquire: [
      { ...one.grant, selections: both.selections, keys: [...one.grant.keys, both.key] }, both.raise, one.increase(build, boosted),
    ] });
    for (const sheet of [apart, together]) {
      expect(sheet.entity.abilityScores).toMatchObject({ str: 25, con: 24 });
      expect(sheet.vitals.fullHp).toBe(285);
    }
    expect(one.marks(together)).toEqual(two.marks(apart));
  });
});
