import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcCatalogOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { dnd5ePool } from 'src/db.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedWorld, type PinnedRecords } from '../../support/pinnedPcCatalog.js';

// Choices a species states only in its text (an Eladrin's season, a Simic Hybrid's enhancements), from the pinned 5etools
// files: asked, saved, applied and changed as the client's own preview sends them. Needs the importer's cache
// (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.
const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL('../../../.cache/5etools', import.meta.url)),
  '01b77a4f43acd1de2822250d1046f1a4d83334ec', 'data');
const readData = (file: string) => JSON.parse(readFileSync(join(data, file), 'utf8')) as Record<string, { name: string; source: string }[]>;
const records = (file: string, field: string, ...names: string[]) => readData(file)[field].filter(({ name, source }) => names.includes(`${name}|${source}`));

const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
// The preview reads two components' modules for a word each.
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type Node = { id: string; option: PcCatalogOptionDetail; errors: Record<string, string>; reached: (PcCatalogOptionDetail['choices'][number])[] };
type Preview = { loading: boolean; invalid: boolean; requests: PcAcquireRequest[]; nodes: Node[] };
type PreviewAcquire = (base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }) => Preview;

const answer = (key: string, ...values: string[]): PcFeatureChoice => picks(key, ...values.map((value): [string, string] => [value, value.replace(/^\w+:/, '')]));
const branch = (group: string, id: string) => answer(`branch.${group}`, id);
/** The level of a typed class, with a calculated Armor Class. */
const levelled = (build: PcBuild, level: number): PcBuild => ({ ...build, startingClassId: ID, armor: { ...build.armor, manual: null },
  classes: [{ ...build.classes[0] ?? { id: ID, origin: { name: 'Fighter', choices: [] }, hitDie: 10 }, level }],
  levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) });

type Earlier = NonNullable<Parameters<typeof pinnedWorld>[1]>;
type Content = ReturnType<typeof buildPcCatalogImportPlan>['rows'][number]['content'];
/** One species of the pinned files, held by a character of a typed class. */
async function world(name: string, source: string, { earlier, scores, subraces, spells = false }: { spells?: boolean; earlier?: Earlier | ((content: Record<string, Content>) => Earlier); subraces?: object[]; scores?: Partial<PcSheet['entity']['abilityScores']> } = {}) {
  const pinned: PinnedRecords = { races: records('races.json', 'race', `${name}|${source}`), subraces };
  // Planned with the item files, whose weapons and tools the training questions list.
  const { rows } = buildPcCatalogImportPlan({ classFiles: [], races: { race: pinned.races, subrace: subraces ?? [] }, backgrounds: { background: [] }, feats: { feat: [] },
    optionalFeatures: { optionalfeature: [] }, items: readData('items.json'), itemsBase: readData('items-base.json') }, createSourceFilter({ exclude: [], includeReprinted: true }));
  const content = Object.fromEntries(rows.map(row => [row.key, row.content]));
  const made = await pinnedWorld(pinned, { ...content, ...(typeof earlier === 'function' ? earlier(content) : earlier) });
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const catalog = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options');
    const details = await Promise.all((rows as { id: number }[]).map(({ id }) => made.detail(id)));
    return { options: new Map(details.map(detail => [detail.id, detail])), failed: new Set<number>() };
  };
  const species = () => made.option('species', name);
  if (scores) {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { abilityScores: { ...sheet.entity.abilityScores, ...scores } } }).expect(200);
  }
  /** What the client previews for the species with these answers, and the build it is for. */
  const preview = async (answers: PcFeatureChoice[], change: (build: PcBuild) => PcBuild = build => build, lineage: PcFeatureChoice[] = []) => {
    const [sheet, known, option] = [await made.read(), await catalog(), await species()];
    const build = change(sheet.build);
    const base = { build: build.species?.catalogId === option.id ? build : { ...build, species: { ...pcCatalogOrigin(option), choices: [] } }, entity: sheet.entity, previous: sheet.build };
    const drafts = Object.fromEntries(answers.map(({ key, selections }) => [key, { picks: selections, dirty: true }]));
    const choices: Record<string, object> = { [`${option.id}`]: drafts };
    const read = () => previewAcquire(base, [{ optionId: option.id }], { ticks: {}, choices }, known);
    for (const node of read().nodes.slice(1)) choices[node.id] = Object.fromEntries(lineage.map(({ key, selections }) => [key, { picks: selections, dirty: true }]));
    const shown = read();
    return { sheet, base, shown, node: shown.nodes[0] };
  };
  /** Confirms Origin with these answers, or changes them for a species already held. */
  const take = async (answers: PcFeatureChoice[], change?: (build: PcBuild) => PcBuild, lineage?: PcFeatureChoice[]) => {
    const { sheet, base, shown, node } = await preview(answers, change, lineage);
    expect([shown.loading, shown.invalid, node.errors]).toEqual([false, false, {}]);
    const response = await made.save({ expectedRevision: sheet.revisions.build, build: base.build, // Without `spells`, the species' spells are no part of the case, and none is in the catalog.
      acquire: shown.requests.map(request => ({ ...request, keys: request.keys.filter(key => spells || !key.includes(':spell:')) })) });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** Another class level, sent with nothing for the species, as the level stop sends it. */
  const level = async (to: number) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: levelled(sheet.build, to) }).expect(200);
    return made.read();
  };
  /** The questions the species asks now, each with whether it waits for its answer. */
  const open = async () => {
    const { sheet, node } = await preview([]);
    return node.reached.filter(({ key }) => !sheet.build.species?.choices?.some(held => held.key === key)).map(({ key }) => key);
  };
  const offers = async (key: string) => (await preview([])).node.reached.flatMap(choice => choice.key === key && 'values' in choice ? (choice.values as { value: string }[]).map(({ value }) => value) : []);
  const steady = async () => {
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);
    expect(after.entity).toMatchObject({ speeds: before.entity.speeds });
    return after;
  };
  /** The import that asks the questions, after `earlier`. */
  const reimport = () => made.load(pinned, content);
  return { ...made, catalog, previewAcquire, reimport, species, take, level, open, offers, steady };
}

