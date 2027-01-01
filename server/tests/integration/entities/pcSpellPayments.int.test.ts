import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcBuild, PcClassId, PcSheet, PcSpellSource } from 'shared/DTO/pcSheets/types.js';
import { pcLostBenefits, pcLostCounters } from 'shared/domain/encounters/dnd5e/pcAcquire/lineageLosses.js';
import { refreshPcOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID, previewClassRules, setup } from '../../support/pcAcquireSetup.js';

// Records shaped like the pinned ones. `old` is what the importer made of them before: a resource name no rule
// expects leaves a class list to the ordinary walker, and a lineage without its slot sentence takes no slot.
const abilities = { choose: ['int', 'wis', 'cha'] };
const SLOTS = 'You can also cast the spell using any spell slots you have of the appropriate level.';
const inputs = (old: boolean) => ({
  classFiles: [{ file: 'class/test.json', data: { class: [
    { name: 'Wizard', source: 'XPHB', hd: { number: 1, faces: 6 }, casterProgression: 'full', spellcastingAbility: 'int',
      preparedSpellsProgression: [4, 5, 6, 7, 9] },
    { name: 'Paladin', source: 'XPHB', hd: { number: 1, faces: 10 }, casterProgression: '1/2', spellcastingAbility: 'cha',
      preparedSpellsProgression: [2, 3, 4, 5, 6],
      additionalSpells: [{ ...(old ? { resourceName: 'old' } : {}), prepared: { 2: ['divine smite|xphb'], 5: ['find steed|xphb'] } }] },
    { name: 'Bard', source: 'XPHB', hd: { number: 1, faces: 8 }, casterProgression: 'full', spellcastingAbility: 'cha',
      preparedSpellsProgression: [4, 5, 6, 7, 9, 10] },
  ], subclass: [{ name: 'College of the Moon', shortName: 'Moon', source: 'FRHoF', className: 'Bard', classSource: 'XPHB',
    additionalSpells: [{ ...(old ? { resourceName: 'old' } : {}), prepared: { 6: { daily: { '1e': ['moonbeam|xphb'] } } } }] }] } }],
  races: { race: [{ name: 'Elf', source: 'XPHB' }], subrace: [{ name: 'Drow Lineage', source: 'XPHB', raceName: 'Elf', raceSource: 'XPHB',
    entries: [old ? 'You always have these spells prepared.' : SLOTS],
    additionalSpells: [{ ability: abilities, known: { 1: ['dancing lights|xphb'] },
      innate: { 3: { daily: { 1: ['faerie fire|xphb'] } }, 5: { daily: { 1: ['darkness|xphb'] } } } }] }] },
  optionalFeatures: { optionalfeature: [{ name: 'Thief of Five Fates', source: 'PHB', featureType: ['EI'],
    entries: ['You can cast bane once using a warlock spell slot.'],
    additionalSpells: [{ innate: { _: { daily: { '1e': ['bane'] } } } }] }] },
  feats: { feat: [] }, backgrounds: { background: [] },
});

const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });

async function catalog() {
  const made = await setup();
  const load = async (old: boolean) => {
    const plan = buildPcCatalogImportPlan(inputs(old), createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    await import5eToolsPcCatalog(plan, { revision: old ? 'old' : 'printed', mode: 'upsert', continueOnError: false });
  };
  await load(true);
  const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, name FROM pc_catalog_options');
  const option = (name: string) => made.detail(rows.find(row => row.name === name)!.id as number);
  const { results } = await import5eToolsSpells(([
    ['Dancing Lights', 0, 'XPHB'], ['Faerie Fire', 1, 'XPHB'], ['Darkness', 2, 'XPHB'], ['Divine Smite', 1, 'XPHB'], ['Find Steed', 2, 'XPHB'], ['Bane', 1, 'PHB'], ['Moonbeam', 2, 'XPHB'],
  ] as const).map(([name, level, source]) => ({
    name, source, level, school: 'V', time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
    components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
  })));
  expect(results.map(result => result.status)).toEqual(results.map(() => 'inserted'));

  const run = async (body: object) => (await made.command(body).expect(200)).body as PcSheet;
  const spell = (sheet: PcSheet, name: string) => sheet.build.spellSources.flatMap(source =>
    source.spells.map(row => ({ ...row, sourceId: source.id }))).find(row => row.name === name && row.id !== 'my-copy')!;
  const castBody = (sheet: PcSheet, name: string, slot?: string) => {
    const { id: spellId, sourceId, freeUsePoolId } = spell(sheet, name);
    return { kind: 'cast', spellId, sourceId, expected: expected(sheet),
      payment: slot ? { kind: 'slot', poolId: slot } : { kind: 'freeUse', poolId: freeUsePoolId } };
  };
  const left = (sheet: PcSheet, poolId: string) => sheet.calculated.pools.find(pool => pool.id === poolId)?.current;
  const free = (sheet: PcSheet, name: string) => left(sheet, spell(sheet, name).freeUsePoolId!);
  const rest = (sheet: PcSheet, kind: 'short' | 'long') => run({ kind: 'rest', expected: expected(sheet), rest: { kind, completed: true } });
  const refresh = (sheet: PcSheet, originRef: string) => run({ kind: 'refreshOrigin', originRef, expected: { build: sheet.revisions.build } });
  const lines = (option: PcCatalogOptionDetail, build: PcBuild, level: number, classId?: PcClassId) =>
    resolveAcquirePlan(option, { build, characterLevel: level, classId }).lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked)
      .map(line => line.key);
  return { ...made, load, option, run, spell, castBody, left, free, rest, refresh, lines };
}

