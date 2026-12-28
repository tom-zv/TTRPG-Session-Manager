import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { pcSelectedBranches } from 'shared/domain/encounters/dnd5e/pcAcquire/branches.js';
import { pcDisplacedFeatures } from 'shared/domain/encounters/dnd5e/pcAcquire/replacements.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { dnd5ePool } from 'src/db.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// A printed class feature or its optional replacement, and an armor model, as one saved answer each (pinned 01b77a4f).

vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';

type Preview = {
  loading: boolean; invalid: boolean; requests: PcAcquireRequest[];
  nodes: { id: string; option: PcCatalogOptionDetail; removes: string[] }[];
};

type Answers = [PcCatalogOptionDetail, PcFeatureChoice[]][];
type Item = { option: PcCatalogOptionDetail; featureId?: string; editChoices?: boolean };

/** The classes a case takes, and no others: every option is imported and read for each case. */
const CLERIC = () => pinnedClasses(['cleric', 'PHB', 'Life|PHB']);
const RANGER = () => pinnedClasses(['ranger', 'PHB', 'Beast Master|PHB']);
const ARTIFICER = (book: 'EFA' | 'TCE') => () => pinnedClasses(['artificer', book, `Armorer|${book}`]);
// The WoW Hunter is printed as a copy of the 2024 Ranger, subclasses included.
const HUNTER = () => pinnedClasses(['ranger', 'XPHB', 'Beast Master|XPHB', 'Hunter|XPHB'], ['hunter', 'WoW', 'Beast Master|WoW', 'Hunter|WoW']);

