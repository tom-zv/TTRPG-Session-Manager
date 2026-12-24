import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { SpellInput } from 'shared/domain/dnd5e/spell.js';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { EntityOfficialResult } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import { dnd5ePool } from 'src/db.js';
import { statBlockHash, type CatalogReview } from 'src/imports/5etools/catalogReview.js';
import { catalogReviews as reviewsOf } from 'src/imports/5etools/creatureCatalog.js';
import type { FiveEToolsMonster } from 'src/imports/5etools/convert/types.js';
import { import5eToolsEntities, type FiveEToolsImportOptions } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { createCompendium } from '../../support/compendium.js';

const REVISION = '01b77a4f43acd1de2822250d1046f1a4d83334ec';
const HERALD = 'storm herald|mm';
const GOBLIN = 'storm goblin|mm';
const OGRE = 'storm ogre|mm';

// A row in every table an import writes. The environments differ only in letter case, so the table keeps one.
const herald: FiveEToolsMonster = {
  name: 'Storm Herald', source: 'MM', page: 10, size: ['M'], type: { type: 'humanoid', tags: ['elf'] }, alignment: ['N'], cr: '3',
  ac: [15], hp: { average: 40, formula: '9d8' }, speed: { walk: 30, fly: 60 }, str: 12, dex: 14, con: 11, int: 10, wis: 13, cha: 16,
  save: { dex: '+4' }, skill: { perception: '+3' }, passive: 13, senses: ['darkvision 60 ft.', 'blindsight 10 ft.'], languages: ['Auran', 'Common'],
  resist: ['cold', { resist: ['fire'], note: 'while airborne', cond: true }], immune: ['lightning'], vulnerable: ['thunder'], conditionImmune: ['charmed', 'prone'],
  trait: [{ name: 'Storm Shield', entries: ['The winds shield the herald as {@spell Fireball|XPHB} would not.'] }, { name: 'Flight', entries: ['It flies.'] }],
  action: [{ name: 'Gust', entries: ['The target is pushed.'] }, { name: 'Bolt', entries: ['The target is struck.'] }],
  legendary: [{ name: 'Move', entries: ['The herald moves.'] }], legendaryHeader: ['The herald can take 3 legendary actions.'],
  spellcasting: [{
    name: 'Spellcasting', type: 'spellcasting', headerEntries: ['It casts (spell save {@dc 14}, {@hit 6} to hit with spell attacks):'], ability: 'cha',
    will: ['{@spell Fireball|XPHB}'], spells: { 1: { slots: 2, spells: ['{@spell Spark|XPHB}'] } },
  }],
  group: ['Heralds'], environment: ['forest', 'Forest', 'mountain'], treasure: ['arcana'],
};
const goblin: FiveEToolsMonster = { name: 'Storm Goblin', source: 'MM', page: 166, hp: { average: 7, formula: '2d6' }, environment: ['hill'] };
const ogre: FiveEToolsMonster = { name: 'Storm Ogre', source: 'MM', page: 200, action: [{ name: 'Club', entries: ['It hits.'] }] };
const monsters = [herald, goblin, ogre];

type Result = Awaited<ReturnType<typeof import5eToolsEntities>>;

const runImport = (input = monsters, options: FiveEToolsImportOptions = {}) => import5eToolsEntities(input, { revision: REVISION, ...options });

const namesWith = (result: Result, status: Result['results'][number]['status']) =>
  result.results.filter(item => item.status === status).map(item => item.name).sort();

const IMPORT_TABLES = {
  'core.entities': 'id', 'dnd5e.entities': 'id', 'dnd5e.entity_traits': 'id', 'dnd5e.entity_actions': 'id', 'dnd5e.entity_senses': 'entity_id, sense',
  'dnd5e.entity_resistances': 'id', 'dnd5e.entity_immunities': 'id', 'dnd5e.entity_vulnerabilities': 'id', 'dnd5e.entity_condition_immunities': 'id',
  'dnd5e.entity_tags': 'entity_id, tag_type, tag', 'dnd5e.entity_spellcasting': 'id', 'dnd5e.entity_spellcasting_descriptions': 'id',
  'dnd5e.entity_spell_slots': 'spellcasting_id, spell_level', 'dnd5e.entity_spells': 'id',
};
type Stored = Record<keyof typeof IMPORT_TABLES | 'core.entity_campaigns', RowDataPacket[]>;

/** Every column of every row an entity import could write, child ids included, in a fixed order. */
async function dump(): Promise<Stored> {
  const stored: Partial<Stored> = {};
  for (const [table, order] of Object.entries({ ...IMPORT_TABLES, 'core.entity_campaigns': 'entity_id, campaign_id' })) {
    const [rows] = await dnd5ePool.query<RowDataPacket[]>(`SELECT * FROM ${table} ORDER BY ${order}`);
    stored[table as keyof Stored] = rows.map(row => ({ ...row }));
  }
  return stored as Stored;
}

