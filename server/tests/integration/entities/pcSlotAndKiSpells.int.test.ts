import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcBuild, PcCastingPayment, PcFeatureChoice, PcOriginRef, PcPoolId, PcRestKind, PcSheet, PcSheetCommand, PcSpellId, PcSpellSource, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID, setup } from '../../support/pcAcquireSetup.js';

// Records shaped like the pinned ones. `old` is what the importer made of them before: a Ki list under a resource name
// no rule expects gives nothing, and the invocation keeps only its use.
const monkOf = (source: string, label: string, ...features: string[]) => ({
  name: 'Monk', source, hd: { number: 1, faces: 8 }, classFeatures: features.map(feature => feature.replace('|', `|Monk|${source}|`)),
  classTableGroups: [{ colLabels: [label], rows: Array.from({ length: 20 }, (_, index) => [index === 0 ? 0 : index + 1]) }],
});
const ki = (old: boolean, amount: string, ...spells: string[]) => ({
  ability: 'wis', resourceName: old ? 'old' : 'Ki', innate: { _: { resource: { [amount]: spells } } },
});
const SHADOW = ['darkness', 'darkvision', 'pass without trace', 'silence'];
const inputs = (old: boolean) => {
  const shadow = ['PHB', 'XPHB'].map(classSource => ({
    name: 'Way of Shadow', shortName: 'Shadow', source: 'PHB', className: 'Monk', classSource,
    additionalSpells: [{ ability: 'wis', resourceName: old ? 'old' : 'Ki', known: { 3: ['minor illusion#c'] }, innate: { 3: { resource: { 2: SHADOW } } } }],
  }));
  return {
    classFiles: [{ file: 'class/test.json', data: {
      class: [
        { name: 'Warlock', source: 'PHB', hd: { number: 1, faces: 8 }, casterProgression: 'pact', spellcastingAbility: 'cha', spellsKnownProgression: [2, 3, 4] },
        monkOf('PHB', 'Ki Points', 'Ki|2', 'Perfect Self|20'), monkOf('XPHB', 'Focus Points', "Monk's Focus|2", 'Perfect Focus|15'),
      ],
      classFeature: [
        { name: 'Ki', source: 'PHB', className: 'Monk', classSource: 'PHB', level: 2, entries: ['Ki.'] },
        { name: 'Perfect Self', source: 'PHB', className: 'Monk', classSource: 'PHB', level: 20, entries: ['Ki.'] },
        { name: "Monk's Focus", source: 'XPHB', className: 'Monk', classSource: 'XPHB', level: 2, entries: ['Focus.'] },
        { name: 'Perfect Focus', source: 'XPHB', className: 'Monk', classSource: 'XPHB', level: 15, entries: ['Focus.'] },
      ],
      subclass: [...shadow, {
        name: 'Way of the Four Elements', shortName: 'Four Elements', source: 'PHB', className: 'Monk', classSource: 'PHB',
        optionalfeatureProgression: [{ name: 'Elemental Disciplines', featureType: ['ED'], progression: { 3: 1 } }],
      }],
    } }],
    races: { race: [], subrace: [] }, feats: { feat: [] }, backgrounds: { background: [] },
    optionalFeatures: { optionalfeature: [
      { name: 'Thief of Five Fates', source: 'PHB', featureType: ['EI'], entries: ['You can cast {@spell bane} once using a warlock spell slot.'],
        additionalSpells: [{ innate: { _: { daily: { '1e': ['bane'] } } } }] },
      { name: 'Fist of Four Thunders', source: 'PHB', featureType: ['ED'], entries: ['You can spend 2 ki points to cast {@spell thunderwave}.'],
        additionalSpells: [ki(old, '2', 'thunderwave')] },
    ] },
  };
};
const THIEF = 'optionalFeature:thief of five fates|phb';