async function world(classes: () => ReturnType<typeof pinnedClasses>, earlier?: Parameters<typeof pinnedWorld>[1]) {
  const classFile = classes();
  const made = await pinnedWorld({ classFile }, earlier);
  /** What the last preview said its save removes. */
  const removed: string[] = [];
  const options = new Map<number, PcCatalogOptionDetail>();
  const readAll = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options');
    for (const option of await Promise.all((rows as { id: number }[]).map(({ id }) => made.detail(id)))) options.set(option.id, option);
  };
  await readAll();
  /** Imports the classes as they are now, over what `earlier` gave. */
  const reimport = async () => {
    await made.load({ classFile });
    await readAll();
  };
  const held = (sheet: PcSheet) => sheet.build.features.map(feature => feature.name);
  const featureOf = (sheet: PcSheet, name: string) => sheet.build.features.find(feature => feature.name === name)!;
  /** The save of what the client's preview sends for these options, each answered as given. */
  const take = async (items: Item[], answers: Answers = [], build?: (held: PcBuild) => PcBuild, token?: string) => {
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: (base: object, items: object[], answers: object, catalog: object) => Preview };
    const sheet = await made.read();
    const next = build ? build(sheet.build) : sheet.build;
    const base = { build: next, entity: sheet.entity, previous: sheet.build };
    const given = new Map(answers.map(([option, list]) => [option.id, list]));
    const asked = items.map(({ option, featureId }) => ({ optionId: option.id, classId: ID, editing: true, ...(featureId ? { featureId } : {}) }));
    const choices: Record<string, object> = {};
    const preview = () => previewAcquire(base, asked, { ticks: {}, choices }, { options, failed: new Set() });
    for (let step = 0; step < 8; step += 1) {
      for (const node of preview().nodes) {
        choices[node.id] = Object.fromEntries((given.get(node.option.id) ?? []).map(answer => [answer.key, { picks: answer.selections, dirty: true }]));
      }
    }
    const final = preview();
    expect([final.loading, final.invalid]).toEqual([false, false]);
    removed.splice(0, removed.length, ...new Set(final.nodes.flatMap(node => node.removes)));
    // The test world holds no spells: the subclasses' spell lines are left out.
    const acquire = final.requests.map(request => ({ ...request, keys: request.keys.filter(key => !key.includes(':spell:')) }));
    // Edit choices writes the owner's changed answer on the build as well as sending the acquisition requests.
    const editing = items.find(item => item.editChoices);
    const submitted = editing ? { ...next, features: next.features.map(feature => feature.id === editing.featureId
      ? { ...feature, choices: given.get(editing.option.id)! } : feature) } : next;
    const response = await made.save({ expectedRevision: sheet.revisions.build, build: submitted, acquire }, token);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** Takes a class at a level, with a subclass from its level. */
  const level = async (klass: PcCatalogOptionDetail, to: number, subclass?: PcCatalogOptionDetail, answers: Answers = []) => {
    const sheet = await made.read();
    const request = made.levelTo(sheet, klass, to);
    const classes = request.build.classes.map(entry => subclass && !entry.subclass
      ? { ...entry, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } } : entry);
    return take([{ option: klass }, ...(subclass ? [{ option: subclass }] : [])], answers, () => ({ ...request.build, classes }));
  };
  const open = (sheet: PcSheet, option: PcCatalogOptionDetail, featureId?: string) =>
    pcAcquireChoices(option, { build: sheet.build, entity: sheet.entity, classId: ID, featureId: featureId as never, characterLevel: sheet.build.classes[0]?.level ?? 1 })
      .map(choice => choice.key);
  const named = async (kind: 'class' | 'subclass' | 'classFeature' | 'subclassFeature', name: string, source: string) => {
    const found = [...options.values()].find(option => option.kind === kind && option.name === name && option.source === source);
    if (!found) throw new Error(`No ${kind} ${name} (${source}).`);
    return found;
  };
  const pool = (sheet: PcSheet, label: string) => sheet.build.pools.find(entry => entry.label === label);
  const spend = async (sheet: PcSheet, label: string) => {
    const { id } = pool(sheet, label)!;
    const response = await made.command({ kind: 'spendPool', poolId: id, amount: 1, expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
    expect(response.body.details ?? response.body.error).toBeUndefined();
    return id;
  };
  const spent = (sheet: PcSheet, label: string) => {
    const entry = pool(sheet, label);
    return entry ? sheet.play.spent[entry.id] ?? 0 : undefined;
  };
  return { ...made, removed, options, reimport, held, featureOf, take, level, open, named, pool, spend, spent };
}

const group = (id: string, choice: string, label: string) => picks(`branch.${id}`, [choice, label]);
const printed = (id: string, label: string) => group(id, 'printed', label);
const replacement = (id: string, label: string) => group(id, 'replacement', label);
const answers = (sheet: PcSheet) => sheet.build.classes[0]?.subclass?.choices?.map(choice => choice.selections[0]?.label) ?? [];

describe.skipIf(!existsSync(join(pinnedData, 'class/class-cleric.json')))('a printed class feature or its replacement', () => {
  // PHB p. 61 and TCE p. 30: Blessed Strikes "replaces the Divine Strike feature".
  test('a Life Cleric takes one of the two, changes it, keeps it through a reload, and loses answer and feature with the level', async () => {
    const { named, level, take, open, held, unchanged, undo, options } = await world(CLERIC);
    const [cleric, life] = [await named('class', 'Cleric', 'PHB'), await named('subclass', 'Life Domain', 'PHB')];
    const both = ['Divine Strike', 'Blessed Strikes'];
    const chosen = (sheet: PcSheet) => held(sheet).filter(name => both.includes(name));

    let sheet = await level(cleric, 8, life);
    expect([chosen(sheet), open(sheet, life)]).toEqual([[], ['branch.replaces-divine-strike']]);
    sheet = await take([{ option: life }], [[life, [printed('replaces-divine-strike', 'Divine Strike')]]]);
    expect([chosen(sheet), answers(sheet)]).toEqual([['Divine Strike'], ['Divine Strike']]);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);

    sheet = await take([{ option: life }], [[life, [replacement('replaces-divine-strike', 'Blessed Strikes')]]]);
    expect([chosen(sheet), answers(sheet)]).toEqual([['Blessed Strikes'], ['Blessed Strikes']]);
    sheet = await take([{ option: life }], [[life, [printed('replaces-divine-strike', 'Divine Strike')]]]);
    expect(chosen(sheet)).toEqual(['Divine Strike']);

    sheet = await undo(8, [...options.values()]);
    expect(chosen(sheet)).toEqual([]);
    expect(answers(sheet)).toEqual([]);
  });

  test('a hidden replacement leaves the printed feature without a question, and a later answer swaps it', async () => {
    const { named, level, take, open, held, hide, detail, options, unchanged, read } = await world(CLERIC);
    const [cleric, life, blessed] = [await named('class', 'Cleric', 'PHB'), await named('subclass', 'Life Domain', 'PHB'), await named('subclassFeature', 'Blessed Strikes', 'TCE')];
    await hide(blessed.id);
    options.set(life.id, await detail(life.id));
    let sheet = await level(cleric, 8, life);
    expect([held(sheet).includes('Divine Strike'), held(sheet).includes('Blessed Strikes'), open(sheet, options.get(life.id)!)]).toEqual([true, false, []]);
    await hide(blessed.id, false);
    options.set(life.id, await detail(life.id));
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    expect(open(await read(), options.get(life.id)!)).toEqual(['branch.replaces-divine-strike']);
    sheet = await take([{ option: life }], [[options.get(life.id)!, [replacement('replaces-divine-strike', 'Blessed Strikes')]]]);
    expect([held(sheet).includes('Divine Strike'), held(sheet).includes('Blessed Strikes')]).toEqual([false, true]);
  });

  test('a character from before holds both, keeps both through an import and Update, and the answer adds no copy', async () => {
    // What the converter gave before: every entry granted, no question.
    const life = 'subclass:life|cleric|phb|phb';
    const { named, level, take, open, held, reimport, command, read } = await world(CLERIC, { [life]: { choices: [], metadata: { subclassEntryLevel: 1 } } });
    const [cleric, domain] = [await named('class', 'Cleric', 'PHB'), await named('subclass', 'Life Domain', 'PHB')];
    let sheet = await level(cleric, 8, domain);
    const both = (from: PcSheet) => held(from).filter(name => name === 'Divine Strike' || name === 'Blessed Strikes').sort();
    expect(both(sheet)).toEqual(['Blessed Strikes', 'Divine Strike']);

    await reimport();
    await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: (await read()).revisions.build } }).expect(200);
    sheet = await read();
    const fresh = await named('subclass', 'Life Domain', 'PHB');
    expect([both(sheet), open(sheet, fresh)]).toEqual([['Blessed Strikes', 'Divine Strike'], ['branch.replaces-divine-strike']]);
    sheet = await take([{ option: fresh }], [[fresh, [replacement('replaces-divine-strike', 'Blessed Strikes')]]]);
    expect(both(sheet)).toEqual(['Blessed Strikes', 'Divine Strike']);
  });

  // TCE pp. 55-57: each optional Ranger feature "replaces" one printed feature.
  test('a Ranger keeps four pairs apart, their improvements follow, and a spent use survives a change and back', async () => {
    const { named, level, take, held, spend, spent, unchanged, undo, options } = await world(RANGER);
    const ranger = await named('class', 'Ranger', 'PHB');
    const chosen = (to: 'printed' | 'replacement') => {
      const make = to === 'printed' ? printed : replacement;
      return [make('replaces-favored-enemy', to === 'printed' ? 'Favored Enemy' : 'Favored Foe'),
        make('replaces-natural-explorer', to === 'printed' ? 'Natural Explorer' : 'Deft Explorer'),
        make('replaces-primeval-awareness', to === 'printed' ? 'Primeval Awareness' : 'Primal Awareness'),
        make('replaces-hide-in-plain-sight', to === 'printed' ? 'Hide in Plain Sight' : "Nature's Veil")];
    };
    const pairs = (sheet: PcSheet) => held(sheet).filter(name => /favored|explorer|awareness|hide in plain|nature's veil/i.test(name)).sort();

    let sheet = await level(ranger, 10, undefined, [[ranger, chosen('printed')]]);
    expect(pairs(sheet)).toEqual(['Favored Enemy', 'Favored Enemy and Natural Explorer improvements', 'Hide in Plain Sight', 'Natural Explorer',
      'Natural Explorer improvement', 'Primeval Awareness']);
    sheet = await take([{ option: ranger }], [[ranger, chosen('replacement')]]);
    expect(pairs(sheet)).toEqual(['Deft Explorer', 'Deft Explorer Improvement', 'Deft Explorer Improvement', 'Favored Foe', "Nature's Veil", 'Primal Awareness']);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);

    const id = await spend(after, 'Favored Foe');
    sheet = await take([{ option: ranger }], [[ranger, [printed('replaces-favored-enemy', 'Favored Enemy'), ...chosen('replacement').slice(1)]]]);
    expect(pairs(sheet)).toEqual(['Deft Explorer', 'Deft Explorer Improvement', 'Deft Explorer Improvement', 'Favored Enemy',
      'Favored Enemy and Natural Explorer improvements', "Nature's Veil", 'Primal Awareness']);
    expect(spent(sheet, 'Favored Foe')).toBeUndefined();
    sheet = await take([{ option: ranger }], [[ranger, chosen('replacement')]]);
    expect([pairs(sheet).filter(name => name === 'Favored Foe'), spent(sheet, 'Favored Foe'), sheet.build.pools.some(entry => entry.id === id)])
      .toEqual([['Favored Foe'], 1, true]);

    const stored = (from: PcSheet) => from.build.classes[0].origin.choices?.map(choice => choice.selections[0]?.label).sort();
    sheet = await undo(10, [...options.values()]);
    expect(stored(sheet)).toEqual(['Deft Explorer', 'Favored Foe', 'Primal Awareness']);
    expect(pairs(sheet)).toEqual(['Deft Explorer', 'Deft Explorer Improvement', 'Favored Foe', 'Primal Awareness']);
  });

  test('a Beast Master takes one companion feature', async () => {
    const { named, level, take, held, featureOf, open } = await world(RANGER);
    const [ranger, beasts] = [await named('class', 'Ranger', 'PHB'), await named('subclass', 'Beast Master', 'PHB')];
    const feature = await named('subclassFeature', 'Beast Master', 'PHB');
    let sheet = await level(ranger, 3, beasts);
    const companion = (from: PcSheet) => held(from).filter(name => name.includes('Companion'));
    const owner = featureOf(sheet, 'Beast Master').id;
    expect([companion(sheet), open(sheet, feature, owner)]).toEqual([[], ['branch.replaces-ranger-s-companion']]);
    sheet = await take([{ option: feature, featureId: owner }], [[feature, [replacement('replaces-ranger-s-companion', 'Primal Companion')]]]);
    expect(companion(sheet)).toEqual(['Primal Companion']);
    sheet = await take([{ option: feature, featureId: owner }], [[feature, [printed('replaces-ranger-s-companion', "Ranger's Companion")]]]);
    expect(companion(sheet)).toEqual(["Ranger's Companion"]);
  });

  test('Edit choices goes back to the printed companion once the replacement is hidden (C15-1-R5)', async () => {
    const { named, level, take, featureOf, hide, read, save, owner: player, gm } = await world(RANGER);
    const feature = await named('subclassFeature', 'Beast Master', 'PHB');
    const sheet = await level(await named('class', 'Ranger', 'PHB'), 3, await named('subclass', 'Beast Master', 'PHB'));
    const { id } = featureOf(sheet, 'Beast Master');
    await take([{ option: feature, featureId: id }], [[feature, [replacement('replaces-ranger-s-companion', 'Primal Companion')]]]);
    await hide((await named('subclassFeature', 'Primal Companion', 'TCE')).id);
    const back = [printed('replaces-ranger-s-companion', "Ranger's Companion")];
    for (const token of [player.token, gm.token]) {
      const { build, revisions } = await read();
      await save({ expectedRevision: revisions.build, build: { ...build, features: build.features.map(entry => entry.id === id ? { ...entry, choices: back } : entry) } }, token).expect(200);
      expect(featureOf(await read(), 'Beast Master').choices).toMatchObject([{ key: 'branch.replaces-ranger-s-companion', selections: [{ key: 'printed' }] }]);
    }
  });
});