/** Timestamps have whole seconds, so a rewrite in the same second would not show without this. */
const backdate = () => dnd5ePool.query("UPDATE entities SET imported_at = '2020-01-01'");

/** What the server wrote during a run, also when it put an equal row back. Each worker has its own server. */
async function writesDuring<T>(run: () => Promise<T>) {
  const counters = async () => {
    const [rows] = await dnd5ePool.query<RowDataPacket[]>(
      "SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_rows_inserted', 'Innodb_rows_updated', 'Innodb_rows_deleted')",
    );
    return Object.fromEntries(rows.map(row => [row.Variable_name as string, Number(row.Value)]));
  };
  const before = await counters();
  const result = await run();
  const after = await counters();
  const during = (kind: string) => after[`Innodb_rows_${kind}`] - before[`Innodb_rows_${kind}`];
  return { result, writes: { inserted: during('inserted'), updated: during('updated'), deleted: during('deleted') } };
}

const NO_WRITES = { inserted: 0, updated: 0, deleted: 0 };

const entityOf = (stored: Stored, key: string) => {
  const entity = stored['dnd5e.entities'].find(row => row.import_key === key);
  if (!entity) throw new Error(`${key} is not in dnd5e.entities`);
  return entity;
};

/** The rows of the other creatures, in every table. */
function without(stored: Stored, key: string) {
  const { id } = entityOf(stored, key);
  const blocks = new Set(stored['dnd5e.entity_spellcasting'].filter(row => row.entity_id === id).map(row => row.id as number));
  return Object.fromEntries(Object.entries(stored).map(([table, rows]) => [table, rows.filter(row =>
    (table.endsWith('.entities') ? row.id : row.entity_id) !== id && !blocks.has(row.spellcasting_id as number))]));
}

const set = (key: string, assignment: string) => dnd5ePool.query(`UPDATE entities SET ${assignment} WHERE import_key = ?`, [key]);
const idOf = async (key: string) => entityOf(await dump(), key).id as number;

