import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin, pcCatalogOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcFeatureNumbers } from 'shared/domain/encounters/dnd5e/pcFeatureValues.js';
import { bindUse, extrasOf, heldUses, offeredUses, payerOf } from 'shared/domain/encounters/dnd5e/useAction/bind.js';
import { PC_FEATURE_VALUE_MARK } from 'shared/domain/encounters/dnd5e/pcFeatureValueMarks.js';
import type { UseIntent } from 'shared/domain/encounters/dnd5e/useAction/types.js';
import { dnd5ePool } from 'src/db.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld, type PinnedRecords } from '../../support/pinnedPcCatalog.js';

// A feature's die, save DC and attack bonus (`featureDice`, `featureValues`) through the real import, the client's own
// preview, the build save and the reload, from the pinned 5etools records (CATALOG_CACHE, or server/.cache/5etools).
// Skipped without them. The expected values are the printed rules' (XPHB pp. 59, 91, 93, 186-187, PHB p. 32, EFA p. 43).

const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type Preview = { loading: boolean; invalid: boolean; requests: PcAcquireRequest[]; nodes: { id: string }[] };
type PreviewAcquire = (base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }) => Preview;

const readData = (file: string) => JSON.parse(readFileSync(join(pinnedData, file), 'utf8')) as Record<string, { name: string; source: string }[]>;
const named = (file: string, field: string, ...names: string[]) => readData(file)[field].filter(({ name, source }) => names.includes(`${name}|${source}`));

type TakenClass = Parameters<typeof pinnedClasses>[0];
const FIGHTER: TakenClass = ['fighter', 'XPHB'];
const MONK: TakenClass = ['monk', 'PHB', 'Ascendant Dragon|FTD'];
// The 2024 Monk's Ascendant Dragon is printed as a copy of the 2014 one, features included.
const MONK_2024: TakenClass[] = [['monk', 'XPHB', 'Ascendant Dragon|FTD'], MONK];
/** The records a case takes, and no others: every option is imported and read for each case. */
const classes = (...taken: TakenClass[]): PinnedRecords => ({ classFile: pinnedClasses(...taken) });
const fighterAnd = (...species: string[]): PinnedRecords => ({ ...classes(FIGHTER), races: named('races.json', 'race', ...species) });
const feats = (...names: string[]): PinnedRecords => ({ feats: named('feats.json', 'feat', ...names) });

type Level = { name: 'fighter' | 'rogue' | 'bard' | 'druid' | 'monk' | 'cleric' | 'paladin'; book?: 'phb'; subclass?: string; level: number };
const classKey = ({ name, book }: Level) => `class:${name}|${book ?? 'xphb'}`;
type Earlier = Parameters<typeof pinnedWorld>[1];

