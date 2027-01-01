import { expect, test } from 'vitest';
import type { RowDataPacket } from 'mysql2/promise';
import type {
  Item,
  ItemCreateRequest,
  ItemInput,
  ItemListResult,
  ItemMembersResult,
  ItemOfficialResult,
} from 'shared/domain/dnd5e/item.js';
import { dnd5ePool } from '../../../src/db.js';
import { import5eToolsItems } from 'src/imports/5etools/5eToolsItemImportService.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { itemSources } from '../../fixtures/5eToolsItems.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const REVISION = 'c3a5185c8f3fc8937725fdc4be249eb7120057c7';
const reimport = (options: { force?: boolean; revision?: string } = {}) =>
  import5eToolsItems(buildItemImportPlan(itemSources()), { revision: REVISION, ...options });

const SHARED = { campaignIds: null, hidden: false };
const homebrew = (patch: Partial<ItemCreateRequest> = {}): ItemCreateRequest => ({
  placement: SHARED,
  name: 'Whispering Lantern',
  source: 'SECRET',
  category: 'wondrous item',
  rarity: 'rare',
  requiresAttunement: false,
  aliases: [],
  details: { description: 'It hums.' },
  ...patch,
});

const asInput = (item: Item): ItemInput => ({
  name: item.name,
  source: item.source,
  ...(item.page !== undefined ? { page: item.page } : {}),
  ...(item.category ? { category: item.category } : {}),
  rarity: item.rarity,
  requiresAttunement: item.requiresAttunement,
  ...(item.attunementNote ? { attunementNote: item.attunementNote } : {}),
  ...(item.valueCp !== undefined ? { valueCp: item.valueCp } : {}),
  ...(item.weightLb !== undefined ? { weightLb: item.weightLb } : {}),
  aliases: item.aliases,
  ...(item.base ? { baseItemId: item.base.id } : {}),
  details: item.details,
});

async function setup() {
  await reimport();
  const http = createHttpAgent();
  const gm = await createGm();
  const send = (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: unknown) => {
    const request = asToken(http[method](`/api/dnd5e${path}`), gm.token);
    return body === undefined ? request : request.send(body as object);
  };
  const create = async (input: ItemCreateRequest) => ((await send('post', '/items', input).expect(201)).body as { item: Item }).item;
  const read = async (id: number, query = '') => ((await send('get', `/items/${id}${query}`).expect(200)).body as { item: Item }).item;
  const members = async (id: number) => (await send('get', `/items/${id}/members`).expect(200)).body as ItemMembersResult;
  const everything = (await send('get', '/items?specifics=true&limit=100').expect(200)).body as ItemListResult;
  const ids = new Map(everything.items.map(item => [`${item.name}|${item.source}`, item.id]));
  const id = (key: string) => {
    const found = ids.get(key);
    if (found === undefined) throw new Error(`${key} was not imported`);
    return found;
  };
  return { http, gm, send, create, read, members, id };
}