// TCE p. 15 and EFA p. 15: one armor model, which Perfected Armor's benefits depend on.
describe.skipIf(!existsSync(join(pinnedData, 'class/class-artificer.json')))('an Artificer armor model', () => {
  test('EFA: the model and its Perfected Armor counter follow one answer, and spent uses survive a change and back', async () => {
    const { named, level, take, held, featureOf, spend, spent, unchanged, undo, options } = await world(ARTIFICER('EFA'));
    const [artificer, armorer] = [await named('class', 'Artificer', 'EFA'), await named('subclass', 'Armorer', 'EFA')];
    const model = await named('subclassFeature', 'Armor Model', 'EFA');
    const target = async (name: string) => await named('subclassFeature', name, 'EFA');
    const models = (sheet: PcSheet) => held(sheet).filter(name => ['Dreadnaught', 'Guardian', 'Infiltrator'].includes(name));
    const choose = async (name: string, owner: string) => take([{ option: model, featureId: owner, editChoices: true }],
      [[model, [picks('armor-model', ['new-1', name, { catalogId: (await target(name)).id }])]]]);

    let sheet = await level(artificer, 15, armorer);
    const owner = featureOf(sheet, 'Armor Model').id;
    expect(models(sheet)).toEqual([]);
    sheet = await choose('Guardian', owner);
    expect(models(sheet)).toEqual(['Guardian']);
    expect(spent(sheet, 'Guardian')).toBe(0);
    expect(spent(sheet, 'Infiltrator')).toBeUndefined();
    const { before, after } = await unchanged();
    expect(after).toEqual(before);

    const id = await spend(after, 'Guardian');
    sheet = await choose('Infiltrator', owner);
    expect([models(sheet), spent(sheet, 'Guardian'), spent(sheet, 'Infiltrator')]).toEqual([['Infiltrator'], undefined, 0]);
    sheet = await choose('Dreadnaught', owner);
    expect([models(sheet), spent(sheet, 'Guardian'), spent(sheet, 'Infiltrator'), spent(sheet, 'Giant Stature')])
      .toEqual([['Dreadnaught'], undefined, undefined, 0]);
    expect(featureOf(sheet, 'Perfected Armor').choices.map(choice => choice.selections[0]?.label)).toEqual(['Dreadnaught']);
    const stature = await spend(sheet, 'Giant Stature');
    sheet = await choose('Guardian', owner);
    sheet = await choose('Dreadnaught', owner);
    expect([spent(sheet, 'Giant Stature'), sheet.build.pools.some(entry => entry.id === stature)]).toEqual([1, true]);
    sheet = await choose('Guardian', owner);
    expect([models(sheet), spent(sheet, 'Guardian'), spent(sheet, 'Infiltrator'), sheet.build.pools.some(entry => entry.id === id)])
      .toEqual([['Guardian'], 1, undefined, true]);

    sheet = await undo(15, [...options.values()]);
    expect([models(sheet), spent(sheet, 'Guardian'), held(sheet).includes('Perfected Armor')]).toEqual([['Guardian'], undefined, false]);
  });

  // EFA p. 11 and p. 15-16: the model's weapon and Infiltrator's speed come with the worn armor and the level.
  test('EFA: the model weapon and speed follow the model and level, and the stored spell counter spends, rests and goes with Undo', async () => {
    const made = await world(ARTIFICER('EFA'));
    const { named, level, take, featureOf, pool, spend, spent, unchanged, undo, options, read, save, command, gm, http, replaceInventory } = made;
    const [artificer, armorer] = [await named('class', 'Artificer', 'EFA'), await named('subclass', 'Armorer', 'EFA')];
    const model = await named('subclassFeature', 'Armor Model', 'EFA');
    const { body } = await asToken(http.post('/api/dnd5e/items'), gm.token).send({ source: 'XPHB', rarity: 'none', requiresAttunement: false, aliases: [],
      name: 'Leather Armor', category: 'light armor', details: { armorClass: 11, effects: [{ kind: 'armorClass', mode: 'base', value: 11 }] }, placement: { campaignIds: null, hidden: false } }).expect(201);
    const lines = (sheet: PcSheet) => sheet.calculated.attacks.filter(entry => entry.id.startsWith('unarmed:'))
      .map(entry => [entry.name, entry.rollValue, entry.damageValues[0].expression]);
    const counter = 'Spell-Storing Item (refills when you store a spell after a Long Rest)';

    const first = await read();
    await save({ expectedRevision: first.revisions.build, build: first.build, entity: { abilityScores: { ...first.entity.abilityScores, int: 20 } } }, gm.token).expect(200);
    let sheet = await level(artificer, 15, armorer);
    const owner = featureOf(sheet, 'Armor Model').id;
    const choose = async (name: string) => take([{ option: model, featureId: owner }],
      [[model, [picks('armor-model', ['new-1', name, { catalogId: (await named('subclassFeature', name, 'EFA')).id }])]]]);
    sheet = await choose('Guardian');
    // Without armor the sheet gives no weapon.
    expect(lines(sheet)).toEqual([]);
    await replaceInventory([{ name: 'Leather Armor', quantity: 1, itemId: (body as { item: { id: number } }).item.id, equipped: true }]);
    sheet = await read();
    const walk = sheet.calculated.speeds.walk!;
    // Wearing ordinary armor alone does not activate the Arcane Armor model.
    expect(lines(sheet)).toEqual([]);
    const { rowId, itemId, name } = sheet.inventory.items[0];
    await command({ kind: 'artificer', action: { type: 'armor', rowId, tools: true }, expected: sheet.revisions }).expect(200);
    sheet = await read();
    // Int 20 is +5, the proficiency bonus at 15 is +5.
    expect(lines(sheet)).toEqual([['Thunder Pulse', 11, '1d10+6']]);
    await command({ kind: 'setHp', hp: 1, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200);
    const field = async () => {
      await command({ kind: 'artificer', action: { type: 'defensiveField' }, expected: (await read()).revisions }).expect(200);
      expect((await read()).vitals.tempHp).toBe(15);
    };
    await field();
    await replaceInventory([{ name, rowId, itemId, quantity: 1, equipped: false }]);
    expect((await read()).vitals.tempHp).toBe(0);
    await replaceInventory([{ name, rowId, itemId, quantity: 1, equipped: true }]);
    await field();
    sheet = await choose('Infiltrator');
    expect(sheet.vitals.tempHp).toBe(0);
    expect([lines(sheet), sheet.calculated.speeds.walk]).toEqual([[['Lightning Launcher', 11, '2d6+6']], walk + 5]);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    expect(after.build.attacks).toEqual([]);

    expect(pool(after, counter)).toBeDefined();
    expect(after.calculated.pools.find(entry => entry.id === pool(after, counter)!.id)?.capacity).toBe(10);
    await spend(after, counter);
    sheet = await read();
    expect(spent(sheet, counter)).toBe(1);
    await command({ kind: 'rest', expected: { build: sheet.revisions.build, play: sheet.revisions.play }, rest: { kind: 'long', completed: true } }).expect(200);
    expect(spent(await read(), counter)).toBe(0);

    // Below level 15 the die goes back, below 9 the +1.
    sheet = await undo(15, [...options.values()]);
    expect(lines(sheet)).toEqual([['Lightning Launcher', 11, '1d6+6']]);
    sheet = await undo(9, [...options.values()]);
    expect([lines(sheet), sheet.calculated.speeds.walk, spent(sheet, counter)]).toEqual([[['Lightning Launcher', 8, '1d6+5']], walk + 5, undefined]);
    sheet = await undo(3, [...options.values()]);
    expect(lines(sheet)).toEqual([]);
  });

  test('TCE: a model is a package of its parts, Perfected Armor takes its upgrade, and both follow a change', async () => {
    const { named, level, take, held, featureOf, spend, spent } = await world(ARTIFICER('TCE'));
    const [artificer, armorer] = [await named('class', 'Artificer', 'TCE'), await named('subclass', 'Armorer', 'TCE')];
    const model = await named('subclassFeature', 'Armor Model', 'TCE');
    const parts = (sheet: PcSheet) => held(sheet).filter(name => ['Thunder Gauntlets', 'Defensive Field', 'Lightning Launcher', 'Powered Steps',
      'Dampening Field', 'Guardian', 'Infiltrator'].includes(name)).sort();
    let sheet = await level(artificer, 15, armorer);
    const owner = featureOf(sheet, 'Armor Model').id;
    expect(parts(sheet)).toEqual([]);
    const choose = (id: string, name: string) => take([{ option: model, featureId: owner }], [[model, [group('armor-model', id, name)]]]);
    sheet = await choose('guardian', 'Guardian');
    expect(parts(sheet)).toEqual(['Defensive Field', 'Guardian', 'Thunder Gauntlets']);
    expect(featureOf(sheet, 'Perfected Armor').choices.map(choice => choice.selections[0]?.label)).toEqual(['Guardian']);
    await spend(sheet, 'Defensive Field');
    sheet = await choose('infiltrator', 'Infiltrator');
    expect(parts(sheet)).toEqual(['Dampening Field', 'Infiltrator', 'Lightning Launcher', 'Powered Steps']);
    expect([featureOf(sheet, 'Perfected Armor').choices.map(choice => choice.selections[0]?.label), spent(sheet, 'Defensive Field')]).toEqual([['Infiltrator'], undefined]);
    sheet = await choose('guardian', 'Guardian');
    expect([parts(sheet), spent(sheet, 'Defensive Field')]).toEqual([['Defensive Field', 'Guardian', 'Thunder Gauntlets'], 1]);
  });

  // TCE p. 15 and EFA p. 15, Arcane Armor: "the arcane armor lacks this requirement for you".
  test.each(['TCE', 'EFA'] as const)('%s: an Armorer is not slowed by armor above their Strength until the level that gave Arcane Armor is undone', async book => {
    const { named, level, take, featureOf, undo, options, save, read, hide, gm, http, replaceInventory, command } = await world(ARTIFICER(book));
    const [artificer, armorer, model] = [await named('class', 'Artificer', book), await named('subclass', 'Armorer', book), await named('subclassFeature', 'Armor Model', book)];
    const wear = async (name: string, strength: number, value: number) => {
      const { body } = await asToken(http.post('/api/dnd5e/items'), gm.token).send({ name, category: 'heavy armor', source: 'HB', rarity: 'none', requiresAttunement: false, aliases: [],
        details: { armorClass: value, strength, effects: [{ kind: 'armorClass', mode: 'base', value, dexCap: 0 }] }, placement: { campaignIds: null, hidden: false } }).expect(201);
      await replaceInventory([{ name, quantity: 1, itemId: (body as { item: { id: number } }).item.id, equipped: true }]);
      const worn = await read();
      expect(worn.calculated.speeds).toEqual({ walk: book === 'EFA' ? 20 : 30 });
      if (book === 'EFA') {
        await command({ kind: 'artificer', action: { type: 'armor', rowId: worn.inventory.items[0].rowId, tools: true }, expected: worn.revisions }).expect(200);
      }
      return read();
    };
    let sheet = await level(artificer, 3, armorer);
    await save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { speeds: { walk: 30 }, abilityScores: { ...sheet.entity.abilityScores, str: 8 } } }).expect(200);
    expect((await wear('Plate Armor', 15, 18)).calculated.speeds).toEqual({ walk: 30 });
    sheet = await wear('Chain Mail', 13, 16);
    expect(sheet.calculated.speeds).toEqual({ walk: 30 });
    // Powered Steps of the 2020 Infiltrator adds its 5 feet to the whole speed.
    if (book === 'TCE') sheet = await take([{ option: model, featureId: featureOf(sheet, 'Armor Model').id }], [[model, [group('armor-model', 'infiltrator', 'Infiltrator')]]]);
    expect(sheet.calculated.speeds).toEqual({ walk: book === 'TCE' ? 35 : 30 });
    // The player reads the speed a hidden Arcane Armor gives, as the GM does.
    const arcane = await named('subclassFeature', 'Arcane Armor', book);
    await hide(arcane.id);
    expect((await read()).calculated.speeds).toEqual(sheet.calculated.speeds);
    await hide(arcane.id, false);
    expect((await undo(3, [...options.values()])).calculated.speeds).toEqual({ walk: 20 });
  });
});

