import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { dnd5ePool } from 'src/db.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// The magic items an Artificer knows how to make, as saved answers (C6c-5, pinned 01b77a4f): EFA p8 and p16, TCE p22.

vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';

type Preview = {
  loading: boolean; invalid: boolean; requests: PcAcquireRequest[]; build: PcBuild;
  nodes: { id: string; option: PcCatalogOptionDetail; errors: Record<string, string>; reached: PcCatalogChoice[] }[];
};
type FeatureId = PcSheet['build']['features'][number]['id'];
type Answers = [PcCatalogOptionDetail, PcFeatureChoice[]][];

const PLANS = 'classFeature:replicate magic item|artificer|efa|2|efa';
const records = () => ({ classFile: pinnedClasses(['artificer', 'EFA', 'Armorer|EFA']) });

/** The answer to a plan's question. `named`: an open row, with the item typed for it. */
const plan = (slot: number | 'armor', id: string, named?: string): PcFeatureChoice[] =>
  [picks(`branch.item-plan-${slot}`, [id, id]), ...(named ? [picks(`item-plan-${slot}-${id}`, ['manual', named])] : [])];

async function world(first: Parameters<typeof pinnedWorld>[0] = records(), earlier?: Parameters<typeof pinnedWorld>[1]) {
  const made = await pinnedWorld(first, earlier);
  const options = new Map<number, PcCatalogOptionDetail>();
  const readAll = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options');
    await Promise.all((rows as { id: number }[]).map(async ({ id }) => options.set(id, await made.detail(id))));
  };
  await readAll();
  /** `kind`: for a name that two options have, as a subclass and the feature that introduces it do. */
  const named = (name: string, kind?: PcCatalogKind) => {
    const found = [...options.values()].filter(option => option.name === name && (!kind || option.kind === kind));
    if (found.length !== 1) throw new Error(`${found.length} options named "${name}": ${found.map(option => option.kind).join(', ')}.`);
    return found[0];
  };
  const featureOf = (sheet: PcSheet, name: string) => sheet.build.features.find(feature => feature.name === name)!;
  /** What the client previews for these options with these answers, on the build as `change` leaves it. `change`: what a Level stop asks of it. */
  const preview = async (items: { option: PcCatalogOptionDetail; featureId?: string }[] | 'change', answers: Answers = [], change = (build: PcBuild) => build) => {
    const { previewAcquire, changedAcquisitions } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: (base: object, items: object[], answers: object, catalog: object) => Preview;
      changedAcquisitions: (before: PcBuild, after: PcBuild) => object[] };
    const sheet = await made.read();
    const build = change(sheet.build);
    const asked = items === 'change' ? changedAcquisitions(sheet.build, build) : items.map(({ option, featureId }) => ({ optionId: option.id, classId: ID, editing: true, ...(featureId ? { featureId } : {}) }));
    const choices: Record<string, object> = {};
    const run = () => previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, asked, { ticks: {}, choices }, { options, failed: new Set() });
    for (let step = 0; step < 4; step += 1) {
      const seen = new Map<number, number>();
      for (const node of run().nodes) {
        // An option listed twice answers its copies in turn.
        const own = answers.filter(([option]) => option.id === node.option.id);
        const copy = seen.get(node.option.id) ?? 0;
        seen.set(node.option.id, copy + 1);
        const given = (own[copy] ?? own[0])?.[1] ?? [];
        choices[node.id] = Object.fromEntries(given.map(({ key, selections }) => [key, selections[0]?.key !== 'manual' ? { picks: selections, dirty: true }
          : { picks: [], text: selections[0].label, dirty: true }]));
      }
    }
    return { sheet, build, final: run() };
  };
  /** Saves that preview, and reads the sheet as its player does. */
  const take = async (...args: Parameters<typeof preview>) => {
    const { sheet, build, final } = await preview(...args);
    expect([final.loading, final.nodes.map(node => node.errors).filter(errors => Object.keys(errors).length > 0)]).toEqual([false, []]);
    // The test world holds no spells: the class's and the subclass's spell lines are left out.
    const acquire = final.requests.map(request => ({ ...request, keys: request.keys.filter(key => !key.includes(':spell:')) }));
    const response = await made.save({ expectedRevision: sheet.revisions.build, build, acquire });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  const level = async (klass: PcCatalogOptionDetail, to: number, answers: Answers = [], subclass?: PcCatalogOptionDetail) => {
    const request = made.levelTo(await made.read(), klass, to);
    const classes = request.build.classes.map(entry => subclass && !entry.subclass
      ? { ...entry, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } } : entry);
    return take('change', answers, () => ({ ...request.build, classes }));
  };
  /** Edit choices: the feature's answers in the build, with no acquire request, as the client sends answers that grant nothing. */
  const edit = async (status: number, name: string, answers: PcFeatureChoice[], token?: string) => {
    const sheet = await made.read();
    const keys = new Set(answers.map(answer => answer.key));
    return made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(feature => feature.name !== name ? feature
      : { ...feature, choices: [...feature.choices.filter(choice => !keys.has(choice.key)), ...answers] }) } }, token).expect(status);
  };
  const asks = (sheet: PcSheet, name: string) => {
    const feature = featureOf(sheet, name);
    return pcAcquireChoices(options.get(feature.source.catalogId!)!, { build: sheet.build, entity: sheet.entity, classId: ID, featureId: feature.id,
      characterLevel: sheet.build.classes.reduce((sum, entry) => sum + entry.level, 0) });
  };
  /** The questions still open, and the IDs one of them offers. */
  const open = (sheet: PcSheet, name: string) => asks(sheet, name).map(choice => choice.key).filter(key => !featureOf(sheet, name).choices.some(answer => answer.key === key));
  const offers = (sheet: PcSheet, name: string, key: string) => asks(sheet, name).flatMap(choice => choice.key === key && choice.kind === 'proficiency' ? choice.values.map(({ value }) => value) : []);
  /** The saved answers, as the feature lists them. */
  const known = (sheet: PcSheet, name = 'Replicate Magic Item') => Object.fromEntries(featureOf(sheet, name).choices.map(({ key, selections }) => [key.replace('branch.', ''), selections[0].label]));
  const gear = async () => (await asToken(made.http.get(`/api/dnd5e/entities/${made.id}/inventory?campaignId=${made.campaign.id}`), made.owner.token).expect(200)).body as unknown;
  return { ...made, gear, options, readAll, named, featureOf, preview, take, level, edit, open, offers, known };
}

