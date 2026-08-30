import { expect, test } from 'vitest';
import type { Item, ItemWriteResult } from 'shared/domain/dnd5e/item.js';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { RecordUsage } from 'shared/domain/dnd5e/references.js';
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
  const keeper = await createOption('Keeper', { description: text, metadata: { equipmentSuggestions: [{ name: 'Whispering Lantern', source: 'homebrew' }] } });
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
  expect(option.metadata.equipmentSuggestions).toEqual([{ name: 'Screaming Lantern', source: 'homebrew' }]);
  expect(((await send('get', `/entities/${dragon.templateId}`)).body as { entity: DnD5eEntityDetails }).entity.traits?.[0].description).toBe(repaired);

  // A tag that a second item also fits means neither, so a rename leaves it.
  await createItem('Screaming Lantern');
  expect((await rename('Silent Lantern')).renamed).toMatchObject({ total: 0 });
  expect((await rename('silent lantern')).renamed).toBeUndefined();
});