describe('repeated creature import', () => {
  test('the same input again writes no row, forced or not, and another revision only refreshes import_revision', async () => {
    expect(await runImport()).toMatchObject({ total: 3, inserted: 3, updated: 0, unchanged: 0 });
    await backdate();
    const before = await dump();
    for (const table of Object.keys(IMPORT_TABLES)) expect(before[table as keyof Stored]).not.toHaveLength(0);
    expect(before['dnd5e.entity_tags'].filter(row => row.tag_type === 'environment').map(row => row.tag)).toEqual(['forest', 'mountain', 'hill']);
    expect(before['dnd5e.entities'].map(row => row.import_revision)).toEqual([REVISION, REVISION, REVISION]);

    for (const force of [false, true]) {
      const { result, writes } = await writesDuring(() => runImport(monsters, { force }));
      expect(result).toMatchObject({ total: 3, inserted: 0, updated: 0, unchanged: 3, skipped: 0, failed: 0 });
      expect(writes).toEqual(NO_WRITES);
      expect(await dump()).toEqual(before);
    }

    const next = await writesDuring(() => runImport(monsters, { revision: 'next' }));
    expect(next).toMatchObject({ result: { updated: 0, unchanged: 3 }, writes: { inserted: 0, updated: 3, deleted: 0 } });
    expect(await dump()).toEqual({ ...before, 'dnd5e.entities': before['dnd5e.entities'].map(row => ({ ...row, import_revision: 'next' })) });
  });

  test.each([
    {
      change: 'action', patch: { action: [{ name: 'Gust', entries: ['The target is thrown.'] }, { name: 'Bolt', entries: ['The target is struck.'] }] },
      read: (stored: Stored) => stored['dnd5e.entity_actions'].map(row => row.description), expected: expect.arrayContaining(['The target is thrown.']),
    },
    {
      change: 'tag', patch: { environment: ['forest', 'swamp'] },
      read: (stored: Stored) => stored['dnd5e.entity_tags'].filter(row => row.tag_type === 'environment').map(row => row.tag), expected: ['forest', 'swamp', 'hill'],
    },
    { change: 'page', patch: { page: 11 }, read: (stored: Stored) => entityOf(stored, HERALD).page as number, expected: 11 },
    {
      change: 'action order', patch: { action: [...herald.action as object[]].reverse() },
      read: (stored: Stored) => stored['dnd5e.entity_actions'].slice().sort((a, b) => a.sort_order - b.sort_order).map(row => row.name), expected: expect.arrayContaining(['Bolt', 'Gust']),
    },
  ])('a changed $change at the same revision updates that creature once and no other', async ({ patch, read, expected }) => {
    await runImport();
    await backdate();
    const before = await dump();
    const changed = [{ ...herald, ...patch }, goblin, ogre];

    const result = await runImport(changed);
    expect(namesWith(result, 'updated')).toEqual(['Storm Herald']);
    expect(result).toMatchObject({ inserted: 0, updated: 1, unchanged: 2, skipped: 0, failed: 0 });
    const after = await dump();
    expect(read(after)).toEqual(expected);
    expect(read(after)).not.toEqual(read(before));
    expect(without(after, HERALD)).toEqual(without(before, HERALD));

    expect(await writesDuring(() => runImport(changed))).toMatchObject({ result: { updated: 0, unchanged: 3 }, writes: NO_WRITES });
    expect(await dump()).toEqual(after);
  });

  test.each([
    { row: 'no official version', break: () => set(GOBLIN, 'official = NULL') },
    { row: 'an official version of an older shape', break: () => set(GOBLIN, "official = JSON_REMOVE(official, '$.senses')") },
    { row: 'another source column', break: () => set(GOBLIN, "source = 'VGM'") },
    { row: 'a tag upstream no longer has', break: async () => dnd5ePool.query("INSERT INTO entity_tags VALUES (?, 'group', 'Raiders')", [await idOf(GOBLIN)]) },
  ])('a creature with $row is updated once', async ({ break: spoil }) => {
    await runImport();
    await spoil();
    expect(namesWith(await runImport(), 'updated')).toEqual(['Storm Goblin']);
    expect(await writesDuring(() => runImport())).toMatchObject({ result: { updated: 0, unchanged: 3 }, writes: NO_WRITES });
    const stored = await dump();
    expect(entityOf(stored, GOBLIN)).toMatchObject({ source: 'MM', official: { name: 'Storm Goblin', senses: [] } });
    expect(stored['dnd5e.entity_tags'].map(row => row.tag)).not.toContain('Raiders');
  });

  test('a failure after the live update rolls the creature back whole, and a failed insert leaves nothing', async () => {
    await runImport();
    await backdate();
    const before = await dump();
    // The revision is written after the stat block, its children and the tags, and its column holds 64 characters.
    const revision = 'r'.repeat(65);
    const changed = { ...herald, hp: { average: 99, formula: '1d1' }, action: [], environment: ['swamp'], group: undefined };
    const result = await runImport([changed, { ...ogre, name: 'New Ogre' }], { revision, continueOnError: true });
    expect(result).toMatchObject({ total: 2, inserted: 0, updated: 0, unchanged: 0, failed: 2 });
    expect(await dump()).toEqual(before);
  });
});