async function world(records: PinnedRecords, earlier?: Earlier) {
  const made = await pinnedWorld(records, earlier);
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const readCatalog = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, import_key FROM dnd5e.pc_catalog_options');
    const details = await Promise.all((rows as { id: number }[]).map(({ id }) => made.detail(id)));
    return { options: new Map(details.map(entry => [entry.id, entry])), byKey: new Map(rows.map((row, index) => [row.import_key as string, details[index]])) };
  };
  let held: ReturnType<typeof readCatalog> | undefined;
  /** Every option as the client holds it: read once, and again after an import. */
  const catalog = () => held ??= readCatalog();
  /** Imports the records as they are now, over what `earlier` gave. */
  const reimport = async () => {
    await made.load(records);
    held = undefined;
  };
  const option = async (key: string) => {
    const found = (await catalog()).byKey.get(key);
    if (!found) throw new Error(`Missing ${key}`);
    return found;
  };
  const scores = async (change: Partial<PcSheet['entity']['abilityScores']>) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { abilityScores: { ...sheet.entity.abilityScores, ...change } } }).expect(200);
  };
  const store = async (build: PcBuild, items: object[], choices: object = {}) => {
    const sheet = await made.read();
    const { options } = await catalog();
    const run = () => previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, items, { ticks: {}, choices }, { options, failed: new Set() });
    const shown = run();
    expect([shown.loading, shown.invalid]).toEqual([false, false]);
    const response = await made.save({ expectedRevision: sheet.revisions.build, build, acquire: shown.requests
      .map(request => ({ ...request, keys: request.keys.filter(key => !/:spell(?:Source)?:/.test(key)) })).filter(request => request.keys.length > 0 || request.selections) });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** Levels the character to these classes as the client's preview sends it. */
  const levels = async (...wanted: Level[]) => {
    const sheet = await made.read();
    const { byKey } = await catalog();
    const get = (key: string) => byKey.get(key)!;
    const classes = wanted.map(taken => ({ ...sheet.build.classes.find(entry => entry.id === taken.name) ?? { id: taken.name as PcClassId, origin: pcBuildOrigin(get(classKey(taken))), hitDie: 8 as const }, level: taken.level,
      ...(taken.subclass ? { subclass: pcBuildOrigin(get(taken.subclass)) } : {}) }));
    const build: PcBuild = { ...sheet.build, startingClassId: classes[0].id, armor: { ...sheet.build.armor, manual: null }, classes,
      levels: wanted.flatMap(({ name, level }) => Array.from({ length: level }, () => name as PcClassId)).map((classId, index) => ({ level: index + 1, classId, spells: [] })) };
    return store(build, wanted.flatMap(taken => [classKey(taken), ...(taken.subclass ? [taken.subclass] : [])]
      .map(key => ({ optionId: get(key).id, classId: taken.name, classLevel: taken.level }))));
  };
  /** Takes the species, with the lineage of that name when one is given. */
  const species = async (key: string, lineage?: string) => {
    const sheet = await made.read();
    const taken = await option(key);
    const build: PcBuild = { ...sheet.build, species: { ...pcCatalogOrigin(taken), choices: [] } };
    const picked = lineage ? (await option(lineage)) : undefined;
    const choices = picked ? { [`${taken.id}`]: { lineage: { picks: [{ key: `option:${picked.id}`, label: picked.name, catalogId: picked.id }], dirty: true } } } : {};
    return store(build, [{ optionId: taken.id }], choices);
  };
  /** Adds a feat from the Compendium, as Features → Add does. */
  const feat = async (key: string, id: string, answers?: PcFeatureChoice[]) => {
    const sheet = await made.read();
    const taken = await option(key);
    const feature: PcFeature = { id: id as PcFeatureId, name: taken.name, source: { ...pcCatalogOrigin(taken) }, category: 'feat', choices: [], paragraphs: [] };
    const build = { ...sheet.build, features: [...sheet.build.features, feature] };
    const request = made.asks({ build, entity: sheet.entity }, taken, answers, feature.id);
    await made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ ...request, keys: request.keys.filter(line => !line.includes(':spell')) }] }).expect(200);
    return made.read();
  };
  return { ...made, catalog, reimport, option, scores, levels, species, feat };
}

/** What each feature that shows a number shows, in the reader's own words. */
const shown = ({ build, calculated }: PcSheet) => Object.fromEntries(build.features.flatMap(feature => {
  const numbers = pcFeatureNumbers(feature, build, calculated);
  return numbers.length ? [[feature.name, numbers]] : [];
}));

