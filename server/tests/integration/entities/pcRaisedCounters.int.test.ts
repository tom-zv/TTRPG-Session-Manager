import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcPoolDefinition, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { picks, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// A later feat that changes an earlier feat's counter (EFA pp. 43-44), and a counter that follows the score its feat
// raised (AU p. 32), from the pinned records through the real saves and commands.

const file = join(pinnedData, 'feats.json');
const NAMES = ['Aberrant Dragonmark', 'Greater Aberrant Mark', 'Mark of Healing', 'Greater Mark of Healing', 'Spell Subterfuge'];
const feats = () => (JSON.parse(readFileSync(file, 'utf8')) as { feat: { name: string; source: string }[] }).feat
  .filter(record => NAMES.includes(record.name) && ['EFA', 'AU'].includes(record.source));

async function world(earlier?: Parameters<typeof pinnedWorld>[1]) {
  const made = await pinnedWorld({ feats: feats() }, earlier);
  const { results } = await import5eToolsSpells(['Cure Wounds', 'Lesser Restoration'].map(name => ({
    name, source: 'XPHB', level: 1, school: 'A', time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
    components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
  })));
  expect(results.map(result => result.status)).toEqual(['inserted', 'inserted']);
  const { option: guard } = await made.runeguard();
  await made.save(made.levelTo(await made.read(), guard, 5)).expect(200);

  const run = async (body: object) => (await made.command(body).expect(200)).body as PcSheet;
  const expected = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });
  const take = async (name: string, selections = [] as ReturnType<typeof picks>[]) => {
    const option = await made.option('feat', name);
    return made.saved([made.asks(await made.read(), option, selections)]);
  };
  const drop = async (name: string) => {
    const sheet = await made.read();
    const feature = sheet.build.features.find(entry => entry.name === name)!;
    await made.save({ expectedRevision: sheet.revisions.build, build: withoutFeature(sheet.build, feature.id) }).expect(200);
    return made.read();
  };
  const spend = async (sheet: PcSheet, poolId: string) => run({ kind: 'spendPool', poolId, amount: 1, expected: expected(sheet) });
  const rest = async (sheet: PcSheet, kind: 'short' | 'long') => run({ kind: 'rest', expected: expected(sheet), rest: { kind, completed: true } });
  return { ...made, take, drop, spend, rest };
}

const fortitude = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.label === 'Aberrant Fortitude')!;
const freeUse = (sheet: PcSheet, spell: string) => {
  const id = sheet.build.spellSources.flatMap(source => source.spells).find(entry => entry.name === spell)!.freeUsePoolId;
  const pool = sheet.calculated.pools.find(entry => entry.id === id)!;
  return [pool.capacity, pool.current];
};

