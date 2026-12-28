import type { RowDataPacket } from 'mysql2/promise';
import { expect } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter, type SourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { pcBuilderRealInputs } from '../fixtures/5eToolsPcBuilder.js';
import { createCampaign, createGm, createPlayer } from './factories.js';
import { asToken, createHttpAgent } from './http.js';

/** A plain skill answer as the server stores it, with the destination it accepted the picks into (02-R15). */
export const accepted = (key: string, label: string): PcFeatureChoice => ({ key: 'skill-1', category: 'skill', selections: [{ key, label }] });

export async function setup(name = 'Sylwen') {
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

export async function packages(filter: SourceFilter) {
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
  const replace = async (id: number, input: object) => {
    const path = `${options}/${id}`;
    const { revision } = (await asToken(http.get(path), gm.token).expect(200)).body as PcCatalogOptionDetail;
    return asToken(http.put(path), gm.token).send({ ...input, expectedRevision: revision }).expect(200);
  };
  /** Hides or shows one option by ID, when two share a name (PHB and XPHB Lucky). */
  const setHidden = (optionId: number, hidden: boolean) => asToken(http.put(`${options}/${optionId}/visibility`), gm.token).send({ hidden }).expect(200);
  const gmRead = async () => (await asToken(http.get(url()), gm.token).expect(200)).body as PcSheet;
  const gmEntity = async () => (await asToken(http.get(`/api/dnd5e/entities/${id}`), gm.token).expect(200)).body.entity as DnD5eEntityDetails;
  return { read, put, save, request, pick, linked, detail, detailOf, takeBackground, hide, show, create, replace, command, idOf, setHidden, gmRead, gmEntity };
}
export const XPHB_DEFAULT = () => createSourceFilter({});
export const EVERY_SOURCE = () => createSourceFilter({ exclude: [], includeReprinted: true });
export const ok = (response: { status: number; body: unknown }) => {
  expect((response.body as { details?: unknown }).details ?? []).toEqual([]);
  expect(response.status).toBe(200);
  return response.body as PcSheet;
};
export const feats = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.category === 'feat').map(feature => [feature.name, feature.from]);

export const refresh = (originRef: string, sheet: PcSheet, keys?: string[]) =>
  ({ kind: 'refreshOrigin', originRef, expected: { build: sheet.revisions.build }, ...(keys ? { keys } : {}) });
export const tools = (sheet: PcSheet) => [...sheet.build.training.tools].sort();