describe.skipIf(!existsSync(join(pinnedData, 'races.json')))('feature dice and save DCs through the real save', () => {
  test('Fighter 5 / Rogue 1 Second Wind reads 1d10+5; a Battle Master with Strength 18 reads DC 15; a player sees it, a save changes nothing and Undo lowers it', async () => {
    const made = await world(classes(['fighter', 'XPHB', 'Battle Master|XPHB'], ['rogue', 'XPHB']));
    await made.scores({ str: 18, dex: 13 });
    const five = await made.levels({ name: 'fighter', subclass: 'subclass:battle master|fighter|xphb|xphb', level: 5 }, { name: 'rogue', level: 1 });
    expect(shown(five)).toMatchObject({ 'Second Wind': ['1d10+5'], 'Combat Superiority': ['4d8', 'Maneuver DC 15'] });
    expect(shown(await made.read(made.gm.token))).toEqual(shown(five));
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);
    // Scores are read now, so a later increase follows.
    await made.scores({ str: 20 });
    expect(shown(await made.read())['Combat Superiority']).toContain('Maneuver DC 16');
    const two = await made.undo(3, [...(await made.catalog()).options.values()]);
    expect(shown(two)).toEqual({ 'Second Wind': ['1d10+2'] });
  });

  test('a Bard 10 reads d10 on Bardic Inspiration once', async () => {
    const made = await world(classes(['bard', 'XPHB']));
    await made.scores({ wis: 10 });
    expect(shown(await made.levels({ name: 'bard', level: 10 }))).toEqual({ 'Bardic Inspiration': ['1d10'] });
  });

  test('a Druid of the Sea with Wisdom 10 reads 1d6 and DC 10', async () => {
    const made = await world(classes(['druid', 'XPHB', 'Sea|XPHB']));
    await made.scores({ wis: 10 });
    expect(shown(await made.levels({ name: 'druid', subclass: 'subclass:sea|druid|xphb|xphb', level: 3 }))['Wrath of the Sea']).toEqual(['1d6', 'DC 10']);
  });

  test('a Red Dragonborn at 11 with Constitution 15 shows 3d10 and DC 14 once, also to a player the GM hides it from', async () => {
    const made = await world(fighterAnd('Dragonborn|XPHB'));
    await made.scores({ con: 15 });
    await made.levels({ name: 'fighter', level: 11 });
    const species = await made.species('species:dragonborn|xphb');
    expect(Object.values(shown(species)).flat().filter(text => text.startsWith('Breath'))).toEqual(['Breath Weapon 3d10', 'Breath Weapon DC 14']);
    // The player changes the species' entry, so it stays beside the lineage.
    const own = await made.read();
    await made.save({ expectedRevision: own.revisions.build,
      build: { ...own.build, features: own.build.features.map(entry => entry.name === 'Dragonborn' ? { ...entry, paragraphs: ['My own text.'], sourceParagraphs: entry.paragraphs } : entry) } }).expect(200);
    const red = await made.species('species:dragonborn|xphb', 'lineage:dragonborn (red)|dragonborn|xphb|xphb');
    expect(red.build.features.map(entry => entry.name)).toEqual(expect.arrayContaining(['Dragonborn', 'Dragonborn (Red)']));
    const breath = (sheet: PcSheet) => Object.values(shown(sheet)).flat().filter(text => text.startsWith('Breath'));
    expect(breath(red)).toEqual(['Breath Weapon 3d10', 'Breath Weapon DC 14']);
    expect(red.build.species?.applied?.filter(mark => mark.startsWith(PC_FEATURE_VALUE_MARK))).toHaveLength(2);
    await made.hide((await made.option('species:dragonborn|xphb')).id);
    expect(breath(await made.read(made.owner.token))).toEqual(['Breath Weapon 3d10', 'Breath Weapon DC 14']);
  });

  test('a 2014 Dragonborn at 11 shows 4d6, an Aasimar at 9 shows 4d4 for Healing Hands, and level Undo lowers both', async () => {
    const made = await world(fighterAnd('Dragonborn|PHB', 'Aasimar|XPHB'));
    await made.levels({ name: 'fighter', level: 11 });
    expect(Object.values(shown(await made.species('species:dragonborn|phb'))).flat()).toContain('Breath Weapon 4d6');
    const aasimar = await made.species('species:aasimar|xphb');
    expect(shown(aasimar).Aasimar).toEqual(['Healing Hands 4d4', `Necrotic Shroud DC ${8 + 4 + Math.floor((aasimar.entity.abilityScores.cha - 10) / 2)}`]);
    const nine = await made.undo(10, [...(await made.catalog()).options.values()]);
    expect(shown(nine).Aasimar[0]).toBe('Healing Hands 4d4');
    const two = await made.undo(3, [...(await made.catalog()).options.values()]);
    expect(shown(two).Aasimar).toEqual([`Healing Hands 2d4`]);
  });

  test('a Greater Mark raises its Mark\'s die and shows none of its own; without the Mark there is no die', async () => {
    const made = await world(feats('Mark of Detection|EFA', 'Greater Mark of Detection|EFA'));
    expect(shown(await made.feat('feat:greater mark of detection|efa', 'greater'))).toEqual({});
    expect(shown(await made.feat('feat:mark of detection|efa', 'mark'))).toEqual({ 'Mark of Detection': ['Deductive Intuition 1d6'] });
  });

  test.each([
    ['xphb', ['2d6', '2d8', '3d10', '3d12']], ['phb', ['2d4', '2d6', '3d8', '3d10']],
  ] as const)('Breath of the Dragon rolls the %s Monk\'s Martial Arts die at levels 3, 5, 11 and 17', async (book, expected) => {
    const made = await world(classes(...book === 'phb' ? [MONK] : MONK_2024));
    const monk = (level: number): Level => ({ name: 'monk', ...(book === 'phb' ? { book } : {}), subclass: `subclass:ascendant dragon|monk|${book}|ftd`, level });
    const seen: string[] = [];
    for (const level of [3, 5, 11, 17]) seen.push(shown(await made.levels(monk(level)))['Breath of the Dragon'][0]);
    expect(seen).toEqual(expected);
  });

  test('a multiclass Monk\'s breath follows the Monk level alone', async () => {
    const made = await world(classes(...MONK_2024, FIGHTER));
    const sheet = await made.levels({ name: 'monk', subclass: 'subclass:ascendant dragon|monk|xphb|ftd', level: 5 }, { name: 'fighter', level: 6 });
    expect(sheet.build.features.find(entry => entry.name === 'Breath of the Dragon')?.classId).toBe('monk');
    expect(shown(sheet)['Breath of the Dragon']).toEqual(['2d8', 'DC 15']);
  });

  test.each([['xphb', 'XPHB'], ['phb', 'PHB']] as const)('the uses of a %s Fighter, Bard and Monk are bound with the numbers and the counters of the sheet', async (book, source) => {
    const made = await world(classes(['fighter', source], ['bard', source], ['monk', source]));
    const older = book === 'phb' ? { book } as const : {};
    await made.levels({ name: 'fighter', level: 2, ...older }, { name: 'bard', level: 5, ...older }, { name: 'monk', level: 5, ...older });
    await made.scores({ wis: 16, cha: 14 });
    const sheet = await made.read();
    const { options } = await made.catalog();
    const bound = Object.fromEntries(heldUses(sheet).map(held => {
      const { feature, use, option } = held;
      const intent = { source: { kind: 'feature', featureId: feature.id, use: use.key, option }, payment: { kind: 'pool', poolId: payerOf(sheet, held)?.id }, rows: [], totals: [], added: [], effect: null } as unknown as UseIntent;
      const { metadata } = options.get(option.id)!;
      const binding = bindUse(sheet, intent, { options: [{ ...option, uses: metadata.uses }] });
      if (!binding.ok) throw new Error(binding.message);
      return [use.key, binding.use];
    }));
    expect(Object.keys(bound)).toEqual(expect.arrayContaining(['action-surge', 'inspire', 'second-wind', 'stun']));
    expect(bound['second-wind'].rules.steps[0].results).toEqual([{ on: 'always', kind: 'heal', amount: { dice: { base: 1, sides: 10 }, flat: { base: 2 } } }]);
    expect([bound.inspire.owner?.name, bound.stun.dc]).toEqual(['Bardic Inspiration d8', 8 + 4 + 3]);
    const paid = (key: string) => {
      const { command } = bound[key];
      return command?.kind === 'spendPool' ? [sheet.build.pools.find(pool => pool.id === command.poolId)?.resourceKey, command.amount] : undefined;
    };
    expect(['second-wind', 'action-surge', 'inspire', 'stun'].map(paid)).toEqual([['second-wind', 1], ['action-surge', 1], ['bardic-inspiration', 1], [book === 'phb' ? 'ki-points' : 'focus-points', 1]]);
  });

  test.each([['xphb', 'XPHB'], ['phb', 'PHB']] as const)('a %s Cleric and Paladin pays each use from the counter of its own class, and the better touch comes with its level', async (book, source) => {
    const made = await world(classes(['cleric', source], ['paladin', source]));
    const older = book === 'phb' ? { book } as const : {};
    const at = async (paladin: number) => {
      await made.levels({ name: 'cleric', level: 6, ...older }, { name: 'paladin', level: paladin, ...older });
      const sheet = await made.read();
      return { sheet, offered: offeredUses(sheet).map(held => ({ key: held.use.key, held, after: held.inPlaceOf?.name, pool: sheet.build.pools.find(pool => pool.id === payerOf(sheet, held)?.id) })) };
    };
    await made.scores({ wis: 16, cha: 14 });
    const { sheet, offered } = await at(3);
    expect(offered.map(({ key, pool }) => [key, pool?.resourceKey, pool?.scaling?.kind !== undefined && 'classId' in pool.scaling && pool.scaling.classId])).toEqual(expect.arrayContaining([
      ...book === 'xphb' ? [['spark-heal', 'channel-divinity', 'cleric'], ['spark-harm', 'channel-divinity', 'cleric']] : [], ['turn', 'channel-divinity', 'cleric'], ['touch', 'lay-on-hands', 'paladin']]));
    // The 2024 classes each keep a counter, and the 2014 ones fill one together.
    expect(sheet.build.pools.filter(pool => pool.resourceKey === 'channel-divinity')).toHaveLength(book === 'xphb' ? 2 : 1);

    const { options } = await made.catalog();
    const read = heldUses(sheet).map(({ option }) => ({ ...option, uses: options.get(option.id)!.metadata.uses }));
    const turn = offered.find(({ key }) => key === 'turn')!, extras = extrasOf(sheet, turn.held);
    const bound = bindUse(sheet, { source: { kind: 'feature', featureId: turn.held.feature.id, use: 'turn', option: turn.held.option,
      ...(extras.length && { with: extras.map(({ feature, use, option }) => ({ featureId: feature.id, use: use.key, option })) }) },
    payment: { kind: 'pool', poolId: turn.pool!.id }, rows: [], totals: [], added: [], effect: { kind: 'own' } } as unknown as UseIntent, { options: read });
    if (!bound.ok) throw new Error(bound.message);
    expect(bound.use).toMatchObject({ dc: 8 + 4 + 3, spends: 'action', command: { amount: 1, poolId: turn.pool!.id } });
    expect(bound.use.rules.extras?.map(({ name }) => name)).toEqual(book === 'xphb' ? ['Sear Undead'] : undefined);
    expect(bound.use.rules.steps.slice(1).flatMap(({ results }) => results)).toEqual(book === 'xphb' ? [{ on: 'always', kind: 'damage', damageTypes: ['radiant'], amount: { dice: { base: 3, sides: 8 } } }] : []);

    const later = (await at(14)).offered.filter(({ pool }) => pool?.resourceKey === 'lay-on-hands');
    expect(later).toMatchObject([book === 'xphb' ? { key: 'touch-14', after: 'Lay on Hands' } : { key: 'touch' }]);
  });

  const revelation = (name: string) => `lineage:aasimar; ${name}|aasimar|mpmm|mpmm`;
  const numbers = (sheet: PcSheet) => Object.entries(shown(sheet)).filter(([name]) => name.startsWith('Aasimar')).flatMap(([, texts]) => texts);

  test.each([
    ['necrotic shroud', ['Healing Hands 3d4', 'Necrotic Shroud DC 11']], ['radiant consumption', ['Healing Hands 3d4']], ['radiant soul', ['Healing Hands 3d4']],
  ] as const)('an MPMM Aasimar with %s shows what that revelation prints', async (name, expected) => {
    const made = await world(fighterAnd('Aasimar|MPMM'));
    await made.levels({ name: 'fighter', level: 5 });
    expect(numbers(await made.species('species:aasimar|mpmm', revelation(name)))).toEqual(expected);
  });

  test('Update takes the Necrotic Shroud DC from a Radiant Soul that had it from the species', async () => {
    const values = [
      { kind: 'dice' as const, by: 'characterLevel' as const, label: 'Healing Hands', count: 'proficiency' as const, steps: [{ level: 1, count: 1, faces: 4 as const }] },
      { kind: 'dc' as const, label: 'Necrotic Shroud', abilities: ['cha' as const], from: 3 },
    ];
    const soul = revelation('radiant soul');
    const made = await world(fighterAnd('Aasimar|MPMM'), { 'species:aasimar|mpmm': { metadata: { featureValues: values } }, [soul]: { metadata: { featureValues: values } } });
    await made.levels({ name: 'fighter', level: 5 });
    expect(numbers(await made.species('species:aasimar|mpmm', soul))).toContain('Necrotic Shroud DC 11');
    await made.reimport();
    const held = await made.read();
    const lineage = held.build.features.find(entry => entry.from?.ref === 'species')!;
    await made.command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: held.revisions.build } }).expect(200);
    const species = await made.read();
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${lineage.id}`, expected: { build: species.revisions.build } }).expect(200);
    const updated = await made.read();
    expect(updated.build.species?.applied?.filter(mark => mark.includes('"dc"'))).toEqual([]);
    expect(numbers(updated)).toEqual(['Healing Hands 3d4']);
  });

  test('a feat\'s DC by "the ability increased" follows the increase the player answered', async () => {
    const made = await world(feats('Poisoner|XPHB'));
    await made.scores({ int: 14, dex: 18 });
    const sheet = await made.feat('feat:poisoner|xphb', 'poisoner', [picks('ability-1', ['int', 'Intelligence'])]);
    expect(shown(sheet).Poisoner).toEqual([`DC ${8 + 2 + Math.floor((sheet.entity.abilityScores.int - 10) / 2)}`]);
  });

  test('Update gives a Fighter from before the values its Second Wind; until then the old sheet saves unchanged', async () => {
    const old = { 'classFeature:second wind|fighter|xphb|1|xphb': { metadata: {} }, 'species:dragonborn|xphb': { metadata: {} } };
    const made = await world(fighterAnd('Dragonborn|XPHB'), old);
    await made.levels({ name: 'fighter', level: 3 });
    await made.species('species:dragonborn|xphb');
    const { before, after } = await made.unchanged();
    expect([after.build, shown(after)]).toEqual([before.build, {}]);
    await made.reimport();
    const held = await made.read();
    const feature = held.build.features.find(entry => entry.name === 'Second Wind')!;
    expect(held.catalogStates?.[`feature:${feature.id}`]).toBe('changed');
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: held.revisions.build } }).expect(200);
    const updated = await made.read();
    expect(shown(updated)).toEqual({ 'Second Wind': ['1d10+3'] });
    await made.command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: updated.revisions.build } }).expect(200);
    expect(shown(await made.read()).Dragonborn).toEqual(['Breath Weapon 1d10', 'Breath Weapon DC 11']);
  });
});