// Characters saved from the catalog as the importer built it before these questions: every entry granted, nothing asked.
describe.skipIf(!existsSync(join(pinnedData, 'class/class-artificer.json')))('a character from before the question', () => {
  const EMPTY = { choices: [], metadata: {} };
  const LIFE = { 'subclass:life|cleric|phb|phb': { choices: [], metadata: { subclassEntryLevel: 1 } } };
  const counter = (key: string, label: string) => ({ key, label, capacity: { kind: 'formula' as const, by: 'proficiency' as const, factor: 0, ability: 'int' as const, minimum: 1 },
    recovery: [{ on: 'long' as const, kind: 'all' as const }] });
  const ARMOR = Object.fromEntries(['EFA', 'TCE'].flatMap(book => {
    const at = (name: string, level: number) => `subclassFeature:${name}|artificer|${book.toLowerCase()}|armorer|${book.toLowerCase()}|${level}|${book.toLowerCase()}`;
    return [[at('armor model', 3), EMPTY], [at('perfected armor', 15),
      book === 'EFA' ? { choices: [], metadata: { resources: [counter('guardian', 'Guardian'), counter('infiltrator', 'Infiltrator')] } } : EMPTY]];
  }));
  const names = (held: string[], ...wanted: string[]) => held.filter(name => wanted.includes(name)).sort();
  const update = async (made: Awaited<ReturnType<typeof world>>, originRef: string) => {
    await made.command({ kind: 'refreshOrigin', originRef, expected: { build: (await made.read()).revisions.build } }).expect(200);
    return made.read();
  };

  test('EFA: Update keeps both counters, and the answer adopts the held model, keeps the others and swaps only the linked one', async () => {
    const made = await world(ARTIFICER('EFA'), ARMOR);
    const { named, level, take, held, featureOf, spend, spent } = made;
    let sheet = await level(await named('class', 'Artificer', 'EFA'), 15, await named('subclass', 'Armorer', 'EFA'));
    const models = (from: PcSheet) => names(held(from), 'Dreadnaught', 'Guardian', 'Infiltrator');
    expect(models(sheet)).toEqual(['Dreadnaught', 'Guardian', 'Infiltrator']);
    await spend(sheet, 'Guardian');

    await made.reimport();
    sheet = await update(made, `feature:${featureOf(sheet, 'Perfected Armor').id}`);
    expect([spent(sheet, 'Guardian'), spent(sheet, 'Infiltrator')]).toEqual([1, 0]);

    const model = await named('subclassFeature', 'Armor Model', 'EFA');
    const owner = featureOf(sheet, 'Armor Model').id;
    const choose = async (name: string) => take([{ option: model, featureId: owner }],
      [[model, [picks('armor-model', ['new-1', name, { catalogId: (await named('subclassFeature', name, 'EFA')).id }])]]]);
    sheet = await choose('Guardian');
    expect([models(sheet), spent(sheet, 'Guardian'), spent(sheet, 'Infiltrator'), made.removed])
      .toEqual([['Dreadnaught', 'Guardian', 'Infiltrator'], 1, undefined, []]);
    sheet = await choose('Infiltrator');
    expect([models(sheet), spent(sheet, 'Guardian'), spent(sheet, 'Infiltrator'), made.removed])
      .toEqual([['Dreadnaught', 'Infiltrator'], undefined, 0, ['Guardian']]);
  });

  test('TCE: the answer adds no second part or upgrade, and a changed one swaps the linked ones', async () => {
    const made = await world(ARTIFICER('TCE'), ARMOR);
    const { named, level, take, held, featureOf } = made;
    let sheet = await level(await named('class', 'Artificer', 'TCE'), 15, await named('subclass', 'Armorer', 'TCE'));
    const parts = (from: PcSheet) => names(held(from), 'Thunder Gauntlets', 'Defensive Field', 'Lightning Launcher', 'Powered Steps', 'Dampening Field', 'Guardian', 'Infiltrator');
    const before = parts(sheet);
    expect(before).toHaveLength(7);

    await made.reimport();
    const model = await named('subclassFeature', 'Armor Model', 'TCE');
    const owner = featureOf(sheet, 'Armor Model').id;
    const choose = (id: string, name: string) => take([{ option: model, featureId: owner }], [[model, [group('armor-model', id, name)]]]);
    sheet = await choose('guardian', 'Guardian');
    expect([parts(sheet), made.removed]).toEqual([before, []]);
    sheet = await choose('infiltrator', 'Infiltrator');
    expect(parts(sheet)).toEqual(['Dampening Field', 'Infiltrator', 'Lightning Launcher', 'Powered Steps']);
  });

  /** A Life Cleric 8 from before who holds only Divine Strike, on the catalog as it is now. */
  const striker = async (change: (sheet: PcSheet) => PcSheet['build'] = sheet => sheet.build) => {
    const made = await world(CLERIC, LIFE);
    let sheet = await made.level(await made.named('class', 'Cleric', 'PHB'), 8, await made.named('subclass', 'Life Domain', 'PHB'));
    sheet = { ...sheet, build: { ...sheet.build, features: sheet.build.features.filter(feature => feature.name !== 'Blessed Strikes') } };
    await made.save({ expectedRevision: sheet.revisions.build, build: change(sheet) }).expect(200);
    await made.reimport();
    const life = await made.named('subclass', 'Life Domain', 'PHB');
    const answer = (to: 'printed' | 'replacement') => made.take([{ option: life }], [[life, [to === 'printed'
      ? printed('replaces-divine-strike', 'Divine Strike') : replacement('replaces-divine-strike', 'Blessed Strikes')]]]);
    const strikes = (from: PcSheet) => names(made.held(from), 'Divine Strike', 'Blessed Strikes');
    return { ...made, answer, strikes };
  };

  test('holding only the printed feature, the replacement takes its place, says so first, and Undo removes it with the level', async () => {
    const made = await striker();
    let sheet = await made.answer('replacement');
    expect([made.strikes(sheet), made.removed, answers(sheet)]).toEqual([['Blessed Strikes'], ['Divine Strike'], ['Blessed Strikes']]);
    const channel = made.held(sheet).filter(name => name.startsWith('Channel Divinity'));
    sheet = await made.undo(8, [...made.options.values()]);
    expect([made.strikes(sheet), answers(sheet), made.held(sheet).filter(name => name.startsWith('Channel Divinity'))]).toEqual([[], [], channel]);
  });

  test('a printed answer takes the held feature as its pick, and a change then replaces it', async () => {
    const made = await striker();
    let sheet = await made.read();
    const { id } = made.featureOf(sheet, 'Divine Strike');
    sheet = await made.answer('printed');
    expect([made.strikes(sheet), made.featureOf(sheet, 'Divine Strike').id, made.removed]).toEqual([['Divine Strike'], id, []]);
    sheet = await made.answer('replacement');
    expect([made.strikes(sheet), made.removed]).toEqual([['Blessed Strikes'], ['Divine Strike']]);
  });

  test('Undo keeps a copy given by hand ahead of the level that asks (C6c-1-R7)', async () => {
    const made = await world(CLERIC);
    const [cleric, life, blessed] = [await made.named('class', 'Cleric', 'PHB'), await made.named('subclass', 'Life Domain', 'PHB'), await made.named('subclassFeature', 'Blessed Strikes', 'TCE')];
    let sheet = await made.level(cleric, 5, life);
    const hand = { id: 'by-hand' as PcBuild['features'][number]['id'], name: blessed.name, source: { name: blessed.name, catalogId: blessed.id }, category: 'class' as const,
      acquiredAtLevel: 5, choices: [], paragraphs: ['Ahead of time.'] };
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [...sheet.build.features, hand] } }).expect(200);
    await made.level(cleric, 8);
    sheet = await made.take([{ option: life }], [[life, [replacement('replaces-divine-strike', 'Blessed Strikes')]]]);
    const strikes = (from: PcSheet) => from.build.features.filter(feature => /Strikes?$/.test(feature.name)).map(feature => [feature.id, feature.from]);
    expect(strikes(sheet)).toEqual([['by-hand', undefined]]);
    sheet = await made.undo(8, [...made.options.values()]);
    expect(strikes(sheet)).toEqual([['by-hand', undefined]]);
  });

  test('changing from an armor model held by hand names it and takes it (C6c-1-R8)', async () => {
    const made = await world(ARTIFICER('EFA'), ARMOR);
    const { named, level, take, held, featureOf } = made;
    let sheet = await level(await named('class', 'Artificer', 'EFA'), 3, await named('subclass', 'Armorer', 'EFA'));
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(feature => !['Dreadnaught', 'Infiltrator'].includes(feature.name)) } }).expect(200);
    await made.reimport();
    sheet = await made.read();
    const model = await named('subclassFeature', 'Armor Model', 'EFA');
    sheet = await take([{ option: model, featureId: featureOf(sheet, 'Armor Model').id }],
      [[model, [picks('armor-model', ['new-1', 'Infiltrator', { catalogId: (await named('subclassFeature', 'Infiltrator', 'EFA')).id }])]]]);
    expect([names(held(sheet), 'Dreadnaught', 'Guardian', 'Infiltrator'), made.removed]).toEqual([['Infiltrator'], ['Guardian']]);
  });

  test('holding both sides, no removal is announced when the answered one is hidden (C6c-1-R6)', async () => {
    const made = await world(CLERIC, LIFE);
    await made.level(await made.named('class', 'Cleric', 'PHB'), 8, await made.named('subclass', 'Life Domain', 'PHB'));
    await made.reimport();
    const [life, blessed] = [await made.named('subclass', 'Life Domain', 'PHB'), await made.named('subclassFeature', 'Blessed Strikes', 'TCE')];
    await made.take([{ option: life }], [[life, [replacement('replaces-divine-strike', 'Blessed Strikes')]]]);
    await made.hide(blessed.id);
    const shown = await made.detail(life.id, made.owner.token);
    made.options.set(life.id, shown);
    const { build } = await made.read(made.owner.token);
    const owner = `subclass:${ID}` as const;
    const selected = pcSelectedBranches(shown, build.classes[0].subclass!.choices ?? []);
    expect(pcDisplacedFeatures(build, owner, shown, selected, [])).toEqual([]);
  });

  test('a printed feature with the player\'s own text stays beside the replacement', async () => {
    const made = await striker(sheet => ({ ...sheet.build, features: sheet.build.features.map(feature => feature.name === 'Divine Strike'
      ? { ...feature, paragraphs: ['Radiant only, by table ruling.'], sourceParagraphs: feature.paragraphs } : feature) }));
    const sheet = await made.answer('replacement');
    expect(made.strikes(sheet)).toEqual(['Blessed Strikes', 'Divine Strike']);
  });

  test('homebrew of the same name and another class\'s copy are never taken or removed', async () => {
    const other = 'other' as typeof ID;
    const typed = (name: string) => ({ id: `typed-${name.split(' ')[0]}` as PcBuild['features'][number]['id'], name, source: { name }, category: 'other' as const, choices: [], paragraphs: ['Ours.'] });
    const made = await striker(sheet => {
      const strike = sheet.build.features.find(feature => feature.name === 'Divine Strike')!;
      return { ...sheet.build,
        classes: [...sheet.build.classes, { id: other, origin: { name: 'Warden' }, level: 1, hitDie: 8 as const }],
        levels: [...sheet.build.levels!, { level: 9, classId: other, spells: [] }],
        features: [...sheet.build.features, typed('Divine Strike'), typed('Blessed Strikes'), { ...strike, id: 'other-strike' as typeof strike.id, classId: other }] };
    });
    // A typed feature of the replacement's name leaves its line for the player to tick, as any typed twin does.
    let sheet = await made.answer('replacement');
    const rows = (from: PcSheet) => from.build.features.filter(feature => feature.name.endsWith(' Strikes') || feature.name === 'Divine Strike')
      .map(feature => `${feature.name}/${feature.source.catalogId === undefined ? 'typed' : feature.classId}`).sort();
    expect(rows(sheet)).toEqual(['Blessed Strikes/typed', 'Divine Strike/other', 'Divine Strike/typed']);
    sheet = await made.answer('printed');
    expect(rows(sheet)).toEqual(['Blessed Strikes/typed', 'Divine Strike/other', 'Divine Strike/typed']);
    expect(sheet.build.features.filter(feature => feature.name.endsWith(' Strike') || feature.name.endsWith(' Strikes')).map(feature => feature.from))
      .toEqual([undefined, undefined, undefined]);
    expect(made.removed).toEqual([]);
  });

  test('holding both, the answer links the chosen one and a change swaps only that one', async () => {
    const made = await world(CLERIC, LIFE);
    let sheet = await made.level(await made.named('class', 'Cleric', 'PHB'), 8, await made.named('subclass', 'Life Domain', 'PHB'));
    await made.reimport();
    const life = await made.named('subclass', 'Life Domain', 'PHB');
    const strikes = (from: PcSheet) => names(made.held(from), 'Divine Strike', 'Blessed Strikes');
    sheet = await made.take([{ option: life }], [[life, [replacement('replaces-divine-strike', 'Blessed Strikes')]]]);
    expect([strikes(sheet), made.removed]).toEqual([['Blessed Strikes', 'Divine Strike'], []]);
    sheet = await made.take([{ option: life }], [[life, [printed('replaces-divine-strike', 'Divine Strike')]]]);
    expect([strikes(sheet), made.removed]).toEqual([['Divine Strike'], ['Blessed Strikes']]);
  });

  test('a saved replacement that is hidden now keeps its question, offering the printed feature only', async () => {
    const made = await world(CLERIC);
    const { named, level, take, held, hide, detail, owner, options, read } = made;
    const [cleric, life, blessed] = [await named('class', 'Cleric', 'PHB'), await named('subclass', 'Life Domain', 'PHB'), await named('subclassFeature', 'Blessed Strikes', 'TCE')];
    await level(cleric, 8, life);
    await take([{ option: life }], [[life, [replacement('replaces-divine-strike', 'Blessed Strikes')]]]);
    await hide(blessed.id);
    const shown = await detail(life.id, owner.token);
    options.set(life.id, shown);
    // No field of the player's read names the hidden side (C6c-1-R5).
    expect(JSON.stringify(shown)).not.toContain('Blessed Strikes');
    expect((await detail(life.id)).metadata.groups?.flatMap(entry => entry.alternatives.map(side => side.label))).toContain('Blessed Strikes');
    expect(shown.metadata.groups?.find(entry => entry.id === 'replaces-divine-strike')).toMatchObject({ label: 'Divine Strike',
      alternatives: [{ id: 'printed', label: 'Divine Strike' }, { id: 'replacement', label: 'Its replacement' }] });
    const strike = await named('subclassFeature', 'Divine Strike', 'PHB');
    await hide(blessed.id, false);
    await hide(strike.id);
    const other = await detail(life.id, owner.token);
    expect(JSON.stringify({ metadata: other.metadata, choices: other.choices })).not.toContain('Divine Strike');
    await hide(strike.id, false);
    await hide(blessed.id);
    let sheet = await read();
    const asked = pcAcquireChoices(shown, { build: sheet.build, entity: sheet.entity, classId: ID, characterLevel: 8 });
    expect(asked.map(choice => [choice.label, 'values' in choice ? choice.values : []])).toEqual([['Divine Strike or its replacement', [{ value: 'printed', label: 'Divine Strike' }]]]);
    sheet = await take([{ option: life }], [[shown, [printed('replaces-divine-strike', 'Divine Strike')]]], undefined, owner.token);
    expect([names(held(sheet), 'Divine Strike', 'Blessed Strikes'), answers(sheet), open(sheet)]).toEqual([['Divine Strike'], ['Divine Strike'], []]);
    function open(from: PcSheet) {
      return pcAcquireChoices(shown, { build: from.build, entity: from.entity, classId: ID, characterLevel: 8 }).map(choice => choice.key);
    }
  });
});

