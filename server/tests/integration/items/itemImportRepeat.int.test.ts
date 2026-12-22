import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { ItemOfficialResult } from 'shared/domain/dnd5e/item.js';
import { dnd5ePool } from '../../../src/db.js';
import { import5eToolsItems, type FiveEToolsItemImportOptions } from 'src/imports/5etools/5eToolsItemImportService.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { buildSpellListLookup } from 'src/imports/5etools/convert/spell-converter.js';
import { fixtureRecords, itemSources } from '../../fixtures/5eToolsItems.js';
import { pcCatalogFixtureInputs } from '../../fixtures/5eToolsPcCatalog.js';
import { createCompendium } from '../../support/compendium.js';

const REVISION = 'c3a5185c8f3fc8937725fdc4be249eb7120057c7';
const LONGSWORD = 'base:longsword|phb';
const BLADE = 'named:stonemaker blade|hb';
const VESSEL = 'named:wakened dragon vessel|ftd';
const PACK = "named:explorer's pack|hb";
const PITCHFORK = 'base:pitchfork|hb';
const GROUP = 'group:armor of resistance|dmg';
const FAMILY = 'family:+1 weapon|dmg';
const SPECIFIC = 'specific:+1 weapon|dmg>longsword|phb';

type Result = Awaited<ReturnType<typeof import5eToolsItems>>;

const runImport = (sources = itemSources(), options: Partial<FiveEToolsItemImportOptions> = {}) =>
  import5eToolsItems(buildItemImportPlan(sources), { revision: REVISION, ...options });

const keysWith = (result: Result, status: Result['results'][number]['status']) =>
  result.results.filter(item => item.status === status).map(item => item.importKey).sort();

const ITEM_TABLES = { items: 'id', item_aliases: 'item_id, alias_key', item_relations: 'item_id, relation, position', item_campaigns: 'item_id, campaign_id' };

/** Every column of every row of the tables, in a fixed order. */
async function dump(tables: Record<string, string>) {
  const stored: Record<string, RowDataPacket[]> = {};
  for (const [table, order] of Object.entries(tables)) {
    const [rows] = await dnd5ePool.query<RowDataPacket[]>(`SELECT * FROM ${table} ORDER BY ${order}`);
    stored[table] = rows.map(row => ({ ...row }));
  }
  return stored;
}

/** Timestamps have whole seconds, so a rewrite in the same second would not show without this. */
const backdate = () => dnd5ePool.query("UPDATE items SET imported_at = '2020-01-01', updated_at = '2020-01-01'");

/**
 * The rows the server has written so far. Each worker has its own server, so the difference across
 * an import is what that import wrote, also when it put an equal row back.
 */
async function rowWrites() {
  const [rows] = await dnd5ePool.query<RowDataPacket[]>(
    "SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_rows_inserted', 'Innodb_rows_updated', 'Innodb_rows_deleted')",
  );
  return Object.fromEntries(rows.map(row => [row.Variable_name as string, Number(row.Value)]));
}

async function writesDuring<T>(run: () => Promise<T>) {
  const before = await rowWrites();
  const result = await run();
  const after = await rowWrites();
  const during = (kind: string) => after[`Innodb_rows_${kind}`] - before[`Innodb_rows_${kind}`];
  return { result, writes: { inserted: during('inserted'), updated: during('updated'), deleted: during('deleted') } };
}

const NO_WRITES = { inserted: 0, updated: 0, deleted: 0 };

const itemOf = (stored: Awaited<ReturnType<typeof dump>>, key: string) => {
  const item = stored.items.find(row => row.import_key === key);
  if (!item) throw new Error(`${key} is not in dnd5e.items`);
  return item;
};
const childrenOf = (stored: Awaited<ReturnType<typeof dump>>, key: string) => {
  const { id } = itemOf(stored, key);
  return { aliases: stored.item_aliases.filter(row => row.item_id === id), relations: stored.item_relations.filter(row => row.item_id === id) };
};

const set = (key: string, assignment: string) => dnd5ePool.query(`UPDATE items SET ${assignment} WHERE import_key = ?`, [key]);