test('a homebrew family takes homebrew members and reads them back grouped', async () => {
  const { gm, send, create, read, members, id } = await setup();
  const family = await create(homebrew({ kind: 'family', name: 'Lanterns of the Deep', aliases: [] }));
  expect(family).toMatchObject({ kind: 'family', origin: 'homebrew' });

  const first = await create(homebrew({ name: 'Brass Lantern' }));
  const second = await create(homebrew({ name: 'Iron Lantern' }));
  const attached = await send('put', `/items/${family.id}/relations`, { memberIds: [first.id, second.id] }).expect(200);
  expect((attached.body as { item: Item }).item).toMatchObject({ id: family.id, kind: 'family' });
  const grouped = await members(family.id);
  expect(grouped).toMatchObject({ relation: 'specific', total: 2 });
  expect(grouped.members.map(member => member.item.name)).toEqual(['Brass Lantern', 'Iron Lantern']);
  expect(await read(first.id)).toMatchObject({ family: { id: family.id, name: 'Lanterns of the Deep' } });

  // Imported items, generated specifics, groups and campaign-limited items cannot join.
  await send('put', `/items/${family.id}/relations`, { memberIds: [id('Stonemaker Blade|HB')] }).expect(400);
  await send('put', `/items/${family.id}/relations`, { memberIds: [family.id] }).expect(400);
  const campaign = await createCampaign(gm.user, {});
  const listed = ((await send('post', `/items?campaignId=${campaign.id}`, homebrew({
    name: 'Local Lantern', placement: { campaignIds: [campaign.id], hidden: false },
  })).expect(201)).body as { item: Item }).item;
  await send('put', `/items/${family.id}/relations`, { memberIds: [listed.id] }).expect(400);
  await send('put', `/items/${first.id}/relations`, { memberIds: [] }).expect(400);

  // The list replaces the members; an attached item can be edited and keeps its family.
  await send('put', `/items/${family.id}/relations`, { memberIds: [second.id] }).expect(200);
  expect(await members(family.id)).toMatchObject({ total: 1 });
  expect((await read(first.id)).family).toBeUndefined();
  await send('put', `/items/${second.id}`, { ...asInput(await read(second.id)), name: 'Iron Lantern, Old' }).expect(200);
  expect(await read(second.id)).toMatchObject({ name: 'Iron Lantern, Old', family: { id: family.id } });

  // A homebrew family is no concrete item: it cannot be limited to campaigns or take a base item.
  await send('post', `/items?campaignId=${campaign.id}`, homebrew({ kind: 'family', placement: { campaignIds: [campaign.id], hidden: false } })).expect(400);
  await send('post', '/items', homebrew({ kind: 'family', baseItemId: id('Longsword|PHB') })).expect(400);
});

test('a homebrew group lists its members in order, and duplicating a family or group keeps what is shared', async () => {
  const { send, create, read, members } = await setup();
  const group = await create(homebrew({ kind: 'group', name: 'Lanterns' }));
  const a = await create(homebrew({ name: 'A Lantern' }));
  const b = await create(homebrew({ name: 'B Lantern' }));
  await send('put', `/items/${group.id}/relations`, { memberIds: [b.id, a.id] }).expect(200);
  expect((await members(group.id)).members.map(member => member.item.name)).toEqual(['B Lantern', 'A Lantern']);

  const copy = ((await send('post', `/items/${group.id}/duplicate`, { name: 'Lanterns Too' }).expect(201)).body as { item: Item }).item;
  expect(copy).toMatchObject({ kind: 'group', name: 'Lanterns Too', origin: 'homebrew', source: 'homebrew', gm: { derivedFromId: group.id, hidden: true } });
  expect((await members(copy.id)).members.map(member => member.item.name)).toEqual(['B Lantern', 'A Lantern']);

  const family = await create(homebrew({ kind: 'family', name: 'Brass' }));
  await send('put', `/items/${family.id}/relations`, { memberIds: [a.id] }).expect(200);
  const familyCopy = ((await send('post', `/items/${family.id}/duplicate`).expect(201)).body as { item: Item }).item;
  expect(familyCopy).toMatchObject({ kind: 'family', name: 'Brass (copy)' });
  expect(await members(familyCopy.id)).toMatchObject({ total: 0 });
  expect(await read(a.id)).toMatchObject({ family: { id: family.id } });
});

test('resetting an edited imported item restores the official version and leaves its hidden flag alone', async () => {
  const { send, read, id } = await setup();
  const bladeId = id('Stonemaker Blade|HB');
  const before = await read(bladeId);
  await send('put', `/items/${bladeId}`, { ...asInput(before), name: 'Stonecutter', rarity: 'rare', aliases: ['Hammer'], details: { description: 'Mine.' } }).expect(200);
  await send('put', `/items/${bladeId}/visibility`, { scope: 'library', hidden: true }).expect(200);
  expect(await read(bladeId)).toMatchObject({ name: 'Stonecutter', origin: 'edited' });

  const official = (await send('get', `/items/${bladeId}/official`).expect(200)).body as ItemOfficialResult;
  expect(official.official).toMatchObject({ name: 'Stonemaker Blade', rarity: 'very rare', aliases: ['Stonecutter'] });
  expect(official.official.details).not.toHaveProperty('upstream');

  const reset = ((await send('post', `/items/${bladeId}/reset`).expect(200)).body as { item: Item }).item;
  expect(reset).toMatchObject({ name: 'Stonemaker Blade', rarity: 'very rare', origin: 'imported', aliases: ['Stonecutter'] });
  expect(reset.details).toEqual(before.details);
  expect(reset.gm).toMatchObject({ locallyEdited: false, hidden: true });
});