const FOUR = [...plan(1, 'alchemy-jug'), ...plan(2, 'common-item', 'Clockwork Amulet'), ...plan(3, 'common-item', 'Cloak of Billowing'), ...plan(4, 'bag-of-holding')];
const START = {
  'item-plan-1': 'Alchemy Jug', 'item-plan-2': "Common magic item that isn't a Potion, a Scroll, or cursed", 'item-plan-2-common-item': 'Clockwork Amulet',
  'item-plan-3': "Common magic item that isn't a Potion, a Scroll, or cursed", 'item-plan-3-common-item': 'Cloak of Billowing', 'item-plan-4': 'Bag of Holding',
};

describe.skipIf(!existsSync(join(pinnedData, 'class/class-artificer.json')))('item plans', () => {
  test('are learned at 2, 6 and 10, exchanged by editing, and Undo takes only the one of its level', async () => {
    const made = await world();
    const { named, level, take, edit, known, open, offers, featureOf, undo, options, unchanged, save, read, owner, gear } = made;
    const [artificer, feature] = [named('Artificer'), named('Replicate Magic Item')];
    // A plan is a recipe: nothing else on the character moves with it.
    const bare = await level(artificer, 2);
    const before = [bare.entity, bare.calculated, await gear()];
    let sheet = await take([{ option: feature, featureId: featureOf(bare, feature.name).id }], [[feature, FOUR]]);
    expect([known(sheet), open(sheet, feature.name)]).toEqual([START, []]);
    expect([sheet.entity, sheet.calculated, await gear()]).toEqual(before);
    expect((await unchanged()).after).toEqual(sheet);
    sheet = await level(artificer, 5);
    expect(open(sheet, feature.name)).toEqual([]);
    sheet = await level(artificer, 6, [[feature, plan(5, 'armor-1')]]);
    sheet = await level(artificer, 10, [[feature, plan(6, 'uncommon-item', 'Broom of Flying')]]);
    const ten = { ...START, 'item-plan-5': 'Armor +1', 'item-plan-6': "Uncommon Wondrous Item that isn't cursed", 'item-plan-6-uncommon-item': 'Broom of Flying' };
    expect([known(sheet), open(sheet, feature.name)]).toEqual([ten, []]);
    // Another plan's row is gone from the list, the open rows are not.
    expect(['armor-1', 'common-item', 'alchemy-jug', 'elven-chain', 'flame-tongue'].map(id => offers(sheet, feature.name, 'branch.item-plan-1').includes(id)))
      .toEqual([false, true, true, true, false]);
    // The player exchanges the first plan by editing the answer; the sixth stays the sixth.
    await edit(200, feature.name, plan(1, 'elven-chain'), owner.token);
    await save({ expectedRevision: sheet.revisions.build, build: sheet.build }).expect(409);
    sheet = await read();
    expect(known(sheet)).toEqual({ ...ten, 'item-plan-1': 'Elven Chain' });
    sheet = await undo(10, [...options.values()]);
    expect(known(sheet)).toEqual({ ...START, 'item-plan-1': 'Elven Chain', 'item-plan-5': 'Armor +1' });
    expect(open(sheet, feature.name)).toEqual([]);
    sheet = await undo(6, [...options.values()].filter(option => option.id !== feature.id));
    expect(known(sheet)).toEqual({ ...START, 'item-plan-1': 'Elven Chain' });
  });

  test('are known once each, an open row once for each item named, and only from the tables of the level', async () => {
    const { named, level, edit, known, preview, featureOf, read } = await world();
    const feature = named('Replicate Magic Item');
    const sheet = await level(named('Artificer'), 2, [[feature, FOUR]]);
    for (const [answers, message] of [
      [plan(1, 'bag-of-holding'), 'Another choice of this option already has this answer.'],
      [plan(1, 'common-item', 'clockwork  amulet'), 'Another choice of this option already names this.'],
      [plan(1, 'armor-1'), 'The character can choose this from level 6.'],
      [plan(5, 'wand-of-secrets'), 'The character answers this at level 6.'],
    ] as const) {
      const response = await edit(400, feature.name, [...answers]);
      expect((response.body as { details: { message: string }[] }).details.map(detail => detail.message)).toEqual([message]);
    }
    const { final } = await preview([{ option: feature, featureId: featureOf(sheet, feature.name).id }], [[feature, plan(1, 'common-item', 'Clockwork Amulet')]]);
    expect([final.invalid, Object.keys(final.nodes[0].errors)]).toEqual([true, ['item-plan-1-common-item']]);
    expect(known(await read())).toEqual(START);
  });

  test('a plan cleared in Edit choices frees its item for another plan in the same save', async () => {
    const { named, level, preview, save, read, known, featureOf } = await world();
    const feature = named('Replicate Magic Item');
    const sheet = await level(named('Artificer'), 2, [[feature, FOUR]]);
    const moved = plan(1, 'bag-of-holding');
    const cleared = { key: 'branch.item-plan-4', selections: [] };
    const { final } = await preview([{ option: feature, featureId: featureOf(sheet, feature.name).id }], [[feature, [...moved, cleared]]]);
    const offered = final.nodes[0].reached.flatMap(choice => choice.key === 'branch.item-plan-1' && choice.kind === 'proficiency' ? choice.values.map(({ value }) => value) : []);
    expect(offered).toContain('bag-of-holding');
    const changed = new Set([...moved, cleared].map(answer => answer.key));
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(entry => entry.name !== feature.name ? entry
      : { ...entry, choices: [...entry.choices.filter(choice => !changed.has(choice.key)), ...moved] }) } }).expect(200);
    const after = known(await read());
    expect([after['item-plan-1'], after['item-plan-4']]).toEqual(['Bag of Holding', undefined]);
  });

  test('come with one more Armor plan at Armorer 9, which goes with that level', async () => {
    const { named, level, take, known, featureOf, offers, undo, options } = await world();
    const [artificer, armorer, feature, improved] = [named('Artificer'), named('Armorer', 'subclass'), named('Replicate Magic Item'), named('Improved Armorer')];
    await level(artificer, 2, [[feature, FOUR]]);
    let sheet = await level(artificer, 9, [[feature, plan(5, 'shield-1')], [improved, plan('armor', 'common-item', 'Cast-Off Armor')]], armorer);
    expect(known(sheet, improved.name)).toEqual({ 'item-plan-armor': START['item-plan-2'], 'item-plan-armor-common-item': 'Cast-Off Armor' });
    expect(offers(sheet, improved.name, 'branch.item-plan-armor')).toEqual(['common-item', 'shield-1', 'armor-1', 'repulsion-shield', 'sentinel-shield']);
    // The typed name goes with the row it completed.
    sheet = await take([{ option: improved, featureId: featureOf(sheet, improved.name).id }], [[improved, plan('armor', 'armor-1')]]);
    expect(known(sheet, improved.name)).toEqual({ 'item-plan-armor': 'Armor +1' });
    sheet = await undo(9, [...options.values()]);
    expect([featureOf(sheet, improved.name), known(sheet)]).toEqual([undefined, { ...START, 'item-plan-5': 'Shield +1' }]);
  });

  test('count Artificer levels: at Artificer 6 and Fighter 4 there is no sixth plan and no level 10 table', async () => {
    const { named, level, save, read, edit, open, offers } = await world();
    const feature = named('Replicate Magic Item');
    let sheet = await level(named('Artificer'), 6, [[feature, FOUR]]);
    const other = 'other' as PcClassId;
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      classes: [...sheet.build.classes, { id: other, origin: { name: 'Fighter', choices: [] }, level: 4, hitDie: 10 }],
      levels: [...sheet.build.levels ?? [], ...[7, 8, 9, 10].map(at => ({ level: at, classId: other, spells: [] }))] } }).expect(200);
    sheet = await read();
    expect(open(sheet, feature.name)).toEqual(['branch.item-plan-5']);
    expect(['armor-1', 'elven-chain'].map(id => offers(sheet, feature.name, 'branch.item-plan-5').includes(id))).toEqual([true, false]);
    await edit(400, feature.name, plan(5, 'elven-chain'));
    await edit(400, feature.name, plan(6, 'armor-1'));
  });

  test('are asked of an Artificer from before the import after Update, who loses nothing', async () => {
    const { named, level, load, readAll, command, read, open, featureOf } = await world(records(), { [PLANS]: { choices: [], metadata: {} } });
    let sheet = await level(named('Artificer'), 6);
    const held = sheet.build.features.map(({ id, name }) => [id, name]);
    expect(open(sheet, 'Replicate Magic Item')).toEqual([]);
    await load(records());
    await readAll();
    await command({ kind: 'refreshOrigin', originRef: `feature:${featureOf(sheet, 'Replicate Magic Item').id}`, expected: { build: sheet.revisions.build } }).expect(200);
    sheet = await read();
    expect(sheet.build.features.map(({ id, name }) => [id, name])).toEqual(held);
    expect(open(sheet, 'Replicate Magic Item')).toEqual([1, 2, 3, 4, 5].map(slot => `branch.item-plan-${slot}`));
  });
});

