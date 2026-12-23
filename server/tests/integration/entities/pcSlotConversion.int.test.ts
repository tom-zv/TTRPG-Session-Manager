import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcPlayState, PcPoolId, PcRestKind, PcSheet, PcSheetCommand } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { previewPcSheetCommand } from 'shared/domain/encounters/dnd5e/pcResources.js';
import { pcSlotConversion } from 'shared/domain/encounters/dnd5e/pcSlotConversion.js';
import { dnd5ePool } from 'src/db.js';
import { createPlayer } from '../../support/factories.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// Spell slots into points and back (Font of Magic, Flexible Casting, Mystic Focus, Arcane Dabbler) from the pinned 5etools files: taken
// as the client's build preview sends them, then converted, each command compared with the client's own prediction. Needs
// the importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.
const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL('../../../.cache/5etools', import.meta.url)),
  '01b77a4f43acd1de2822250d1046f1a4d83334ec', 'data', 'class');
type ClassFile = Record<string, { name: string; source: string; shortName?: string; subclassShortName?: string }[]>;
/** The class files as one, with only the named subclasses. */
const classFile = (names: string[], subclasses: string[] = []): ClassFile => {
  const files = names.map(name => JSON.parse(readFileSync(join(data, `class-${name}.json`), 'utf8')) as ClassFile);
  const all = (field: string) => files.flatMap(file => file[field] ?? []);
  return { class: all('class'), classFeature: all('classFeature'), subclass: all('subclass').filter(entry => subclasses.includes(entry.shortName!)),
    subclassFeature: all('subclassFeature').filter(entry => subclasses.includes(entry.subclassShortName!)) };
};

const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
// The preview reads two components' modules for a word each.
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type PreviewAcquire = (base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }) => { requests: PcAcquireRequest[] };

const SORCERER = 'class:sorcerer|xphb';
const SORCERER_2014 = 'class:sorcerer|phb';
type Level = { id: PcClassId; key: string; subclass?: string; level: number };
type Convert = Extract<PcSheetCommand, { kind: 'convertSlot' }>;
type WithoutExpected<T> = T extends unknown ? Omit<T, 'expected'> : never;