describe("what the GM changed, across repeats", () => {
  test('edited, deleted, hidden, campaign-placed and homebrew creatures stay as they are, and get no write once their official version is current', async () => {
    await runImport();
    const { campaign, createEntity, send } = await createCompendium();
    const { templateId: homebrew } = await createEntity('Storm Goblin', { source: 'MM' });
    const [heraldId, goblinId, ogreId] = [await idOf(HERALD), await idOf(GOBLIN), await idOf(OGRE)];
    await send('put', `/entities/${heraldId}`, { data: { hp: 55, role: 'npc' } }).expect(200);
    await send('delete', `/entities/${goblinId}`).expect(200);
    await dnd5ePool.query("UPDATE core.entities SET availability = 'listed', is_hidden = 1 WHERE id = ?", [ogreId]);
    await dnd5ePool.query('INSERT INTO core.entity_campaigns (entity_id, campaign_id, is_hidden) VALUES (?, ?, 1)', [ogreId, campaign.id]);
    await set(OGRE, `role = 'npc', settings = '{"compendium":{"featured":true}}', icon_png = 'art', catalog = '{"revision":1,"icon":{"kind":"manual","value":"GiOgre"}}'`);
    await backdate();
    const before = await dump();

    for (let run = 0; run < 2; run += 1) {
      const { result, writes } = await writesDuring(() => runImport());
      expect(result).toMatchObject({ inserted: 0, updated: 0, unchanged: 1, skipped: 2, failed: 0 });
      expect(namesWith(result, 'skipped')).toEqual(['Storm Goblin', 'Storm Herald']);
      expect(writes).toEqual(NO_WRITES);
      expect(await dump()).toEqual(before);
    }

    // A changed source still reaches the official version of the edited and the deleted creature, once.
    const changed = monsters.map(monster => ({ ...monster, cha: 20 }));
    expect(await runImport(changed, { revision: 'next' })).toMatchObject({ updated: 1, skipped: 2 });
    const after = await dump();
    for (const [key, id] of [[HERALD, heraldId], [GOBLIN, goblinId]] as const) {
      const { official, import_revision, ...live } = entityOf(after, key);
      expect(official).toMatchObject({ abilityScores: { cha: 20 } });
      expect(import_revision).toBe('next');
      expect(entityOf(before, key)).toMatchObject({ ...live, id });
    }
    const kept = ({ role, settings, icon_png, catalog }: RowDataPacket) => ({ role, settings, icon_png: String(icon_png), catalog: catalog as unknown });
    expect(entityOf(after, OGRE)).toMatchObject({ ability_scores: { cha: 20 } });
    expect(kept(entityOf(after, OGRE))).toEqual(kept(entityOf(before, OGRE)));
    expect(after['core.entities']).toEqual(before['core.entities']);
    expect(after['core.entity_campaigns']).toEqual(before['core.entity_campaigns']);
    expect(after['dnd5e.entities'].find(row => row.id === homebrew)).toEqual(before['dnd5e.entities'].find(row => row.id === homebrew));
    expect(await writesDuring(() => runImport(changed, { revision: 'next' }))).toMatchObject({ result: { updated: 0 }, writes: NO_WRITES });

    // Forced, the edited creature is overwritten once although its official version is already current. The deleted one stays deleted.
    const forced = await runImport(changed, { revision: 'next', force: true });
    expect(namesWith(forced, 'updated')).toEqual(['Storm Herald']);
    expect(namesWith(forced, 'skipped')).toEqual(['Storm Goblin']);
    expect(entityOf(await dump(), HERALD)).toMatchObject({ hp: 40, role: 'npc', locally_edited: 0 });
    expect(await writesDuring(() => runImport(changed, { revision: 'next', force: true }))).toMatchObject({ result: { updated: 0, unchanged: 2 }, writes: NO_WRITES });
  });

  test.each([
    { mode: 'skip', status: 'skipped' },
    { mode: 'insert', status: 'failed' },
  ] as const)('--mode $mode adds only the new creature and leaves the stored ones alone', async ({ mode, status }) => {
    await runImport([herald, goblin]);
    await set(GOBLIN, 'locally_edited = 1');
    await backdate();
    const before = await dump();
    const changed = [{ ...herald, page: 99 }, { ...goblin, page: 99 }, ogre];

    const result = await runImport(changed, { mode, continueOnError: true, revision: 'next' });
    expect(namesWith(result, status)).toEqual(['Storm Goblin', 'Storm Herald']);
    expect(namesWith(result, 'inserted')).toEqual(['Storm Ogre']);
    expect(without(await dump(), OGRE)).toEqual(before);
  });

  test('a renamed spell keeps its repaired name, text and link in the stat block, also when the creature changes later', async () => {
    const spell = (name: string) => ({
      name, source: 'XPHB', page: 274, level: 3, school: 'V', time: [{ number: 1, unit: 'action' }],
      range: { type: 'point', distance: { type: 'feet', amount: 150 } }, components: { v: true, s: true },
      duration: [{ type: 'instant' }], entries: ['A bright streak.'],
    });
    await import5eToolsSpells([spell('Fireball'), spell('Spark')], { revision: REVISION });
    await runImport();
    const { send } = await createCompendium();
    const [[{ id: spellId }]] = await dnd5ePool.query<RowDataPacket[]>("SELECT id FROM spells WHERE name = 'Fireball'");
    const { spell: input } = (await send('get', `/spells/${spellId}/official`).expect(200)).body as { spell: SpellInput };
    await send('put', `/spells/${spellId}`, { ...input, name: 'Bead of Fire' }).expect(200);
    await backdate();
    const repaired = await dump();
    const spells = (stored: Stored) => stored['dnd5e.entity_spells'].map(row => ({ id: row.spell_id as number | null, name: row.spell_name as string }));
    expect(spells(repaired)).toContainEqual({ id: spellId, name: 'Bead of Fire' });
    expect(spells(repaired).every(row => row.id !== null)).toBe(true);
    expect(repaired['dnd5e.entity_traits'][0].description).toContain('{@spell Bead of Fire|XPHB}');
    expect(entityOf(repaired, HERALD)).toMatchObject({ locally_edited: 0 });

    expect(await writesDuring(() => runImport())).toMatchObject({ result: { updated: 0, unchanged: 3 }, writes: NO_WRITES });
    expect(await dump()).toEqual(repaired);

    expect(namesWith(await runImport([{ ...herald, page: 11 }, goblin, ogre]), 'updated')).toEqual(['Storm Herald']);
    expect(spells(await dump())).toEqual(spells(repaired));
  });

  test('reviewed icons and roles arrive with the first import, follow a new upstream version, and leave a creature whose stat block changed', async () => {
    const brute = { role: 'Brute' as const, evidence: 'Hits hard with its Club' };
    const creatures = { [OGRE]: { icon: 'GiOgre', roles: [{ ...brute, cites: 'Club' }] }, [GOBLIN]: { icon: 'GiGoblinHead', roles: [{ ...brute, cites: 'Bow' }] } };
    const catalogOf = async (key: string) => entityOf(await dump(), key).catalog as DnD5eEntityDetails['catalog'];
    const first = reviewsOf(creatures, monsters, REVISION);
    expect(first.uncited).toEqual([GOBLIN]);
    await runImport(monsters, { catalogReviews: first.reviews });
    expect(await catalogOf(OGRE)).toMatchObject({ icon: { kind: 'suggested', value: 'GiOgre' }, roles: { kind: 'suggested', value: [brute] } });
    expect(await catalogOf(GOBLIN)).toEqual({ revision: 1, icon: expect.objectContaining({ value: 'GiGoblinHead' }) });
    expect(await catalogOf(HERALD)).toBeNull();

    const tougher = { ...goblin, hp: { average: 10, formula: '3d6' } };
    await runImport([herald, tougher, ogre], { revision: 'next', catalogReviews: reviewsOf(creatures, monsters, 'next').reviews });
    expect(await catalogOf(OGRE)).toMatchObject({ icon: { value: 'GiOgre', importRevision: 'next' }, roles: { value: [brute] } });
    expect(await catalogOf(GOBLIN)).toEqual({ revision: 2 });
  });

  test('a review is stored once on an unchanged creature, counts as an update, and is withdrawn with its revision', async () => {
    await runImport();
    const { send } = await createCompendium();
    const id = await idOf(OGRE);
    const { official } = (await send('get', `/entities/${id}/official`).expect(200)).body as EntityOfficialResult;
    const review: CatalogReview = {
      importKey: OGRE, source: 'MM', importRevision: 'next', statBlockHash: statBlockHash(official), approvedRoles: [{ role: 'Brute', evidence: 'Club', cites: 'Club' }],
    };
    const catalogReviews = new Map([[OGRE, review]]);
    const before = await dump();

    // The review binds to the revision this run stores.
    const reviewed = await runImport(monsters, { revision: 'next', catalogReviews });
    expect(namesWith(reviewed, 'updated')).toEqual(['Storm Ogre']);
    const stored = await dump();
    expect(entityOf(stored, OGRE)).toMatchObject({ catalog: { revision: 1, roles: { kind: 'suggested', importRevision: 'next', value: [{ role: 'Brute', evidence: 'Club' }] } } });
    expect(stored['dnd5e.entity_actions']).toEqual(before['dnd5e.entity_actions']);
    expect(await writesDuring(() => runImport(monsters, { revision: 'next', catalogReviews }))).toMatchObject({ result: { updated: 0, unchanged: 3 }, writes: NO_WRITES });

    expect(namesWith(await runImport(monsters, { revision: 'next' }), 'updated')).toEqual(['Storm Ogre']);
    expect(entityOf(await dump(), OGRE).catalog).toEqual({ revision: 2 });
    expect(await writesDuring(() => runImport(monsters, { revision: 'next' }))).toMatchObject({ result: { updated: 0, unchanged: 3 }, writes: NO_WRITES });
  });
});

