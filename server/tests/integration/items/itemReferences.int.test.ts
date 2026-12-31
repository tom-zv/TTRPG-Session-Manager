import { expect, test, vi } from 'vitest';
import { dnd5ePool } from 'src/db.js';
import { addEntity, encounterRequest, removeEntity } from '../../fixtures/encounters.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
import type { Item, ItemDetails, ItemResolveResult, ItemWriteResult } from 'shared/domain/dnd5e/item.js';
import type { PcCatalogEquipmentSuggestion, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { RecordUsage } from 'shared/domain/dnd5e/references.js';
import type { Spell } from 'shared/domain/dnd5e/spell.js';
import { createCampaign } from '../../support/factories.js';
import { createCompendium } from '../../support/compendium.js';

const trait = (description: string) => ({ traits: [{ name: 'Hoard', description }] });

test('usage lists the character carrying an item, the NPC holding it and the records linking to it', async () => {
  const { send, player, campaign, createItem, createOption, createEntity } = await createCompendium();
  const lantern = await createItem('Whispering Lantern');
  const other = await createItem('Whispering Lantern', { source: 'ASHES' });
  const replica = await createItem('Replica', { baseItemId: lantern.id });
  const tale = await createItem('Old Tale', { details: { description: 'Of the {@item whispering lantern|homebrew|lamp}.' } });
  await createItem('Other Tale', { details: { description: 'Of the {@item Whispering Lantern|ASHES} or a {@item Whispering Lantern}.' } });
  const keeper = await createOption('Keeper', { metadata: { equipmentSuggestions: [{ name: 'Whispering Lantern', source: 'homebrew' }] } });
  // Text equipment names no item, even when it reads like one.
  await createOption('Minstrel', { metadata: { equipmentSuggestions: [{ kind: 'text', label: 'Whispering Lantern', group: 'A' }] } });
  const lin = await createEntity('Lin', { role: 'pc' });
  const mara = await createEntity('Mara', { role: 'npc', settings: { compendium: { featured: true } } });
  const dragon = await createEntity('Dragon', trait('Guards the {@item Whispering Lantern|homebrew}.'));
  for (const holder of [lin, mara]) await send('post', `/entities/${holder.templateId}/inventory/items`, { itemId: lantern.id, quantity: 1 }).expect(201);

  const usage = async (id: number) => (await send('get', `/items/${id}/usage?campaignId=${campaign.id}`).expect(200)).body as RecordUsage;
  expect(await usage(lantern.id)).toEqual({
    characters: [{ id: lin.templateId, name: 'Lin' }],
    entities: [{ id: dragon.templateId, name: 'Dragon' }, { id: mara.templateId, name: 'Mara' }],
    items: [{ id: tale.id, name: 'Old Tale', source: 'homebrew' }, { id: replica.id, name: 'Replica', source: 'homebrew' }],
    options: [{ id: keeper.id, kind: 'feat', name: 'Keeper', source: 'homebrew' }],
    spells: [],
  });
  expect((await usage(other.id)).items.map(item => item.name)).toEqual(['Other Tale']);
  await send('get', `/items/${lantern.id}/usage?campaignId=${campaign.id}`, undefined, player.token).expect(403);
});

test('renaming an item repairs the tags and equipment that mean it, and leaves the rest and deleted records alone', async () => {
  const { send, itemInput, createItem, createOption, createEntity } = await createCompendium();
  const lantern = await createItem('Whispering Lantern');
  const text = 'A {@item Whispering Lantern|homebrew|lamp}, a {@item Whispering Lantern}, a {@item Whispering Lantern|ASHES} and a {@spell Whispering Lantern}.';
  const tale = await createItem('Old Tale', { details: { description: text } });
  const gear: PcCatalogEquipmentSuggestion[] = [{ name: 'Whispering Lantern', source: 'homebrew' }, { kind: 'text', label: 'Whispering Lantern', quantity: 2 }];
  const keeper = await createOption('Keeper', { description: text, metadata: { equipmentSuggestions: gear } });
  const minstrel = await createOption('Minstrel', { metadata: { equipmentSuggestions: gear.slice(1) } });
  const dragon = await createEntity('Dragon', trait(text));
  const slain = await createEntity('Slain', trait(text));
  await send('delete', `/entities/${slain.templateId}`).expect(response => expect(response.status).toBeLessThan(300));

  const rename = async (name: string) => (await send('put', `/items/${lantern.id}`, itemInput(name)).expect(200)).body as ItemWriteResult;
  expect(await rename('Screaming Lantern')).toMatchObject({
    item: { name: 'Screaming Lantern' }, renamed: { entities: 1, items: 1, options: 1, spells: 0, characters: 0, total: 3 },
  });
  const repaired = 'A {@item Screaming Lantern|homebrew|lamp}, a {@item Screaming Lantern}, a {@item Whispering Lantern|ASHES} and a {@spell Whispering Lantern}.';
  expect(((await send('get', `/items/${tale.id}`)).body as { item: Item }).item.details.description).toBe(repaired);
  const option = (await send('get', `/pc-options/${keeper.id}`)).body as PcCatalogOptionDetail;
  expect(option.sections[0].text).toBe(repaired);
  expect(option.metadata.equipmentSuggestions).toEqual([{ name: 'Screaming Lantern', source: 'homebrew' }, gear[1]]);
  expect(((await send('get', `/pc-options/${minstrel.id}`)).body as PcCatalogOptionDetail).metadata.equipmentSuggestions).toEqual(gear.slice(1));
  expect(((await send('get', `/entities/${dragon.templateId}`)).body as { entity: DnD5eEntityDetails }).entity.traits?.[0].description).toBe(repaired);

  // A tag that a second item also fits means neither, so a rename leaves it.
  await createItem('Screaming Lantern');
  expect((await rename('Silent Lantern')).renamed).toMatchObject({ total: 0 });
  expect((await rename('silent lantern')).renamed).toBeUndefined();
});

test('renaming an item repairs choice value item links with and without a source, and leaves ambiguous ones', async () => {
  const { send, campaign, itemInput, createItem, createOption } = await createCompendium();
  const lantern = await createItem('Whispering Lantern');
  const readOption = async (id: number) =>
    (await send('get', `/pc-options/${id}`).expect(200)).body as PcCatalogOptionDetail;
  const resolve = async (refs: Array<{ name: string; source?: string }>) =>
    ((await send('post', `/items/resolve?campaignId=${campaign.id}`, { refs }).expect(200)).body as ItemResolveResult)
      .results.map(result => result.item?.id ?? null);

  const option = await createOption('Lantern Bearer', {
    choices: [{
      key: 'kit', label: 'Choose a kit', kind: 'proficiency', count: 1,
      values: [
        { value: 'tool:sourced', label: 'Sourced lantern', category: 'tool', item: { name: 'Whispering Lantern', source: 'homebrew' } },
        { value: 'tool:unsourced', label: 'Plain lantern', category: 'tool', item: { name: 'Whispering Lantern' } },
        { value: 'tool:other', label: 'Other printing', category: 'tool', item: { name: 'Whispering Lantern', source: 'ASHES' } },
        { value: 'tool:unlinked', label: 'Chalk', category: 'tool' },
      ],
    }],
  });

  // Unique item rename: both sourced and unsourced values follow, other printing stays, and resolve finds the same item.
  const first = (await send('put', `/items/${lantern.id}`, itemInput('Screaming Lantern')).expect(200)).body as ItemWriteResult;
  expect(first.renamed).toEqual({ entities: 0, items: 0, options: 1, spells: 0, characters: 0, total: 1 });
  const afterFirst = await readOption(option.id);
  expect(afterFirst.revision).toBe(option.revision! + 1);
  expect(afterFirst.choices[0]).toEqual({
    key: 'kit', label: 'Choose a kit', kind: 'proficiency', count: 1,
    values: [
      { value: 'tool:sourced', label: 'Sourced lantern', category: 'tool', item: { name: 'Screaming Lantern', source: 'homebrew' } },
      { value: 'tool:unsourced', label: 'Plain lantern', category: 'tool', item: { name: 'Screaming Lantern' } },
      { value: 'tool:other', label: 'Other printing', category: 'tool', item: { name: 'Whispering Lantern', source: 'ASHES' } },
      { value: 'tool:unlinked', label: 'Chalk', category: 'tool' },
    ],
  });
  const valuesAfterFirst = afterFirst.choices[0].kind === 'proficiency' ? afterFirst.choices[0].values : [];
  expect(await resolve([valuesAfterFirst[0].item!, valuesAfterFirst[1].item!])).toEqual([lantern.id, lantern.id]);

  // Renaming onto a name shared with another source qualifies the unsourced link, and resolve still returns the same item.
  await createItem('Glowing Lantern', { source: 'ASHES' });
  const second = (await send('put', `/items/${lantern.id}`, itemInput('Glowing Lantern')).expect(200)).body as ItemWriteResult;
  expect(second.renamed).toMatchObject({ options: 1, total: 1 });
  const afterSecond = await readOption(option.id);
  const valuesAfterSecond = afterSecond.choices[0].kind === 'proficiency' ? afterSecond.choices[0].values : [];
  expect(valuesAfterSecond[1].item).toEqual({ name: 'Glowing Lantern', source: 'homebrew' });
  expect(await resolve([valuesAfterSecond[0].item!, valuesAfterSecond[1].item!])).toEqual([lantern.id, lantern.id]);

  // A value whose reference fits two live items stays untouched.
  await createItem('Glowing Lantern');
  const third = (await send('put', `/items/${lantern.id}`, itemInput('Silent Lantern')).expect(200)).body as ItemWriteResult;
  expect(third.renamed).toMatchObject({ options: 0, total: 0 });
  expect(await readOption(option.id)).toMatchObject({ revision: afterSecond.revision, choices: afterSecond.choices });
});

test('only boards still using a repaired template see its committed item rename, once even after a retry', async () => {
  const { send, gm, campaign, itemInput, createItem, createEntity } = await createCompendium();
  const rope = await createItem('Rope');
  const tag = '{@item Rope|homebrew}';
  const { templateId } = await createEntity('Climber', {
    traits: [{ name: 'Climb', description: tag }, { name: 'Rescue', description: tag }],
  });
  const other = await createEntity('Sailor', trait(tag));
  const server = await startSocketServer();
  async function join(name: string, ...ids: number[]) {
    const { insertId: encounterId } = (await send('post', '/encounters', {
      campaignId: campaign.id, data: { name },
    }).expect(201)).body as { insertId: number };
    const socket = await server.connect('/encounter', gm.token);
    const sync = async () => expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
    await sync();
    const apply = async (events: Parameters<typeof encounterRequest>[0]) =>
      expect(await emitWithAck(socket, 'encounter:request', encounterRequest(events, { encounterId }))).toEqual({ success: true });
    await apply(ids.map(addEntity));
    const notices: unknown[][] = [];
    socket.on('encounter:templateUpdated', (...args: unknown[]) => notices.push(args));
    return { socket, sync, apply, notices };
  }
  const first = await join('Hill', templateId, templateId);
  const second = await join('Cliff', templateId);
  const unrelated = await join('Sea', other.templateId);
  // Each join ack follows all earlier broadcasts to that socket, including unexpected ones.
  const sync = () => Promise.all([first.sync(), second.sync(), unrelated.sync()]);
  const rename = async (name: string) => (await send('put', `/items/${rope.id}`, itemInput(name)).expect(200)).body as ItemWriteResult;
  const reads: Promise<string | undefined>[] = [];
  first.socket.on('encounter:templateUpdated', () => {
    reads.push(send('get', `/entities/${templateId}`).expect(200).then(response =>
      (response.body as { entity: DnD5eEntityDetails }).entity.traits?.[0].description));
  });

  // Fail after both repairs, then let a concurrent edit remove one reference before retry.
  const connection = await dnd5ePool.getConnection();
  const checkout = vi.spyOn(dnd5ePool, 'getConnection').mockResolvedValueOnce(connection);
  const commit = vi.spyOn(connection, 'commit').mockRejectedValueOnce(Object.assign(new Error('Retry'), { code: 'ER_LOCK_DEADLOCK' }));
  const rollback = connection.rollback.bind(connection);
  const failed = vi.spyOn(connection, 'rollback').mockImplementationOnce(async () => {
    await rollback();
    await dnd5ePool.execute("UPDATE entity_traits SET description = 'No gear' WHERE entity_id = ?", [other.templateId]);
  });
  try {
    const result = await rename('Cord');
    expect(failed).toHaveBeenCalledOnce();
    expect(Object.keys(result).sort()).toEqual(['item', 'renamed']);
    expect(result.renamed).toEqual({ entities: 1, items: 0, options: 0, spells: 0, characters: 0, total: 1 });
  } finally {
    failed.mockRestore();
    commit.mockRestore();
    if (!checkout.mock.calls.length) connection.release();
    checkout.mockRestore();
  }
  await sync();
  expect(first.notices).toEqual([[{ templateId }]]);
  expect(second.notices).toEqual(first.notices);
  expect(unrelated.notices).toEqual([]);
  expect(await Promise.all(reads)).toEqual(['{@item Cord|homebrew}']);

  await second.apply([removeEntity(0)]);
  await rename('Line');
  await createItem('Line');
  expect((await rename('String')).renamed?.total).toBe(0);
  await sync();
  expect(first.notices).toEqual([[{ templateId }], [{ templateId }]]);
  expect(second.notices).toEqual([[{ templateId }]]);
  expect(unrelated.notices).toEqual([]);
  expect(await Promise.all(reads)).toEqual(['{@item Cord|homebrew}', '{@item Line|homebrew}']);
});

const spellInput = (name: string, source = 'homebrew') => ({
  name, source, level: 2, school: 'evocation', ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action', range: '60 feet',
  components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous', description: 'Rules.',
  classes: [], damageTypes: [], saves: [], conditions: [], aliases: [],
});
const casts = (name: string, patch: object = {}) => ({ kind: 'spell' as const, name, cost: { kind: 'charges' as const, amount: 1 }, ...patch });

test('a spell an item casts follows that spell, and not an item, option or creature with the same name', async () => {
  const { send, itemInput, createItem, createOption, createEntity } = await createCompendium();
  const createSpell = async (name: string, source?: string) =>
    ((await send('post', '/spells', { ...spellInput(name, source), placement: { campaignIds: null, hidden: true } }).expect(201)).body as { spell: Spell }).spell;
  const ember = await createSpell('Ember');
  const other = await createSpell('Ember', 'ASHES');
  const details: ItemDetails = {
    charges: 3, spells: [{ name: 'Ember', source: 'homebrew' }],
    // By name only (a hidden spell gets no id), by id, and with another spell's id under this name.
    effects: [undefined, ember.id, other.id].map(spellId => casts('Ember', { source: 'homebrew', spellId })),
  };
  const wand = await createItem('Wand', { details });
  const read = async () => ((await send('get', `/items/${wand.id}`).expect(200)).body as { item: Item }).item.details;
  const before = await read();
  expect(before.effects?.map(effect => effect.kind === 'spell' && effect.spellId)).toEqual([undefined, ember.id, other.id]);

  const item = await createItem('Ember');
  const option = await createOption('Ember');
  const creature = await createEntity('Ember');
  const renames: Array<[string, object]> = [
    [`/items/${item.id}`, itemInput('Ash')],
    [`/pc-options/${option.id}`, { ...option.authoring, expectedRevision: option.revision, name: 'Ash' }],
    [`/entities/${creature.templateId}`, { data: { name: 'Ash' } }],
  ];
  for (const [path, body] of renames) expect((await send('put', path, body).expect(200)).body).toMatchObject({ renamed: { total: 0 } });
  expect(await read()).toEqual(before);

  expect((await send('put', `/spells/${ember.id}`, spellInput('Cinder')).expect(200)).body).toMatchObject({ renamed: { items: 1, total: 1 } });
  expect(await read()).toMatchObject({ spells: [{ name: 'Cinder' }], effects: [{ name: 'Cinder' }, { name: 'Cinder' }, { name: 'Ember' }] });
});

test('a spell effect links only to a spell that players see in each of the item’s campaigns', async () => {
  const { gm, campaign, send, itemInput } = await createCompendium();
  const second = await createCampaign(gm.user);
  const createSpell = async (name: string, source: string, campaignIds: number[] | null, hidden = false) => {
    const query = campaignIds ? `?campaignId=${campaignIds[0]}` : '';
    return ((await send('post', `/spells${query}`, { ...spellInput(name, source), placement: { campaignIds, hidden } }).expect(201)).body as { spell: Spell }).spell.id;
  };
  // Without a source the homebrew spell would win, but it belongs to the first campaign only.
  const local = await createSpell('Ember', 'homebrew', [campaign.id]);
  const shared = await createSpell('Ember', 'ASHES', null);
  await createSpell('Veil', 'homebrew', null, true);
  const linked = async (campaignIds: number[] | null) => {
    const query = campaignIds ? `?campaignId=${campaignIds[0]}` : '';
    const body = { ...itemInput('Wand', { details: { charges: 3, effects: [casts('Ember'), casts('Veil')] } }), placement: { campaignIds, hidden: false } };
    const { item } = (await send('post', `/items${query}`, body).expect(201)).body as { item: Item };
    return item.details.effects?.map(effect => effect.kind === 'spell' ? effect.spellId : null);
  };
  expect(await linked([campaign.id])).toEqual([local, undefined]);
  expect(await linked([second.id])).toEqual([shared, undefined]);
  expect(await linked([campaign.id, second.id])).toEqual([shared, undefined]);
  expect(await linked(null)).toEqual([shared, undefined]);
});