async function world(names: string[], subclasses: string[] = [], earlier?: Parameters<typeof pinnedWorld>[1]) {
  const records = { classFile: classFile(names, subclasses) };
  const made = await pinnedWorld(records, earlier);
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const catalog = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, import_key FROM dnd5e.pc_catalog_options');
    const details = await Promise.all((rows as { id: number }[]).map(({ id }) => made.detail(id)));
    return { options: new Map(details.map(detail => [detail.id, detail])), byKey: new Map(rows.map((row, index) => [row.import_key as string, details[index]])) };
  };
  /** Levels the character to these classes as the client's preview sends it. No choice is answered and no spell taken. */
  const levels = async (...wanted: Level[]) => {
    const { options, byKey } = await catalog();
    const sheet = await made.read();
    const option = (key: string) => {
      const found = byKey.get(key);
      if (!found) throw new Error(`Missing ${key}`);
      return found;
    };
    const build: PcBuild = { ...sheet.build, startingClassId: wanted[0].id,
      classes: wanted.map(({ id, key, subclass, level }) => ({ ...sheet.build.classes.find(entry => entry.id === id) ?? { id, origin: pcBuildOrigin(option(key)), hitDie: 8 as const }, level,
        ...(subclass ? { subclass: pcBuildOrigin(option(subclass)) } : {}) })),
      levels: wanted.flatMap(({ id, level }) => Array.from({ length: level }, () => id)).map((classId, index) => ({ level: index + 1, classId, spells: [] })) };
    const items = wanted.flatMap(({ id, key, subclass, level }) => [key, ...(subclass ? [subclass] : [])].map(name => ({ optionId: option(name).id, classId: id, classLevel: level })));
    const { requests } = previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, items, { ticks: {}, choices: {} }, { options, failed: new Set() });
    const response = await made.save({ expectedRevision: sheet.revisions.build, build, acquire: requests
      .map(request => ({ ...request, keys: request.keys.filter(key => !/:spell(?:Source)?:/.test(key)) })).filter(request => request.keys.length > 0) });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  const pointsId = (sheet: PcSheet) => sheet.build.pools.find(pool => ['sorcery-points', 'focus-points', 'psi-points'].includes(pool.resourceKey!))!.id;
  const count = (sheet: PcSheet, id: string) => {
    const pool = sheet.calculated.pools.find(entry => entry.id === id);
    return pool && `${pool.current}/${pool.capacity}`;
  };
  const now = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  /** Runs a command on the sheet as last read; the answer and a fresh read both hold what the client predicted. */
  const run = async (body: WithoutExpected<PcSheetCommand>, token = made.owner.token) => {
    const before = await made.read(token);
    const request = { ...body, expected: now(before) } as Convert;
    const predicted = previewPcSheetCommand(before, request);
    if (!predicted.ok) throw new Error(JSON.stringify(predicted.issue));
    const answer = (await made.command(request, token).expect(200)).body as PcSheet;
    const after = await made.read(token);
    expect(answer.play).toEqual(predicted.change.play ?? before.play);
    expect([after.play, after.calculated.pools]).toEqual([answer.play, answer.calculated.pools]);
    return after;
  };
  /** Refused by the prediction and by the server alike, with nothing moved. */
  const refused = async (body: WithoutExpected<PcSheetCommand>) => {
    const before = await made.read();
    const request = { ...body, expected: now(before) } as Convert;
    const predicted = previewPcSheetCommand(before, request);
    const answer = await made.command(request).expect(409);
    expect((await made.read()).play).toEqual(before.play);
    if (predicted.ok || !('reason' in predicted.issue)) throw new Error('The client did not foresee the refusal.');
    expect(answer.body).toMatchObject({ reason: predicted.issue.reason });
    return predicted.issue.reason;
  };
  const toSlot = async (level: number) => ({ kind: 'convertSlot', poolId: pointsId(await made.read()), slotPoolId: `slot:${level}`, gain: 'slot' }) as const;
  const toPoints = async (slotPoolId: PcPoolId) => ({ kind: 'convertSlot', poolId: pointsId(await made.read()), slotPoolId, gain: 'points' }) as const;
  const spend = (poolId: PcPoolId, amount: number) => run({ kind: 'spendPool', poolId, amount });
  const rest = (kind: PcRestKind) => run({ kind: 'rest', rest: { kind, completed: true } });
  const undoTo = async (fromLevel: number) => {
    const sheet = await made.read();
    const { build, entity } = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel }, (await catalog()).options);
    await made.save({ expectedRevision: sheet.revisions.build, build, entity }).expect(200);
    return made.read();
  };
  const storedPlay = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT play, play_revision FROM dnd5e.pc_sheets WHERE entity_id = ?', [made.id]);
    return rows[0] as { play: PcPlayState; play_revision: number };
  };
  const storePlay = async (play: object) => {
    const { play_revision } = await storedPlay();
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET play = ?, play_revision = ? WHERE entity_id = ?', [JSON.stringify(play), play_revision + 1, made.id]);
  };
  const sorcerer = (level: number, key = SORCERER): Level => ({ id: 's' as PcClassId, key, level });
  return { ...made, records, catalog, levels, pointsId, count, now, run, refused, toSlot, toPoints, spend, rest, undoTo, storedPlay, storePlay, sorcerer };
}