describe.skipIf(!existsSync(file))('a counter a later option changes', () => {
  test.each([['Aberrant Dragonmark', 'Greater Aberrant Mark'], ['Greater Aberrant Mark', 'Aberrant Dragonmark']])(
    '%s then %s: Aberrant Fortitude comes back on a Short Rest until Greater Aberrant Mark is removed', async (first, second) => {
    const { take, drop, spend, rest } = await world();
    await take(first);
    let sheet = await take(second);
    sheet = await spend(sheet, fortitude(sheet).id);
    expect([fortitude(sheet).capacity, fortitude(sheet).current]).toEqual([1, 0]);
    sheet = await rest(sheet, 'short');
    expect(fortitude(sheet).current).toBe(1);
    sheet = await drop('Greater Aberrant Mark');
    sheet = await spend(sheet, fortitude(sheet).id);
    sheet = await rest(sheet, 'short');
    expect(fortitude(sheet).current).toBe(0);
    sheet = await rest(sheet, 'long');
    expect(fortitude(sheet).current).toBe(1);
    sheet = await drop('Aberrant Dragonmark');
    expect(sheet.calculated.pools.map(pool => pool.label)).not.toContain('Aberrant Fortitude');
  });

  test("Greater Mark of Healing makes the mark's free Cure Wounds the Proficiency Bonus and gives the one use back", async () => {
    const { take, drop, spend, rest } = await world();
    let sheet = await take('Mark of Healing', [picks('spellcasting-ability', ['wis', 'Wisdom'])]);
    expect([freeUse(sheet, 'Cure Wounds'), freeUse(sheet, 'Lesser Restoration')]).toEqual([[1, 1], [1, 1]]);
    sheet = await take('Greater Mark of Healing', [picks('ability-1', ['wis', 'Wisdom'])]);
    // Level 5: +3, never one more for the use the mark already had. Lesser Restoration keeps its own one.
    expect([freeUse(sheet, 'Cure Wounds'), freeUse(sheet, 'Lesser Restoration')]).toEqual([[3, 3], [1, 1]]);
    const id = sheet.build.spellSources.flatMap(source => source.spells).find(entry => entry.name === 'Cure Wounds')!.freeUsePoolId!;
    sheet = await spend(sheet, id);
    sheet = await spend(sheet, id);
    sheet = await spend(sheet, id);
    expect(freeUse(sheet, 'Cure Wounds')).toEqual([3, 0]);
    sheet = await drop('Greater Mark of Healing');
    expect(freeUse(sheet, 'Cure Wounds')).toEqual([1, 0]);
    sheet = await rest(sheet, 'long');
    expect(freeUse(sheet, 'Cure Wounds')).toEqual([1, 1]);
  });

  test("a character who holds the mark before the import gets the new maximum by updating the later feat", async () => {
    const made = await world({ 'feat:greater mark of healing|efa': { metadata: {} } });
    await made.take('Mark of Healing', [picks('spellcasting-ability', ['wis', 'Wisdom'])]);
    let sheet = await made.take('Greater Mark of Healing');
    expect(freeUse(sheet, 'Cure Wounds')).toEqual([1, 1]);
    await made.load({ feats: feats() });
    const feature = sheet.build.features.find(entry => entry.name === 'Greater Mark of Healing')!;
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: sheet.revisions.build } }).expect(200);
    sheet = await made.read();
    expect(freeUse(sheet, 'Cure Wounds')).toEqual([3, 3]);
  });

  test("a renamed mark keeps its raise after its own Update and after one of the later feat (C14-2-R5)", async () => {
    const made = await world();
    const { take, read, command, option, edit, load } = made;
    await take('Mark of Healing', [picks('spellcasting-ability', ['wis', 'Wisdom'])]);
    let sheet = await take('Greater Mark of Healing', [picks('ability-1', ['wis', 'Wisdom'])]);
    const [mark, greater] = ['Mark of Healing', 'Greater Mark of Healing'].map(name => sheet.build.features.find(entry => entry.name === name)!.id);
    const update = async (id: string) => {
      await command({ kind: 'refreshOrigin', originRef: `feature:${id}`, expected: { build: (await read()).revisions.build } }).expect(200);
      return read();
    };
    await edit((await option('feat', 'Mark of Healing')).id, { name: 'Mark of Mending' });
    expect(freeUse(await read(), 'Cure Wounds')).toEqual([3, 3]);
    sheet = await update(mark);
    expect(sheet.build.features.find(entry => entry.id === mark)?.name).toBe('Mark of Mending');
    expect([freeUse(sheet, 'Cure Wounds'), freeUse(sheet, 'Lesser Restoration')]).toEqual([[3, 3], [1, 1]]);
    await load({ feats: feats() });
    sheet = await update(greater);
    expect(freeUse(sheet, 'Cure Wounds')).toEqual([3, 3]);
  });

  test('Spell Subterfuge has as many uses as the modifier of the score it raised, and follows that score', async () => {
    const { take, read, save } = await world();
    const before = await read();
    await save({ expectedRevision: before.revisions.build, build: before.build, entity: { abilityScores: { ...before.entity.abilityScores, int: 15 } } }).expect(200);
    let sheet = await take('Spell Subterfuge', [picks('ability-1', ['int', 'Intelligence'])]);
    const uses = (of: PcSheet) => of.calculated.pools.find(pool => pool.label === 'Spell Subterfuge')?.capacity;
    expect([sheet.entity.abilityScores.int, uses(sheet)]).toEqual([16, 3]);
    for (const [score, amount] of [[18, 4], [9, 0]]) {
      await save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { abilityScores: { ...sheet.entity.abilityScores, int: score } } }).expect(200);
      sheet = await read();
      expect(uses(sheet)).toBe(amount);
    }
  });

  test('a maximum and a recovery the player set stay as set beside the rule', async () => {
    const { take, spend, rest, read, save } = await world();
    const configure = async (label: string, change: (pool: PcPoolDefinition) => PcPoolDefinition) => {
      const sheet = await read();
      await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, pools: sheet.build.pools.map(pool => pool.label === label ? change(pool) : pool) } }).expect(200);
      return read();
    };
    await take('Spell Subterfuge', [picks('ability-1', ['wis', 'Wisdom'])]);
    let sheet = await configure('Spell Subterfuge', ({ scaling: _, ...pool }) => ({ ...pool, capacity: 5 }));
    expect(sheet.calculated.pools.find(pool => pool.label === 'Spell Subterfuge')?.capacity).toBe(5);

    await take('Aberrant Dragonmark');
    await take('Greater Aberrant Mark');
    // What Configure uses stores for "Dawn".
    sheet = await configure('Aberrant Fortitude', pool => ({ ...pool, recovery: [{ on: 'dawn', kind: 'manual' }] }));
    expect(fortitude(sheet).recovery).toEqual([{ on: 'dawn', kind: 'manual' }]);
    sheet = await rest(await spend(sheet, fortitude(sheet).id), 'short');
    expect(fortitude(sheet).current).toBe(0);
  });
});