async function world() {
  const made = await setup();
  const load = async (old: boolean) => {
    const plan = buildPcCatalogImportPlan(inputs(old) as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    if (old) delete plan.rows.find(row => row.key === THIEF)!.content.metadata.spellSuggestions![0].spellGrant!.terms;
    const { failed } = await import5eToolsPcCatalog(plan, { revision: old ? 'old' : 'printed', mode: 'upsert', continueOnError: false });
    expect(failed).toEqual([]);
  };
  await load(true);
  /** `parent`: the class of a subclass printed for both Monks. */
  const option = async (name: string, book?: string, parent?: number): Promise<PcCatalogOptionDetail> => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE name = ?', [name]);
    for (const { id } of rows) {
      const found = await made.detail(id as number);
      if ((book === undefined || found.source === book) && (parent === undefined || found.parent?.id === parent)) return found;
    }
    throw new Error(`No option "${name}".`);
  };
  const { results } = await import5eToolsSpells(([
    ['Bane', 1], ['Minor Illusion', 0], ['Darkness', 2], ['Darkvision', 2], ['Pass without Trace', 2], ['Silence', 2], ['Thunderwave', 1],
  ] as const).map(([name, level]) => ({
    name, source: 'PHB', level, school: 'V', time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
    components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
  })));
  expect(results.map(result => result.status)).toEqual(results.map(() => 'inserted'));

  const saved = async (body: object) => (await made.save({ expectedRevision: (await made.read()).revisions.build, ...body }).expect(200)).body as PcSheet;
  const keys = (target: PcCatalogOptionDetail, sheet: Pick<PcSheet, 'build' | 'entity'>, extra: { featureId?: PcSheet['build']['features'][number]['id']; selections?: PcFeatureChoice[] } = {}) =>
    resolveAcquirePlan(target, { build: sheet.build, entity: sheet.entity, classId: ID, characterLevel: sheet.build.levels!.length, ...extra }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const run = async (body: PcSheetCommand) => (await made.command(body).expect(200)).body as PcSheet;
  const spell = (sheet: PcSheet, name: string) => sheet.calculated.spells.find(row => row.name === name && row.id !== 'my-copy')!;
  const cast = (sheet: PcSheet, row: { id: PcSpellId; sourceId: PcSpellSourceId }, payment: PcCastingPayment): PcSheetCommand =>
    ({ kind: 'cast', sourceId: row.sourceId, spellId: row.id, payment, expected: expected(sheet) });
  const left = (sheet: PcSheet, id: string) => sheet.calculated.pools.find(pool => pool.id === id)?.current;
  /** A refused cast, which must leave the sheet as it was. */
  const refused = async (body: PcSheetCommand, message: RegExp) => {
    const before = await made.read();
    const { body: answer } = await made.command(body).expect(409);
    expect(JSON.stringify(answer)).toMatch(message);
    expect((await made.read()).play).toEqual(before.play);
  };
  const rest = (sheet: PcSheet, kind: PcRestKind) => run({ kind: 'rest', expected: expected(sheet), rest: { kind, completed: true } });
  const update = (sheet: PcSheet, originRef: PcOriginRef, lines?: string[]) =>
    run({ kind: 'refreshOrigin', originRef, expected: { build: sheet.revisions.build }, ...(lines ? { keys: lines } : {}) });
  /** The build saved back as read, which must change nothing. */
  const resaved = async (sheet: PcSheet) => {
    const next = await saved({ build: sheet.build });
    expect(next.build).toEqual(sheet.build);
    expect(next.play.spent).toEqual(sheet.play.spent);
    return next;
  };
  /** A Monk 3 of the subclass, with its answers. */
  const monk = async (book: 'PHB' | 'XPHB', school: string, selections?: PcFeatureChoice[]) => {
    const main = await option('Monk', book);
    const path = await option(school, undefined, main.id);
    await saved(made.levelTo(await made.read(), main, 3));
    const sheet = await made.read();
    const build = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(path) })) };
    const lines = keys(path, { build, entity: sheet.entity }, { selections });
    return { path, main, sheet: await saved({ build, acquire: [{ optionId: path.id, classId: ID, keys: lines, ...(selections ? { selections } : {}) }] }) };
  };
  return { ...made, load, option, saved, keys, run, spell, cast, left, refused, rest, update, resaved, monk };
}

const withOwnCopy = (build: PcBuild, name: string, level: number): PcBuild => ({ ...build, spellSources: [...build.spellSources,
  { id: 'mine', origin: { name: 'Notes' }, spells: [{ id: 'my-copy', name, level, availability: 'alwaysPrepared' }] } as PcSpellSource] });
const copies = (sheet: PcSheet) => sheet.build.spellSources.find(source => source.id === 'mine')?.spells;

