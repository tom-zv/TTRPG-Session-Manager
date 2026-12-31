import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcConditionId, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import type { ArtificerAction, ArtificerOptions } from 'shared/DTO/pcSheets/artificer.js';
import { knownPlans } from 'shared/domain/encounters/dnd5e/artificer/plans.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { import5eToolsItems } from 'src/imports/5etools/5eToolsItemImportService.js';
import { dnd5ePool } from 'src/db.js';
import { asToken } from '../../support/http.js';
import type { EncounterHistory, RewindPreview } from 'shared/DTO/encounterHistory.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import campaignService from 'src/api/campaigns/campaignService.js';
import encounterService from 'src/api/encounters/encounterService.js';
import { createPlayer } from '../../support/factories.js';
import { addEntity, damage, encounterRequest } from '../../fixtures/encounters.js';
import { reviewed } from '../../fixtures/lifecycle.js';
import { scriptedEncounterClient } from '../../support/scriptedEncounterClient.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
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
const records = (...subclasses: string[]) => ({ classFile: pinnedClasses(['artificer', 'EFA', ...subclasses]) });

/** The answer to a plan's question. `named`: an open row, with the item typed for it. */
const plan = (slot: number | 'armor', id: string, named?: string): PcFeatureChoice[] =>
  [picks(`branch.item-plan-${slot}`, [id, id]), ...(named ? [picks(`item-plan-${slot}-${id}`, ['manual', named])] : [])];

/** Concrete printings for the open rows in Build, plus ineligible items and family variants. */
function pinnedItems() {
  type Record = { name: string; source: string; inherits?: { source: string } };
  const rows = (file: string, key: string) => (JSON.parse(readFileSync(join(pinnedData, file), 'utf8')) as { [k: string]: Record[] })[key];
  const names = ['Alchemy Jug', 'Bag of Holding', 'Clockwork Amulet', 'Cloak of Billowing', 'Broom of Flying', 'Wand of Secrets',
    'Potion of Healing', 'Potion of Growth', 'Potion of Flying', '+1 Wand of the War Mage', "Harkon's Bite", '+1 All-Purpose Tool', '+1 Wraps of Unarmed Power', 'Repulsion Shield'];
  return buildItemImportPlan({
    items: { item: rows('items.json', 'item').filter(row => (['XDMG', 'EFA', 'RHW', 'TCE'].includes(row.source) && names.includes(row.name)) || (row.source === 'XPHB' && ['Shovel', 'Torch'].includes(row.name))) },
    base: { itemProperty: rows('items-base.json', 'itemProperty'),
      baseitem: rows('items-base.json', 'baseitem').filter(row => row.source === 'XPHB' && row.name === 'Leather Armor') },
    variants: { magicvariant: rows('magicvariants.json', 'magicvariant').filter(row => row.inherits?.source === 'XDMG' && row.name === 'Cast-Off Armor') },
  });
}
let planItems: ReturnType<typeof pinnedItems>;

async function importItems(items: string[]) {
  planItems ??= pinnedItems();
  const wanted = { ...planItems, records: planItems.records.filter(({ name }) => items.includes(name)) };
  expect(wanted.records.map(row => row.name)).toEqual(expect.arrayContaining(items));
  expect(await import5eToolsItems(wanted, { revision: 'pinned' })).toMatchObject({ failed: 0, inserted: wanted.records.length });
}

const startingItems = ['Clockwork Amulet', 'Cloak of Billowing', 'Alchemy Jug', 'Bag of Holding'];