test('ordinary re-import preserves custom effects on homebrew and edited catalog items', async () => {
  const { send, create, read, id } = await setup();
  const effects = [{ kind: "add", to: "save", amount: 2 }] as const;
  const local = await create(homebrew({ details: { effects: [...effects] } }));
  const blade = await read(id('Stonemaker Blade|HB'));
  await send('put', `/items/${blade.id}`, {
    ...asInput(blade), details: { ...blade.details, effects },
  }).expect(200);

  await reimport({ revision: 'revised-effects' });
  expect((await read(local.id)).details.effects).toEqual(effects);
  expect((await read(blade.id)).details.effects).toEqual(effects);
});

test('an import refreshes the official version of an edited item, which a reset then applies', async () => {
  const { send, read, id } = await setup();
  const bladeId = id('Stonemaker Blade|HB');
  await send('put', `/items/${bladeId}`, { ...asInput(await read(bladeId)), name: 'Stonecutter' }).expect(200);
  const result = await reimport({ revision: 'second-import' });
  expect(result.results.find(entry => entry.itemId === bladeId)).toMatchObject({ status: 'skipped' });
  const [[row]] = await dnd5ePool.query<RowDataPacket[]>('SELECT name, import_revision, official IS NOT NULL AS has_official FROM dnd5e.items WHERE id = ?', [bladeId]);
  expect(row).toMatchObject({ name: 'Stonecutter', import_revision: 'second-import', has_official: 1 });
});

test('a forced import keeps hidden, deleted and campaign placement', async () => {
  const { send, create, read, id } = await setup();
  const bladeId = id('Stonemaker Blade|HB');
  await send('put', `/items/${bladeId}/visibility`, { scope: 'library', hidden: true }).expect(200);
  await send('put', `/items/${bladeId}`, { ...asInput(await read(bladeId)), name: 'Stonecutter' }).expect(200);
  await reimport({ force: true });
  expect(await read(bladeId)).toMatchObject({ name: 'Stonemaker Blade', origin: 'imported', gm: { hidden: true } });
  await send('delete', `/items/${bladeId}`).expect(204);
  await reimport({ force: true });
  await send('get', `/items/${bladeId}`).expect(404);
  expect(await create(homebrew({ name: 'Another' }))).toMatchObject({ origin: 'homebrew' });
});

test('homebrew items have no official version, and a duplicate of an imported item is homebrew', async () => {
  const { send, create, read, id } = await setup();
  const mine = await create(homebrew());
  await send('get', `/items/${mine.id}/official`).expect(409);
  await send('post', `/items/${mine.id}/reset`).expect(409);

  const bladeId = id('Stonemaker Blade|HB');
  const copy = ((await send('post', `/items/${bladeId}/duplicate`, { source: 'Forge' }).expect(201)).body as { item: Item }).item;
  expect(copy).toMatchObject({ name: 'Stonemaker Blade (copy)', source: 'Forge', origin: 'homebrew', aliases: [], gm: { derivedFromId: bladeId } });
  expect((await read(bladeId)).gm).toMatchObject({ locallyEdited: false });
  await send('delete', `/items/${bladeId}`).expect(204);
  expect(await read(copy.id)).toMatchObject({ gm: { derivedFromId: bladeId } });
});