describe('a 2014 invocation that takes a Pact Magic slot and its use', () => {
  test('a Warlock 2 casts Bane once per Long Rest, each time with a slot, after Update', async () => {
    const { load, option, read, save, saved, keys, run, spell, cast, left, refused, rest, update, resaved, levelTo } = await world();
    const [warlock, thief] = [await option('Warlock'), await option('Thief of Five Fates')];
    await saved(levelTo(await read(), warlock, 2));
    const start = await read();
    let sheet = await saved({ build: withOwnCopy(start.build, 'Bane', 1), acquire: [{ optionId: thief.id, classId: ID, keys: keys(thief, start) }] });
    const use = spell(sheet, 'Bane').freeUsePoolId!;
    const slot = `pact:${ID}` as PcPoolId;
    const both = (from: PcSheet) => cast(from, spell(from, 'Bane'), { kind: 'slot', poolId: slot });
    const free = (from: PcSheet) => cast(from, spell(from, 'Bane'), { kind: 'freeUse', poolId: use });
    // Before Update the held row still casts as it did: its use alone.
    sheet = await run(free(sheet));
    expect([left(sheet, use), left(sheet, slot)]).toEqual([0, 2]);
    const held = sheet;

    await load(false);
    sheet = await update(await resaved(held), `feature:${held.build.features.find(row => row.source.catalogId === thief.id)!.id}`);
    expect(spell(sheet, 'Bane')).toMatchObject({ id: spell(held, 'Bane').id, sourceId: spell(held, 'Bane').sourceId, freeUsePoolId: use, binding: { kind: 'pactSlot', poolId: use } });
    expect(sheet.build.pools.map(pool => pool.id)).toEqual(held.build.pools.map(pool => pool.id));
    expect(sheet.play).toEqual(held.play);
    expect(copies(sheet)).toEqual(copies(held));

    // The use spent before Update still counts, with both slots left, and a Short Rest does not bring it back.
    await refused(both(sheet), /use is spent/);
    sheet = await rest(sheet, 'short');
    await refused(both(sheet), /use is spent/);
    sheet = await rest(sheet, 'long');
    await refused(free(sheet), /does not pay/);
    sheet = await run(both(sheet));
    expect([left(sheet, use), left(sheet, slot)]).toEqual([0, 1]);
    await refused(both(sheet), /use is spent/);
    sheet = await rest(sheet, 'short');
    expect([left(sheet, use), left(sheet, slot)]).toEqual([0, 2]);
    await refused(both(sheet), /use is spent/);

    // With the use back and no slot, nothing is spent.
    sheet = await rest(sheet, 'long');
    sheet = await run({ kind: 'spendPool', poolId: slot, amount: 2, expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
    await refused(both(sheet), /No Pact Magic slot/);
    expect(left(sheet, use)).toBe(1);

    // The player's own copy has no right to either payment, and cannot claim one.
    for (const claim of [{ binding: { kind: 'pactSlot', poolId: use } }, { binding: { kind: 'resource', resourceKey: 'ki-points', amount: 1, classId: ID } }, { freeUsePoolId: use }]) {
      const build = { ...sheet.build, spellSources: sheet.build.spellSources.map(source => source.id === 'mine'
        ? { ...source, spells: source.spells.map(entry => ({ ...entry, ...claim })) } : source) };
      await save({ expectedRevision: sheet.revisions.build, build }).expect(400);
    }
    // Nor can a save make the granted row free again.
    const freed = { ...sheet.build, spellSources: sheet.build.spellSources.map(source => source.id === 'mine' ? source
      : { ...source, spells: source.spells.map(({ binding: _, ...entry }) => entry) }) };
    expect(spell(await saved({ build: freed }), 'Bane').binding).toEqual({ kind: 'pactSlot', poolId: use });

    sheet = await read();
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 1 }, new Map([[warlock.id, await option('Warlock')], [thief.id, await option('Thief of Five Fates')]]));
    const build = { ...undo.build, features: undo.build.features.filter(row => row.source.catalogId !== thief.id) };
    sheet = await saved({ build, entity: undo.entity });
    expect(spell(sheet, 'Bane')).toBeUndefined();
    expect(sheet.build.pools.map(pool => pool.id)).not.toContain(use);
    expect(copies(sheet)).toEqual(copies(held));
  });
});

