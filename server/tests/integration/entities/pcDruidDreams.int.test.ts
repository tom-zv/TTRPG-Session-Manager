import { existsSync } from 'node:fs';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcSheet, PcSpellId } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { applyPcSheetCommand } from 'shared/domain/encounters/dnd5e/pcResources.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));

async function world(book: 'XPHB' | 'WoW', circle = 'dreams') {
  const app = await pinnedWorld({ classFile: pinnedClasses(
    ['druid', 'XPHB', 'Dreams|XGE', 'Shepherd|XGE'], ['druid', 'WoW'], ['druid', 'PHB', 'Dreams|XGE', 'Shepherd|XGE'],
  ) });
  const incoming = [['Speak with Animals', 1], ['Find Familiar', 1], ['Scrying', 5], ['Dream', 5], ['Teleportation Circle', 5]] as const;
  const { results } = await import5eToolsSpells(incoming.flatMap(([name, level]) => (level === 5 ? ['PHB', 'XPHB'] : ['XPHB']).map(source => ({
    name, level, source, school: 'D', time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
    components: { v: true }, duration: [{ type: 'instant' }], entries: ['Spell.'],
  }))));
  expect(results.every(result => result.status === 'inserted')).toBe(true);
  const option = async (key: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', [key]);
    if (!rows.length) throw new Error(key);
    return app.detail((rows[0] as { id: number }).id);
  };
  const druid = await option(`class:druid|${book.toLowerCase()}`);
  const subclass = await option(`subclass:${circle}|druid|xphb|xge`);
  const walker = await app.option('subclassFeature', 'Walker in Dreams');
  expect(walker.parent?.id).not.toBe(subclass.id);
  const options = new Map<number, PcCatalogOptionDetail>([[druid.id, druid], [subclass.id, subclass]]);
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
    previewAcquire(input: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object,
      catalog: { options: Map<number, PcCatalogOptionDetail>; failed: Set<number> }): { requests: PcAcquireRequest[]; needed: number[] };
  };
  const preview = async (level: number) => {
    const sheet = await app.read();
    const entry = sheet.build.classes[0] ?? { id: ID, hitDie: 8, origin: pcBuildOrigin(druid), subclass: pcBuildOrigin(subclass) };
    const build = { ...sheet.build, startingClassId: ID, classes: [{ ...entry, level }],
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) };
    for (;;) {
      const choices = previewAcquire({ build, entity: sheet.entity, previous: sheet.build },
        [druid, subclass].map(({ id }) => ({ optionId: id, classId: ID, classLevel: level })),
        { ticks: {}, choices: {} }, { options, failed: new Set() });
      const missing = choices.needed.filter(id => !options.has(id));
      if (!missing.length) return { expectedRevision: sheet.revisions.build, build, acquire: choices.requests };
      for (const target of await Promise.all(missing.map(id => app.detail(id)))) options.set(target.id, target);
    }
  };
  const level = async (to: number) => {
    const result = await app.save(await preview(to));
    if (result.status !== 200) throw new Error(JSON.stringify(result.body.details ?? result.body));
    return app.read();
  };
  const rest = async (sheet: PcSheet, spellId?: PcSpellId, hasDestination?: boolean) => {
    const result = await app.command({ kind: 'rest', expected: sheet.revisions, rest: spellId
      ? { kind: 'short', completed: true, walkerInDreams: { spellId, hasDestination } } : { kind: 'long', completed: true } });
    if (result.status !== 200) throw new Error(JSON.stringify(result.body.details ?? result.body));
    return app.read();
  };
  return { ...app, preview, level, rest, walker, options };
}

const spells = (sheet: PcSheet) => sheet.calculated.spells.filter(spell => spell.druidGrant === 'dreams');
const left = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.id === spells(sheet)[0]?.rights?.poolId)?.current;

describe.skipIf(!existsSync(pinnedData))('the original XGE feature reached through the revised Druid progression', () => {
  test.each(['XPHB', 'WoW'] as const)('the %s Druid takes Walker in Dreams at 14 and shares a single rest-only use', async book => {
    const app = await world(book);
    const lower = await app.level(13);
    expect(spells(lower)).toHaveLength(0);
    const request = (await app.preview(14)).acquire.find(row => row.optionId === app.walker.id)!;
    expect(request).toBeDefined();
    await app.send([{ ...request, classLevel: 13 }]).then(result => expect(result.status).toBe(400));
    const gained = await app.level(14);
    const rows = spells(gained);
    expect(gained.build.spellSources.flatMap(source => source.spells).filter(spell => spell.level === 5).map(spell => spell.source))
      .toEqual(['XPHB', 'XPHB', 'XPHB']);
    expect(rows.map(row => row.name.toLowerCase()).sort()).toEqual(['dream', 'scrying', 'teleportation circle']);
    expect(new Set(rows.map(row => row.rights?.poolId)).size).toBe(1);
    expect(left(gained)).toBe(1);
    const portal = rows.find(row => row.name.toLowerCase() === 'teleportation circle')!;
    const attempt = (hasDestination: boolean) => applyPcSheetCommand(gained, { kind: 'rest', expected: gained.revisions,
      rest: { kind: 'short', completed: true, walkerInDreams: { spellId: portal.id, hasDestination } } });
    expect(attempt(false)).not.toHaveProperty('change.castsSpell');
    expect(attempt(true)).toMatchObject({ change: { castsSpell: true } });
    await app.command({ kind: 'cast', expected: gained.revisions, sourceId: portal.sourceId, spellId: portal.id,
      payment: { kind: 'freeUse', poolId: portal.rights!.poolId! } }).expect(409);
    let sheet = await app.rest(gained, portal.id, false);
    expect(left(sheet)).toBe(1);
    for (const spell of rows) {
      sheet = await app.rest(sheet, spell.id, spell === portal ? true : undefined);
      expect(left(sheet)).toBe(0);
      expect(sheet.calculated.pools.filter(p => p.kind === 'slot').every(p => p.spent === 0)).toBe(true);
      await app.command({ kind: 'rest', expected: sheet.revisions,
        rest: { kind: 'short', completed: true, walkerInDreams: { spellId: portal.id, hasDestination: true } } }).expect(409);
      sheet = await app.rest(sheet);
      expect(left(sheet)).toBe(1);
    }
    const undone = await app.undo(14, [...app.options.values()]);
    expect(spells(undone)).toHaveLength(0);
    expect(undone.calculated.pools.some(pool => pool.id === portal.rights?.poolId)).toBe(false);
    expect(spells(await app.level(14))).toHaveLength(3);
  });

  test('a different circle cannot import Walker in Dreams', async () => {
    const app = await world('XPHB', 'shepherd');
    const sheet = await app.level(14);
    await app.send([app.asks(sheet, app.walker)]).then(result => expect(result.status).toBe(400));
    expect(spells(await app.read())).toHaveLength(0);
  });
});