test('a duplicate draft saved as a full create input is that new item and names its original, which a create body cannot', async () => {
  const { http, gm, send, read, id } = await setup();
  const bladeId = id('Stonemaker Blade|HB');
  const derivedFrom = async (itemId: number) =>
    (await dnd5ePool.query<RowDataPacket[]>('SELECT derived_from_id FROM dnd5e.items WHERE id = ?', [itemId]))[0][0]?.derived_from_id as number | null;

  const draft = homebrew({ name: '+1 Rune Blade', source: 'IRONVALE', aliases: ['Runeblade'], details: { description: 'It glows.' } });
  const saved = ((await send('post', `/items/${bladeId}/duplicate`, draft).expect(201)).body as { item: Item }).item;
  // The input's placement and aliases, not a short duplicate's (hidden, no aliases).
  expect(saved).toMatchObject({
    name: '+1 Rune Blade', source: 'IRONVALE', origin: 'homebrew', aliases: ['Runeblade'], details: { description: 'It glows.' },
    gm: { derivedFromId: bladeId, hidden: false },
  });
  expect(await read(saved.id)).toMatchObject({ gm: { derivedFromId: bladeId } });
  expect((await read(bladeId)).gm).toMatchObject({ locallyEdited: false });

  // The full input is checked as a create is, and a refused one makes nothing.
  await send('post', `/items/${bladeId}/duplicate`, homebrew({ name: '' })).expect(400);
  const [[{ copies }]] = await dnd5ePool.query<RowDataPacket[]>('SELECT COUNT(*) AS copies FROM dnd5e.items WHERE derived_from_id = ?', [bladeId]);
  expect(copies).toBe(1);

  // A create body cannot name an original.
  const plain = ((await send('post', '/items', { ...homebrew({ name: 'Plain Blade' }), derivedFromId: bladeId }).expect(201)).body as { item: Item }).item;
  expect(plain.gm).not.toHaveProperty('derivedFromId');
  expect(await derivedFrom(plain.id)).toBeNull();

  // Only a GM who can read the original.
  const player = await createPlayer();
  await asToken(http.post(`/api/dnd5e/items/${bladeId}/duplicate`), player.token).send(draft).expect(403);
  const [here, there] = [await createCampaign(gm.user), await createCampaign(gm.user)];
  const secret = ((await send('post', `/items?campaignId=${here.id}`, homebrew({ name: 'Secret Blade', placement: { campaignIds: [here.id], hidden: false } }))
    .expect(201)).body as { item: Item }).item;
  await send('post', `/items/${secret.id}/duplicate?campaignId=${there.id}`, homebrew({ name: 'Leaked Blade', placement: { campaignIds: [there.id], hidden: false } }))
    .expect(404);
  const [[{ leaked }]] = await dnd5ePool.query<RowDataPacket[]>("SELECT COUNT(*) AS leaked FROM dnd5e.items WHERE name = 'Leaked Blade'");
  expect(leaked).toBe(0);
});

test('categories, rarities, properties and damage types come from the vocabulary', async () => {
  const { http, gm, send, create, read } = await setup();
  const term = (kind: string, code: string) => asToken(http.post(`/api/dnd5e/vocabulary/${kind}/${code}`), gm.token).send({ label: code });
  const details = { properties: ['Barbed'], damage: { dice: '1d6', type: 'sonic' } };
  const input = homebrew({ rarity: 'mythic', category: 'sidearm', details });

  const refused = await send('post', '/items', input).expect(400);
  expect((refused.body as { details: Array<{ path: string }> }).details.map(issue => issue.path))
    .toEqual(expect.arrayContaining(['rarity', 'category', 'details.properties.0', 'details.damage.type']));

  for (const [kind, code] of [['itemRarity', 'mythic'], ['itemCategory', 'sidearm'], ['itemProperty', 'Barbed'], ['damageType', 'sonic']]) {
    await term(kind, code).expect(201);
  }
  const made = await create(input);
  expect(made).toMatchObject({ rarity: 'mythic', category: 'sidearm', details: { properties: ['Barbed'], damage: { type: 'sonic' } } });
  expect(await read(made.id)).toMatchObject({ rarity: 'mythic' });
  const filtered = (await send('get', '/items?rarities=mythic&categories=sidearm').expect(200)).body as ItemListResult;
  expect(filtered.items.map(item => item.id)).toEqual([made.id]);
  // Facets list the terms of everything in scope: the built-in ones in order, then the GM's own.
  expect(filtered.facets.rarities.at(-1)).toBe('mythic');
  expect(filtered.facets.categories.at(-1)).toBe('sidearm');

  for (const [kind, code] of [['itemRarity', 'mythic'], ['itemCategory', 'sidearm'], ['itemProperty', 'barbed'], ['damageType', 'sonic']]) {
    const refusal = await asToken(http.delete(`/api/dnd5e/vocabulary/${kind}/${code}`), gm.token).expect(409);
    expect(refusal.body).toMatchObject({ count: 1 });
  }
  await send('delete', `/items/${made.id}`).expect(204);
  // Only live records count: a term used by a deleted item can go (05-R5).
  await asToken(http.delete('/api/dnd5e/vocabulary/itemRarity/mythic'), gm.token).expect(204);
});