describe("the older Monk's spells cost Ki", () => {
  const pool = (sheet: PcSheet, key: string) => sheet.build.pools.find(entry => entry.resourceKey === key)!.id;

  test.each([['PHB', 'ki-points'], ['XPHB', 'focus-points']] as const)('a %s Shadow Monk 3 casts Darkness for 2 of its 3 %s after Update', async (book, key) => {
    const { load, option, read, saved, keys, run, spell, cast, left, refused, rest, update, resaved, monk } = await world();
    const { path, main, sheet: first } = await monk(book, 'Way of Shadow');
    expect(first.calculated.spells.map(row => row.name)).toEqual(['Minor Illusion']);
    const held = await saved({ build: withOwnCopy(first.build, 'Darkness', 2) });
    const points = pool(held, key);
    expect(left(held, points)).toBe(3);

    await load(false);
    await resaved(held);
    const shadow = await option('Way of Shadow', undefined, main.id);
    const offered = keys(shadow, held);
    expect(offered).toHaveLength(4);
    let sheet = await update(held, `subclass:${ID}`, offered);
    // Each once, in the one source its subclass already had, beside the untouched copy.
    const own = sheet.build.spellSources.filter(source => source.origin.catalogId === path.id);
    expect(own.map(source => source.spells.map(row => row.name.toLowerCase()))).toEqual([['minor illusion', ...SHADOW]]);
    expect(own[0].spells[0].id).toBe(first.build.spellSources[0].spells[0].id);
    expect(copies(sheet)).toEqual(copies(held));
    // Wisdom 16, proficiency 2.
    expect(spell(sheet, 'Darkness')).toMatchObject({ ability: 'wis', dc: 13, eligible: true });

    const darkness = (from: PcSheet) => cast(from, spell(from, 'Darkness'), { kind: 'resource', poolId: points });
    sheet = await run(darkness(sheet));
    expect(left(sheet, points)).toBe(1);
    await refused(darkness(sheet), /too few/);
    await refused(cast(sheet, spell(sheet, 'Silence'), { kind: 'resource', poolId: points }), /too few/);
    await refused(cast(sheet, { id: 'my-copy' as PcSpellId, sourceId: 'mine' as PcSpellSourceId }, { kind: 'resource', poolId: points }), /cannot pay/);
    sheet = await rest(sheet, 'short');
    expect(left(sheet, points)).toBe(3);

    const undo = resolveChangePlan(await read(), { kind: 'removeLevels', fromLevel: 3 }, new Map([[main.id, await option('Monk', book)], [path.id, shadow]]));
    sheet = await saved({ build: undo.build, entity: undo.entity });
    expect(sheet.calculated.spells.map(row => row.id)).toEqual(['my-copy']);
  });

  test('a counter made manual pays for nothing until the class takes it back', async () => {
    const { load, option, saved, run, spell, cast, left, refused, update, monk } = await world();
    await load(false);
    const { main, sheet: first } = await monk('PHB', 'Way of Shadow');
    const points = pool(first, 'ki-points');
    const manual = await saved({ build: { ...first.build, pools: first.build.pools.map(({ scaling: _, ...entry }) => ({ ...entry, capacity: 3 })) } });
    expect(manual.calculated.pools.find(entry => entry.id === points)).not.toHaveProperty('scaling');
    const darkness = (from: PcSheet) => cast(from, spell(from, 'Darkness'), { kind: 'resource', poolId: points });
    await refused(darkness(manual), /made manual/);
    const back = resolveAcquirePlan(await option('Monk', 'PHB'), { build: manual.build, entity: manual.entity, classId: ID, characterLevel: 3 }).lines
      .filter(line => line.apply?.kind === 'pool' && !line.alreadyPresent).map(line => line.key);
    expect(back).toHaveLength(1);
    let sheet = await update(manual, `class:${ID}`, back);
    expect(pool(sheet, 'ki-points')).toBe(points);
    sheet = await run(darkness(sheet));
    expect(left(sheet, points)).toBe(1);
    expect(main.id).toBe(sheet.build.classes[0].origin.catalogId);
  });

  test('a Four Elements Monk 3 casts Thunderwave through a discipline it picked, taken new or updated', async () => {
    const { load, option, read, saved, keys, run, spell, cast, left, refused, update, resaved, monk } = await world();
    const fist = await option('Fist of Four Thunders');
    const answer = [{ key: 'optionalfeatureProgression-1-3', selections: [{ key: `new-${fist.id}`, label: fist.name, catalogId: fist.id }] }];
    const { sheet: held } = await monk('PHB', 'Way of the Four Elements', answer);
    const feature = held.build.features.find(row => row.source.catalogId === fist.id)!;
    expect(feature).toMatchObject({ classId: ID });
    expect(held.calculated.spells).toEqual([]);
    const points = pool(held, 'ki-points');
    const thunder = (from: PcSheet) => cast(from, spell(from, 'Thunderwave'), { kind: 'resource', poolId: points });

    await load(false);
    await resaved(held);
    const offered = keys(await option('Fist of Four Thunders'), held, { featureId: feature.id });
    let sheet = await update(held, `feature:${feature.id}`, offered);
    expect(spell(sheet, 'Thunderwave')).toMatchObject({ ability: 'wis', dc: 13, eligible: true });
    sheet = await run(thunder(sheet));
    expect(left(sheet, points)).toBe(1);
    await refused(thunder(sheet), /too few/);

    // Dropped and taken again as a new pick, it comes with its spell.
    const without = { ...sheet.build, features: sheet.build.features.filter(row => row.id !== feature.id) };
    sheet = await saved({ build: without });
    expect(sheet.calculated.spells).toEqual([]);
    const again = await option('Fist of Four Thunders');
    sheet = await saved({ build: sheet.build, acquire: [{ optionId: again.id, classId: ID, keys: keys(again, sheet) }] });
    expect(sheet.build.features.find(row => row.source.catalogId === fist.id)).toMatchObject({ classId: ID });
    expect(spell(await read(), 'Thunderwave')).toMatchObject({ eligible: true, binding: { resourceKey: 'ki-points', amount: 2, classId: ID } });
  });
});