describe('after the app renamed a creature and repaired a reference to it', () => {
  async function renameGoblin({ role, name = 'Gale Goblin' }: { role?: 'pc'; name?: string } = {}) {
    await runImport();
    const { send, createEntity } = await createCompendium();
    const { templateId: friend } = await createEntity('Friend', { traits: [{ name: 'Pack', description: 'Rides with a {@creature Storm Goblin|MM}.' }] });
    const id = await idOf(GOBLIN);
    if (name !== goblin.name) await send('put', `/entities/${id}`, { data: { name } }).expect(200);
    if (role) await set(GOBLIN, `role = '${role}'`);
    await backdate();
    const read = async () => ((await send('get', `/entities/${friend}`).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
    /** What the tag names, and the creatures that have that name and source. */
    const reference = async () => {
      const [, name, source] = /\{@creature ([^|}]*)\|([^|}]*)/.exec((await read()).traits?.[0].description ?? '') ?? [];
      const { entities } = (await send('get', '/entities/summary').expect(200)).body as { entities: DnD5eEntitySummary[] };
      return { name, ids: entities.filter(entity => entity.name === name && entity.source === source).map(entity => entity.templateId) };
    };
    expect(await reference()).toEqual({ name, ids: [id] });
    return { id, friend, reference, stored: await dump() };
  }

  test('an ordinary repeat leaves both alone', async () => {
    const { stored } = await renameGoblin();
    const { result, writes } = await writesDuring(() => runImport());
    expect(namesWith(result, 'skipped')).toEqual(['Storm Goblin']);
    expect(writes).toEqual(NO_WRITES);
    expect(await dump()).toEqual(stored);
  });

  test('a forced import that puts the name back repairs the reference, and the next run writes nothing', async () => {
    const { id, reference } = await renameGoblin();
    const forced = await runImport(monsters, { force: true });
    // The repaired friend is no update of its own.
    expect(forced).toMatchObject({ total: 3, inserted: 0, updated: 1, unchanged: 2, skipped: 0, failed: 0 });
    expect(namesWith(forced, 'updated')).toEqual(['Storm Goblin']);
    expect(await reference()).toEqual({ name: 'Storm Goblin', ids: [id] });

    const stored = await dump();
    for (const force of [false, true]) {
      expect(await writesDuring(() => runImport(monsters, { force }))).toMatchObject({ result: { updated: 0, unchanged: 3 }, writes: NO_WRITES });
    }
    expect(await dump()).toEqual(stored);
  });

  test('a player character is no link target, so putting its name back repairs nothing', async () => {
    const { friend, stored } = await renameGoblin({ role: 'pc' });
    expect(namesWith(await runImport(monsters, { force: true }), 'updated')).toEqual(['Storm Goblin']);
    const traits = (rows: Stored) => rows['dnd5e.entity_traits'].filter(row => row.entity_id === friend);
    expect(traits(await dump())).toEqual(traits(stored));
  });

  test('a failure after the repair rolls both back', async () => {
    const { stored } = await renameGoblin();
    // The revision is written after the repair, and its column holds 64 characters.
    const result = await runImport([goblin], { force: true, continueOnError: true, revision: 'r'.repeat(65) });
    expect(result).toMatchObject({ updated: 0, failed: 1 });
    expect(await dump()).toEqual(stored);
  });

  test.each([
    { planned: 'another rename', name: 'Gale Goblin' },
    { planned: 'none', name: 'Storm Goblin' },
  ])('a rename that commits after the import planned $planned starts the creature again, reported once', async ({ name }) => {
    const { id, friend, reference } = await renameGoblin({ name });
    const renamer = await dnd5ePool.getConnection();
    let pending: Promise<Result> | undefined;
    try {
      await renamer.beginTransaction();
      await renamer.execute("UPDATE core.entities SET name = 'Third Goblin' WHERE id = ?", [id]);
      await renamer.execute('UPDATE entities SET locally_edited = 1 WHERE id = ?', [id]);
      // As the app repairs it with the rename.
      const [{ affectedRows }] = await renamer.execute<ResultSetHeader>(
        "UPDATE entity_traits SET description = REPLACE(description, ?, 'Third Goblin') WHERE entity_id = ?", [name, friend],
      );
      expect(affectedRows).toBe(1);
      // A page that is no page number warns.
      pending = runImport([herald, { ...goblin, page: 70_000 }, ogre], { force: true });
      await vi.waitFor(async () => {
        const [waits] = await dnd5ePool.query<RowDataPacket[]>('SELECT 1 FROM performance_schema.data_lock_waits');
        expect(waits).not.toHaveLength(0);
      }, { timeout: 5000, interval: 20 });
      await renamer.commit();
    } finally {
      await renamer.rollback();
      renamer.release();
      await pending;
    }
    const result = await pending!;
    expect(result).toMatchObject({ total: 3, updated: 1, unchanged: 2, failed: 0 });
    expect(result.results).toHaveLength(3);
    expect(result.results.find(item => item.entityId === id)?.warnings).toHaveLength(1);
    expect(await reference()).toEqual({ name: 'Storm Goblin', ids: [id] });
  });
});

describe('creature import CLI', () => {
  const serverDir = fileURLToPath(new URL('../../../', import.meta.url));
  const cli = async (args: string[]) => (await promisify(execFile)(
    path.join(serverDir, 'node_modules', '.bin', 'tsx'), ['src/scripts/import-5etools-entities.ts', '--include-legacy', ...args],
    // process.env carries this worker's own test database settings, which dotenv does not override.
    { cwd: serverDir, env: process.env },
  )).stdout;
  // The files a mirror run reads to follow references off left-out items and spells.
  const writeLookups = async (data: string, items: object[] = []) => {
    await mkdir(path.join(data, 'spells'), { recursive: true });
    await writeFile(path.join(data, 'spells', 'index.json'), '{}');
    await writeFile(path.join(data, 'items.json'), JSON.stringify({ item: items }));
    await writeFile(path.join(data, 'items-base.json'), JSON.stringify({ baseitem: [], itemProperty: [rule], itemMastery: [rule] }));
    await writeFile(path.join(data, 'magicvariants.json'), JSON.stringify({ magicvariant: [] }));
  };
  // The files its option mentions are looked up in.
  const writeOptions = async (data: string, feats: object[] = []) => {
    await mkdir(path.join(data, 'class'), { recursive: true });
    await writeFile(path.join(data, 'class', 'index.json'), '{}');
    for (const [file, list] of Object.entries({ races: 'race', backgrounds: 'background', feats: 'feat', optionalfeatures: 'optionalfeature', psionics: 'psionic' })) {
      await writeFile(path.join(data, `${file}.json`), JSON.stringify({ [list]: list === 'feat' ? feats : [] }));
    }
  };
  // The smallest files its rule mentions are looked up in; two of the lists are in items-base.json.
  const rule = { name: 'Storm Rule', abbreviation: 'SR', source: 'XPHB', ability: 'str', entries: ['It storms.'] };
  const writeRules = async (data: string) => {
    for (const [file, lists] of Object.entries({
      conditionsdiseases: ['condition', 'status'], actions: ['action'], skills: ['skill'], senses: ['sense'], trapshazards: ['hazard'], variantrules: ['variantrule'],
    })) await writeFile(path.join(data, `${file}.json`), JSON.stringify(Object.fromEntries(lists.map(list => [list, [rule]]))));
  };

  test('stores the commit of a mirror and a hash of a file, and prints unchanged creatures apart from updates', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'entity-import-'));
    try {
      const bestiary = path.join(dir, REVISION, 'data', 'bestiary');
      const file = path.join(bestiary, 'bestiary-mm.json');
      await mkdir(bestiary, { recursive: true });
      await writeFile(path.join(bestiary, 'index.json'), JSON.stringify({ MM: 'bestiary-mm.json' }));
      await writeFile(path.join(bestiary, 'template.json'), JSON.stringify({ monsterTemplate: [] }));
      await writeFile(file, JSON.stringify({ monster: monsters }));
      await writeLookups(path.join(dir, REVISION, 'data'));
      const revisions = async () => [...new Set((await dump())['dnd5e.entities'].map(row => row.import_revision as string))];

      const mirror = ['--ref', REVISION, '--offline', '--cache-dir', dir];
      // A mirror without its lair and regional texts would import creatures that lack them.
      await expect(cli(mirror)).rejects.toThrow('legendarygroups.json is not available');
      expect(await revisions()).toEqual([]);

      const groups = path.join(bestiary, 'legendarygroups.json');
      await writeFile(groups, JSON.stringify({ legendaryGroup: [] }));
      // Nor one without a rules file, whose mentions would all turn into words. Only one is missing: the files are read side by side.
      const data = path.join(dir, REVISION, 'data');
      await writeRules(data);
      await rm(path.join(data, 'conditionsdiseases.json'));
      await expect(cli(mirror)).rejects.toThrow('conditionsdiseases.json is not available');
      expect(await revisions()).toEqual([]);

      await writeRules(data);
      // Nor one without a file its option mentions are looked up in.
      await writeOptions(data);
      await rm(path.join(data, 'feats.json'));
      await expect(cli(mirror)).rejects.toThrow('feats.json is not available');
      expect(await revisions()).toEqual([]);

      await writeOptions(data);
      expect(await cli(mirror)).toContain('Inserted: 3; updated: 0; unchanged: 0; skipped: 0; failed: 0.');
      expect(await revisions()).toEqual([REVISION]);
      expect(await cli(mirror)).toContain('Inserted: 0; updated: 0; unchanged: 3; skipped: 0; failed: 0.');

      expect(await cli(['--file', file])).toContain('updated: 0; unchanged: 3;');
      const [fileOnly] = await revisions();
      expect(fileOnly).toMatch(/^[0-9a-f]{64}$/);

      // The group file is an input too, so it takes part in the hash.
      expect(await cli(['--file', file, '--legendary-groups', groups])).toContain('updated: 0; unchanged: 3;');
      expect(await revisions()).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
      expect(await revisions()).not.toEqual([fileOnly]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test('a run that stops at a creature prints its name and the counts so far, and exits with an error', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'entity-import-'));
    try {
      const file = path.join(dir, 'own.json');
      await writeFile(file, JSON.stringify({ monster: [
        { ...monsters[0], name: 'First Goblin' }, { ...monsters[0], name: 'Frost Goblin', conditionImmune: ['frostbitten'] }, { ...monsters[0], name: 'Last Goblin' },
      ] }));
      const { source } = monsters[0];
      await expect(cli(['--file', file])).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringContaining('Inserted: 1; updated: 0; unchanged: 0; skipped: 0; failed: 1.'),
        stderr: expect.stringMatching(new RegExp(`failed: Frost Goblin\\|${source}: .*frostbitten.*\\nStopped at Frost Goblin\\|${source};`)),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test('a file run compares a reviewed creature with the same texts it was given, so only a real change withdraws its icon and roles', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'entity-import-'));
    try {
      const dragon: FiveEToolsMonster = {
        name: 'Adult Black Dragon', source: 'XMM', ac: [19], legendaryGroup: { name: 'Black Dragon', source: 'XMM' },
        action: [{ name: 'Rend', entries: ['It rends with a {@item wand of wonder}, says a {@feat healer}.'] }], legendary: [{ name: 'Fear', entries: ['It frightens.'] }],
      };
      const bestiary = path.join(dir, REVISION, 'data', 'bestiary');
      const [file, groups] = [path.join(dir, 'own.json'), path.join(bestiary, 'legendarygroups.json')];
      await mkdir(bestiary, { recursive: true });
      await writeFile(path.join(bestiary, 'index.json'), JSON.stringify({ XMM: 'bestiary-xmm.json' }));
      await writeFile(path.join(bestiary, 'template.json'), JSON.stringify({ monsterTemplate: [] }));
      await writeFile(path.join(bestiary, 'bestiary-xmm.json'), JSON.stringify({ monster: [dragon] }));
      await writeFile(file, JSON.stringify({ monster: [dragon] }));
      const run = (...args: string[]) => cli(['--file', file, '--offline', '--cache-dir', dir, ...args]);
      const stored = async () => {
        const rows = await dump();
        const { catalog } = entityOf(rows, 'adult black dragon|xmm') as unknown as { catalog: { icon?: { value: string }; roles?: { value: { role: string }[] } } };
        return { icon: catalog.icon?.value, roles: catalog.roles?.value.map(({ role }) => role), regional: rows['dnd5e.entity_actions'].some(row => row.action_type === 'regional') };
      };
      const approved = { icon: 'ttrpg:dragon-black', roles: ['Brute', 'Controller'] };

      // Without the option neither side has the group, whether or not the cache holds the file.
      expect(await run()).toContain('Inserted: 1;');
      expect(await stored()).toEqual({ ...approved, regional: false });
      await writeFile(groups, JSON.stringify({ legendaryGroup: [{ name: 'Black Dragon', source: 'XMM', regionalEffects: ['Fog covers the land.'] }] }));
      expect(await run()).toContain('updated: 0; unchanged: 1;');
      expect(await stored()).toEqual({ ...approved, regional: false });

      expect(await run('--legendary-groups', groups)).toContain('updated: 1;');
      expect(await stored()).toEqual({ ...approved, regional: true });

      await writeFile(file, JSON.stringify({ monster: [{ ...dragon, ac: [21] }] }));
      expect(await run()).toContain('withheld from 1 creature(s) whose stat block changed');
      expect(await stored()).toEqual({ icon: undefined, roles: undefined, regional: false });

      // A mirror run moves the reference off the left-out printing, a file run cannot. Its reviewed side
      // follows the same lookups, at the reviewed commit and at another one, so approvals stay.
      const data = path.join(dir, REVISION, 'data');
      const wand = { name: 'Wand of Wonder', source: 'DMG', reprintedAs: ['Wand of Wonder|XDMG'] };
      await writeLookups(data, [wand, { name: 'Wand of Wonder', source: 'XDMG' }]);
      await writeRules(data);
      await writeOptions(data, [{ name: 'Healer', source: 'XPHB', entries: ['You heal.'] }]);
      const rend = async () => (await dump())['dnd5e.entity_actions'].find(row => row.name === 'Rend')?.description;
      expect(await rend()).toBe('It rends with a {@item wand of wonder|DMG}, says a healer.');
      const other = 'f'.repeat(40);
      await cp(data, path.join(dir, other, 'data'), { recursive: true });
      for (const ref of [REVISION, other]) {
        const out = await cli(['--ref', ref, '--offline', '--cache-dir', dir]);
        expect(out).not.toContain('withheld from 1');
        expect(await rend()).toBe('It rends with a {@item Wand of Wonder|XDMG|wand of wonder}, says a {@option Healer|XPHB|feat|healer}.');
        expect(await stored()).toEqual({ ...approved, regional: true });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