/** A copy of a granted spell the player typed in, on a source of their own. */
const withOwnCopy = (build: PcBuild, name: string, level: number): PcBuild => ({
  ...build, spellSources: [...build.spellSources,
    { id: 'mine', origin: { name: 'Notes' }, spells: [{ id: 'my-copy', name, level, availability: 'alwaysPrepared' }] } as PcSpellSource],
});
const ownCopy = (sheet: PcSheet) => sheet.build.spellSources.find(source => source.id === 'mine')?.spells;

describe('granted spells pay the printed way', () => {
  test('a Drow Wizard 5 casts Faerie Fire free and then with a slot, after Update only', async () => {
    const made = await catalog();
    const { read, save, command, load, option, run, spell, castBody, left, free, rest, refresh, levelTo } = made;
    const [wizard, elf, drow] = [await option('Wizard'), await option('Elf'), await option('Drow Lineage')];
    const request = levelTo(await read(), wizard, 5);
    const build = { ...request.build, species: pcBuildOrigin(elf) };
    const lineage = [{ key: 'lineage', selections: [{ key: `new-${drow.id}`, label: drow.name, catalogId: drow.id }] }];
    const keys = resolveAcquirePlan(elf, { build, characterLevel: 5, selections: lineage }).lines.filter(line => line.apply && !line.unticked).map(line => line.key);
    let sheet = (await save({ ...request, build, acquire: [...request.acquire, { optionId: elf.id, selections: lineage, keys }] }).expect(200)).body as PcSheet;
    const feature = sheet.build.features.find(row => row.source.catalogId === drow.id)!;
    const ability = [{ key: 'spellcasting-ability', selections: [{ key: 'wis', label: 'Wisdom' }] }];
    const grants = resolveAcquirePlan(drow, { build: sheet.build, entity: sheet.entity, characterLevel: 5, featureId: feature.id, selections: ability })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    sheet = (await save({ build: sheet.build, expectedRevision: sheet.revisions.build,
      acquire: [{ optionId: drow.id, featureId: feature.id, selections: ability, keys: grants }] }).expect(200)).body as PcSheet;
    sheet = (await save({ build: withOwnCopy(sheet.build, 'Faerie Fire', 1), expectedRevision: sheet.revisions.build }).expect(200)).body as PcSheet;
    expect(spell(sheet, 'Faerie Fire')).toMatchObject({ withSlot: false });
    sheet = await run(castBody(sheet, 'Faerie Fire'));
    await command(castBody(sheet, 'Faerie Fire', 'slot:3')).expect(409);
    const held = sheet;

    await load(false);
    const resaved = (await save({ build: held.build, expectedRevision: held.revisions.build }).expect(200)).body as PcSheet;
    expect(resaved.build).toEqual(held.build);
    expect(resaved.play.spent).toEqual(held.play.spent);
    sheet = await refresh(resaved, `feature:${feature.id}`);
    const before = spell(held, 'Faerie Fire');
    // Same row, same pool, same answers; only the slot route is new.
    expect(spell(sheet, 'Faerie Fire')).toEqual({ ...before, withSlot: true });
    expect(sheet.build.features.map(row => row.choices)).toEqual(held.build.features.map(row => row.choices));
    expect(sheet.build.pools.map(pool => pool.id)).toEqual(held.build.pools.map(pool => pool.id));
    expect(ownCopy(sheet)).toEqual(ownCopy(held));
    expect(sheet.play.spent).toEqual(held.play.spent);
    expect(free(sheet, 'Faerie Fire')).toBe(0);

    await command(castBody(sheet, 'Faerie Fire')).expect(409);
    sheet = await run(castBody(sheet, 'Faerie Fire', 'slot:3'));
    expect([free(sheet, 'Faerie Fire'), left(sheet, 'slot:3')]).toEqual([0, 1]);
    sheet = await rest(sheet, 'long');
    expect([free(sheet, 'Faerie Fire'), left(sheet, 'slot:3')]).toEqual([1, 2]);

    const freeUse = spell(sheet, 'Faerie Fire').freeUsePoolId!;
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 3 }, new Map([wizard, elf, drow].map(row => [row.id, row])));
    sheet = (await save({ build: undo.build, entity: undo.entity, expectedRevision: sheet.revisions.build }).expect(200)).body as PcSheet;
    expect(spell(sheet, 'Faerie Fire')).toBeUndefined();
    expect(sheet.build.pools.map(pool => pool.id)).not.toContain(freeUse);
    expect(ownCopy(sheet)).toEqual(ownCopy(held));
  });

  test('a Paladin 5 gets one free Divine Smite and one free Find Steed, apart', async () => {
    const made = await catalog();
    const { read, save, command, load, option, run, spell, castBody, left, free, rest, refresh, levelTo } = made;
    const paladin = await option('Paladin');
    let sheet = (await save(levelTo(await read(), paladin, 5)).expect(200)).body as PcSheet;
    expect([spell(sheet, 'Divine Smite').freeUsePoolId, spell(sheet, 'Find Steed').freeUsePoolId]).toEqual([undefined, undefined]);
    sheet = (await save({ build: withOwnCopy(sheet.build, 'Find Steed', 2), expectedRevision: sheet.revisions.build }).expect(200)).body as PcSheet;
    sheet = await run(castBody(sheet, 'Divine Smite', 'slot:1'));
    const held = sheet;

    await load(false);
    const resaved = (await save({ build: held.build, expectedRevision: held.revisions.build }).expect(200)).body as PcSheet;
    expect(resaved.build).toEqual(held.build);
    sheet = await refresh(resaved, `class:${ID}`);
    expect(spell(sheet, 'Divine Smite').id).toBe(spell(held, 'Divine Smite').id);
    expect(spell(sheet, 'Find Steed').id).toBe(spell(held, 'Find Steed').id);
    expect(spell(sheet, 'Divine Smite').freeUsePoolId).not.toBe(spell(sheet, 'Find Steed').freeUsePoolId);
    expect(ownCopy(sheet)).toEqual(ownCopy(held));
    expect(sheet.play.spent).toEqual(held.play.spent);

    sheet = await run(castBody(sheet, 'Divine Smite'));
    expect([free(sheet, 'Divine Smite'), free(sheet, 'Find Steed')]).toEqual([0, 1]);
    await command(castBody(sheet, 'Divine Smite')).expect(409);
    sheet = await run(castBody(sheet, 'Find Steed'));
    sheet = await run(castBody(sheet, 'Find Steed', 'slot:2'));
    sheet = await rest(sheet, 'short');
    expect([free(sheet, 'Divine Smite'), free(sheet, 'Find Steed')]).toEqual([0, 0]);
    sheet = await rest(sheet, 'long');
    expect([free(sheet, 'Divine Smite'), free(sheet, 'Find Steed'), left(sheet, 'slot:2')]).toEqual([1, 1, 2]);
  });

  test('a Moon bard loses the free Moonbeam the book never gave on Update, and keeps the spell', async () => {
    const made = await catalog();
    const { read, save, load, option, run, spell, castBody, free, refresh, lines, levelTo } = made;
    const [bard, moon] = [await option('Bard'), await option('College of the Moon')];
    const request = levelTo(await read(), bard, 6);
    request.build.classes[0].subclass = pcBuildOrigin(moon);
    let sheet = (await save({ ...request, acquire: [...request.acquire, { optionId: moon.id, classId: ID, keys: lines(moon, previewClassRules(request.build, bard), 6, ID) }] })
      .expect(200)).body as PcSheet;
    sheet = (await save({ build: withOwnCopy(sheet.build, 'Moonbeam', 2), expectedRevision: sheet.revisions.build }).expect(200)).body as PcSheet;
    sheet = await run(castBody(sheet, 'Moonbeam'));
    expect(free(sheet, 'Moonbeam')).toBe(0);
    const before = spell(sheet, 'Moonbeam');
    const held = sheet;

    await load(false);
    // The review names the counter from the client's own refresh, as the server then takes it.
    const reviewed = refreshPcOrigin(held.build, `subclass:${ID}`, await option('College of the Moon'))!;
    sheet = await refresh(held, `subclass:${ID}`);
    expect([pcLostCounters(held.build, reviewed), pcLostBenefits(held, sheet)]).toEqual([[{ name: 'Moonbeam counter', free: true }], ['Moonbeam counter']]);
    expect(spell(sheet, 'Moonbeam')).toMatchObject({ id: before.id });
    expect(spell(sheet, 'Moonbeam').freeUsePoolId).toBeUndefined();
    expect(sheet.build.pools.map(pool => pool.id)).not.toContain(before.freeUsePoolId);
    expect(ownCopy(sheet)).toEqual(ownCopy(held));
    await run(castBody(sheet, 'Moonbeam', 'slot:2'));
  });

  test('a 2014 invocation that needs a Pact Magic slot is no free cast for a Wizard, whose slots do not pay either', async () => {
    const made = await catalog();
    const { read, save, command, load, option, spell, castBody, free, lines, levelTo } = made;
    await load(false);
    const [wizard, thief] = [await option('Wizard'), await option('Thief of Five Fates')];
    const request = levelTo(await read(), wizard, 5);
    const sheet = (await save({ ...request, acquire: [...request.acquire, { optionId: thief.id, keys: lines(thief, request.build, 5) }] })
      .expect(200)).body as PcSheet;
    expect(spell(sheet, 'Bane')).toMatchObject({ withSlot: false, binding: { kind: 'pactSlot' } });
    await command(castBody(sheet, 'Bane', 'slot:1')).expect(409);
    await command(castBody(sheet, 'Bane')).expect(409);
    expect(free(await read(), 'Bane')).toBe(1);
  });
});
