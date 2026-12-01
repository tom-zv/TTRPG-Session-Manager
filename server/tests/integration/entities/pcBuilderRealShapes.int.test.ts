import { writeFile } from 'node:fs/promises';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { pcBuildOrigin, resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire.js';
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

async function setup() {
  const plan = buildPcCatalogImportPlan(pcBuilderRealInputs(), createSourceFilter({ only: ['XPHB', 'SCAG'] }));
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
        'import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";',
        'import type { PcRealSheet } from "./realShapes.js";',
        '',
        `export const REAL_OPTIONS: PcCatalogOptionDetail[] = ${JSON.stringify(options, null, 1)};`,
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