describe('repeated item import', () => {
  test('the same input again writes no row, and another revision only refreshes import_revision', async () => {
    expect(await runImport()).toMatchObject({ inserted: 27, updated: 0, unchanged: 0 });
    await backdate();
    const before = await dump(ITEM_TABLES);

    const { result, writes } = await writesDuring(() => runImport());
    expect(result).toMatchObject({ total: 27, inserted: 0, updated: 0, unchanged: 27, skipped: 0, failed: 0 });
    expect(writes).toEqual(NO_WRITES);
    expect(await dump(ITEM_TABLES)).toEqual(before);

    expect(await runImport(itemSources(), { force: true })).toMatchObject({ updated: 0, unchanged: 27 });
    expect(await dump(ITEM_TABLES)).toEqual(before);

    expect(await runImport(itemSources(), { revision: 'next' })).toMatchObject({ updated: 0, unchanged: 27 });
    expect(await dump(ITEM_TABLES)).toEqual({ ...before, items: before.items.map(item => ({ ...item, import_revision: 'next' })) });
  });

  test('edited, deleted, hidden, campaign-placed and homebrew items survive repeats, and get no write once their official version is current', async () => {
    await runImport();
    const { campaign, createItem } = await createCompendium();
    const homebrew = (await createItem('Stonemaker Blade', { source: 'HB' })).id;
    await set(BLADE, "name = 'Mine', locally_edited = 1");
    await set(VESSEL, 'deleted_at = CURRENT_TIMESTAMP');
    await set(FAMILY, 'deleted_at = CURRENT_TIMESTAMP');
    await set(PITCHFORK, 'is_hidden = 1');
    await dnd5ePool.query('INSERT INTO item_campaigns (item_id, campaign_id, is_hidden) SELECT id, ?, 1 FROM items WHERE import_key = ?', [campaign.id, PACK]);
    await backdate();
    const before = await dump(ITEM_TABLES);

    for (let run = 0; run < 2; run += 1) {
      const { result, writes } = await writesDuring(() => runImport());
      expect(result).toMatchObject({ inserted: 0, updated: 0, failed: 0 });
      expect(keysWith(result, 'skipped')).toEqual(expect.arrayContaining([BLADE, VESSEL, FAMILY, SPECIFIC]));
      expect(keysWith(result, 'unchanged')).toEqual(expect.arrayContaining([PITCHFORK, PACK]));
      expect(writes).toEqual(NO_WRITES);
      expect(await dump(ITEM_TABLES)).toEqual(before);
    }
    expect(before.items.find(item => item.id === homebrew)).toMatchObject({ import_key: null, official: null });

    // A changed source still reaches the official version of the edited and the deleted item.
    const changed = itemSources({ items: [
      fixtureRecords.slumbering, fixtureRecords.stirring, { ...fixtureRecords.wakened, page: 99 },
      { ...fixtureRecords.fixtureBlade, page: 99 }, fixtureRecords.explorersPack,
    ] });
    expect(await runImport(changed)).toMatchObject({ updated: 0, failed: 0 });
    const after = await dump(ITEM_TABLES);
    for (const key of [BLADE, VESSEL]) {
      expect(itemOf(after, key)).toMatchObject({ page: itemOf(before, key).page, official: { input: { page: 99 } } });
    }
    // Forced, the edited item is overwritten once although its official version is already current.
    expect(keysWith(await runImport(changed, { force: true }), 'updated')).toEqual([BLADE]);
    expect(keysWith(await runImport(changed, { force: true }), 'updated')).toEqual([]);
  });

  test('a changed description, relation and alias at the same revision update exactly those items, once', async () => {
    await runImport();
    await backdate();
    const before = await dump(ITEM_TABLES);
    const changed = itemSources({ items: [
      fixtureRecords.slumbering, fixtureRecords.stirring, { ...fixtureRecords.wakened, page: 27, entries: ['Wakened anew.'], _copy: undefined },
      { ...fixtureRecords.fixtureBlade, alias: ['Stonecutter', 'Stonecarver'] },
      { ...fixtureRecords.explorersPack, packContents: ['longsword|phb', { item: 'sling bullet|xphb', quantity: 25 }] },
    ] });

    const result = await runImport(changed);
    expect(keysWith(result, 'updated')).toEqual([BLADE, PACK, VESSEL].sort());
    expect(result).toMatchObject({ inserted: 0, updated: 3, unchanged: 24, skipped: 0, failed: 0 });
    const after = await dump(ITEM_TABLES);
    expect(itemOf(after, VESSEL).details).toMatchObject({ description: expect.stringContaining('Wakened anew.') });
    expect(childrenOf(after, BLADE).aliases.map(row => row.alias)).toEqual(['Stonecarver', 'Stonecutter']);
    expect(childrenOf(after, PACK).relations[1]).toMatchObject({ quantity: 25 });
    for (const { import_key: key } of before.items) {
      if ([BLADE, PACK, VESSEL].includes(key as string)) continue;
      expect(itemOf(after, key as string)).toEqual(itemOf(before, key as string));
      expect(childrenOf(after, key as string)).toEqual(childrenOf(before, key as string));
    }

    const repeat = await writesDuring(() => runImport(changed));
    expect(repeat).toMatchObject({ result: { updated: 0, unchanged: 27 }, writes: NO_WRITES });
  });

  test('a row without the current official version, or with another family or base, is updated once', async () => {
    await runImport();
    await set(PITCHFORK, 'official = NULL');
    await set(VESSEL, "official = JSON_REMOVE(official, '$.relations')");
    await set(BLADE, 'base_item_id = NULL');
    await dnd5ePool.query(
      'UPDATE items i JOIN items f ON f.import_key = ? SET i.family_id = f.id WHERE i.import_key = ?', ['family:barding|phb', SPECIFIC],
    );
    expect(keysWith(await runImport(), 'updated')).toEqual([PITCHFORK, VESSEL, BLADE, SPECIFIC].sort());
    expect(await runImport()).toMatchObject({ updated: 0, unchanged: 27 });
  });

  describe('after the app renamed an item and repaired a reference to it', () => {
    async function renameLongsword() {
      await runImport();
      const { send } = await createCompendium();
      const id = itemOf(await dump(ITEM_TABLES), LONGSWORD).id as number;
      const { official } = (await send('get', `/items/${id}/official`).expect(200)).body as ItemOfficialResult;
      await send('put', `/items/${id}`, { ...official, name: 'Knightly Sword' }).expect(200);
      await backdate();
      const stored = await dump(ITEM_TABLES);
      expect(itemOf(stored, BLADE)).toMatchObject({ locally_edited: 0 });
      expect(reference(stored)).toEqual({ name: 'knightly sword', source: 'phb' });
      return { id, send, stored };
    }

    /** What the item tag in the blade's description names. */
    const reference = (stored: Awaited<ReturnType<typeof dump>>) => {
      const { description } = itemOf(stored, BLADE).details as { description: string };
      const [, name, source] = /\{@item ([^|}]*)\|([^|}]*)/.exec(description) ?? [];
      return { name: name?.toLowerCase(), source: source?.toLowerCase() };
    };

    test('an ordinary repeat leaves both items alone', async () => {
      const { stored } = await renameLongsword();
      const { result, writes } = await writesDuring(() => runImport());
      expect(keysWith(result, 'unchanged')).toContain(BLADE);
      expect(writes).toEqual(NO_WRITES);
      expect(await dump(ITEM_TABLES)).toEqual(stored);
    });

    test('a forced import that puts the name back repairs the reference, and the next run writes nothing', async () => {
      const { id, send } = await renameLongsword();
      const forced = await runImport(itemSources(), { force: true });
      // The repaired blade is no item update of its own.
      expect(keysWith(forced, 'updated')).toEqual([LONGSWORD]);
      expect(forced).toMatchObject({ total: 27, updated: 1, unchanged: 26, failed: 0 });

      const stored = await dump(ITEM_TABLES);
      expect(itemOf(stored, LONGSWORD)).toMatchObject({ id, name: 'Longsword', locally_edited: 0 });
      expect(itemOf(stored, BLADE)).toMatchObject({ locally_edited: 0 });
      expect((await send('post', '/items/resolve', { refs: [reference(stored)] }).expect(200)).body).toMatchObject({ results: [{ item: { id } }] });

      for (const force of [false, true]) {
        expect(await writesDuring(() => runImport(itemSources(), { force }))).toMatchObject({ result: { updated: 0, unchanged: 27 }, writes: NO_WRITES });
      }
      expect(await dump(ITEM_TABLES)).toEqual(stored);
    });

    test('a failure after the repair rolls both items back', async () => {
      const { stored } = await renameLongsword();
      const plan = buildItemImportPlan(itemSources());
      const longsword = plan.records.find(record => record.importKey === LONGSWORD)!;
      // The relations are written after the repair, and their quantity is unsigned.
      longsword.relations = [{ relation: 'pack_content', position: 0, memberRef: 'pitchfork|hb', quantity: -1 }];
      const result = await import5eToolsItems(plan, { revision: REVISION, force: true, continueOnError: true });
      expect(keysWith(result, 'failed')).toEqual([LONGSWORD]);
      expect(await dump(ITEM_TABLES)).toEqual(stored);
    });

    test('a rename that commits after the import planned its own starts the item again, reported once', async () => {
      const { id } = await renameLongsword();
      const plan = buildItemImportPlan(itemSources());
      plan.records.find(record => record.importKey === LONGSWORD)!.relations = [{ relation: 'pack_content', position: 0, memberRef: 'nowhere|hb' }];
      const renamer = await dnd5ePool.getConnection();
      let pending: Promise<Result> | undefined;
      try {
        await renamer.beginTransaction();
        await renamer.execute("UPDATE items SET name = 'Third Sword' WHERE id = ?", [id]);
        // As the app repairs it with the rename.
        const [{ affectedRows }] = await renamer.execute<ResultSetHeader>(
          "UPDATE items SET details = JSON_SET(details, '$.description', REGEXP_REPLACE(details->>'$.description', 'knightly sword', 'Third Sword', 1, 0, 'i')) WHERE import_key = ?",
          [BLADE],
        );
        expect(affectedRows).toBe(1);
        pending = import5eToolsItems(plan, { revision: REVISION, force: true });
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
      expect(result).toMatchObject({ total: 27, updated: 1, unchanged: 26, failed: 0 });
      expect(result.results).toHaveLength(27);
      expect(result.results.find(item => item.importKey === LONGSWORD)?.warnings).toEqual(['nowhere|hb is not in the catalog; kept unlinked.']);
      const stored = await dump(ITEM_TABLES);
      expect(itemOf(stored, LONGSWORD)).toMatchObject({ id, name: 'Longsword' });
      expect(reference(stored)).toEqual({ name: 'longsword', source: 'phb' });
    });
  });

  test('a member that enters the catalog later is linked by the next run, which then settles', async () => {
    const without = itemSources({ variants: [fixtureRecords.plusOneWeaponXdmg] });
    await runImport(without);
    const linked = async () => childrenOf(await dump(ITEM_TABLES), GROUP).relations.map(row => row.member_item_id !== null);
    expect(await linked()).toEqual([false, true, false]);
    expect(await runImport(without)).toMatchObject({ updated: 0 });

    const result = await runImport();
    expect(keysWith(result, 'updated')).toEqual([GROUP]);
    expect(await linked()).toEqual([true, true, false]);
    expect(await runImport()).toMatchObject({ inserted: 0, updated: 0, unchanged: 27 });
  });

  test('a changed specific refreshes the category of its unchanged family, which counts as updated', async () => {
    const bases = [fixtureRecords.longswordPhb];
    const only = (base: object[]) => itemSources({ items: [], groups: [], bases: base as typeof bases, variants: [fixtureRecords.plusOneWeaponDmg] });
    await runImport(only(bases));
    const category = async () => itemOf(await dump(ITEM_TABLES), FAMILY).category as string | null;
    const right = await category();
    expect(right).toBe('melee weapon');

    // An old category, as an interrupted run leaves it, is put right even when no item changed.
    await set(FAMILY, 'category = NULL');
    expect(keysWith(await runImport(only(bases)), 'updated')).toEqual([FAMILY]);
    expect(await category()).toBe(right);
    expect(await runImport(only(bases))).toMatchObject({ updated: 0, unchanged: 3 });

    // Specifics that disagree leave the family without a category. Here only the specific is out of date.
    const mixed = only([...bases, { name: 'Test Bow', source: 'PHB', edition: 'classic', type: 'R', weapon: true }]);
    const bow = 'specific:+1 weapon|dmg>test bow|phb';
    await runImport(mixed);
    expect(await category()).toBeNull();
    await set(bow, "category = 'melee weapon', official = NULL");
    await set(FAMILY, "category = 'melee weapon'");
    expect(keysWith(await runImport(mixed), 'updated')).toEqual([FAMILY, bow].sort());
    expect(await category()).toBeNull();
    expect(await runImport(mixed)).toMatchObject({ updated: 0, unchanged: 5 });
  });

  test.each([
    { mode: 'skip', familyStatus: 'skipped' },
    { mode: 'insert', familyStatus: 'failed' },
  ] as const)('--mode $mode leaves the row of an existing family alone when it adds a specific', async ({ mode, familyStatus }) => {
    const only = (bases: object[]) => itemSources({
      items: [], groups: [], bases: bases as (typeof fixtureRecords.longswordPhb)[], variants: [fixtureRecords.plusOneWeaponDmg],
    });
    const mixed = only([fixtureRecords.longswordPhb, { name: 'Test Bow', source: 'PHB', edition: 'classic', type: 'R', weapon: true }]);
    await runImport(only([fixtureRecords.longswordPhb]));
    await backdate();
    const family = async () => itemOf(await dump(ITEM_TABLES), FAMILY);
    const before = await family();
    expect(before.category).toBe('melee weapon');

    const result = await runImport(mixed, { mode, continueOnError: true });
    expect(keysWith(result, 'inserted')).toEqual(['base:test bow|phb', 'specific:+1 weapon|dmg>test bow|phb']);
    expect(keysWith(result, familyStatus)).toContain(FAMILY);
    expect(await family()).toEqual(before);

    expect(keysWith(await runImport(mixed), 'updated')).toEqual([FAMILY]);
    expect((await family()).category).toBeNull();
    expect(await writesDuring(() => runImport(mixed))).toMatchObject({ result: { updated: 0, unchanged: 5 }, writes: NO_WRITES });
  });

  test('a failure after the live update rolls the item back whole', async () => {
    await runImport();
    await backdate();
    const before = await dump(ITEM_TABLES);
    const plan = buildItemImportPlan(itemSources());
    const pack = plan.records.find(record => record.importKey === PACK);
    if (!pack) throw new Error('no pack in the plan');
    pack.rarity = 'rare';
    pack.aliases = ['Kit'];
    // The relations are written last, and their quantity is unsigned.
    pack.relations[1].quantity = -1;

    const result = await import5eToolsItems(plan, { revision: REVISION, continueOnError: true });
    expect(keysWith(result, 'failed')).toEqual([PACK]);
    expect(result).toMatchObject({ updated: 0, unchanged: 26, failed: 1 });
    expect(await dump(ITEM_TABLES)).toEqual(before);
  });
});