const answers = (sheet: PcSheet) => Object.fromEntries((sheet.build.species?.choices ?? []).map(({ key, selections }) => [key, selections.map(pick => pick.key).join()]));
const training = ({ build }: PcSheet) => [...build.training.weapons, ...build.training.tools].sort();
const skills = (sheet: PcSheet) => Object.entries(sheet.build.skills).filter(([, entry]) => entry.rank !== undefined && entry.rank !== 'none').map(([skill]) => skill).sort();
const NONE = { metadata: {}, choices: [] };

describe.skipIf(!existsSync(join(data, 'races.json')))('choices a species states only in its text', () => {
  test("Trance takes only what the Player's Handbook prints, and keeps an instrument chosen before the import said so", async () => {
    const BIRDPIPES = { category: 'tool' as const, value: 'tool:birdpipes', label: 'Birdpipes' };
    const { take, reimport, steady, species, asks, refused } = await world('Eladrin', 'MPMM', { earlier: content => ({ 'species:eladrin|mpmm': {
      choices: content['species:eladrin|mpmm'].choices.map(choice => choice.kind === 'proficiency' && choice.key === 'trance-1'
        ? { ...choice, values: [...choice.values, BIRDPIPES] } : choice),
    } }) });
    expect(training(await take([answer('trance-1', 'tool:birdpipes', 'weapon:longsword')]))).toEqual(['Birdpipes', 'Longsword']);
    await reimport();
    expect(training(await steady())).toEqual(['Birdpipes', 'Longsword']);
    await refused([asks(await steady(), await species(), [answer('trance-1', 'tool:glaur', 'weapon:longsword')])]);
    // The new picks are saved. The instrument the list dropped is the player's to remove.
    expect(answers(await take([answer('trance-1', 'tool:shawm', 'weapon:longsword')]))['trance-1']).toBe('tool:shawm,weapon:longsword');
  });

  describe('Simic Hybrid', () => {
    const KEY = 'species:simic hybrid|ggr';
    const first = (id: string) => branch('enhancement-1', id);
    const second = (id: string) => branch('enhancement-5', id);
    const simic = (earlier?: Parameters<typeof pinnedWorld>[1]) => world('Simic Hybrid', 'GGR', { earlier, scores: { con: 16 } });
    const attacks = ({ calculated }: PcSheet) => calculated.attacks.map(({ name, rollValue, damageValues: [{ expression, type }] }) => `${name} ${rollValue} ${expression} ${type}`);

    test('asks one enhancement at 1, and at 5 another one for a character made earlier, without the one taken', async () => {
      const { take, level, open, offers, steady } = await simic();
      const taken = await take([first('nimble-climber')], build => levelled(build, 4));
      const { walk } = taken.calculated.speeds;
      expect(taken.calculated.speeds).toEqual({ walk, climb: walk });
      expect(await open()).not.toContain('branch.enhancement-5');
      const five = await level(5);
      expect(five.calculated.speeds).toEqual({ walk, climb: walk });
      expect(await open()).toContain('branch.enhancement-5');
      expect(await offers('branch.enhancement-5')).toEqual(['manta-glide', 'underwater-adaptation', 'grappling-appendage', 'carapace', 'acid-spit']);
      const both = await take([second('underwater-adaptation')]);
      expect(both.calculated.speeds).toEqual({ walk, climb: walk, swim: walk });
      expect(await offers('branch.enhancement-1')).toEqual(['manta-glide', 'nimble-climber']);
      await steady();
    });

    test('each second enhancement gives its own benefit alone, and Acid Spit keeps its spent uses', async () => {
      const { take, steady, command, read } = await simic();
      await take([first('manta-glide')], build => levelled(build, 5));
      const before = await read();
      const carapace = await take([second('carapace')]);
      expect(carapace.calculated.ac.total).toBe(before.calculated.ac.total + 1);
      const grappling = await take([second('grappling-appendage')]);
      expect(grappling.calculated.ac.total).toBe(before.calculated.ac.total);
      // Strength 8 and a proficiency bonus of 3.
      expect(attacks(grappling)).toEqual(['Grappling Appendage 2 1d6-1 bludgeoning']);
      const acid = await take([second('acid-spit')]);
      // 8 + 3 for Constitution 16 + 3 for level 5; three uses.
      expect([attacks(acid), acid.calculated.pools.filter(({ id }) => id === acid.build.pools[0].id).map(({ label, capacity }) => [label, capacity])]).toEqual([['Acid Spit 14 2d10 acid'], [['Acid Spit', 3]]]);
      const pool = acid.build.pools[0].id;
      await command({ kind: 'spendPool', poolId: pool, amount: 2, expected: acid.revisions }).expect(200);
      const spent = await steady();
      expect(spent.play.spent[pool]).toBe(2);
      const away = await take([second('carapace')]);
      expect([away.build.pools, attacks(away)]).toEqual([[], []]);
      const back = await take([second('acid-spit')]);
      expect([back.build.pools.map(({ id }) => id), back.play.spent[pool]]).toEqual([[pool], 2]);
    });

    test('Undo below 5 takes the second enhancement alone, whatever it gave', async () => {
      for (const id of ['underwater-adaptation', 'carapace', 'acid-spit', 'grappling-appendage']) {
        const { take, level, undo, species } = await simic();
        const four = await take([first('nimble-climber')], build => levelled(build, 4));
        await level(5);
        await take([second(id)]);
        const undone = await undo(5, [await species()]);
        expect([id, answers(undone), undone.calculated.speeds, undone.calculated.ac.total, undone.build.pools, attacks(undone)])
          .toEqual([id, answers(four), four.calculated.speeds, four.calculated.ac.total, [], []]);
      }
    });

    test('the server refuses the second enhancement before 5 and one enhancement twice', async () => {
      const { take, level, refused, species } = await simic();
      await take([first('nimble-climber')], build => levelled(build, 4));
      const { id: optionId } = await species();
      expect(await refused([{ optionId, selections: [second('carapace')], keys: [] }])).toEqual(['The character answers this at level 5.']);
      await level(5);
      expect(await refused([{ optionId, selections: [second('nimble-climber')], keys: [] }])).toEqual(["Another choice of this option already has this answer."]);
    });

    test('a Simic Hybrid from before the import keeps everything and gets both questions open', async () => {
      const { take, open, steady, reimport, read, save } = await simic({ [KEY]: NONE });
      await take([], build => levelled(build, 5));
      const typed = await read();
      await save({ expectedRevision: typed.revisions.build, build: typed.build, entity: { speeds: { ...typed.entity.speeds, climb: 20 } } }).expect(200);
      const held = await read();
      await reimport();
      const after = await steady();
      expect([after.build, after.entity.speeds]).toEqual([held.build, held.entity.speeds]);
      expect(await open()).toEqual(expect.arrayContaining(['branch.enhancement-1', 'branch.enhancement-5']));
      const answered = await take([first('underwater-adaptation'), second('carapace')]);
      const { walk } = answered.calculated.speeds;
      expect(answered.calculated.speeds).toEqual({ walk, climb: 20, swim: walk });
      expect(answered.calculated.ac.total).toBe(held.calculated.ac.total + 1);
    });
  });

  test.each([['Dhampir', 'dhampir|vrgr'], ['Reborn', 'reborn|vrgr']])("%s's Ancestral Legacy gives two skills, or nothing beside the earlier training and speeds", async (name, key) => {
    const { take, open, steady, reimport, read, save } = await world(name, 'VRGR', { earlier: { [`species:${key}`]: NONE } });
    await take([], build => levelled(build, 3));
    // What the earlier race gave, kept by hand.
    const plain = await read();
    await save({ expectedRevision: plain.revisions.build, build: { ...plain.build, skills: { ...plain.build.skills, perception: { rank: 'proficient' } } }, entity: { speeds: { ...plain.entity.speeds, swim: 30 } } }).expect(200);
    const held = await read();
    await reimport();
    expect((await steady()).build).toEqual(held.build);
    expect(await open()).toContain('branch.ancestral-legacy');
    const has = (sheet: PcSheet) => [skills(sheet), sheet.entity.speeds];
    const kept = await take([branch('ancestral-legacy', 'keep-earlier')]);
    expect([has(kept), answers(kept)['branch.ancestral-legacy']]).toEqual([has(held), 'keep-earlier']);
    const two = await take([branch('ancestral-legacy', 'two-skills'), answer('ancestral-legacy-skills', 'arcana', 'stealth')]);
    expect(has(two)).toEqual([['arcana', 'perception', 'stealth'], held.entity.speeds]);
    await steady();
    // Back to the earlier race's: the two skills go, and nothing the character had before.
    const again = await take([branch('ancestral-legacy', 'keep-earlier')]);
    expect(has(again)).toEqual(has(held));
    expect(answers(again)).not.toHaveProperty('ancestral-legacy-skills');
  });

  test('an Eladrin saves its season, changes one of its two trance trainings, and shows the DC of Fey Step', async () => {
    const { take, steady, open } = await world('Eladrin', 'MPMM', { scores: { int: 10, wis: 14, cha: 18 } });
    const bare = await take([], build => levelled(build, 3));
    expect(await open()).toEqual(expect.arrayContaining(['branch.season', 'trance-1', 'save-dc-ability']));
    const winter = await take([branch('season', 'winter'), answer('trance-1', 'weapon:longsword', 'tool:thieves-tools'), answer('save-dc-ability', 'cha')]);
    expect(answers(winter)).toMatchObject({ 'branch.season': 'winter', 'trance-1': 'weapon:longsword,tool:thieves-tools', 'save-dc-ability': 'cha' });
    expect(training(winter).filter(entry => !training(bare).includes(entry))).toHaveLength(2);
    // 8 + 4 for Charisma 18 + 2 for level 3.
    expect(winter.build.spellSources.map(({ ability, spells }) => [ability, spells])).toEqual([['cha', []]]);
    await steady();
    const summer = await take([branch('season', 'summer')]);
    expect([answers(summer), training(summer)]).toEqual([{ ...answers(winter), 'branch.season': 'summer' }, training(winter)]);
    const lute = await take([answer('trance-1', 'weapon:longsword', 'tool:lute')]);
    expect(training(lute)).toHaveLength(training(winter).length);
    expect(training(lute)).toEqual(expect.arrayContaining(training(winter).filter(entry => !/thieves/i.test(entry))));
    expect(training(lute).some(entry => /lute/i.test(entry))).toBe(true);
    const back = await take([answer('trance-1', 'weapon:longsword', 'tool:thieves-tools'), branch('season', 'winter')]);
    expect([answers(back), training(back)]).toEqual([answers(winter), training(winter)]);
    await steady();
  });

  // MTF p61: the season of the lineage is a question of the feature it is held as, changed with Edit choices.
  test('a Mordenkainen Eladrin saves its season with its lineage and changes it on the feature', async () => {
    const { take, option, read, save, steady, catalog, previewAcquire } = await world('Elf', 'PHB', { subraces: records('races.json', 'subrace', 'Eladrin|MTF') });
    const elf = await option('species', 'Elf');
    const [key, value] = elf.choices.flatMap(choice => choice.kind === 'lineage' ? choice.options.map(entry => [choice.key, entry] as const) : [])[0];
    const winter = await take([picks(key, [`${value.id}`, value.name, { catalogId: value.id }])], build => levelled(build, 1), [branch('season', 'winter')]);
    const held = winter.build.features.find(feature => feature.source.catalogId === value.id)!;
    expect(held.choices).toMatchObject([{ key: 'branch.season', selections: [{ key: 'winter' }] }]);
    await steady();
    const sheet = await read();
    const summer = [picks('branch.season', ['summer', 'Summer'])];
    const { nodes, requests, invalid } = previewAcquire({ build: sheet.build, entity: sheet.entity, previous: sheet.build }, [{ optionId: value.id, featureId: held.id, editing: true }],
      { ticks: {}, choices: {} }, await catalog());
    expect([nodes[0].reached.map(choice => choice.key), requests, invalid]).toEqual([['branch.season'], [], false]);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(entry => entry.id === held.id ? { ...entry, choices: summer } : entry) } }).expect(200);
    const after = await steady();
    expect(after.build.features).toEqual(sheet.build.features.map(entry => entry.id === held.id ? { ...entry, choices: summer } : entry));
  });

  test('a Githyanki from before the import keeps its tool and skill as the answers, and can now change the tool to a weapon', async () => {
    const KEY = 'species:githyanki|mpmm';
    const { take, open, steady, reimport } = await world('Githyanki', 'MPMM', { earlier: content => ({ [KEY]: { ...content[KEY], choices: content[KEY].choices.map(choice =>
      choice.key === 'tool-1-any' && choice.kind === 'proficiency' ? { ...choice, label: 'Choose tool proficiencies', values: choice.values.filter(({ category }) => category === 'tool') } : choice) } }) });
    const held = await take([answer('skill-1', 'arcana'), answer('tool-1-any', 'tool:lute')], build => levelled(build, 1));
    await reimport();
    expect((await steady()).build).toEqual(held.build);
    expect(await open()).not.toEqual(expect.arrayContaining(['tool-1-any']));
    const changed = await take([answer('tool-1-any', 'weapon:longsword')]);
    expect([skills(changed), training(changed).some(entry => /lute/i.test(entry)), training(changed).some(entry => /longsword/i.test(entry))]).toEqual([skills(held), false, true]);
  });

  // One question each, answered, changed and answered back: what the first answer gave goes, and only that.
  test.each([
    ['Astral Elf', 'AAG', 'trance-skill-1', 'arcana', 'stealth'], ['Astral Elf', 'AAG', 'trance-1', 'weapon:longsword', 'tool:lute'],
    ['Githyanki', 'MPMM', 'skill-1', 'arcana', 'stealth'], ['Githyanki', 'MPMM', 'tool-1-any', 'tool:lute', 'weapon:longsword'],
    ['Kalashtar', 'EFA', 'skill-1', 'arcana', 'stealth'], ['Khoravar', 'EFA', 'skill-1', 'skill:arcana', 'tool:thieves-tools'],
  ])('%s (%s) changes %s from %s to %s and back', async (name, source, key, one, other) => {
    const { take, steady } = await world(name, source);
    const bare = await take([], build => levelled(build, 1));
    const has = (sheet: PcSheet) => [...skills(sheet), ...training(sheet)];
    const added = (sheet: PcSheet) => { const before = has(bare); return has(sheet).filter(entry => !before.includes(entry)); };
    const taken = await take([answer(key, one)]);
    const word = (value: string) => new RegExp(value.replace(/^\w+:/, '').split('-')[0], 'i');
    expect(added(taken)).toEqual([expect.stringMatching(word(one))]);
    await steady();
    const changed = await take([answer(key, other)]);
    expect([added(changed), answers(changed)[key]]).toEqual([[expect.stringMatching(word(other))], other]);
    expect(has(await take([answer(key, one)]))).toEqual(has(taken));
  });

  test.each([['Sea Elf', 'MPMM'], ['Shadar-Kai', 'MPMM']])('%s (%s) takes two trainings it lacks', async (name, source) => {
    const { take, steady } = await world(name, source);
    const bare = await take([], build => levelled(build, 1));
    const taken = await take([answer('trance-1', 'weapon:longsword', 'weapon:net')]);
    expect(training(taken)).toHaveLength(training(bare).length + 2);
    await steady();
    expect(training(await take([answer('trance-1', 'weapon:net', 'tool:lute')]))).toHaveLength(training(bare).length + 2);
  });

  // EFA p36: the cantrip is a choice of level 1. Undoing level 1 leaves no class level at all.
  test('a Khoravar keeps its cantrip when its only level is undone to take another class', async () => {
    const { take, undo, species, createSpell } = await world('Khoravar', 'EFA', { spells: true });
    const id = await createSpell('Light', false, 0, false, 'XPHB');
    const taken = await take([answer('spellcasting-ability', 'wis'), answer('skill-1', 'skill:arcana'), picks('spells-1-known-1-_-1', ['new-1', 'Light', { spellId: id }])], build => levelled(build, 1));
    expect(taken.build.spellSources.map(({ spells }) => spells.map(({ name }) => name))).toEqual([['Light']]);
    const undone = await undo(1, [await species()]);
    expect(undone.build.classes).toEqual([]);
    expect([undone.build.species, undone.build.spellSources, skills(undone)]).toEqual([taken.build.species, taken.build.spellSources, skills(taken)]);
  });

  // The staff casts with its wielder's numbers: proficiency 2, and the modifier of a spellcasting ability where there is one.
  test.each([
    ['Kender', 'DSotDQ', 'save-dc-ability', { attack: 2, dc: 10 }], ['Duergar', 'MPMM', 'spellcasting-ability', { attack: 6, dc: 14 }],
    ['Deep Gnome', 'MPMM', 'spellcasting-ability', { attack: 6, dc: 14 }], ['Aarakocra', 'MPMM', 'spellcasting-ability', { attack: 6, dc: 14 }],
  ])("%s (%s) at level 1 casts from a staff with the same numbers for its player and the GM, its species hidden or not", async (name, source, key, numbers) => {
    const { take, species, hide, read, http, gm, replaceInventory } = await world(name, source, { scores: { cha: 18 } });
    await take([answer(key, 'cha')], build => levelled(build, 1));
    const { body } = await asToken(http.post('/api/dnd5e/items'), gm.token).send({ name: 'Staff of Embers', category: 'staff', source: 'homebrew', rarity: 'none', requiresAttunement: false, aliases: [],
      details: { effects: [{ kind: 'spell', name: 'Ember Lance', cost: { kind: 'atWill' } }] }, placement: { campaignIds: null, hidden: false } }).expect(201);
    await replaceInventory([{ name: 'Staff of Embers', quantity: 1, itemId: (body as { item: { id: number } }).item.id, equipped: true }]);
    const { id } = await species();
    for (const hidden of [false, true]) {
      if (hidden) await hide(id);
      const [player, master] = [await read(), await read(gm.token)];
      expect([player.build.species?.catalogId, master.build.species?.catalogId]).toEqual([hidden ? undefined : id, id]);
      for (const sheet of [player, master]) expect(sheet.calculated.itemSpells).toMatchObject([numbers]);
    }
  });

  test.each([['Kender', 'DSotDQ', 'wis', { wis: 16 }], ['Tauren', 'WoW', 'con', { con: 16 }]] as const)("%s (%s) keeps the ability of its save DC and shows the DC", async (name, source, ability, scores) => {
    const { take, steady } = await world(name, source, { scores });
    const taken = await take([answer('save-dc-ability', ability)], build => levelled(build, 1));
    expect(answers(taken)['save-dc-ability']).toBe(ability);
    expect(taken.build.spellSources.map(entry => [entry.ability, entry.spells])).toEqual([[ability, []]]);
    await steady();
  });
});