describe.skipIf(!existsSync(join(pinnedData, 'optionalfeatures.json')))('the 2014 Replicate Magic Item infusion', () => {
  test('names one item for each time it is learned, by the Artificer level, or a common one typed in', async () => {
    const all = (JSON.parse(readFileSync(join(pinnedData, 'optionalfeatures.json'), 'utf8')) as { optionalfeature: { name: string; source: string }[] }).optionalfeature;
    const { named, level, edit, offers, options, known } = await world({ classFile: pinnedClasses(['artificer', 'TCE']),
      optionalFeatures: all.filter(({ name, source }) => name === 'Replicate Magic Item' && source === 'TCE') });
    const infusion = named('Replicate Magic Item');
    const artificer = named('Artificer');
    const infusions = artificer.choices.find(choice => choice.kind === 'optionalFeature' && choice.filter.families.includes('AI'))!;
    const sheet = await level(artificer, 2, [[artificer, [picks(infusions.key, ['a', infusion.name, { catalogId: infusion.id }])]],
      [infusion, [picks('branch.replicated-item', ['common-item', 'x']), picks('replicated-item-common-item', ['manual', 'Clockwork Amulet'])]]]);
    expect(known(sheet)).toEqual({ 'replicated-item': "Common magic item that isn't a potion or scroll", 'replicated-item-common-item': 'Clockwork Amulet' });
    expect(['bag-of-holding', 'boots-of-elvenkind'].map(id => offers(sheet, infusion.name, 'branch.replicated-item').includes(id))).toEqual([true, false]);
    await edit(400, infusion.name, [picks('branch.replicated-item', ['boots-of-elvenkind', 'x'])]);
    // A second copy with the same item is marked where it is chosen, never refused.
    const { takenAnswers } = await import(/* @vite-ignore */ `${CLIENT}/build/choiceDecisions.js`) as {
      takenAnswers: (build: PcBuild, node: object, choice: object) => ReadonlySet<string> | undefined };
    const first = sheet.build.features.find(feature => feature.name === infusion.name)!;
    const second = { ...first, id: 'second' as FeatureId, choices: [picks('branch.replicated-item', ['bag-of-holding', 'x'])] };
    const build = { ...sheet.build, features: [...sheet.build.features, second] };
    const node = { id: `${infusion.id}@${ID}@${first.id}`, option: options.get(infusion.id)! };
    expect([...takenAnswers(build, node, { kind: 'proficiency', key: 'branch.replicated-item' }) ?? []]).toEqual(['bag-of-holding']);
  });

  test('is learned twice in one question, each copy with its own item, and each goes alone', async () => {
    const all = (JSON.parse(readFileSync(join(pinnedData, 'optionalfeatures.json'), 'utf8')) as { optionalfeature: { name: string; source: string }[] }).optionalfeature;
    const made = await world({ classFile: pinnedClasses(['artificer', 'TCE']),
      optionalFeatures: all.filter(({ name, source }) => ['Replicate Magic Item', 'Enhanced Defense'].includes(name) && source === 'TCE') });
    const { named, level, take, save, read, unchanged, undo, options } = made;
    const [artificer, infusion, defense] = [named('Artificer'), named('Replicate Magic Item'), named('Enhanced Defense')];
    const question = artificer.choices.find(choice => choice.kind === 'optionalFeature' && choice.filter.families.includes('AI'))!;
    const pick = (key: string, option = infusion): [string, string, { catalogId: number }] => [key, option.name, { catalogId: option.id }];
    const item = (id: string): PcFeatureChoice[] => [picks('branch.replicated-item', [id, id])];
    const stored = (sheet: PcSheet) => sheet.build.classes[0].origin.choices!.find(answer => answer.key === question.key)?.selections ?? [];
    const items = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.source.catalogId === infusion.id).map(feature => feature.choices[0]?.selections[0].label);

    // A character from before: one copy, and picks still open.
    let sheet = await level(artificer, 2, [[artificer, [picks(question.key, pick('a'))]], [infusion, item('bag-of-holding')]]);
    expect(items(sheet)).toEqual(['Bag of holding']);
    const first = stored(sheet)[0];
    sheet = await take([{ option: artificer }], [[artificer, [{ key: question.key, selections: [first, { key: `new-${infusion.id}-2`, label: infusion.name, catalogId: infusion.id }] }]],
      [infusion, item('alchemy-jug')]]);
    expect([items(sheet), stored(sheet).map(entry => entry.key)]).toEqual([['Bag of holding', 'Alchemy jug'], ['pick-1', 'pick-2']]);
    expect((await unchanged()).after).toEqual(sheet);

    // An option not printed as repeatable is refused, and so is a copy too many.
    const send = (selections: object[]) => save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [{ optionId: artificer.id, classId: ID, keys: [], selections: [{ key: question.key, selections }] }] });
    const copy = (option: PcCatalogOptionDetail, key: string) => ({ key, label: option.name, catalogId: option.id });
    expect(JSON.stringify((await send([copy(defense, 'a'), copy(defense, 'b')]).expect(400)).body)).toContain('A selection is repeated.');
    expect(JSON.stringify((await send(['a', 'b', 'c', 'd', 'e'].map(key => copy(infusion, key))).expect(400)).body)).toContain('Choose at most 4.');

    // Removing the first copy keeps the second with its item, and a copy added by hand is not one of them.
    const kept = sheet.build.features.filter(feature => feature.source.catalogId === infusion.id)[1];
    const manual = { ...kept, id: 'by-hand' as FeatureId, choices: item('bag-of-holding') };
    delete manual.from;
    delete manual.classId;
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [...sheet.build.features, manual] } }).expect(200);
    sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [{ optionId: artificer.id, classId: ID, keys: [], selections: [{ key: question.key, selections: [stored(sheet)[1]] }] }] }).expect(200);
    sheet = await read();
    expect(sheet.build.features.filter(feature => feature.source.catalogId === infusion.id).map(feature => feature.id)).toEqual([kept.id, 'by-hand']);
    expect([items(sheet), stored(sheet).map(entry => entry.key)]).toEqual([['Alchemy jug', 'Bag of holding'], ['pick-2']]);

    // Undo of the level takes the picked copy, not the one added by hand.
    sheet = await undo(2, [...options.values()]);
    expect([sheet.build.features.filter(feature => feature.source.catalogId === infusion.id).map(feature => feature.id), stored(sheet)]).toEqual([['by-hand'], []]);
  });

  test('both copies taken in one save and removed from Features leave the pick of the other', async () => {
    const all = (JSON.parse(readFileSync(join(pinnedData, 'optionalfeatures.json'), 'utf8')) as { optionalfeature: { name: string; source: string }[] }).optionalfeature;
    const { named, level, save, read, undo, options, command } = await world({ classFile: pinnedClasses(['artificer', 'TCE']),
      optionalFeatures: all.filter(({ name, source }) => name === 'Replicate Magic Item' && source === 'TCE') });
    const [artificer, infusion] = [named('Artificer'), named('Replicate Magic Item')];
    const question = artificer.choices.find(choice => choice.kind === 'optionalFeature' && choice.filter.families.includes('AI'))!;
    const link = (key: string): [string, string, { catalogId: number }] => [key, infusion.name, { catalogId: infusion.id }];
    const copies = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.source.catalogId === infusion.id);
    const keys = (sheet: PcSheet) => sheet.build.classes[0].origin.choices!.find(answer => answer.key === question.key)?.selections.map(entry => entry.key);
    let sheet = await level(artificer, 2, [[artificer, [picks(question.key, link(`new-${infusion.id}`), link(`new-${infusion.id}-2`))]],
      [infusion, [picks('branch.replicated-item', ['bag-of-holding', 'x'])]], [infusion, [picks('branch.replicated-item', ['alchemy-jug', 'x'])]]]);
    expect(copies(sheet).map(feature => feature.choices[0].selections[0].label)).toEqual(['Bag of holding', 'Alchemy jug']);
    expect(keys(sheet)).toEqual(['pick-1', 'pick-2']);
    await command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: sheet.revisions.build } }).expect(200);
    const { revisions, build } = await read();
    expect(build).toEqual(sheet.build);
    sheet = { ...sheet, revisions };
    const undone = sheet;
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(feature => feature.id !== copies(sheet)[0].id) } }).expect(200);
    sheet = await read();
    expect([copies(sheet).map(feature => feature.choices[0].selections[0].label), keys(sheet)]).toEqual([['Alchemy jug'], ['pick-2']]);
    await save({ expectedRevision: sheet.revisions.build, build: undone.build }).expect(200);
    expect(copies(await undo(2, [...options.values()]))).toEqual([]);
  });
});