describe.skipIf(!existsSync(data))('spell slots into points and back', () => {
  test('a Sorcerer 5 makes level 1 slots with none spent, casts them, and keeps them until a Long Rest', async () => {
    const { levels, sorcerer, run, toSlot, count, pointsId, rest, read, save, storedPlay } = await world(['sorcerer']);
    let sheet = await levels(sorcerer(5));
    const points = pointsId(sheet);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, spellSources: [{ id: 'own', origin: { name: 'Notes' }, classId: 's', ability: 'cha',
      spells: [{ id: 'bolt', name: 'Witch Bolt', level: 1, availability: 'alwaysPrepared' }] }] } }).expect(200);
    sheet = await run(await toSlot(1));
    expect([count(sheet, 'slot:1'), count(sheet, points)]).toEqual(['5/5', '3/5']);
    sheet = await run({ kind: 'cast', sourceId: 'own', spellId: 'bolt', payment: { kind: 'slot', poolId: 'slot:1' } } as WithoutExpected<PcSheetCommand>);
    expect(count(sheet, 'slot:1')).toBe('4/5');
    await run(await toSlot(1));
    sheet = await read();
    expect([count(sheet, 'slot:1'), count(sheet, points)]).toEqual(['5/6', '1/5']);
    expect((await storedPlay()).play.createdSlots).toEqual({ 'slot:1': 2 });
    sheet = await rest('short');
    expect(count(sheet, 'slot:1')).toBe('5/6');
    sheet = await rest('long');
    expect([count(sheet, 'slot:1'), count(sheet, points)]).toEqual(['4/4', '5/5']);
    expect((await storedPlay()).play).not.toHaveProperty('createdSlots');
  });

  test('from 2024 a Sorcerer 2 makes no level 2 slot and a Sorcerer 3 does', async () => {
    const { levels, sorcerer, run, refused, toSlot, count, pointsId } = await world(['sorcerer']);
    await levels(sorcerer(2));
    expect(await refused(await toSlot(2))).toBe('eligibility');
    await levels(sorcerer(3));
    const sheet = await run(await toSlot(2));
    expect([count(sheet, 'slot:2'), count(sheet, pointsId(sheet))]).toEqual(['3/3', '0/3']);
  });

  test("a slot gives its level in points up to the maximum, and none when full", async () => {
    const { levels, sorcerer, run, refused, toPoints, count, pointsId, spend } = await world(['sorcerer']);
    const points = pointsId(await levels(sorcerer(5)));
    expect(await refused(await toPoints('slot:3'))).toBe('resource');
    await spend(points, 5);
    let sheet = await run(await toPoints('slot:3'));
    expect([count(sheet, 'slot:3'), count(sheet, points)]).toEqual(['1/2', '3/5']);
    sheet = await run(await toPoints('slot:3'));
    expect([count(sheet, 'slot:3'), count(sheet, points)]).toEqual(['0/2', '5/5']);
    expect(await refused(await toPoints('slot:3'))).toBe('resource');
  });

  test('a 2014 Sorcerer 7 makes the level 5 slot it has no slots of, gone after a Long Rest', async () => {
    const { levels, sorcerer, run, toSlot, count, pointsId, rest, spend } = await world(['sorcerer']);
    const start = await levels(sorcerer(7, SORCERER_2014));
    expect([count(start, 'slot:4'), count(start, 'slot:5')]).toEqual(['1/1', undefined]);
    let sheet = await run(await toSlot(5));
    expect([count(sheet, 'slot:5'), count(sheet, pointsId(sheet))]).toEqual(['1/1', '0/7']);
    sheet = await spend('slot:5', 1);
    expect(count(sheet, 'slot:5')).toBe('0/1');
    expect(count(await rest('short'), 'slot:5')).toBe('0/1');
    expect(count(await rest('long'), 'slot:5')).toBeUndefined();
  });

  test('beside a Wizard and a Warlock: Arcane Recovery keeps the created slot, and a Pact slot gives points', async () => {
    const { levels, sorcerer, run, toSlot, toPoints, count, pointsId, spend } = await world(['sorcerer', 'wizard', 'warlock']);
    const wizard = 'w' as PcClassId;
    const start = await levels(sorcerer(3), { id: wizard, key: 'class:wizard|xphb', level: 2 }, { id: 'p' as PcClassId, key: 'class:warlock|xphb', level: 3 });
    const points = pointsId(start);
    expect([count(start, 'slot:1'), count(start, 'pact:p'), count(start, points)]).toEqual(['4/4', '2/2', '3/3']);
    await spend('slot:1', 2);
    expect(count(await run(await toSlot(1)), 'slot:1')).toBe('3/5');
    let sheet = await run({ kind: 'rest', rest: { kind: 'short', completed: true, arcaneRecovery: { classId: wizard, slots: [{ poolId: 'slot:1', amount: 1 }] } } });
    expect([count(sheet, 'slot:1'), count(sheet, points), sheet.play.createdSlots]).toEqual(['4/5', '1/3', { 'slot:1': 1 }]);
    sheet = await run(await toPoints('pact:p' as PcPoolId));
    expect([count(sheet, 'pact:p'), count(sheet, points)]).toEqual(['1/2', '3/3']);
  });

  test('a stale sheet and a repeated request whose answer was lost move neither pool', async () => {
    const { levels, sorcerer, command, toSlot, now, read } = await world(['sorcerer']);
    const start = await levels(sorcerer(5));
    const request = { ...await toSlot(1), expected: now(start) };
    await command(request).expect(200);
    const once = await read();
    for (const expected of [now(start), { ...now(once), build: once.revisions.build - 1 }]) {
      const { body } = await command({ ...request, expected }).expect(409);
      expect(body).toMatchObject({ reason: 'stale' });
      expect(await read()).toEqual(once);
    }
  });

  test('a player who may not write is refused as for the other pools, and the GM may convert', async () => {
    const { levels, sorcerer, command, toSlot, spend, now, read, run, count, gm, pointsId } = await world(['sorcerer']);
    const start = await levels(sorcerer(5));
    await spend('slot:1', 1);
    const before = await read();
    const other = await createPlayer();
    const pool = await command({ kind: 'spendPool', poolId: pointsId(start), amount: 1, expected: now(before) }, other.token);
    const convert = await command({ ...await toSlot(1), expected: now(before) }, other.token);
    expect([convert.status, convert.body]).toEqual([pool.status, pool.body]);
    expect(convert.status).toBeGreaterThanOrEqual(400);
    expect(await read()).toEqual(before);
    expect(count(await run(await toSlot(1), gm.token), 'slot:1')).toBe('4/5');
  });

  test('a class hidden from the player still converts for them', async () => {
    const { levels, sorcerer, run, toSlot, count, hide, catalog, read, pointsId } = await world(['sorcerer']);
    await levels(sorcerer(5));
    for (const id of (await catalog()).options.keys()) await hide(id);
    const seen = await read();
    expect(JSON.stringify(seen.build)).not.toContain('"catalogId"');
    expect(pcSlotConversion(seen.build, pointsId(seen))?.costs.size).toBe(3);
    expect(count(await run(await toSlot(1)), 'slot:1')).toBe('5/5');
  });

  test('undoing the level or the feature of a created slot takes it away with the use spent on it', async () => {
    const { levels, sorcerer, run, refused, toSlot, count, spend, undoTo, storedPlay, unchanged } = await world(['sorcerer']);
    await levels(sorcerer(5));
    await run(await toSlot(3));
    await spend('slot:3', 3);
    let sheet = await undoTo(5);
    expect(count(sheet, 'slot:3')).toBeUndefined();
    expect(await storedPlay()).not.toHaveProperty('play.createdSlots');
    // Back at 5 the two ordinary slots are the spent ones.
    sheet = await levels(sorcerer(5));
    expect(count(sheet, 'slot:3')).toBe('0/2');
    await run({ kind: 'rest', rest: { kind: 'long', completed: true } });
    await run(await toSlot(1));
    sheet = await undoTo(2);
    expect([count(sheet, 'slot:1'), sheet.play.createdSlots]).toEqual(['2/2', undefined]);
    await unchanged();
    await levels(sorcerer(2));
    expect(await refused(await toSlot(3))).toBe('eligibility');
  });

  test('a counter made manual converts nothing, and the created slot stays until the Long Rest', async () => {
    const { levels, sorcerer, run, refused, toSlot, count, rest, saved, read } = await world(['sorcerer']);
    await levels(sorcerer(5));
    const convert = await toSlot(1);
    await run(convert);
    const { build } = await read();
    const manual = await saved([], { build: { ...build, pools: build.pools.map(pool => pool.id === convert.poolId ? { ...pool, scaling: undefined, capacity: 5 } : pool) } });
    expect(count(manual, 'slot:1')).toBe('5/5');
    expect(await refused(convert)).toBe('eligibility');
    expect(count(await rest('long'), 'slot:1')).toBe('4/4');
  });

  test('a play state from before, and one that does not hold what it should, load and save as before', async () => {
    const { levels, sorcerer, spend, count, storedPlay, storePlay, unchanged, read, run } = await world(['sorcerer']);
    await levels(sorcerer(5));
    await spend('slot:1', 2);
    const old = await storedPlay();
    expect(old.play).not.toHaveProperty('createdSlots');
    const { after } = await unchanged();
    expect([await storedPlay(), after.play]).toEqual([old, old.play]);
    await storePlay({ ...old.play, createdSlots: { 'slot:1': 'many', 'slot:3': -2, 'slot:9': 4 } });
    expect([count(await read(), 'slot:1'), count(await read(), 'slot:3'), count(await read(), 'slot:9')]).toEqual(['2/4', '2/2', undefined]);
    await unchanged();
    expect((await storedPlay()).play).not.toHaveProperty('createdSlots');
    expect(count(await run({ kind: 'restorePool', poolId: 'slot:1', amount: 1 }), 'slot:1')).toBe('3/4');
  });

  test.each([[SORCERER, 'classFeature:font of magic|sorcerer|xphb|2|xphb'], [SORCERER_2014, 'classFeature:flexible casting|sorcerer|phb|2|phb']])('%s held from before the import converts after Update', async (key, feature) => {
    const made = await world(['sorcerer'], [], { [feature]: { metadata: {} } });
    const { levels, sorcerer, refused, toSlot, load, records, command, now, read, run, count } = made;
    const held = await levels(sorcerer(5, key));
    expect(await refused(await toSlot(1))).toBe('eligibility');
    await load(records);
    expect(await refused(await toSlot(1))).toBe('eligibility');
    const { id } = held.build.features.find(entry => entry.name === (key === SORCERER ? 'Font of Magic' : 'Flexible Casting'))!;
    await command({ kind: 'refreshOrigin', originRef: `feature:${id}`, expected: { build: now(await read()).build } }).expect(200);
    expect(count(await run(await toSlot(1)), 'slot:1')).toBe('5/5');
  });

  test('a slot spent before Undo does not use up the one bought after it, and waits for its level', async () => {
    const { levels, sorcerer, run, toSlot, count, pointsId, spend, undoTo } = await world(['sorcerer']);
    await levels(sorcerer(4));
    await spend('slot:2', 3);
    expect(count(await undoTo(4), 'slot:2')).toBe('0/2');
    expect(count(await levels(sorcerer(4)), 'slot:2')).toBe('0/3');
    await undoTo(4);
    const bought = await run(await toSlot(2));
    expect([count(bought, 'slot:2'), count(bought, pointsId(bought))]).toEqual(['1/3', '0/3']);
    expect(count(await spend('slot:2', 1), 'slot:2')).toBe('0/3');
  });

  // Added from the Compendium with "Its own class" before the import that brought the prices, it names no class.
  test.each([
    [SORCERER, 'classFeature:font of magic|sorcerer|xphb|2|xphb', false], [SORCERER_2014, 'classFeature:flexible casting|sorcerer|phb|2|phb', false],
    [SORCERER, 'classFeature:font of magic|sorcerer|xphb|2|xphb', true],
  ])('%s: Update links %s added by hand to the one class that holds it (two hold it: %s)', async (key, feature, second) => {
    const { levels, sorcerer, records, load, catalog, read, save, command, run, refused, toSlot, count } = await world(['sorcerer'], [], { [feature]: { metadata: {} } });
    const five = await levels(sorcerer(5, key), ...(second ? [{ ...sorcerer(5, key), id: 'second' as PcClassId }] : []));
    const option = (await catalog()).byKey.get(feature)!;
    const { revisions } = (await save({ expectedRevision: five.revisions.build, build: { ...five.build, features: five.build.features.filter(entry => entry.source.catalogId !== option.id) } }).expect(200)).body as PcSheet;
    const plain = await read();
    const keys = resolveAcquirePlan(option, { build: plain.build, characterLevel: 5 }).lines.filter(line => line.apply).map(line => line.key);
    await save({ expectedRevision: revisions.build, build: plain.build, acquire: [{ optionId: option.id, keys }] }).expect(200);
    const held = await read();
    const { id, classId } = held.build.features.find(entry => entry.source.catalogId === option.id)!;
    expect(classId).toBeUndefined();

    await load(records);
    await command({ kind: 'refreshOrigin', originRef: `feature:${id}`, expected: { build: held.revisions.build } }).expect(200);
    expect((await read()).build.features.find(entry => entry.id === id)?.classId).toBe(second ? undefined : 's');
    const answer = second ? await refused(await toSlot(1)) : count(await run(await toSlot(1)), 'slot:1');
    expect(answer).toBe(second ? 'eligibility' : '5/5');
  });

  test('a Mystic Arts Monk 6 brings back a level 1 slot for 2 Focus, never an extra one, and turns a slot into Focus', async () => {
    const { levels, run, refused, toSlot, toPoints, count, pointsId, spend, storedPlay } = await world(['monk'], ['Mystic Arts']);
    const start = await levels({ id: 'm' as PcClassId, key: 'class:monk|xphb', subclass: 'subclass:mystic arts|monk|xphb|au', level: 6 });
    const points = pointsId(start);
    expect([count(start, 'slot:1'), count(start, points)]).toEqual(['3/3', '6/6']);
    expect(await refused(await toSlot(1))).toBe('resource');
    await spend('slot:1', 2);
    let sheet = await run(await toSlot(1));
    expect([count(sheet, 'slot:1'), count(sheet, points)]).toEqual(['2/3', '4/6']);
    expect(await refused(await toSlot(2))).toBe('eligibility');
    sheet = await run(await toPoints('slot:1'));
    expect([count(sheet, 'slot:1'), count(sheet, points)]).toEqual(['1/3', '5/6']);
    expect((await storedPlay()).play).not.toHaveProperty('createdSlots');
  });

  // UA Mystic p8, Arcane Dabbler: three Wizard spells always prepared, and psi points buy the only slots a Mystic has.
  test('a Wu Jen 6 takes three Wizard spells and casts them with slots its psi points buy, until a Long Rest', async () => {
    const made = await world(['mystic'], ['Wu Jen']);
    const { levels, createSpell, asks, save, read, option, run, refused, toSlot, count, pointsId, rest, storedPlay, undoTo } = made;
    const spells = await Promise.all(['Magic Missile', 'Web', 'Fireball'].map(async (name, index) => ({ name, id: await createSpell(name, false, index + 1, false, 'TST') })));
    const mystic = { id: ID, key: 'class:mystic|uathemysticclass', subclass: 'subclass:wu jen|mystic|uathemysticclass|uathemysticclass', level: 6 };
    let sheet = await levels(mystic);
    const dabbler = await option('subclassFeature', 'Arcane Dabbler');
    const feature = sheet.build.features.find(entry => entry.name === 'Arcane Dabbler')!;
    const answer = picks('spells-1-prepared-_-1', ...spells.map(({ id, name }): [string, string, { spellId: number }] => [String(id), name, { spellId: id }]));
    await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [asks(sheet, dabbler, [answer], feature.id)] }).expect(200);
    sheet = await read();
    const [source] = sheet.build.spellSources.filter(entry => entry.spells.length > 0);
    expect(source.spells.map(spell => [spell.name, spell.availability]).sort())
      .toEqual([['Fireball', 'alwaysPrepared'], ['Magic Missile', 'alwaysPrepared'], ['Web', 'alwaysPrepared']]);
    expect([source.ability, count(sheet, 'slot:1')]).toEqual([undefined, undefined]);

    const points = pointsId(sheet);
    expect(count(sheet, points)).toBe('32/32');
    // The psi limit of 5 buys nothing above a level 3 slot.
    expect(await refused(await toSlot(4))).toBe('eligibility');
    sheet = await run(await toSlot(3));
    sheet = await run(await toSlot(1));
    expect([count(sheet, 'slot:1'), count(sheet, 'slot:3'), count(sheet, points)]).toEqual(['1/1', '1/1', '25/32']);
    sheet = await run({ kind: 'cast', sourceId: source.id, spellId: source.spells.find(spell => spell.name === 'Magic Missile')!.id,
      payment: { kind: 'slot', poolId: 'slot:1' } } as WithoutExpected<PcSheetCommand>);
    expect(count(sheet, 'slot:1')).toBe('0/1');
    sheet = await rest('short');
    expect([count(sheet, 'slot:1'), count(sheet, 'slot:3')]).toEqual(['0/1', '1/1']);
    sheet = await rest('long');
    expect([count(sheet, 'slot:1'), count(sheet, 'slot:3'), count(sheet, points)]).toEqual([undefined, undefined, '32/32']);
    expect((await storedPlay()).play).not.toHaveProperty('createdSlots');

    await run(await toSlot(3));
    sheet = await undoTo(6);
    expect([count(sheet, 'slot:3'), sheet.build.features.some(entry => entry.name === 'Arcane Dabbler'),
      sheet.build.spellSources.flatMap(entry => entry.spells)]).toEqual([undefined, false, []]);
    expect((await storedPlay()).play).not.toHaveProperty('createdSlots');
  });

  test('beside a Wizard 3 a created slot adds to the slots held, and Mystic levels set the psi limit', async () => {
    const { levels, run, refused, toSlot, count, rest } = await world(['mystic', 'wizard'], ['Wu Jen']);
    await levels({ id: ID, key: 'class:mystic|uathemysticclass', subclass: 'subclass:wu jen|mystic|uathemysticclass|uathemysticclass', level: 6 },
      { id: 'w' as PcClassId, key: 'class:wizard|xphb', level: 3 });
    // Nine character levels, six of them Mystic: no level 4 slot yet.
    expect(await refused(await toSlot(4))).toBe('eligibility');
    let sheet = await run(await toSlot(2));
    expect(count(sheet, 'slot:2')).toBe('3/3');
    sheet = await rest('long');
    expect(count(sheet, 'slot:2')).toBe('2/2');
  });
});