// WoW p. 35: "This feature replaces the Roving feature for a Hunter with the Beast Master subclass."
describe.skipIf(!existsSync(join(pinnedData, 'class/class-hunter.json')))('a subclass feature in place of a class feature', () => {
  const BOTH = ['Roving', 'Pet Specialization'];
  const pets = (sheet: { build: PcBuild }) => BOTH.filter(name => sheet.build.features.some(feature => feature.name === name));
  const speed = (sheet: PcSheet) => sheet.calculated.speeds.walk;
  const hunter = async (made: Awaited<ReturnType<typeof world>>) => ({
    klass: await made.named('class', 'Hunter', 'WoW'),
    beasts: await made.named('subclass', 'Beast Master', 'WoW'),
    other: await made.named('subclass', 'Hunter', 'WoW'),
  });
  /** The save the change preview sends for another subclass, and what that preview no longer holds. */
  const change = async (made: Awaited<ReturnType<typeof world>>, to: PcCatalogOptionDetail) => {
    const { changeAcquisitions } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      changeAcquisitions: (sheet: PcSheet, plan: object, change: object, options: object) => object[] };
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: (base: object, items: object[], answers: object, catalog: object) => Preview };
    const sheet = await made.read();
    const request = { kind: 'subclass' as const, classId: ID, to: { name: to.name, catalogId: to.id } };
    const plan = resolveChangePlan(sheet, request, made.options);
    const preview = previewAcquire({ build: plan.build, entity: { ...sheet.entity, ...plan.entity }, stored: sheet.build, defaults: false },
      changeAcquisitions(sheet, plan, request, made.options), { ticks: {}, choices: {} }, { options: made.options, failed: new Set() });
    expect(preview.loading).toBe(false);
    const removes = BOTH.filter(name => sheet.build.features.some(feature => feature.name === name)
      && !plan.build.features.some(feature => feature.name === name));
    await made.save({ expectedRevision: sheet.revisions.build, build: plan.build, acquire: preview.requests }).expect(200);
    return { sheet: await made.read(), removes };
  };

  test('a Beast Master gets Pet Specialization and no Roving, other subclasses keep Roving, and a change swaps them', async () => {
    const made = await world(HUNTER);
    const { level, unchanged, undo, options } = made;
    const { klass, beasts, other } = await hunter(made);

    await level(klass, 5, beasts);
    let sheet = await level(klass, 6, beasts);
    expect([pets(sheet), speed(sheet)]).toEqual([['Pet Specialization'], 30]);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    sheet = await undo(6, [...options.values()]);
    expect(pets(sheet)).toEqual([]);
    // Several levels in one save.
    sheet = await level(klass, 8, beasts);
    expect([pets(sheet), speed(sheet)]).toEqual([['Pet Specialization'], 30]);

    const toOther = await change(made, other);
    expect([pets(toOther.sheet), speed(toOther.sheet), toOther.removes]).toEqual([['Roving'], 40, ['Pet Specialization']]);
    const back = await change(made, beasts);
    expect([pets(back.sheet), speed(back.sheet), back.removes]).toEqual([['Pet Specialization'], 30, ['Roving']]);
  });

  test('a Beast Master chosen late takes the Roving the character already holds', async () => {
    const made = await world(HUNTER);
    const { level } = made;
    const { klass, beasts } = await hunter(made);
    let sheet = await level(klass, 6);
    expect([pets(sheet), speed(sheet)]).toEqual([['Roving'], 40]);
    sheet = await level(klass, 7, beasts);
    expect([pets(sheet), speed(sheet)]).toEqual([['Pet Specialization'], 30]);
  });

  test('a Beast Master hidden from the player still takes no Roving when the player levels up', async () => {
    const made = await world(HUNTER);
    const { level, hide, levelTo, read, save, owner, gm, named, command } = made;
    const { klass, beasts } = await hunter(made);
    await level(klass, 5, beasts);
    const roving = await named('classFeature', 'Roving', 'XPHB');
    await hide(beasts.id);
    await command({ kind: 'grantLevel', level: 6, expected: { play: (await read()).revisions.play } }, gm.token).expect(200);
    const request = levelTo(await read(), klass, 6);
    // The test world holds no spells.
    const own = { ...request.acquire[0], keys: request.acquire[0].keys.filter(key => !key.includes(':spell:')) };
    expect(own.keys).toContain(`${klass.id}:feature:${roving.id}`);
    // What the preview sends: the class's lines, and the speeds of the feature it shows.
    const response = await save({ ...request, acquire: [own, { optionId: roving.id, classId: ID, featureId: 'preview-feature-1' as never, keys: [] }] }, owner.token);
    expect([response.status, response.body.details]).toEqual([200, undefined]);
    // A hidden subclass adds nothing of its own at a player's level-up, so neither feature arrives.
    const sheet = await read();
    expect([pets(sheet), speed(sheet)]).toEqual([[], 30]);
  });

  type LevelPreview = Preview & { build: PcBuild };
  /** What the level-up previews for this build: everything the change acquires, the features already held too. */
  const levelUpPreview = async (sheet: PcSheet, build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>, failed = new Set<number>()) => {
    const { changedAcquisitions, previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      changedAcquisitions: (previous: PcBuild, next: PcBuild) => object[];
      previewAcquire: (base: object, items: object[], answers: object, catalog: object) => LevelPreview };
    const preview = previewAcquire({ build, entity: sheet.entity, previous: sheet.build, leftOut: sheet.leftOutClassFeatures, defaults: false },
      changedAcquisitions(sheet.build, build), { ticks: {}, choices: {} }, { options, failed });
    expect([preview.loading, preview.invalid]).toEqual([false, false]);
    // The test world holds no spells.
    return { ...preview, requests: preview.requests.map(request => ({ ...request, keys: request.keys.filter(key => !key.includes(':spell:')) })) };
  };

  test('a Beast Master chosen at a level-up gives up the held Roving, as the level-up sends it', async () => {
    const made = await world(HUNTER);
    const { level, levelTo, read, save, options } = made;
    const { klass, beasts } = await hunter(made);
    await level(klass, 6);
    const sheet = await read();
    const request = levelTo(sheet, klass, 7);
    const build = { ...request.build, classes: request.build.classes.map(entry => ({ ...entry, subclass: { name: beasts.name, catalogId: beasts.id, choices: [] } })) };
    const preview = await levelUpPreview(sheet, build, options);
    expect(preview.nodes.find(node => node.option.id === beasts.id)?.removes).toEqual(['Roving']);
    expect(preview.build.features.filter(feature => BOTH.includes(feature.name)).map(feature => feature.name)).toEqual(['Pet Specialization']);
    const response = await save({ expectedRevision: sheet.revisions.build, build, acquire: preview.requests });
    expect([response.status, response.body.details]).toEqual([200, undefined]);
    const saved = await read();
    expect([pets(saved), speed(saved)]).toEqual([['Pet Specialization'], 30]);
  });

  test('a player whose Beast Master is hidden is shown no Roving, at the level-up or as an open decision', async () => {
    const made = await world(HUNTER);
    const { level, hide, levelTo, read, save, owner, gm, named, command, options } = made;
    const { klass, beasts } = await hunter(made);
    await level(klass, 5, beasts);
    const roving = await named('classFeature', 'Roving', 'XPHB');
    await hide(beasts.id);
    await command({ kind: 'grantLevel', level: 6, expected: { play: (await read()).revisions.play } }, gm.token).expect(200);
    const sheet = await read();
    expect(sheet.leftOutClassFeatures).toEqual({ [ID]: [roving.id] });
    const visible = new Map([...options].filter(([id]) => id !== beasts.id));
    const request = levelTo(sheet, klass, 6);
    const preview = await levelUpPreview(sheet, request.build, visible, new Set([beasts.id]));
    const response = await save({ expectedRevision: sheet.revisions.build, build: request.build, acquire: preview.requests }, owner.token);
    expect([response.status, response.body.details]).toEqual([200, undefined]);
    // The held subclass keeps its own name on the sheet; the read adds no link to it.
    expect(JSON.stringify(response.body)).not.toContain(`"catalogId":${beasts.id},`);
    const saved = await read();
    expect([pets(preview), speed(saved)]).toEqual([pets(saved), 30]);
    expect(pets(saved)).toEqual([]);
    // What the build status reads for each option held (`openDecisions`): the class asks for no Roving.
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: (base: object, items: object[], answers: object, catalog: object) => { nodes: { lines: { line: { label: string } }[] }[] } };
    const offered = previewAcquire({ build: saved.build, entity: saved.entity, leftOut: saved.leftOutClassFeatures }, [{ optionId: klass.id, classId: ID }],
      { ticks: {}, choices: {} }, { options: visible, failed: new Set([beasts.id]) });
    expect(offered.nodes[0].lines.map(view => view.line.label)).not.toContain('Roving');
  });

  test.each([['removes Roving', false], ['keeps a Roving whose text the player edited', true]])('a character from before holds both until Update, which %s', async (_, edited) => {
    const before = { 'subclass:beast master|hunter|wow|wow': { metadata: { subclassEntryLevel: 3 } } };
    const made = await world(HUNTER, before);
    const { level, reimport, command, read, save } = made;
    const { klass, beasts } = await hunter(made);
    let sheet = await level(klass, 6, beasts);
    expect([pets(sheet), speed(sheet)]).toEqual([BOTH, 40]);
    if (edited) {
      await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
        features: sheet.build.features.map(feature => feature.name === 'Roving' ? { ...feature, paragraphs: ['Mine.'], sourceParagraphs: feature.paragraphs } : feature) } }).expect(200);
    }
    await reimport();
    await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: (await read()).revisions.build } }).expect(200);
    sheet = await read();
    expect([pets(sheet), speed(sheet)]).toEqual(edited ? [BOTH, 40] : [['Pet Specialization'], 30]);
  });
});