test('a repeated spell and option import that reports unchanged keeps its child rows', async () => {
  const spell = (name: string) => ({
    name, source: 'XPHB', page: 274, level: 3, school: 'V', time: [{ number: 1, unit: 'action' }],
    range: { type: 'point', distance: { type: 'feet', amount: 150 } }, components: { v: true, s: true },
    duration: [{ type: 'instant' }], entries: ['A bright streak.'], damageInflict: ['fire'], savingThrow: ['dexterity'], alias: [`${name} Bolt`],
  });
  const listLookup = buildSpellListLookup({ xphb: { fireball: { class: { XPHB: { Fighter: true, Warlock: true, Wizard: true } } } } });
  const spells = () => import5eToolsSpells([spell('Fireball'), spell('Spark')], { listLookup, revision: REVISION });
  const options = () => import5eToolsPcCatalog(
    buildPcCatalogImportPlan(pcCatalogFixtureInputs(), createSourceFilter({ only: ['XPHB'] })),
    { revision: REVISION, mode: 'upsert', continueOnError: false },
  );
  const tables = {
    spells: 'id', spell_tags: 'spell_id, tag_type, tag', spell_list_entries: 'spell_id, option_id', spell_list_imports: 'spell_id, option_key',
    pc_catalog_options: 'id', pc_catalog_relations: 'option_id, position',
  };
  expect(await spells()).toMatchObject({ inserted: 2 });
  expect((await options()).inserted).toBeGreaterThan(0);
  // The first repeat may still link what the other import brought in.
  await spells();
  await options();
  const before = await dump(tables);
  expect(Object.keys(before).filter(table => before[table].length === 0)).toEqual([]);

  const spellRepeat = await writesDuring(spells);
  expect(spellRepeat.result).toMatchObject({ inserted: 0, updated: 0, unchanged: 2 });
  const optionRepeat = await writesDuring(options);
  expect(optionRepeat.result).toMatchObject({ inserted: 0, updated: 0, failed: [] });
  expect(await dump(tables)).toEqual(before);
  expect({ spells: spellRepeat.writes, options: optionRepeat.writes }).toEqual({ spells: NO_WRITES, options: NO_WRITES });
});