async function world(throughLevel: number, items: string[] = [], first: Parameters<typeof pinnedWorld>[0] = records(), earlier?: Parameters<typeof pinnedWorld>[1]) {
  const made = await pinnedWorld({ ...first, throughLevel }, earlier);
  if (items.length) await importItems(items);
  const options = new Map<number, PcCatalogOptionDetail>();
  const readAll = async () => {
    for (const option of await made.previewOptions()) options.set(option.id, option);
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
    // An answer may reveal another question. Plan again only while there are new answers.
    let final = run();
    for (let step = 0; step < 4; step += 1) {
      const before = JSON.stringify(choices);
      const seen = new Map<number, number>();
      for (const node of final.nodes) {
        // An option listed twice answers its copies in turn.
        const own = answers.filter(([option]) => option.id === node.option.id);
        const copy = seen.get(node.option.id) ?? 0;
        seen.set(node.option.id, copy + 1);
        const given = (own[copy] ?? own[0])?.[1] ?? [];
        choices[node.id] = Object.fromEntries(given.map(({ key, selections }) => [key, selections[0]?.key !== 'manual' ? { picks: selections, dirty: true }
          : { picks: [], text: selections[0].label, dirty: true }]));
      }
      if (JSON.stringify(choices) === before) break;
      final = run();
    }
    return { sheet, build, final };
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
  /** `more`: other levels the same save takes. */
  const level = async (klass: PcCatalogOptionDetail, to: number, answers: Answers = [], subclass?: PcCatalogOptionDetail, more = (build: PcBuild) => build) => {
    if (to > throughLevel) throw new Error(`Missing class features above level ${throughLevel}.`);
    const request = made.levelTo(await made.read(), klass, to);
    const classes = request.build.classes.map(entry => subclass && !entry.subclass
      ? { ...entry, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } } : entry);
    return take('change', answers, () => more({ ...request.build, classes }));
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
  const list = async () => (await asToken(made.http.get(`/api/dnd5e/entities/${made.id}/pc-sheet/artificer?campaignId=${made.campaign.id}`),
    made.owner.token).expect(200)).body as ArtificerOptions;
  const act = async (sheet: PcSheet, action: ArtificerAction, status = 200) => {
    const result = await made.command({ kind: 'artificer', expected: sheet.revisions, action });
    if (result.status !== status) throw new Error(JSON.stringify(result.body).slice(0, 400));
    return made.read();
  };
  const rest = async (sheet: PcSheet, kind: 'long' | 'short' = 'long') => {
    const { build, play } = sheet.revisions;
    await made.command({ kind: 'rest', expected: { build, play }, rest: { kind, completed: true } }).expect(200);
    return made.read();
  };
  return { ...made, gear, options, readAll, named, featureOf, preview, take, level, edit, open, offers, known, list, act, rest };
}

const FOUR = [...plan(1, 'alchemy-jug'), ...plan(2, 'common-item', 'Clockwork Amulet'), ...plan(3, 'common-item', 'Cloak of Billowing'), ...plan(4, 'bag-of-holding')];
const START = {
  'item-plan-1': 'Alchemy Jug', 'item-plan-2': "Common magic item that isn't a Potion, a Scroll, or cursed", 'item-plan-2-common-item': 'Clockwork Amulet',
  'item-plan-3': "Common magic item that isn't a Potion, a Scroll, or cursed", 'item-plan-3-common-item': 'Cloak of Billowing', 'item-plan-4': 'Bag of Holding',
};
const TEN = { ...START, 'item-plan-5': 'Armor +1', 'item-plan-6': "Uncommon Wondrous Item that isn't cursed", 'item-plan-6-uncommon-item': 'Broom of Flying' };

describe.skipIf(!existsSync(join(pinnedData, 'class/class-artificer.json')))('item plans', () => {
  test('are learned at 2, 6 and 10, and dropped with the level that brought them', async () => {
    const { named, level, take, known, open, offers, featureOf, undo, options, unchanged, gear } = await world(10, [...startingItems, 'Broom of Flying']);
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
    expect([known(sheet), open(sheet, feature.name)]).toEqual([TEN, []]);
    // Another plan's row is gone from the list, the open rows are not.
    expect(['armor-1', 'common-item', 'alchemy-jug', 'elven-chain', 'flame-tongue'].map(id => offers(sheet, feature.name, 'branch.item-plan-1').includes(id)))
      .toEqual([false, true, true, true, false]);
    sheet = await undo(10, [...options.values()]);
    expect([known(sheet), open(sheet, feature.name)]).toEqual([{ ...START, 'item-plan-5': 'Armor +1' }, []]);
    sheet = await undo(6, [...options.values()].filter(option => option.id !== feature.id));
    expect(known(sheet)).toEqual(START);
  });

  test('are exchanged once per class level, and restored when that level is undone', async () => {
    const { named, level, edit, known, open, undo, options, save, read, owner } = await world(10, [...startingItems, 'Broom of Flying', 'Wand of Secrets']);
    const [artificer, feature] = [named('Artificer'), named('Replicate Magic Item')];
    await level(artificer, 9, [[feature, [...FOUR, ...plan(5, 'armor-1')]]]);
    let sheet = await level(artificer, 10, [[feature, plan(6, 'uncommon-item', 'Broom of Flying')]]);
    expect(known(sheet)).toEqual(TEN);
    // The player exchanges the first plan by editing the answer; the sixth stays the sixth.
    await edit(200, feature.name, plan(1, 'elven-chain'), owner.token);
    await save({ expectedRevision: sheet.revisions.build, build: sheet.build }).expect(409);
    sheet = await read();
    expect(known(sheet)).toEqual({ ...TEN, 'item-plan-1': 'Elven Chain' });
    await edit(200, feature.name, plan(1, 'wand-of-secrets'), owner.token);
    expect(known(await read())).toEqual({ ...TEN, 'item-plan-1': 'Wand of Secrets' });
    await edit(400, feature.name, plan(4, 'elven-chain'), owner.token);
    await edit(200, feature.name, plan(1, 'alchemy-jug'), owner.token);
    expect(known(await read())).toEqual(TEN);
    // Returning to the original answer releases the exchange. Correcting it twice keeps its first value for Undo.
    await edit(200, feature.name, plan(4, 'elven-chain'), owner.token);
    await edit(200, feature.name, plan(4, 'wand-of-secrets'), owner.token);
    await edit(400, feature.name, plan(1, 'elven-chain'), owner.token);
    sheet = await undo(10, [...options.values()]);
    expect(known(sheet)).toEqual({ ...START, 'item-plan-5': 'Armor +1' });
    expect(open(sheet, feature.name)).toEqual([]);
    sheet = await undo(6, [...options.values()].filter(option => option.id !== feature.id));
    expect(known(sheet)).toEqual(START);
  });

  test('crafting debits the purse once, rechecks visibility during work, and delivers to Gear', async () => {
    const { named, level, act, read, http, id, campaign, owner, gm, command } = await world(1, ['Shovel', 'Torch']);
    let sheet = await level(named('Artificer'), 1);
    await command({ kind: 'addCoin', coin: 'gp', amount: 16, expected: { play: sheet.revisions.play } }).expect(200);
    sheet = await read();
    const gold = sheet.play.coins.gp;
    const craft = await asToken(http.get(`/api/dnd5e/entities/${id}/pc-sheet/artificer?campaignId=${campaign.id}&craft=Shovel`), owner.token).expect(200);
    const [shovel] = (craft.body as ArtificerOptions).items;
    expect(shovel.valueCp).toBe(200);
    const start = { type: 'craft', itemId: shovel.id, tool: "Tinker's Tools", tools: true, assistants: 0, materials: true } as const;
    sheet = await act(sheet, start);
    expect(sheet.play.coins.gp).toBe(gold - 1);
    expect(sheet.play.artificer?.project).toMatchObject({ name: 'Shovel', hours: 8, costCp: 100 });
    await act(sheet, start, 409);
    const work = { type: 'work', hours: 4, materials: true } as const;
    sheet = await act(sheet, work);
    const hide = async (hidden: boolean) => asToken(http.put(`/api/dnd5e/items/${shovel.id}/visibility`), gm.token)
      .send({ scope: 'library', hidden }).expect(200);
    await hide(true);
    expect((await read()).play.artificer?.project?.itemId).toBeUndefined();
    await act(sheet, work, 409);
    await hide(false);
    sheet = await act(await read(), work);
    expect(sheet.play.artificer?.project).toBeUndefined();
    expect(sheet.play.coins.gp).toBe(gold - 1);
    expect(sheet.inventory.items.filter(row => row.itemId === shovel.id)).toHaveLength(1);
  });

  test('only visible eligible plans become individual items. Charge, drain and plan replacement settle the same copies after reload', async () => {
    const { named, level, edit, list, act, rest, read, command, gm, http } = await world(6, ['Wand of Secrets', '+1 Wand of the War Mage', 'Bag of Holding', 'Clockwork Amulet', 'Potion of Healing', "Harkon's Bite", 'Alchemy Jug']);
    const feature = named('Replicate Magic Item');
    const answers = [...plan(1, 'wand-of-secrets'), ...plan(2, 'wand-of-the-war-mage-1'), ...plan(3, 'bag-of-holding'), ...plan(4, 'common-item', 'Clockwork Amulet')];
    let sheet = await level(named('Artificer'), 6, [[feature, answers]]);
    expect(knownPlans(sheet.build).map(p => p.key)).toEqual(['wand of secrets', 'wand of the war mage +1', 'bag of holding', 'clockwork amulet']);
    const { items } = await list();
    expect(items.some(item => item.name === 'Potion of Healing' || item.name === "Harkon's Bite")).toBe(false);
    await edit(400, feature.name, plan(5, 'common-item', 'Potion of Healing'));
    await edit(400, feature.name, plan(5, 'common-item', 'Imaginary Charm'));
    const secrets = items.find(row => row.name === 'Wand of Secrets')!;
    const attack = items.find(row => row.name === '+1 Wand of the War Mage')!;
    const wand = { type: 'replicate', plan: 'wand of secrets', itemId: secrets.id, tools: true } as const;
    await act(sheet, wand, 409);
    sheet = await rest(sheet);
    await act(sheet, { ...wand, itemId: attack.id }, 409);
    const stale = sheet;
    sheet = await act(sheet, wand);
    await act(stale, wand, 409);
    await act(sheet, wand, 409);
    sheet = await act(sheet, { ...wand, itemId: attack.id, plan: 'wand of the war mage +1', attune: true, prerequisiteMet: true });
    expect(sheet.calculated.attunement.used).toBe(1);
    const [first, second] = sheet.inventory.items;
    expect([first.chargeCapacity, second.copy?.attuned]).toEqual([3, true]);
    await command({ kind: 'spendCharge', rowId: first.rowId, amount: 3, expected: { inventory: sheet.revisions.inventory } }).expect(200);
    sheet = await act(await read(), { type: 'charge', rowId: first.rowId, slot: 'slot:2' });
    expect(sheet.inventory.items[0].copy?.charges?.current).toBe(2);
    const capacity = () => sheet.calculated.pools.find(p => p.id === 'slot:2')?.capacity;
    const usual = capacity();
    sheet = await act(sheet, { type: 'drain', rowId: second.rowId });
    expect([capacity(), sheet.calculated.attunement.used]).toEqual([usual! + 1, 0]);
    await act(sheet, { type: 'drain', rowId: first.rowId }, 409);
    sheet = await rest(sheet);
    expect(capacity()).toBe(usual);
    await asToken(http.put(`/api/dnd5e/items/${secrets.id}/visibility`), gm.token).send({ scope: 'library', hidden: true }).expect(200);
    expect((await list()).items.some(row => row.id === secrets.id)).toBe(false);
    await act(await read(), wand, 409);
    await edit(200, feature.name, plan(1, 'alchemy-jug'));
    expect((await read()).inventory.items).toEqual([]);
  });

  test('only the held Repulsion Shield spends a charge and a depleted copy recovers at dawn', async () => {
    const { named, level, act, list, read, replaceInventory, command } = await world(1, ['Repulsion Shield']);
    await level(named('Artificer'), 1);
    const shield = (await list()).items.find(item => item.plans.includes('repulsion-shield'))!;
    expect(shield).toBeDefined();
    await replaceInventory([{ itemId: shield.id, name: 'Twin shields', quantity: 2, equipped: true }]);
    let sheet = await read();
    const stack = sheet.inventory.items[0];
    expect(stack.chargeCapacity).toBe(4);
    const reaction = { type: 'repel', rowId: stack.rowId, hit: true, target: 'Ogre', distance: 15 } as const;
    await act(sheet, { ...reaction, distance: 16 }, 400);
    await act(sheet, { type: 'sharpener', rowId: stack.rowId, failedConcentration: true }, 409);
    sheet = await act(sheet, reaction);
    expect(sheet.inventory.items.map(row => [row.quantity, row.copy?.charges?.current, !!row.equipped])).toEqual([[1, undefined, false], [1, 3, true]]);
    expect(sheet.play.artificer?.last).toContain('Ogre');
    await act(sheet, reaction, 409);
    const used = sheet.inventory.items[1];
    for (let i = 0; i < 3; i++) sheet = await act(sheet, { ...reaction, rowId: used.rowId });
    await act(sheet, { ...reaction, rowId: used.rowId }, 409);
    const recover = async (dawn: boolean) => {
      await command({ kind: 'rest', rest: { kind: 'long', completed: true, dawn }, expected: sheet.revisions }).expect(200);
      sheet = await read();
      const copy = sheet.inventory.items.find(row => row.rowId === used.rowId)!;
      return copy.copy?.charges?.current ?? copy.chargeCapacity;
    };
    expect(await recover(false)).toBe(0);
    expect(await recover(true)).toBeGreaterThanOrEqual(1);
  });

  test('attuned All-Purpose Tool borrows only from visible, published class lists and casts through the Artificer', async () => {
    const first = records();
    first.classFile.class.push({ name: 'Warlock', source: 'XPHB', edition: 'one' });
    const { named, level, list, act, rest, command, replaceInventory, read, save, hide, http, owner, gm, campaign } = await world(1, ['+1 All-Purpose Tool'], first);
    const spells = (JSON.parse(readFileSync(join(pinnedData, 'spells/spells-xphb.json'), 'utf8')) as { spell: { name: string }[] }).spell;
    const { results } = await import5eToolsSpells(spells.filter(spell => spell.name === 'Eldritch Blast'), { listLookup: () => ['class:warlock|xphb'] });
    expect(results).toHaveLength(1);
    let sheet = await level(named('Artificer'), 1);
    const source = { id: 'casting', origin: { name: 'Artificer' }, classId: ID, ability: 'int', spells: [] };
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, spellSources: [source] } }).expect(200);
    const tools = await asToken(http.get(`/api/dnd5e/items?search=All-Purpose%20Tool&campaignId=${campaign.id}`), owner.token).expect(200);
    const item = (tools.body.items as { id: number; name: string }[]).find(row => row.name === '+1 All-Purpose Tool')!;
    await replaceInventory([{ name: 'My screwdriver', itemId: item.id, quantity: 1 }]);
    sheet = await read();
    const rowId = sheet.inventory.items[0].rowId;
    const shape = { type: 'shapeTool', rowId, form: "Cartographer's Tools" } as const;
    await act(sheet, shape, 409);
    await command({ kind: 'attune', completedRest: true, prerequisiteMet: true, rowId,
      expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory } }).expect(200);
    sheet = await act(await read(), shape);
    expect(sheet.play.artificer?.toolForms?.[0]).toEqual({ rowId, itemId: item.id, form: shape.form });
    const options = await list();
    expect(options.toolCantrips?.map(row => row.name)).toEqual(['Eldritch Blast']);
    const borrow = { type: 'borrowCantrip', rowId, spellId: options.toolCantrips![0].id } as const;
    await hide(named('Warlock').id);
    expect((await list()).toolCantrips).toEqual([]);
    await act(sheet, borrow, 409);
    await hide(named('Warlock').id, false);
    sheet = await act(sheet, borrow);
    await act(sheet, borrow, 409);
    const held = sheet.calculated.spells.find(row => row.toolHours === 8)!;
    expect(held).toMatchObject({ name: 'Eldritch Blast', ability: 'int', prepared: true });
    expect(sheet.build.spellSources[0].spells).toEqual([]);
    const cast = { kind: 'cast', sourceId: held.sourceId, spellId: held.id, payment: { kind: 'atWill' }, artificer: { focus: rowId } };
    await command({ ...cast, artificer: undefined, expected: sheet.revisions }).expect(409);
    expect((await read()).revisions).toEqual(sheet.revisions);
    await command({ ...cast, expected: sheet.revisions }).expect(200);
    expect((await read()).play.artificer?.cast).toMatchObject({ spellId: held.id, focus: rowId });
    const hideTool = (hidden: boolean) => asToken(http.put(`/api/dnd5e/items/${item.id}/visibility`), gm.token)
      .send({ scope: 'library', hidden }).expect(200);
    await hideTool(true);
    sheet = await read();
    expect(sheet.play.artificer?.toolUses).toEqual([]);
    expect(sheet.play.artificer?.toolForms).toEqual([]);
    expect(sheet.calculated.spells.some(spell => !!spell.toolHours)).toBe(false);
    await command({ ...cast, expected: sheet.revisions }).expect(409);
    await hideTool(false);
    expect((await read()).calculated.spells.some(spell => !!spell.toolHours)).toBe(true);
    sheet = await rest(await read());
    await command({ ...cast, expected: sheet.revisions }).expect(409);
    await act(sheet, borrow, 409);
  });

  test('an ordinary Wizard cauldron spends its slot, tracks vials across rests and clears only its stock on a successful recast', async () => {
    const made = await world(13, ['Potion of Healing', 'Potion of Growth', 'Potion of Flying', 'Alchemy Jug'], { classFile: pinnedClasses(['wizard', 'XPHB']) });
    const { named, level, read, rest, save, command, http, owner, gm, campaign, replaceInventory } = made;
    const name = "Tasha's Bubbling Cauldron";
    const spells = (JSON.parse(readFileSync(join(pinnedData, 'spells/spells-xphb.json'), 'utf8')) as { spell: { name: string }[] }).spell;
    const { results } = await import5eToolsSpells(spells.filter(row => row.name === name));
    const spellId = results[0].spellId!;
    const itemList = await asToken(http.get(`/api/dnd5e/items?campaignId=${campaign.id}`), owner.token).expect(200);
    const potion = (wanted: string) => (itemList.body.items as { id: number; name: string }[]).find(item => item.name === wanted)!.id;
    const healing = potion('Potion of Healing');
    const growth = potion('Potion of Growth');
    let sheet = await level(named('Wizard'), 13);
    const chosen = { spellId, name, source: 'XPHB', level: 6, availability: 'alwaysPrepared' };
    const spellSources = [
      { id: 'w', origin: { name: 'Wizard' }, classId: ID, ability: 'int', spells: [{ id: 'pot', ...chosen }] },
      { id: 'other', origin: { name: 'Other source' }, ability: 'cha', spells: [{ id: 'again', withSlot: true, ...chosen }] },
    ];
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, spellSources },
      entity: { abilityScores: { ...sheet.entity.abilityScores, int: 18, cha: 8 } } }).expect(200);
    await replaceInventory([{ name: 'Bought separately', itemId: healing, quantity: 1 }]);
    sheet = await read();
    const cast = { kind: 'cast', sourceId: 'w', spellId: 'pot', potionId: healing, payment: { kind: 'slot', poolId: 'slot:6' } };
    const run = async (request: object, status = 200) => {
      const response = await command({ expected: sheet.revisions, ...request });
      if (response.status !== status) throw new Error(`HTTP ${response.status} · ${JSON.stringify([response.body.error, response.body.message, response.body.reason, response.body.domain])}`);
      sheet = await read();
    };
    const draw = { kind: 'cauldron', action: { type: 'withdraw' } };
    const slots = () => sheet.calculated.pools.find(pool => pool.id === 'slot:6')!.current;
    const stock = () => sheet.inventory.items.map(row => row.copy?.cauldron ? 'vial' : row.name);
    await run({ ...cast, potionId: potion('Potion of Flying') }, 409);
    await run({ ...cast, potionId: potion('Alchemy Jug') }, 409);
    expect(slots()).toBe(1);
    await run(cast);
    expect([slots(), sheet.play.cauldron]).toEqual([0, { potionId: healing, remaining: 4, allies: [] }]);
    const old = sheet.revisions;
    await run(draw);
    await run({ ...draw, expected: old }, 409);
    await run({ kind: 'cauldron', action: { type: 'withdraw', ally: 'Scout' } });
    expect(stock()).toEqual(['Bought separately', 'vial']);
    expect(sheet.play.cauldron).toEqual({ potionId: healing, remaining: 2, allies: ['Scout'] });
    await run(cast, 409);
    const hidden = async (hidden: boolean) => asToken(http.put(`/api/dnd5e/items/${healing}/visibility`), gm.token)
      .send({ scope: 'library', hidden }).expect(200);
    await hidden(true);
    await run(draw, 409);
    expect(sheet.play.cauldron?.potionId).toBeUndefined();
    await hidden(false);
    sheet = await rest(sheet, 'short');
    expect(sheet.play.cauldron).toEqual({ potionId: healing, remaining: 0, allies: ['Scout'] });
    await run(draw, 409);
    sheet = await rest(sheet);
    expect(stock()).toEqual(['Bought separately', 'vial']);
    const recast = { ...cast, sourceId: 'other', spellId: 'again', potionId: growth };
    await run({ ...recast, expected: { ...sheet.revisions, inventory: old.inventory } }, 409);
    expect([stock(), slots(), sheet.play.cauldron?.allies]).toEqual([['Bought separately', 'vial'], 1, ['Scout']]);
    await run(recast);
    expect([stock(), slots(), sheet.play.cauldron]).toEqual([['Bought separately'], 0, { potionId: growth, remaining: 1, allies: [] }]);
    await run(draw);
    expect(sheet.inventory.items[1].itemId).toEqual(growth);
    await run(draw, 409);
    await run({ kind: 'consumeItem', rowId: sheet.inventory.items[1].rowId, amount: 1 });
    expect(stock()).toEqual(['Bought separately']);
  });

  test('stores an unprepared action spell once, keeps spent uses through a rest and exchanges only an ordinary cantrip', async () => {
    const { named, level, list, act, rest, read, save, replaceInventory, onList, createSpell, command } = await world(11);
    const klass = named('Artificer');
    const names = ['Fire Bolt', 'Acid Splash', 'Web', 'Sanctuary', 'Revivify'];
    const spells = (JSON.parse(readFileSync(join(pinnedData, 'spells/spells-xphb.json'), 'utf8')) as { spell: { name: string }[] }).spell;
    const { results } = await import5eToolsSpells(spells.filter(spell => names.includes(spell.name)));
    expect(results).toHaveLength(names.length);
    for (const { spellId } of results) await onList(spellId!, klass.id);
    await onList(await createSpell('Created Locally'), klass.id);
    let sheet = await level(klass, 11);
    const options = await list();
    expect(options.spells.map(spell => spell.name)).toEqual(['Acid Splash', 'Fire Bolt', 'Web']);
    const [acid, fire, web] = options.spells;
    expect(options.preparations?.map(spell => spell.name)).toEqual(['Sanctuary', 'Web', 'Revivify']);
    const first = { ...sheet.build, spellSources: [{ id: 'casting', origin: { name: 'Artificer' }, classId: ID, spells: [
      { id: 'acid', spellId: acid.id, name: acid.name, source: acid.source, level: 0, availability: 'learned' },
      { id: 'ordinary', spellId: web.id, name: web.name, source: web.source, level: 2, availability: 'preparable' },
    ] }] };
    await save({ expectedRevision: sheet.revisions.build, build: first }).expect(200);
    await replaceInventory([{ name: "Tinker's Tools", quantity: 1 }]);
    sheet = await read();
    const { id: sourceId, spells: learned } = sheet.build.spellSources[0];
    const old = learned.find(spell => spell.name === 'Web')!.id;
    await command({ kind: 'setPrepared', sourceId, spellId: old, prepared: true, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200);
    sheet = await read();
    const swap: ArtificerAction = { type: 'prepare', changes: [{ from: old, spellId: options.preparations![0].id }] };
    await act(sheet, swap, 409);
    sheet = await rest(sheet);
    await act(sheet, { ...swap, changes: [{ from: old, spellId: fire.id }] }, 409);
    sheet = await act(sheet, swap);
    expect(sheet.calculated.spells.find(spell => spell.id === old)).toMatchObject({ name: 'Sanctuary', prepared: true });
    const rowId = sheet.inventory.items[0].rowId;
    const from = sheet.build.spellSources[0].spells[0].id;
    sheet = await act(sheet, { type: 'swapCantrip', from, spellId: fire.id });
    expect(sheet.build.spellSources[0].spells[0]).toMatchObject({ spellId: fire.id, name: 'Fire Bolt' });
    await act(sheet, { type: 'swapCantrip', from, spellId: acid.id }, 409);
    const store = { type: 'store', rowId, spellId: web.id } as const;
    await act(sheet, { ...store, spellId: acid.id }, 409);
    sheet = await act(sheet, store);
    expect(sheet.play.artificer?.stored?.spell).toMatchObject({ name: 'Web', concentration: true, details: { castingTime: expect.any(String) } });
    const remaining = () => sheet.calculated.pools.find(p => p.source.name === 'Spell-Storing Item')?.current;
    expect(remaining()).toBe(2);
    sheet = await act(sheet, { type: 'useStored' });
    await act(sheet, { type: 'useStored' }, 409);
    await act(sheet, store, 409);
    sheet = await rest(sheet);
    expect(remaining()).toBe(1);
    sheet = await act(sheet, { type: 'useStored' });
    expect(sheet.play.artificer?.stored).toBeUndefined();
    sheet = await act(sheet, store);
    expect(remaining()).toBe(2);
    expect(sheet.calculated.pools.filter(p => p.kind === 'slot').every(pool => pool.current === pool.capacity)).toBe(true);
  });

  test('are known once each, an open row once for each item named, and only from the tables of the level', async () => {
    const { named, level, edit, known, preview, featureOf, read } = await world(2, startingItems);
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

  test('a Wondrous Item answer cannot repeat a named plan using the catalog spelling of its bonus', async () => {
    const { named, level, edit, read } = await world(10, ['+1 Wraps of Unarmed Power']);
    const feature = named('Replicate Magic Item');
    const artificer = named('Artificer');
    await level(artificer, 2, [[feature, plan(1, 'wraps-of-unarmed-power-1')]]);
    await level(artificer, 10);
    await edit(400, feature.name, plan(6, 'uncommon-item', '+1 Wraps of Unarmed Power'));
    expect(knownPlans((await read()).build).map(entry => entry.key)).toEqual(['wraps of unarmed power, +1']);
  });

  test('an old duplicate of a named plan can be saved unchanged and repaired without dropping either answer', async () => {
    const { id, named, level, edit, save, read } = await world(10, ['+1 Wraps of Unarmed Power', 'Broom of Flying']);
    const feature = named('Replicate Magic Item');
    const artificer = named('Artificer');
    const sheet = await level(artificer, 10, [[feature, plan(1, 'wraps-of-unarmed-power-1')]]);
    // An older client stored the XDMG spelling, which normalizes to the same key as the EFA row.
    const legacy = { ...sheet.build, features: sheet.build.features.map(row => row.name !== feature.name ? row
      : { ...row, choices: [...row.choices, ...plan(6, 'uncommon-item', '+1 Wraps of Unarmed Power')] }) };
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = ? WHERE entity_id = ?', [JSON.stringify(legacy), id]);
    const before = await read();
    await save({ expectedRevision: before.revisions.build, build: { ...before.build, progressionNotes: 'Session 4' } }).expect(200);
    const changed = await read();
    expect(changed.build.progressionNotes).toBe('Session 4');
    expect(knownPlans(changed.build).map(entry => entry.key)).toEqual(['wraps of unarmed power, +1', 'wraps of unarmed power, +1']);
    await edit(200, feature.name, plan(6, 'uncommon-item', 'Broom of Flying'));
    expect(knownPlans((await read()).build).map(entry => entry.key)).toEqual(['wraps of unarmed power, +1', 'broom of flying']);
  });

  test('a plan cleared in Edit choices frees its item for another plan in the same save', async () => {
    const { named, level, preview, save, read, known, featureOf } = await world(2, startingItems);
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

  test('a Dreadnaught chooses its attack ability, gains reach and loses it again when doffed', async () => {
    const { named, level, read, act, owner, http, campaign, replaceInventory } = await world(15, ['Leather Armor'], records('Armorer|EFA'));
    const model = named('Armor Model', 'subclassFeature');
    await level(named('Artificer'), 15, [[model, [picks('armor-model', ['new-0', 'Dreadnaught',
      { catalogId: named('Dreadnaught', 'subclassFeature').id }])]]], named('Armorer', 'subclass'));
    const gear = await asToken(http.get(`/api/dnd5e/items?search=Leather%20Armor&campaignId=${campaign.id}`), owner.token).expect(200);
    const armor = (gear.body.items as { id: number; name: string }[]).find(row => row.name === 'Leather Armor')!;
    await replaceInventory([{ itemId: armor.id, name: armor.name, quantity: 1, equipped: true }]);
    const worn = await read();
    const { rowId, name, itemId } = worn.inventory.items[0];
    const attack = (sheet: PcSheet) => sheet.calculated.attacks.find(row => row.name === 'Force Demolisher');
    expect(attack(worn)).toBeUndefined();
    const designated = await act(worn, { type: 'armor', tools: true, rowId });
    expect(attack(designated)?.range).toBe('10 ft.');
    const powerful = await act(designated, { type: 'armorAbility', ability: 'usual' });
    expect(attack(powerful)).toMatchObject({ roll: { ability: 'str' }, damage: [{ ability: 'str', dice: { count: 2, sides: 6 } }] });
    await act(powerful, { type: 'armorAbility', ability: 'int' });
    const clever = await read();
    expect(attack(clever)).toMatchObject({ roll: { ability: 'int' }, damage: [{ ability: 'int' }] });
    expect(attack(clever)?.rollValue).toBe(clever.calculated.abilities.int.modifier + clever.calculated.proficiency + 1);
    const giant = await act(clever, { type: 'armorPower', model: 'Dreadnaught', size: 'Huge' });
    expect(giant.calculated.size).toBe('huge');
    expect(attack(giant)?.range).toBe('20 ft.');
    const push = { type: 'demolish', target: 'Ogre', size: 'large', distance: 10, direction: 'push' } as const;
    expect((await act(giant, push)).play.artificer?.last).toContain('Push Ogre 10 ft.');
    await replaceInventory([{ rowId, name, itemId, quantity: 1, equipped: false }]);
    const doffed = await read();
    expect(attack(doffed)).toBeUndefined();
    expect(doffed.calculated.size).toBe(worn.calculated.size);
    await act(doffed, push, 409);
  });

  async function workshopBoard({ id, gm, owner, http, campaign, read }: Awaited<ReturnType<typeof world>>) {
    const server = await startSocketServer();
    const boardId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Workshop', gm_notes: [],
    }, gm.user);
    const board = await scriptedEncounterClient(await server.connect('/encounter', gm.token), boardId, 'Workshop');
    const operations: unknown[] = [];
    board.socket.on('encounter:operation', event => operations.push(event));
    const send = async (...events: DnD5eEncounterEvent[]) => {
      const version = board.state.version + 1;
      await board.send(events);
      await board.waitForVersion(version);
      return version;
    };
    const correction = async (version: number, token = gm.token) => {
      const history = await asToken(http.get(`/api/dnd5e/encounters/${boardId}/history`), token).query({ undone: 'show' }).expect(200);
      expect(history.text).not.toMatch(/artificerFields|fieldOnReset|keptArtificer|sheetUse|rowId|modifications|companions|classId/);
      return (history.body as EncounterHistory).entries.find(row => row.version === version);
    };
    const group = async (version: number, kind: 'rewind' | 'redo') => {
      const id = (await correction(version))!.operationId;
      const result = await asToken(http.get(`/api/dnd5e/encounters/${boardId}/history/${id}/rewind-preview`), gm.token).query({ kind }).expect(200);
      expect(result.text).not.toMatch(/keptArtificer|sheetUse|rowId|modifications|companions|classId/);
      const review = result.body as RewindPreview;
      if (!review.ok) throw new Error(JSON.stringify(review));
      await send({ type: 'history', values: review.preview });
    };
    const reverse = async (version: number) => {
      const entry = await correction(version);
      if (!entry?.correction?.ok) throw new Error(JSON.stringify(entry));
      await send({ type: 'history', values: entry.correction.preview });
    };
    /** `given`: the sheet a case has just read. */
    const check = async (hp: number, field?: number, given?: PcSheet) => {
      const sheet = given ?? await read();
      expect([sheet.vitals.tempHp, sheet.play.artificer?.field]).toEqual([hp, field]);
      expect(sheet.play.artificer).not.toHaveProperty('fieldOnReset');
      return sheet.revisions.play;
    };
    const start = { type: 'startCombat', values: {} } as const;
    await send(addEntity(id), addEntity(id));
    await send(start);
    const playerUse = async () => {
      const player = await scriptedEncounterClient(await server.connect('/encounter', owner.token), boardId, owner.user.username);
      return async (action: ArtificerAction, success = true, sheet?: PcSheet) => {
        const expected = (sheet ?? await read()).revisions;
        const baseVersion = board.state.version;
        const event: DnD5eEncounterEvent = { type: 'useArtificer', values: { targetId: 0, command: { kind: 'artificer', action, expected } } };
        const response = await emitWithAck(player.socket, 'encounter:request', encounterRequest([event], { encounterId: boardId, baseVersion }));
        expect(response).toMatchObject({ success });
        if (success) await board.waitForVersion(baseVersion + 1);
        return baseVersion + 1;
      };
    };
    return { boardId, board, server, owner, start, send, check, reverse, correction, group, operations, playerUse };
  }

  async function guardianBoard({ moon = false, opening = "field", rank = 12 }: {
    moon?: boolean; opening?: "field" | "other" | "none"; rank?: 12 | 15;
  } = {}) {
    const made = await world(rank, ['Leather Armor'], moon
      ? { classFile: pinnedClasses(['artificer', 'EFA', 'Armorer|EFA'], ['druid', 'XPHB', 'Moon|XPHB']) } : records('Armorer|EFA'));
    const { named, level, read, command, act, owner, http, campaign, replaceInventory } = made;
    const model = named('Armor Model', 'subclassFeature');
    const druid = (build: PcBuild): PcBuild => {
      const classId = 'druid' as PcClassId;
      const origin = pcBuildOrigin(named('Druid', 'class'));
      const subclass = pcBuildOrigin(named('Circle of the Moon', 'subclass'));
      return {
        ...build, classes: [...build.classes, { id: classId, origin, subclass, level: 4, hitDie: 8 }],
        levels: [...build.levels ?? [], ...Array.from({ length: 4 }, (_, i) => ({ classId, level: 13 + i, spells: [] }))],
      };
    };
    const sheet = await level(named('Artificer'), rank, [[model, [picks('armor-model', ['new-1', 'Guardian',
      { catalogId: named('Guardian', 'subclassFeature').id }])]]], named('Armorer', 'subclass'), moon ? druid : undefined);
    if (moon) {
      const { results } = await import5eToolsEntities([{ name: 'Wolf', source: 'XMM', type: 'beast', hp: { average: 9, formula: '2d8' },
        speed: { walk: 40 }, cr: '1/4', dex: 16 }], {});
      await command({ kind: 'druid', action: { kind: 'learn', beastId: results[0].entityId }, expected: sheet.revisions }).expect(200);
    }
    const gear = await asToken(http.get(`/api/dnd5e/items?search=Leather%20Armor&campaignId=${campaign.id}`), owner.token).expect(200);
    const armor = (gear.body.items as { id: number; name: string }[]).find(row => row.name === 'Leather Armor')!;
    await replaceInventory([{ itemId: armor.id, name: armor.name, quantity: 1, equipped: true }]);
    const worn = await read();
    const { rowId, name, itemId } = worn.inventory.items[0];
    const setArmor = (equipped: boolean) => replaceInventory([{ rowId, name, itemId, quantity: 1, equipped }]);
    const armored = await act(worn, { type: 'armor', tools: true, rowId });
    const { build, play } = armored.revisions;
    await command({ kind: 'setHp', hp: 1, expected: { build, play } }).expect(200);
    if (opening === 'field') {
      await act(await read(), { type: 'defensiveField' });
    } else if (opening === 'other') {
      await command({ kind: 'setTempHp', hp: 12, expected: (await read()).revisions }).expect(200);
    }

    const live = await workshopBoard(made);
    const raise = async () => {
      const sheet = await read();
      return live.send({ type: 'useArtificer', values: { targetId: 0, command: {
        kind: 'artificer', action: { type: 'defensiveField', ...(sheet.vitals.tempHp && { tempHp: 'replace' as const }) }, expected: sheet.revisions,
      } } });
    };
    return { ...live, setArmor, act, read, command, raise, save: made.save, http, campaign, id: made.id };
  }

  test('live workshop pays for a Guardian pull exactly once with the reaction, and undo restores both', async () => {
    const { board, read, act, send, reverse, correction, playerUse, operations } = await guardianBoard({ rank: 15 });
    const use = await playerUse();
    const action = { type: 'guardianPull', target: 'Secret Ogre', inRange: true, save: 9, distance: 10 } as const;
    const before = await read();
    const id = before.build.pools.find(pool => pool.resourceKey === 'guardian')!.id;
    await act(before, action, 409);
    await send({ type: 'setConditions', values: { targetId: 0, conditions: [{ name: 'Stunned', duration: null, startedOnRound: null }] } });
    await use(action, false);
    const cleared = await send({ type: 'setConditions', values: { targetId: 0, conditions: [] } });
    expect((await correction(cleared))?.correction).toMatchObject({ ok: true });
    expect((await read()).play.spent[id]).toBeUndefined();
    const version = await use(action);
    expect((await correction(cleared))?.correction).toMatchObject({ ok: false, reason: 'dependency' });
    const verify = async (used: boolean) => {
      const sheet = await read();
      expect([board.state.entityStates[0].reactionUsed, !!sheet.play.spent[id]]).toEqual([used, used]);
      expect(sheet.play.spent[id] ?? 0).toBe(Number(used));
      expect(sheet.play.artificer?.field).toBe(15);
      expect(sheet.play.artificer?.last?.includes('Secret Ogre') ?? false).toBe(used);
    };
    await verify(true);
    await use(action, false);
    await verify(true);
    await reverse(version);
    await verify(false);
    await reverse(version);
    await verify(true);
    expect(JSON.stringify(operations)).toContain('Perfected Armor');
    expect(JSON.stringify(operations)).not.toMatch(/Secret Ogre|sheetUse|artificerFields/);
  });

  test('live workshop separates the held shield, restores the original stack and protects a later charge edit', async () => {
    const made = await world(1, ['Repulsion Shield']);
    const { named, level, read, list, replaceInventory, command } = made;
    await level(named('Artificer'), 1);
    const shield = (await list()).items.find(item => item.plans.includes('repulsion-shield'))!;
    await replaceInventory([{ itemId: shield.id, name: 'Twin shields', quantity: 2, equipped: true }]);
    const { board, reverse, send, playerUse, correction, group, operations } = await workshopBoard(made);
    const use = await playerUse();
    const stack = (await read()).inventory.items[0];
    const action = { type: 'repel', rowId: stack.rowId, hit: true, target: 'Secret Ogre', distance: 15 } as const;
    const first = await use(action);
    const charged = (await read()).inventory.items[1];
    expect(charged.copy?.charges?.current).toBe(3);
    expect(board.state.entityStates[0].reactionUsed).toBe(true);
    await reverse(first);
    expect((await read()).inventory.items).toEqual([stack]);
    expect(board.state.entityStates[0].reactionUsed).toBe(false);
    await reverse(first);
    expect((await read()).inventory.items[1]).toEqual(charged);
    await send({ type: 'setReactionUsed', values: { targetId: 0, used: false } });
    const second = await use({ ...action, rowId: charged.rowId });
    expect((await read()).inventory.items[1].copy?.charges?.current).toBe(2);
    await reverse(second);
    expect((await read()).inventory.items[1]).toEqual(charged);
    await reverse(second);
    await command({ kind: 'setCharges', rowId: charged.rowId, current: 1, expected: (await read()).revisions }).expect(200);
    expect((await correction(second))?.correction).toMatchObject({ ok: false, reason: 'resource' });
    expect((await read()).inventory.items[1].copy?.charges?.current).toBe(1);
    await group(second, 'rewind');
    expect((await read()).inventory.items[1].copy?.charges?.current).toBe(1);
    expect(board.state.entityStates[0].reactionUsed).toBe(false);
    // The original payment suddenly fits, but the preceding Rewind had left it alone.
    await command({ kind: 'setCharges', rowId: charged.rowId, current: 3, expected: (await read()).revisions }).expect(200);
    await group(second, 'redo');
    expect((await read()).inventory.items[1].copy?.charges?.current).toBe(3);
    expect(board.state.entityStates[0].reactionUsed).toBe(true);
    // A third reaction fits exactly. The older reaction on the same copy no longer does.
    // Returning just the third charge would erase part of the independent edit.
    await send({ type: 'setReactionUsed', values: { targetId: 0, used: false } });
    await command({ kind: 'setCharges', rowId: charged.rowId, current: 1, expected: (await read()).revisions }).expect(200);
    await use({ ...action, rowId: charged.rowId });
    expect((await read()).inventory.items[1].copy?.charges?.current).toBe(0);
    await group(first, 'rewind');
    expect((await read()).inventory.items[1].copy?.charges?.current).toBe(0);
    expect(board.state.entityStates[0].reactionUsed).toBe(false);
    await group(first, 'redo');
    expect((await read()).inventory.items[1].copy?.charges?.current).toBe(0);
    expect(board.state.entityStates[0].reactionUsed).toBe(true);
    expect(JSON.stringify(operations)).not.toMatch(/Secret Ogre|rowId|classId|sheetUse|keptArtificer/);
  });

  test.each(['Artillerist', 'Reanimator'])('live workshop takes and restores the %s companion with the reaction and any healing', async name => {
    const reanimator = name === 'Reanimator';
    const made = await world(15, [], records(reanimator ? 'Reanimator|RHW' : 'Artillerist|EFA'));
    const { named, level, act, read, command } = made;
    const sheet = await level(named('Artificer'), 15, [], named(name, 'subclass'));
    const create: Extract<ArtificerAction, { type: 'createCompanion' }> = reanimator
      ? { type: 'createCompanion', kind: 'companion', tools: true, modifications: ['Gaunt', 'Moist', 'Ferocity'] }
      : { type: 'createCompanion', kind: 'cannon', tools: true, size: 'Small' };
    const summoned = await act(sheet, create);
    const ally = summoned.play.artificer!.companions![0];
    const wounded = await act(summoned, { type: 'companion', index: 0, operation: 'damage', amount: ally.hp - 5 });
    await command({ kind: 'setHp', hp: 1, expected: wounded.revisions }).expect(200);
    const { board, reverse, correction, playerUse, operations } = await workshopBoard(made);
    const use = await playerUse();
    const version = await use({ type: 'companion', index: 0, operation: reanimator ? 'transfer' : 'detonate' });
    const verify = async (used: boolean) => {
      const result = await read();
      expect(board.state.entityStates[0].reactionUsed).toBe(used);
      expect(result.vitals.currentHp).toBe(used && reanimator ? 6 : 1);
      expect(result.play.artificer?.companions).toEqual(used ? [] : wounded.play.artificer?.companions);
    };
    await verify(true);
    await reverse(version);
    await verify(false);
    await reverse(version);
    await verify(true);
    await act(await read(), { ...create, slot: 'slot:1' });
    expect((await correction(version))?.correction).toMatchObject({ ok: false, reason: 'resource' });
    expect(JSON.stringify(operations)).not.toMatch(/companions|modifications|classId|sheetUse/);
  });

  test.each([false, true])('doffing on the board clears the opening Field on Reset, spent = %s', async spent => {
    const { boardId, send, check, setArmor, start, read } = await guardianBoard();
    await check(12, 12);
    if (spent) {
      await send(damage(0, 12));
      await check(0);
    }
    await setArmor(false);
    expect((await read()).play.tempHp).toBe(0);
    await send(await reviewed(boardId, 'resetEncounter'));
    await check(0);
    await send(start);
    await check(0);
  });

  test('only the current active copy accepts a player Field and never bundles a second action', async () => {
    const { board, boardId, server, owner, read, check } = await guardianBoard({ opening: 'none' });
    const player = await scriptedEncounterClient(await server.connect('/encounter', owner.token), boardId, owner.user.username);
    const sheet = await read();
    const request = (events: DnD5eEncounterEvent[], baseVersion = board.state.version) =>
      emitWithAck(player.socket, 'encounter:request', encounterRequest(events, { encounterId: boardId, baseVersion }));
    const use = (targetId = 0, action: ArtificerAction = { type: 'defensiveField' }): DnD5eEncounterEvent => ({
      type: 'useArtificer', values: { targetId, command: { kind: 'artificer', action, expected: sheet.revisions } },
    });
    const version = board.state.version;
    for (const events of [[use(1)], [use(), damage(0, 1)], [use(0, { type: 'nextTurn' })]]) {
      expect(await request(events)).toMatchObject({ success: false });
    }
    expect(await request([use()], version - 1)).toMatchObject({ success: false });
    expect(await check(0)).toBe(sheet.revisions.play);
    expect(await request([use()], version)).toMatchObject({ success: true });
    await board.waitForVersion(version + 1);
    expect(await request([use()])).toMatchObject({ success: false });
    expect(await check(12, 12)).toBe(sheet.revisions.play + 1);
  });

  test('raising and refreshing Defensive Field live owns only the accepted grant through End and doff', async () => {
    const { read, send, raise, reverse, check, setArmor, boardId, operations, act } = await guardianBoard({ opening: 'none' });
    const before = await read();
    await act(before, { type: 'defensiveField' }, 409);
    expect(await check(0)).toBe(before.revisions.play);
    const version = await raise();
    expect(await check(12, 12)).toBe(before.revisions.play + 1);
    await reverse(version);
    await check(0);
    await reverse(version);
    await check(12, 12);
    await send(damage(0, 4));
    await check(8, 12);
    await raise();
    await check(12, 12);
    const tie = await send({ type: 'setTempHp', values: { targetId: 0, tempHp: 12 } });
    await check(12);
    await reverse(tie);
    await check(12, 12);
    await send(damage(0, 3));
    await send(await reviewed(boardId, 'endCombat'));
    await check(9, 12);
    await setArmor(false);
    await check(0);
    expect(JSON.stringify(operations)).not.toMatch(/artificer|defensiveField|classId/i);
  });

  test.each([false, true])('a Rewind that kept a doffed Field cannot reclaim the grant on Redo, re-equipped = %s', async wornAgain => {
    const { boardId, send, raise, check, setArmor, group, operations } = await guardianBoard({ opening: 'none' });
    const grant = await raise();
    await check(12, 12);
    await setArmor(false);
    const edited = await check(12);
    await group(grant, 'rewind');
    expect(await check(0)).toBe(edited);
    // Same suit, empty markers and original build. Only the private Rewind knows it skipped this Field.
    if (wornAgain) await setArmor(true);
    const revision = await check(0);
    await group(grant, 'redo');
    expect(await check(12)).toBe(revision);
    await send(await reviewed(boardId, 'endCombat'));
    if (wornAgain) await setArmor(false);
    await check(12);
    expect(JSON.stringify(operations)).not.toMatch(/artificer|fieldOnReset|classId/i);
  });

  test('a reviewed Field Redo rechecks the worn suit under lock and an edited grant blocks single Undo', async () => {
    const { boardId, board, server, owner, check, setArmor, correction, read } = await guardianBoard({ opening: 'none' });
    const player = await scriptedEncounterClient(await server.connect('/encounter', owner.token), boardId, owner.user.username);
    const grant = board.state.version + 1;
    await player.send({ type: 'useArtificer', values: { targetId: 0, command: {
      kind: 'artificer', action: { type: 'defensiveField' }, expected: (await read()).revisions,
    } } });
    await board.waitForVersion(grant);
    const offer = async () => {
      const entry = (await correction(grant, owner.token))?.correction;
      if (!entry?.ok) throw new Error(JSON.stringify(entry));
      return { type: 'history', values: entry.preview } as const;
    };
    await player.send(await offer());
    await board.waitForVersion(grant + 1);
    await check(0);
    const redo = await offer();
    await setArmor(false);
    const version = board.state.version;
    const request = encounterRequest([redo], { encounterId: boardId, baseVersion: version });
    expect(await emitWithAck(player.socket, 'encounter:request', request)).toMatchObject({ success: false });
    expect((await correction(grant, owner.token))?.correction).toMatchObject({ ok: false, reason: 'resource' });
    expect(board.state.version).toBe(version);
    await check(0);
    await setArmor(true);
    await player.send(await offer());
    await board.waitForVersion(version + 1);
    await check(12, 12);
    await setArmor(false);
    expect((await correction(grant, owner.token))?.correction).toMatchObject({ ok: false, reason: 'resource' });
    await check(12);
  });

  test('refreshing the same Field still needs sheet access even with no payment or ownership change', async () => {
    const { campaign, id, owner, boardId, board, server, raise, send, check, correction, playerUse } =
      await guardianBoard({ opening: 'none' });
    await raise();
    await send(damage(0, 4));
    const use = await playerUse();
    const refresh = await use({ type: 'defensiveField', tempHp: 'replace' });
    const player = await scriptedEncounterClient(await server.connect('/encounter', owner.token), boardId, owner.user.username);
    const offered = (await correction(refresh, owner.token))?.correction;
    if (!offered?.ok) throw new Error(JSON.stringify(offered));
    const undo = { type: 'history', values: offered.preview } as const;
    // The player still controls the token and can set HP but can no longer read its sheet.
    await campaignService.removePartyMember(campaign.id, id);
    expect((await correction(refresh, owner.token))?.correction).toEqual({ ok: false, reason: 'unavailable' });
    const request = encounterRequest([undo], { encounterId: boardId, baseVersion: board.state.version });
    expect(await emitWithAck(player.socket, 'encounter:request', request)).toMatchObject({ success: false });
    await campaignService.addPartyMember(campaign.id, id);
    await check(12, 12);
    await player.send(undo);
    await board.waitForVersion(refresh + 1);
    await check(8, 12);
  });

  test('a newer matching Field is left intact when Rewind reaches another build', async () => {
    const { read, save, raise, send, group, check } = await guardianBoard({ opening: 'other' });
    const first = await raise();
    const sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, progressionNotes: 'New training' } }).expect(200);
    expect((await read()).revisions.build).toBeGreaterThan(sheet.revisions.build);
    await send(damage(0, 12));
    await raise();
    const latest = await check(12, 12);
    await group(first, 'rewind');
    expect(await check(12, 12)).toBe(latest);
    await group(first, 'redo');
    expect(await check(12, 12)).toBe(latest);
  });

  test('an attacker can undo a hit that spent another player’s Field without reading that sheet', async () => {
    const { id, campaign, http, server, boardId, board, send, check, correction, setArmor } = await guardianBoard();
    const attacker = await createPlayer();
    await campaignService.addMember(campaign.id, attacker.user.id);
    const own = await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), attacker.token).send({
      name: 'Archer', size: 'medium', ac: 12, hp: 15, speed: 30, imageUrl: null,
      abilityScores: { str: 10, dex: 16, con: 12, int: 10, wis: 14, cha: 10 },
    }).expect(201);
    await send(addEntity(own.body.entity.templateId));
    await asToken(http.get(`/api/dnd5e/entities/${id}/pc-sheet?campaignId=${campaign.id}`), attacker.token).expect(404);
    const player = await scriptedEncounterClient(await server.connect('/encounter', attacker.token), boardId, attacker.user.username);
    const play = async (event: DnD5eEncounterEvent) => {
      const version = board.state.version + 1;
      await player.send(event);
      await board.waitForVersion(version);
      return version;
    };
    const hit = await play(damage(0, 12));
    const reverseHit = async () => {
      const entry = (await correction(hit, attacker.token))?.correction;
      if (!entry?.ok) throw new Error(JSON.stringify(entry));
      await play({ type: 'history', values: entry.preview });
    };
    await check(0);
    await reverseHit();
    await check(12, 12);
    await reverseHit();
    await check(0);
    await setArmor(false);
    const edited = await check(0);
    await reverseHit();
    expect(await check(12)).toBe(edited);
    await reverseHit();
    expect(await check(0)).toBe(edited);
  });

  test('a live Field over equal unrelated points never takes their ownership on Reset', async () => {
    const { send, raise, reverse, check, setArmor, boardId, start } = await guardianBoard({ opening: 'other' });
    const opening = await check(12);
    const tie = await raise();
    expect(await check(12, 12)).toBe(opening + 1);
    await reverse(tie);
    await check(12);
    await reverse(tie);
    await check(12, 12);
    await send(await reviewed(boardId, 'resetEncounter'));
    await check(12);
    await send(start);
    await raise();
    await setArmor(false);
    await send(await reviewed(boardId, 'resetEncounter'));
    await check(12);
  });

  test('a Moon Druid keeping the opening Field spends Wild Shape without giving up Field ownership', async () => {
    const { read, command, check, setArmor, boardId, send } = await guardianBoard({ moon: true });
    const before = await read();
    await command({ kind: 'druid', action: { kind: 'shape', form: 0, keepTemp: true }, expected: before.revisions }).expect(200);
    await check(12, 12);
    expect((await read()).calculated.druidForm?.name).toBe('Wolf');
    await send(await reviewed(boardId, 'endCombat'));
    await setArmor(false);
    await check(0);
  });

  test('rewinding a Field refresh through a paid Wild Shape restores the remaining points to the melded suit', async () => {
    const { read, send, raise, check, group, setArmor, boardId, playerUse } = await guardianBoard({ moon: true });
    const pool = (await read()).build.pools.find(row => row.resourceKey === 'wild-shape')!.id;
    const checkForm = async (form: string | undefined, hp: number, field?: number) => {
      const sheet = await read();
      expect([sheet.calculated.druidForm?.name, sheet.play.spent[pool] ?? 0]).toEqual([form, form ? 1 : 0]);
      return check(hp, field, sheet);
    };
    await send(damage(0, 4));
    await check(8, 12);
    const refresh = await raise();
    await check(12, 12);
    await send({ type: 'useDruid', values: {
      targetId: 0, command: { kind: 'druid', action: { kind: 'shape', form: 0 }, expected: (await read()).revisions },
    } });
    const paid = await checkForm('Wolf', 12);
    const use = await playerUse();
    await use({ type: 'defensiveField', tempHp: 'replace' }, false);
    expect(await check(12)).toBe(paid);
    await group(refresh, 'rewind');
    expect(await checkForm(undefined, 8, 12)).toBe(paid + 1);
    await group(refresh, 'redo');
    expect(await checkForm('Wolf', 12)).toBe(paid + 2);
    await group(refresh, 'rewind');
    await checkForm(undefined, 8, 12);
    await send(await reviewed(boardId, 'endCombat'));
    await check(8, 12);
    await setArmor(false);
    await check(0);
  });

  test('a grouped Redo can raise the Field after an earlier hit in the group ends Wild Shape', async () => {
    const { read, command, raise, check, send, group } = await guardianBoard({ moon: true });
    await command({ kind: 'druid', action: { kind: 'shape', form: 0, keepTemp: true }, expected: (await read()).revisions }).expect(200);
    const hit = await send(damage(0, 13));
    await send({ type: 'heal', values: { targetId: 0, amount: 1 } });
    expect((await read()).calculated.druidForm).toBeUndefined();
    await raise();
    await check(12, 12);
    await group(hit, 'rewind');
    expect((await read()).calculated.druidForm?.name).toBe('Wolf');
    await check(12, 12);
    await group(hit, 'redo');
    expect((await read()).calculated.druidForm).toBeUndefined();
    await check(12, 12);
  });

  test('a Field Redo cannot replace unrelated points while a later Wild Shape still melds the suit', async () => {
    const { read, command, raise, reverse, check, correction, board, boardId } = await guardianBoard({ moon: true, opening: 'other' });
    const grant = await raise();
    await reverse(grant);
    await check(12);
    const offered = (await correction(grant))?.correction;
    if (!offered?.ok) throw new Error(JSON.stringify(offered));
    await command({ kind: 'druid', action: { kind: 'shape', form: 0, keepTemp: true }, expected: (await read()).revisions }).expect(200);
    const wolf = await read();
    expect(wolf.calculated.druidForm?.name).toBe('Wolf');
    expect((await correction(grant))?.correction).toMatchObject({ ok: false, reason: 'resource' });
    const stale = encounterRequest([{ type: 'history', values: offered.preview }], { encounterId: boardId, baseVersion: board.state.version });
    expect(await emitWithAck(board.socket, 'encounter:request', stale)).toMatchObject({ success: false });
    expect(await check(12)).toBe(wolf.revisions.play);
    await command({ kind: 'druid', action: { kind: 'leave' }, expected: wolf.revisions }).expect(200);
    await reverse(grant);
    await check(12, 12);
    expect((await read()).play.spent).toEqual(wolf.play.spent);
  });

  test.each([0, 4])('a Moon Druid replacing a Guardian Field after %i damage undoes and redoes the source with the Wild Shape use', async hit => {
    const { read, send, reverse, check, setArmor, boardId } = await guardianBoard({ moon: true });
    if (hit) await send(damage(0, hit));
    const before = await read();
    const version = await send({ type: 'useDruid', values: {
      targetId: 0, command: { kind: 'druid', action: { kind: 'shape', form: 0 }, expected: before.revisions },
    } });
    expect(await check(12)).toBe(before.revisions.play + 1);
    const paid = await read();
    expect(paid.calculated.druidForm?.name).toBe('Wolf');
    expect(paid.play.spent).not.toEqual(before.play.spent);
    await reverse(version);
    await check(12 - hit, 12);
    expect((await read()).play.spent).toEqual(before.play.spent);
    await reverse(version);
    await check(12);
    expect((await read()).play.spent).toEqual(paid.play.spent);
    await send(await reviewed(boardId, 'endCombat'));
    await setArmor(false);
    await check(12);
  });

  test('only the bound Guardian field follows damage, grant, correction, Undo, Redo, Reset and End', async () => {
    const { boardId, send, check, reverse, setArmor, start, operations } = await guardianBoard();
    const opening = await check(12, 12);
    await send({ type: 'setTempHp', values: { targetId: 1, tempHp: 5 } });
    await send(damage(0, 4));
    expect(await check(8, 12)).toBe(opening);
    await send({ type: 'setTempHp', values: { targetId: 0, tempHp: 7, correction: true } });
    expect(await check(7, 12)).toBe(opening);
    const tie = await send({ type: 'setTempHp', values: { targetId: 0, tempHp: 7 } });
    expect(await check(7)).toBe(opening + 1);
    await reverse(tie);
    await check(7, 12);
    await reverse(tie);
    await check(7);
    await send(await reviewed(boardId, 'resetEncounter'));
    await check(12, 12);
    await send(start);
    const hit = await send(damage(0, 12));
    await check(0);
    await reverse(hit);
    await check(12, 12);
    await reverse(hit);
    await check(0);
    await send({ type: 'setTempHp', values: { targetId: 0, tempHp: 5 } });
    await send(await reviewed(boardId, 'endCombat'));
    await check(5);
    await setArmor(false);
    await check(5);
    expect(JSON.stringify(operations)).not.toMatch(/artificerFields|fieldOnReset|artificer|classId/i);
  });

  test('a Reanimator uses the installed modifications until losing level 9, with no stale or unearned triggers', async () => {
    const { named, level, act, options, undo } = await world(9, startingItems, records('Reanimator|RHW'));
    const [artificer, reanimator, plans] = [named('Artificer'), named('Reanimator', 'subclass'), named('Replicate Magic Item')];
    await level(artificer, 2, [[plans, FOUR]]);
    const before = await level(artificer, 9, [[plans, plan(5, 'shield-1')]], reanimator);
    const { proficiency, abilities } = before.calculated;
    const dc = 8 + proficiency + abilities.int.modifier;
    const gaunt = { type: 'gaunt', target: 'Ogre', startsWithin10: true, save: dc - 1 } as const;
    const moist = { type: 'moist', target: 'Ogre', hitWithin10: true } as const;
    await act(before, gaunt, 409);
    let sheet = await act(before, { type: 'createCompanion', kind: 'companion', tools: true, modifications: ['Gaunt', 'Moist'] });
    sheet = await act(sheet, gaunt);
    expect(sheet.play.artificer?.last).toContain('Ogre · Wisdom ' + (dc - 1) + ' vs DC ' + dc + ' · Frightened');
    await act(before, moist, 409);
    sheet = await act(sheet, { ...gaunt, save: dc });
    expect(sheet.play.artificer?.last).toContain('Saved');
    sheet = await act(sheet, moist);
    expect(sheet.play.artificer?.last).toContain(`Ogre takes ${Math.max(0, abilities.int.modifier)} Acid damage`);
    expect(sheet.play.artificer?.companions?.[0].hp).toBe(50);
    sheet = await undo(9, [...options.values()]);
    expect(sheet.play.artificer?.companions).toMatchObject([{ hp: 45, modifications: [] }]);
    await act(sheet, gaunt, 409);
    await act(sheet, moist, 409);
  });

  test('undoing Battle Smith removes its defender and allows an initial defender again on retaking level 3', async () => {
    const { named, level, act, options, undo } = await world(3, startingItems, records('Battle Smith|EFA'));
    const [artificer, smith] = [named('Artificer'), named('Battle Smith', 'subclass')];
    const make = { type: 'createCompanion', kind: 'defender', tools: true } as const;
    await level(artificer, 2, [[named('Replicate Magic Item'), FOUR]]);
    let sheet = await act(await level(artificer, 3, [], smith), make);
    expect(sheet.play.artificer?.companions).toEqual([{ kind: 'defender', hp: 20 }]);
    await act(sheet, make, 409);
    sheet = await undo(3, [...options.values()]);
    expect(sheet.play.artificer?.companions).toEqual([]);
    expect(sheet.play.artificer?.last).toBeUndefined();
    await act(sheet, make, 409);
    sheet = await act(await level(artificer, 3, [], smith), make);
    expect(sheet.play.artificer?.companions).toEqual([{ kind: 'defender', hp: 20 }]);
  });

  test('Flash on a persistent sheet requires the ability to react and spends only after that condition clears', async () => {
    const { named, level, act, command, read } = await world(7, startingItems);
    const initial = await level(named('Artificer'), 7, [[named('Replicate Magic Item'), FOUR]]);
    const flash = { type: 'flash', target: 'You', roll: 8 } as const;
    await command({ kind: 'setConditions', conditions: [{ id: 'held' as PcConditionId, name: 'Paralyzed' }],
      expected: initial.revisions }).expect(200);
    const held = await read();
    expect((await act(held, flash, 409)).revisions).toEqual(held.revisions);
    await command({ kind: 'setConditions', conditions: [], expected: held.revisions }).expect(200);
    const ready = await read();
    const left = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.label === 'Flash of Genius')!.current;
    expect(left(ready)).toBe(left(initial));
    expect(left(await act(ready, flash))).toBe(left(ready) - 1);
  });

  test('Arcane Jolt validates the owned recipient and saves the defender HP with its one paid use', async () => {
    const { named, level, act } = await world(9, startingItems, records('Battle Smith|EFA'));
    const sheet = await level(named('Artificer'), 9, [[named('Replicate Magic Item'), FOUR]], named('Battle Smith', 'subclass'));
    const made = await act(sheet, { type: 'createCompanion', kind: 'defender', tools: true });
    const hurt = await act(made, { type: 'companion', index: 0, operation: 'damage', amount: 8 });
    const jolt = { type: 'jolt', mode: 'healing', target: { ally: 'defender' }, amount: 10 } as const;
    expect((await act(hurt, { ...jolt, target: { ally: 'homunculus' } }, 409)).revisions).toEqual(hurt.revisions);
    const count = (row: PcSheet) => row.calculated.pools.find(pool => pool.label === 'Arcane Jolt')!.current;
    const healed = await act(hurt, jolt);
    expect([healed.play.artificer?.companions?.[0].hp, count(healed), healed.vitals.currentHp]).toEqual([50, count(hurt) - 1, hurt.vitals.currentHp]);
    expect((await act(healed, jolt, 409)).revisions).toEqual(healed.revisions);
  });

  test('come with one more Armor plan at Armorer 9, which goes with that level', async () => {
    const { named, level, take, known, featureOf, offers, undo, options } = await world(9, [...startingItems, 'Cast-Off Armor', 'Leather Armor', 'Cast-Off Leather Armor'], records('Armorer|EFA'));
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
    const { named, level, save, read, edit, open, offers } = await world(6, startingItems);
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
    const { named, level, load, readAll, command, read, open, featureOf } = await world(6, [], records(), { [PLANS]: { choices: [], metadata: {} } });
    let sheet = await level(named('Artificer'), 6);
    const held = sheet.build.features.map(({ id, name }) => [id, name]);
    expect(open(sheet, 'Replicate Magic Item')).toEqual([]);
    await load({ ...records(), throughLevel: 6 });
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
    const { named, level, edit, offers, options, known } = await world(2, ['Clockwork Amulet'], { classFile: pinnedClasses(['artificer', 'TCE']),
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
    const made = await world(2, ['Bag of Holding', 'Alchemy Jug'], { classFile: pinnedClasses(['artificer', 'TCE']),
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
    const { named, level, save, read, undo, options, command } = await world(2, ['Bag of Holding', 'Alchemy Jug'], { classFile: pinnedClasses(['artificer', 'TCE']),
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
