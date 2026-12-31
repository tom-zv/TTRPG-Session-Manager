import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import { ITEM_LIMITS } from 'shared/domain/dnd5e/item.js';
import type {
  Item,
  ItemCampaignsResult,
  ItemCreateRequest,
  ItemInput,
  ItemListResult,
  ItemMembersResult,
  ItemResolveResult,
  ItemRow,
  ItemSummary,
} from 'shared/domain/dnd5e/item.js';
import { attachItemRules } from 'src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js';
import { dnd5ePool } from '../../../src/db.js';
import { import5eToolsItems, type FiveEToolsItemImportOptions } from 'src/imports/5etools/5eToolsItemImportService.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { itemSources } from '../../fixtures/5eToolsItems.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const REVISION = 'c3a5185c8f3fc8937725fdc4be249eb7120057c7';
const reimport = (options: Partial<FiveEToolsItemImportOptions> = {}) =>
  import5eToolsItems(buildItemImportPlan(itemSources()), { revision: REVISION, ...options });

const label = (item: Pick<ItemSummary, 'name' | 'source'>) => `${item.name}|${item.source}`;

// The GM form's snapshot of an item, as the editor would submit it.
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

// In every campaign and shown, as the catalog was before campaigns; PUT ignores the placement.
const SHARED: ItemCreateRequest['placement'] = { campaignIds: null, hidden: false };

const homebrew = (patch: Partial<ItemCreateRequest> = {}): ItemCreateRequest => ({
  placement: SHARED,
  name: 'Whispering Lantern',
  source: 'SECRET',
  category: 'wondrous item',
  rarity: 'rare',
  requiresAttunement: false,
  aliases: ['Hush Lamp'],
  details: { description: 'It hums.' },
  ...patch,
});

async function setup() {
  await reimport();
  const http = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  // The player reads in a campaign without overrides, where the library defaults apply; the GM reads the library.
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const scoped = (token: string, path: string, query = '') => {
    const params = new URLSearchParams(query.replace(/^\?/, ''));
    if (token === player.token) params.set('campaignId', String(campaign.id));
    const search = params.toString();
    return `${path}${search ? `?${search}` : ''}`;
  };

  const list = async (token: string, query = '') =>
    (await asToken(http.get(scoped(token, '/api/dnd5e/items', query)), token).expect(200)).body as ItemListResult;
  const detail = (token: string, id: number) => asToken(http.get(scoped(token, `/api/dnd5e/items/${id}`)), token);
  const members = async (token: string, id: number, query = '') =>
    (await asToken(http.get(scoped(token, `/api/dnd5e/items/${id}/members`, query)), token).expect(200)).body as ItemMembersResult;
  const resolve = async (token: string, refs: Array<{ name: string; source?: string }>) =>
    (await asToken(http.post(scoped(token, '/api/dnd5e/items/resolve')), token).send({ refs }).expect(200)).body as ItemResolveResult;
  const hide = (id: number, hidden = true) =>
    asToken(http.put(`/api/dnd5e/items/${id}/visibility`), gm.token).send({ scope: 'library', hidden }).expect(200);
  const create = async (input: ItemCreateRequest) =>
    ((await asToken(http.post('/api/dnd5e/items'), gm.token).send(input).expect(201)).body as { item: Item }).item;

  const everything = await list(gm.token, '?specifics=true&limit=100');
  const ids = new Map(everything.items.map(item => [label(item), item.id]));
  const id = (key: string) => {
    const found = ids.get(key);
    if (found === undefined) throw new Error(`${key} was not imported`);
    return found;
  };
  return { http, gm, player, campaign, scoped, list, detail, members, resolve, hide, create, id };
}

async function withNextCatalogConnection<T>(run: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await dnd5ePool.getConnection();
  let checkedOut = false;
  const checkout = vi.spyOn(dnd5ePool, 'getConnection').mockImplementationOnce(async () => {
    checkedOut = true;
    return connection;
  });
  try {
    return await run(connection);
  } finally {
    checkout.mockRestore();
    if (!checkedOut) connection.release();
  }
}

// Run real SQL on a reserved connection and interleave a separate request at a known boundary.
function afterCatalogQuery<T>(sql: string, interleave: () => Promise<void>, request: () => Promise<T>): Promise<T> {
  return withNextCatalogConnection(async connection => {
    const query = connection.query.bind(connection);
    let reached = false;
    const barrier = vi.spyOn(connection, 'query').mockImplementation(async (statement, values) => {
      const result = await query(statement, values);
      if (!reached && String(statement).includes(sql)) {
        reached = true;
        await interleave();
      }
      return result;
    });
    try {
      const result = await request();
      expect(reached).toBe(true);
      return result;
    } finally {
      barrier.mockRestore();
    }
  });
}

describe('item index', () => {
  test('the default browse leaves out generated specifics and pages through a stable name, source, id order', async () => {
    const { player, list } = await setup();
    const all = await list(player.token, '?limit=100');
    expect(all.total).toBe(19);
    expect(all.items.every(item => item.family === undefined)).toBe(true);
    const labels = all.items.map(label);
    expect(labels.indexOf('Longsword|PHB')).toBe(labels.indexOf('Longsword|XPHB') - 1);
    expect(labels.indexOf('+1 Weapon|DMG')).toBe(labels.indexOf('+1 Weapon|XDMG') - 1);
    expect([...labels].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))).toEqual(labels);

    const pages: ItemSummary[] = [];
    for (let offset = 0; offset < all.total; offset += 4) {
      const page = await list(player.token, `?limit=4&offset=${offset}`);
      expect(page).toMatchObject({ total: 19, offset, limit: 4 });
      expect(page.items.length).toBeLessThanOrEqual(4);
      pages.push(...page.items);
    }
    expect(pages.map(item => item.id)).toEqual(all.items.map(item => item.id));
    expect(await list(player.token)).toMatchObject({ limit: null, items: { length: 19 } });
  });

  test('a page or filter outside the bounds is rejected', async () => {
    const { http, player, scoped } = await setup();
    const statuses: number[] = [];
    for (const query of ['limit=101', 'limit=0', 'offset=-1', 'offset=1.5', 'kinds=weapon', 'attunement=yes', `q=${'x'.repeat(129)}`]) {
      statuses.push((await asToken(http.get(scoped(player.token, '/api/dnd5e/items', query)), player.token)).status);
    }
    expect(statuses).toEqual(Array(7).fill(400));
    expect((await http.get('/api/dnd5e/items')).status).toBe(401);
  });

  test('selecting a comma-containing source facet includes that source literally', async () => {
    const { player, list, create } = await setup();
    const authored = await create(homebrew({ source: 'Coast, Vol 1' }));
    const catalog = await list(player.token);
    const selected = catalog.facets.sources.filter(source => source === authored.source || source === 'PHB');
    expect(selected).toEqual(['Coast, Vol 1', 'PHB']);
    const sources = new URLSearchParams(selected.map(source => ['sources', source]));
    const matches = await list(player.token, `?${sources}`);
    expect(matches.items.map(item => item.id)).toEqual(
      catalog.items.filter(item => selected.includes(item.source)).map(item => item.id),
    );
  });

  test('a player index uses one catalog state when a GM hides a matching item after the count', async () => {
    const { player, list, create, hide } = await setup();
    const item = await create(homebrew());
    const search = () => list(player.token, '?q=hush');
    const before = await search();
    expect(before).toMatchObject({ total: 1, items: [{ id: item.id }], facets: { sources: ['SECRET'] } });
    const overlapping = await afterCatalogQuery('COUNT(*)', async () => {
      await hide(item.id);
    }, search);
    expect(overlapping).toEqual(before);
    expect(await search()).toMatchObject({ total: 0, items: [], facets: { sources: [] } });
  });

  test('a search finds generated specifics by name, after the items of exactly that name, and items by alias; the specifics filter reveals or excludes them', async () => {
    const { player, list } = await setup();
    const longswords = await list(player.token, '?q=LONGSWORD');
    expect(longswords.items.map(label)).toEqual([
      'Longsword|PHB', 'Longsword|XPHB', '+1 Longsword|DMG', '+1 Longsword|XDMG', 'Keen +1 Longsword|HB',
    ]);
    const plusOne = longswords.items[2];
    expect(plusOne.family).toMatchObject({ name: '+1 Weapon', source: 'DMG' });
    expect(plusOne.base).toMatchObject({ name: 'Longsword', source: 'PHB' });

    expect((await list(player.token, '?q=stonecut')).items.map(label)).toEqual(['Stonemaker Blade|HB']);
    expect((await list(player.token, '?q=longsword&specifics=false')).items.map(label)).toEqual(['Longsword|PHB', 'Longsword|XPHB']);
    expect((await list(player.token, '?specifics=true&limit=100')).total).toBe(27);
    // LIKE wildcards in a search are literal text.
    expect((await list(player.token, '?q=%25')).total).toBe(0);
  });

  test('filters narrow by role, category, origin, rarity, source and attunement, and facets list the choices in scope', async () => {
    const { gm, player, list, create } = await setup();
    await create(homebrew({ source: 'HB', requiresAttunement: true }));

    expect((await list(player.token, '?kinds=family&limit=100')).items.map(label)).toEqual([
      '+1 Weapon|DMG', '+1 Weapon|XDMG', 'Armor of Fire Resistance|DMG', 'Barding|PHB', 'Keen +1 Weapon|HB', 'Silvered Ammunition|XDMG',
    ]);
    expect((await list(player.token, '?categories=heavy armor&kinds=concrete')).items.map(label)).toEqual(['Plate Armor|PHB']);
    expect((await list(player.token, '?origins=homebrew')).items.map(label)).toEqual(['Whispering Lantern|HB']);
    expect((await list(player.token, '?rarities=rare,very rare&attunement=true')).items.map(label)).toEqual([
      'Armor of Fire Resistance|DMG', 'Armor of Resistance|DMG', 'Stirring Dragon Vessel|FTD',
      'Stonemaker Blade|HB', 'Wakened Dragon Vessel|FTD', 'Whispering Lantern|HB',
    ]);
    expect((await list(player.token, '?sources=ftd&sources=xdmg')).items.map(label)).toEqual([
      '+1 Weapon|XDMG', 'Silvered Ammunition|XDMG', 'Slumbering Dragon Vessel|FTD', 'Stirring Dragon Vessel|FTD', 'Wakened Dragon Vessel|FTD',
    ]);

    // Facets ignore the filters themselves, so choosing one keeps the others available.
    const filtered = await list(gm.token, '?kinds=group');
    expect(filtered.facets).toEqual({
      kinds: ['concrete', 'family', 'group'],
      categories: ['melee weapon', 'ranged weapon', 'ammunition', 'heavy armor', 'gear', 'wondrous item'],
      origins: ['imported', 'homebrew'],
      rarities: ['none', 'uncommon', 'rare', 'very rare'],
      sources: ['DMG', 'FTD', 'HB', 'PHB', 'XDMG', 'XPHB'],
    });
    expect((await list(gm.token, '?q=vessel')).facets).toMatchObject({ kinds: ['concrete'], sources: ['FTD'] });
  });
});

describe('item visibility', () => {
  test('to a player a hidden item is the same as a missing one in detail, members, search, aliases, facets and resolve', async () => {
    const { http, gm, player, scoped, list, detail, resolve, hide, create } = await setup();
    const secret = await create(homebrew());
    await hide(secret.id);

    const hidden = await detail(player.token, secret.id).expect(404);
    const missing = await detail(player.token, 2_000_000).expect(404);
    expect(hidden.body).toEqual(missing.body);
    const hiddenMembers = await asToken(http.get(scoped(player.token, `/api/dnd5e/items/${secret.id}/members`)), player.token).expect(404);
    expect(hiddenMembers.body).toEqual(missing.body);

    for (const query of ['?q=whispering', '?q=hush', '?sources=SECRET', '?origins=homebrew']) {
      expect(await list(player.token, query)).toMatchObject({ total: 0, items: [] });
    }
    const facets = (await list(player.token)).facets;
    expect(facets.sources).not.toContain('SECRET');
    expect(facets.origins).toEqual(['imported']);
    expect((await resolve(player.token, [{ name: 'Whispering Lantern' }, { name: 'hush lamp', source: 'secret' }])).results
      .map(result => result.item)).toEqual([null, null]);

    // The GM keeps seeing and managing it, marked hidden.
    const seen = (await detail(gm.token, secret.id).expect(200)).body as { item: Item };
    expect(seen.item.gm).toMatchObject({ hidden: true, hiddenByFamily: false });
    expect((await list(gm.token, '?q=hush')).items.map(item => item.gm)).toEqual([{ hidden: true, hiddenByFamily: false }]);
    expect((await resolve(gm.token, [{ name: 'hush lamp' }])).results[0].item?.id).toBe(secret.id);

    await hide(secret.id, false);
    expect((await detail(player.token, secret.id).expect(200)).body.item.name).toBe('Whispering Lantern');
  });

  test('the rows are the same list as the summaries, filtered and hidden alike, with only what a line shows', async () => {
    const { http, gm, player, list, scoped, hide, id } = await setup();
    await hide(id('Longsword|PHB'));
    const rows = async (token: string, query: string) =>
      (await asToken(http.get(scoped(token, '/api/dnd5e/items/rows', query)), token).expect(200)).body as ItemListResult<ItemRow>;
    for (const { token } of [gm, player]) {
      for (const query of ['', '?q=sword', '?specifics=true&rarities=rare', '?limit=2&offset=1']) {
        const summaries = await list(token, query);
        const lines = summaries.items.map(({ requiresAttunement: _a, attunementNote: _n, valueCp: _v, weightLb: _w, aliases: _l, ...line }) => line);
        expect(await rows(token, query)).toEqual({ ...summaries, items: lines });
      }
    }
    expect((await rows(gm.token, '?q=longsword')).items.map(label)).toContain('Longsword|PHB');
    expect((await rows(player.token, '?q=longsword')).items.map(label)).not.toContain('Longsword|PHB');
  });

  test('a hidden base item disappears from the links, pack contents and ambiguity a player sees', async () => {
    const { gm, player, list, detail, members, resolve, hide, id } = await setup();
    await hide(id('Longsword|PHB'));

    const [plusOne] = (await list(player.token, '?q=%2B1 longsword')).items;
    expect(label(plusOne)).toBe('+1 Longsword|DMG');
    expect(plusOne.base).toBeUndefined();
    expect(plusOne.family?.id).toBe(id('+1 Weapon|DMG'));
    expect(((await detail(player.token, id('Stonemaker Blade|HB')).expect(200)).body as { item: Item }).item.base).toBeUndefined();

    const pack = await members(player.token, id("Explorer's Pack|HB"));
    expect(pack).toMatchObject({ relation: 'pack_content', total: 1 });
    expect(pack.members.map(member => [label(member.item), member.quantity])).toEqual([['Sling Bullet|XPHB', 20]]);
    expect(JSON.stringify(pack)).not.toContain(`"id":${id('Longsword|PHB')},`);

    // Only visible items compete, so the player's answer never depends on the hidden one.
    expect((await resolve(player.token, [{ name: 'longsword' }])).results[0].item?.source).toBe('XPHB');
    expect((await resolve(gm.token, [{ name: 'longsword' }])).results[0].item).toBeNull();
    expect(((await detail(gm.token, id('Stonemaker Blade|HB')).expect(200)).body as { item: Item }).item.base?.id)
      .toBe(id('Longsword|PHB'));
  });

  test('hiding a family hides its generated specifics from players everywhere, while the GM sees them hidden by family', async () => {
    const { gm, player, list, detail, members, resolve, hide, id } = await setup();
    const family = id('+1 Weapon|XDMG');
    const specific = id('+1 Longsword|XDMG');
    const group = id('Armor of Resistance|DMG');
    expect((await members(player.token, group)).members.map(member => label(member.item)))
      .toEqual(['Armor of Fire Resistance|DMG', '+1 Longsword|XDMG']);
    await hide(family);

    await detail(player.token, specific).expect(404);
    const visible = await list(player.token, '?specifics=true&limit=100');
    expect(visible.total).toBe(24);
    expect(visible.items.map(label)).not.toContain('+1 Longsword|XDMG');
    expect(visible.items.map(label)).not.toContain('+1 Pitchfork|XDMG');
    expect(visible.items.map(label)).not.toContain('+1 Weapon|XDMG');
    expect(await members(player.token, group)).toMatchObject({ relation: 'group_member', total: 1 });
    expect((await resolve(player.token, [{ name: '+1 Longsword', source: 'XDMG' }])).results[0].item).toBeNull();
    // The specific's own flag stays off: unhiding the family brings it back.
    const seen = ((await detail(gm.token, specific).expect(200)).body as { item: Item }).item;
    expect(seen.gm).toMatchObject({ hidden: false, hiddenByFamily: true });
    expect(await members(gm.token, family)).toMatchObject({ relation: 'specific', total: 2 });

    // A GM can also hide one specific of a visible family.
    await hide(family, false);
    await hide(id('+1 Pitchfork|XDMG'));
    expect((await members(player.token, family)).members.map(member => label(member.item))).toEqual(['+1 Longsword|XDMG']);
  });
});

describe('item detail and members', () => {
  test('a player detail cannot acquire an alias written after the item was hidden', async () => {
    const { http, gm, player, detail, create, hide } = await setup();
    const item = await create(homebrew());
    const response = await afterCatalogQuery('i.page, i.details', async () => {
      await hide(item.id);
      await asToken(http.put(`/api/dnd5e/items/${item.id}`), gm.token)
        .send(homebrew({ aliases: ['Hidden alias'] })).expect(200);
    }, async () => detail(player.token, item.id).expect(200));
    expect((response.body as { item: Item }).item.aliases).toEqual(['Hush Lamp']);
    expect((await detail(player.token, item.id)).status).toBe(404);
  });

  test('a player pack page keeps its visible parent and contents in the same catalog state', async () => {
    const { http, gm, player, scoped, detail, id, members, hide } = await setup();
    const pack = id("Explorer's Pack|HB");
    const readMembers = () => members(player.token, pack);
    const before = await readMembers();
    expect(before.total).toBe(2);
    const member = ((await detail(gm.token, id('Longsword|PHB')).expect(200)).body as { item: Item }).item;
    const overlapping = await afterCatalogQuery('i.page, i.details', async () => {
      await hide(pack);
      await asToken(http.put(`/api/dnd5e/items/${member.id}`), gm.token)
        .send({ ...asInput(member), aliases: ['New member alias'] }).expect(200);
    }, readMembers);
    expect(overlapping).toEqual(before);
    expect((await asToken(http.get(scoped(player.token, `/api/dnd5e/items/${pack}/members`)), player.token)).status).toBe(404);
  });

  test('player resolve uses the same visibility for name and alias candidates', async () => {
    const { player, create, hide, resolve } = await setup();
    const item = await create(homebrew());
    const lookup = () => resolve(player.token, [{ name: item.name }, { name: 'Hush Lamp' }]);
    const before = await lookup();
    expect(before.results.map(result => result.item?.id)).toEqual([item.id, item.id]);
    const overlapping = await afterCatalogQuery('i.name IN', async () => {
      await hide(item.id);
    }, lookup);
    expect(overlapping).toEqual(before);
    expect((await lookup()).results.map(result => result.item)).toEqual([null, null]);
  });

  test('a detail carries normalized fields and exact values, never the stored upstream record, and GM state only for GMs', async () => {
    const { gm, player, detail, id } = await setup();
    const blade = await detail(player.token, id('Stonemaker Blade|HB')).expect(200);
    expect(JSON.stringify(blade.body)).not.toMatch(/upstream|baseItemId|importKey|importRevision|locallyEdited/i);
    const item = (blade.body as { item: Item }).item;
    expect(item).toMatchObject({
      kind: 'concrete', origin: 'imported', page: 3, rarity: 'very rare', requiresAttunement: true,
      attunementNote: 'by a dwarf', aliases: ['Stonecutter'], base: { id: id('Longsword|PHB'), name: 'Longsword', source: 'PHB' },
      details: {
        damage: { dice: '1d8', type: 'slashing' }, charges: '1d6 + 1', recharge: 'dawn',
        spells: [{ name: 'meld into stone', source: 'XPHB' }],
      },
    });
    expect(item.gm).toBeUndefined();

    const bullet = ((await detail(player.token, id('Sling Bullet|XPHB')).expect(200)).body as { item: Item }).item;
    expect(bullet).toMatchObject({ valueCp: 0.2, weightLb: 0.075 });

    const gmView = await detail(gm.token, id('Stonemaker Blade|HB')).expect(200);
    expect(JSON.stringify(gmView.body)).not.toContain('upstream');
    expect((gmView.body as { item: Item }).item.gm).toEqual({
      hidden: false, hiddenByFamily: false, libraryHidden: false, locallyEdited: false, importKey: 'named:stonemaker blade|hb', importRevision: REVISION,
    });
  });

  test('a family lists its specifics, a group its members and a pack its contents, one page at a time', async () => {
    const { player, members, id } = await setup();
    const family = await members(player.token, id('+1 Weapon|DMG'));
    expect(family).toMatchObject({ relation: 'specific', total: 2, offset: 0 });
    expect(family.members.map(member => label(member.item))).toEqual(['+1 Longsword|DMG', '+1 Pitchfork|DMG']);
    const second = await members(player.token, id('+1 Weapon|DMG'), '?limit=1&offset=1');
    expect(second).toMatchObject({ total: 2, offset: 1, limit: 1 });
    expect(second.members.map(member => label(member.item))).toEqual(['+1 Pitchfork|DMG']);

    // The group's unresolved third member is left out.
    const group = await members(player.token, id('Armor of Resistance|DMG'));
    expect(group).toMatchObject({ relation: 'group_member', total: 2 });
    const pack = await members(player.token, id("Explorer's Pack|HB"));
    expect(pack.members.map(member => [label(member.item), member.quantity])).toEqual([['Longsword|PHB', undefined], ['Sling Bullet|XPHB', 20]]);
    expect(await members(player.token, id('Longsword|PHB'))).toMatchObject({ relation: null, members: [], total: 0 });
  });

  test('resolve answers each reference in order by name then alias, within its source, and leaves ambiguous ones unresolved', async () => {
    const { http, player, scoped, resolve, id } = await setup();
    const { results } = await resolve(player.token, [
      { name: 'longsword', source: 'phb' },
      { name: 'Longsword' },
      { name: 'STONECUTTER' },
      { name: 'Stonecutter', source: 'PHB' },
      { name: '+1 Longsword', source: 'XDMG' },
      { name: 'Nothing at all' },
      { name: 'longsword', source: 'phb' },
    ]);
    expect(results.map(result => result.item?.id ?? null)).toEqual([
      id('Longsword|PHB'), null, id('Stonemaker Blade|HB'), null, id('+1 Longsword|XDMG'), null, id('Longsword|PHB'),
    ]);
    expect(results[1].ref).toEqual({ name: 'Longsword' });

    const tooMany = Array.from({ length: 101 }, () => ({ name: 'Longsword' }));
    const resolvePath = scoped(player.token, '/api/dnd5e/items/resolve');
    await asToken(http.post(resolvePath), player.token).send({ refs: tooMany }).expect(400);
    await asToken(http.post(resolvePath), player.token).send({ refs: [{ source: 'PHB' }] }).expect(400);
  });
});

describe('GM item authoring', () => {
  test('creating an invalid item returns the nested damage field path', async () => {
    const http = createHttpAgent();
    const gm = await createGm();
    const response = await asToken(http.post('/api/dnd5e/items'), gm.token)
      .send(homebrew({ details: { damage: { dice: '' } } })).expect(400);
    expect(response.body).toEqual({
      message: 'Invalid item data.',
      details: [{ path: 'details.damage.dice', message: 'Damage dice is required.' }],
    });
  });

  test('updating an invalid item returns the value field path', async () => {
    const http = createHttpAgent();
    const gm = await createGm();
    const post = () => asToken(http.post('/api/dnd5e/items'), gm.token);
    const created = await post().send(homebrew()).expect(201);
    const { item } = created.body as { item: Item };
    const response = await asToken(http.put(`/api/dnd5e/items/${item.id}`), gm.token)
      .send(homebrew({ valueCp: -1 })).expect(400);
    expect(response.body).toEqual({
      message: 'Invalid item data.',
      details: [{ path: 'valueCp', message: expect.stringMatching(/^Value must be a number/) }],
    });
  });

  test('a GM can save a full-length multibyte description and oversized item JSON returns 413', async () => {
    const { http, gm, create, detail } = await setup();
    const item = await create(homebrew());
    const description = '界'.repeat(ITEM_LIMITS.description);
    const put = () => asToken(http.put(`/api/dnd5e/items/${item.id}`), gm.token);
    const saved = await put().send(homebrew({ details: { description } })).expect(200);
    expect((saved.body as { item: Item }).item.details.description).toBe(description);

    const oversized = await put().send(homebrew({ details: { description: '界'.repeat(350_000) } }));
    expect(oversized.status).toBe(413);
    const read = await detail(gm.token, item.id).expect(200);
    expect((read.body as { item: Item }).item.details.description).toBe(description);
  });

  test.each(['create', 'edit', 'unchanged save', 'visibility'] as const)(
    'a successful %s returns its own item even when a delete follows the commit',
    async (operation) => {
      const { http, gm, create, detail } = await setup();
      const item = operation === 'create' ? undefined : await create(homebrew());
      const input = operation === 'edit' ? homebrew({ name: 'Edited Lantern', aliases: ['Updated alias'] }) : homebrew();
      const itemPath = `/api/dnd5e/items/${item?.id}`;
      await withNextCatalogConnection(async connection => {
        const commit = connection.commit.bind(connection);
        let deletedId: number | undefined;
        const barrier = vi.spyOn(connection, 'commit').mockImplementationOnce(async () => {
          await commit();
          const [[row]] = await dnd5ePool.query<RowDataPacket[]>('SELECT id FROM items WHERE name = ?', [input.name]);
          deletedId = row.id as number;
          await asToken(http.delete(`/api/dnd5e/items/${deletedId}`), gm.token).expect(204);
        });
        try {
          const request = operation === 'create' ? http.post('/api/dnd5e/items')
            : http.put(operation === 'visibility' ? `${itemPath}/visibility` : itemPath);
          const response = await asToken(request, gm.token).send(operation === 'visibility' ? { scope: 'library', hidden: true } : input);
          expect(response.status).toBe(operation === 'create' ? 201 : 200);
          const returned = (response.body as { item: Item }).item;
          expect(returned).toMatchObject({
            id: deletedId, name: input.name, aliases: input.aliases, gm: { hidden: operation === 'visibility' },
          });
          expect(deletedId).toEqual(expect.any(Number));
          expect((await detail(gm.token, returned.id)).status).toBe(404);
        } finally {
          barrier.mockRestore();
        }
      });
    },
  );

  test('players cannot create, edit, hide or delete items', async () => {
    const { http, player, id } = await setup();
    const target = id('Longsword|PHB');
    await asToken(http.post('/api/dnd5e/items'), player.token).send(homebrew()).expect(403);
    await asToken(http.put(`/api/dnd5e/items/${target}`), player.token).send(homebrew()).expect(403);
    await asToken(http.put(`/api/dnd5e/items/${target}/visibility`), player.token).send({ scope: 'library', hidden: true }).expect(403);
    await asToken(http.delete(`/api/dnd5e/items/${target}`), player.token).expect(403);
    const [[row]] = await dnd5ePool.query<RowDataPacket[]>('SELECT name, is_hidden, deleted_at FROM items WHERE id = ?', [target]);
    expect({ ...row }).toEqual({ name: 'Longsword', is_hidden: 0, deleted_at: null });
  });

  test('a GM creates homebrew, and a duplicate of an imported specific is standalone homebrew linked only to its base', async () => {
    const { http, gm, player, detail, create, id } = await setup();
    const made = await create(homebrew({ valueCp: 10_000_000.0005, weightLb: 0.075 }));
    expect(made).toMatchObject({ kind: 'concrete', origin: 'homebrew', valueCp: 10_000_000.0005, weightLb: 0.075, aliases: ['Hush Lamp'] });
    expect(made.gm).toEqual({ hidden: false, hiddenByFamily: false, libraryHidden: false, locallyEdited: false });

    const original = ((await detail(gm.token, id('+1 Longsword|DMG')).expect(200)).body as { item: Item }).item;
    const copy = await create({ ...asInput(original), placement: SHARED, name: '+1 Longsword (house)' });
    expect(copy).toMatchObject({ origin: 'homebrew', source: 'DMG', base: { id: id('Longsword|PHB') }, details: original.details });
    expect(copy.family).toBeUndefined();
    expect(copy.id).not.toBe(original.id);
    expect(((await detail(player.token, copy.id).expect(200)).body as { item: Item }).item.name).toBe('+1 Longsword (house)');

    await asToken(http.post('/api/dnd5e/items'), gm.token).send({ ...homebrew(), rarity: 'mythic' }).expect(400);
    for (const base of [id('+1 Longsword|DMG'), id('+1 Weapon|DMG'), 2_000_000]) {
      await asToken(http.post('/api/dnd5e/items'), gm.token).send(homebrew({ baseItemId: base })).expect(400);
    }
  });

  test('a copy of a specific takes over the uses it had through its family, unless it brings its own', async () => {
    const { http, gm, detail, id } = await setup();
    const uses = [{ key: 'ignite', name: 'Ignite', steps: [] }], bladeId = id('+1 Longsword|DMG');
    await dnd5ePool.query("UPDATE items SET details = JSON_SET(details, '$.uses', CAST(? AS JSON)) WHERE id = ?", [JSON.stringify(uses), id('+1 Weapon|DMG')]);
    const blade = asInput(((await detail(gm.token, bladeId).expect(200)).body as { item: Item }).item);
    expect(blade.details.uses).toBeUndefined();
    const copy = async (body: object) => ((await asToken(http.post(`/api/dnd5e/items/${bladeId}/duplicate`), gm.token).send(body).expect(201)).body as { item: Item }).item;
    expect((await copy({ name: 'Short form' })).details.uses).toEqual(uses);
    expect((await copy({ ...blade, name: 'Draft', placement: SHARED })).details.uses).toEqual(uses);
    const own = [{ key: 'chill', name: 'Chill', steps: [] }];
    expect((await copy({ ...blade, name: 'Own', details: { ...blade.details, uses: own }, placement: SHARED })).details.uses).toEqual(own);
  });

  test("a base that the campaign's players do not see gives a carried weapon no kind", async () => {
    const { campaign, player, hide, id } = await setup();
    const kinds = async () => Promise.all([true, false].map(async isGm => {
      const [row] = await attachItemRules(dnd5ePool, [{ rowId: 'r-blade', name: 'Blade', itemId: id('+1 Longsword|DMG'), quantity: 1 }], isGm ? { isGm, campaignId: campaign.id } : { isGm, party: { userId: player.user.id, campaignId: campaign.id } });
      return row.rules?.weapon?.kind;
    }));
    expect(await kinds()).toEqual(['Longsword', 'Longsword']);
    await hide(id('Longsword|PHB'));
    expect(await kinds()).toEqual([undefined, undefined]);
  });

  test('editing an imported item keeps its id, identity and source record and marks it edited, so only a forced re-import overwrites it', async () => {
    const { http, gm, detail, hide, id } = await setup();
    const bladeId = id('Stonemaker Blade|HB');
    const read = async () => ((await detail(gm.token, bladeId).expect(200)).body as { item: Item }).item;
    const put = (input: ItemInput) => asToken(http.put(`/api/dnd5e/items/${bladeId}`), gm.token).send(input);

    // Saving the form unchanged is not an edit.
    await put(asInput(await read())).expect(200);
    expect((await read()).gm?.locallyEdited).toBe(false);

    const before = await read();
    const edited = (await put({ ...asInput(before), name: 'Stonecutter of Clan Hammer', aliases: ['Hammerblade'] }).expect(200)).body as { item: Item };
    expect(edited.item).toMatchObject({ id: bladeId, name: 'Stonecutter of Clan Hammer', aliases: ['Hammerblade'], base: before.base });
    expect(edited.item.gm).toMatchObject({ locallyEdited: true, importKey: 'named:stonemaker blade|hb' });
    const [[stored]] = await dnd5ePool.query<RowDataPacket[]>(
      "SELECT official->'$.upstream' IS NOT NULL AS has_upstream, details->'$.upstream' IS NULL AS clean_details FROM items WHERE id = ?",
      [bladeId],
    );
    // The preserved upstream record lives in `official`, not in `details`.
    expect(stored).toMatchObject({ has_upstream: 1, clean_details: 1 });
    await hide(bladeId);

    await reimport();
    expect((await read()).name).toBe('Stonecutter of Clan Hammer');
    await reimport({ force: true });
    expect(await read()).toMatchObject({ id: bladeId, name: 'Stonemaker Blade', gm: { hidden: true, locallyEdited: false } });
  });

  test("a generated specific's base printing is its identity, and only concrete items can name a base", async () => {
    const { http, gm, detail, id } = await setup();
    const specific = ((await detail(gm.token, id('+1 Longsword|DMG')).expect(200)).body as { item: Item }).item;
    const put = (itemId: number, input: ItemInput) => asToken(http.put(`/api/dnd5e/items/${itemId}`), gm.token).send(input);

    const conflict = await put(specific.id, { ...asInput(specific), baseItemId: id('Pitchfork|HB') }).expect(409);
    expect(conflict.body.message).toMatch(/base printing/);
    // Renaming it leaves both parent links in place.
    const withoutBase = asInput(specific);
    delete withoutBase.baseItemId;
    const renamed = ((await put(specific.id, { ...withoutBase, name: 'Dwarven +1 Longsword' }).expect(200)).body as { item: Item }).item;
    expect(renamed).toMatchObject({ family: specific.family, base: specific.base, gm: { importKey: specific.gm?.importKey } });

    const family = ((await detail(gm.token, id('+1 Weapon|DMG')).expect(200)).body as { item: Item }).item;
    await put(family.id, { ...asInput(family), baseItemId: id('Longsword|PHB') }).expect(400);
    await put(2_000_000, homebrew()).expect(404);
  });

  test('deletion is soft: the item is gone for everyone, a deleted family takes its specifics, and a re-import brings back neither', async () => {
    const { http, gm, player, list, detail, members, id } = await setup();
    const family = id('+1 Weapon|DMG');
    const specific = id('+1 Longsword|DMG');
    await asToken(http.delete(`/api/dnd5e/items/${family}`), gm.token).expect(204);

    for (const token of [gm.token, player.token]) {
      await detail(token, family).expect(404);
      await detail(token, specific).expect(404);
      expect((await list(token, '?specifics=true&limit=100')).items.map(item => item.id)).not.toContain(family);
      expect((await list(token, '?q=%2B1 longsword')).items.map(label)).toEqual(['+1 Longsword|XDMG', 'Keen +1 Longsword|HB']);
    }
    await asToken(http.delete(`/api/dnd5e/items/${family}`), gm.token).expect(404);
    await asToken(http.put(`/api/dnd5e/items/${specific}/visibility`), gm.token).send({ scope: 'library', hidden: true }).expect(404);

    await reimport({ force: true });
    await detail(gm.token, family).expect(404);
    await detail(gm.token, specific).expect(404);
    expect((await members(gm.token, id('+1 Weapon|XDMG'))).total).toBe(2);
    const [[row]] = await dnd5ePool.query<RowDataPacket[]>('SELECT COUNT(*) AS kept FROM items WHERE id IN (?, ?)', [family, specific]);
    expect(row.kept).toBe(2);
  });
});

describe('campaign scope', () => {
  // Ann (the setup's player) belongs to Ashes, Brine and Coast; Ben to Brine only.
  async function campaigns() {
    const base = await setup();
    const { http, gm, player, campaign: ashes } = base;
    const ben = await createPlayer();
    const brine = await createCampaign(gm.user, { name: 'Brine', members: [player.user, ben.user] });
    const coast = await createCampaign(gm.user, { name: 'Coast', members: [player.user] });
    const path = (campaignId: number | null, route: string, query = '') => {
      const params = new URLSearchParams(query);
      if (campaignId !== null) params.set('campaignId', String(campaignId));
      const search = params.toString();
      return `/api/dnd5e/items${route}${search ? `?${search}` : ''}`;
    };
    const listIn = async (token: string, campaignId: number | null, query = '') =>
      (await asToken(http.get(path(campaignId, '', query)), token).expect(200)).body as ItemListResult;
    const detailIn = (token: string, campaignId: number | null, id: number) => asToken(http.get(path(campaignId, `/${id}`)), token);
    const membersIn = async (token: string, campaignId: number | null, id: number) =>
      (await asToken(http.get(path(campaignId, `/${id}/members`)), token).expect(200)).body as ItemMembersResult;
    const resolveIn = async (token: string, campaignId: number, refs: Array<{ name: string; source?: string }>) =>
      ((await asToken(http.post(path(campaignId, '/resolve')), token).send({ refs }).expect(200)).body as ItemResolveResult)
        .results.map(result => result.item?.id ?? null);
    const setVisibility = (id: number, campaignId: number | null, body: object) =>
      asToken(http.put(path(campaignId, `/${id}/visibility`)), gm.token).send(body);
    const createIn = async (campaignId: number | null, input: ItemCreateRequest) =>
      ((await asToken(http.post(path(campaignId, '')), gm.token).send(input).expect(201)).body as { item: Item }).item;
    const names = (result: ItemListResult) => result.items.map(label);
    return { ...base, ashes, brine, coast, ben, path, listIn, detailIn, membersIn, resolveIn, setVisibility, createIn, names };
  }

  test('players name a campaign they belong to, and a GM without one reads the shared library', async () => {
    const { http, player, ben, ashes, gm, listIn, id } = await campaigns();
    await asToken(http.get('/api/dnd5e/items'), player.token).expect(400);
    await asToken(http.get(`/api/dnd5e/items/${id('Longsword|PHB')}`), player.token).expect(400);
    await asToken(http.post('/api/dnd5e/items/resolve'), player.token).send({ refs: [{ name: 'Longsword' }] }).expect(400);
    await asToken(http.get(`/api/dnd5e/items?campaignId=${ashes.id}`), ben.token).expect(404);
    await asToken(http.get('/api/dnd5e/items?campaignId=999999'), gm.token).expect(404);
    await asToken(http.get('/api/dnd5e/items?campaignId=abc'), gm.token).expect(400);
    expect((await listIn(gm.token, null)).total).toBe(19);
  });

  test('a shared item revealed in one campaign and hidden in another changes lists, counts, facets, detail and resolve there only', async () => {
    const { gm, player, ben, ashes, brine, hide, listIn, detailIn, resolveIn, setVisibility, names, id } = await campaigns();
    const blade = id('Stonemaker Blade|HB');
    const longsword = id('Longsword|PHB');
    await hide(blade); // library default: hidden

    // Ashes reveals the blade; Brine hides the PHB longsword.
    const revealed = (await setVisibility(blade, ashes.id, { scope: 'campaign', hidden: false }).expect(200)).body as { item: Item };
    expect(revealed.item.gm).toMatchObject({ hidden: false, libraryHidden: true, overridden: true });
    await setVisibility(longsword, brine.id, { scope: 'campaign', hidden: true }).expect(200);

    const inAshes = await listIn(player.token, ashes.id);
    const inBrine = await listIn(player.token, brine.id);
    expect(inAshes.total).toBe(19);
    expect(names(inAshes)).toContain('Stonemaker Blade|HB');
    expect(names(inAshes)).toContain('Longsword|PHB');
    expect(inBrine.total).toBe(17);
    expect(names(inBrine)).not.toContain('Stonemaker Blade|HB');
    expect(names(inBrine)).not.toContain('Longsword|PHB');
    expect(inAshes.facets.sources).toContain('HB');
    expect((await listIn(ben.token, brine.id, 'q=longsword')).items.map(label)).not.toContain('Longsword|PHB');

    await detailIn(player.token, ashes.id, blade).expect(200);
    await detailIn(player.token, brine.id, blade).expect(404);
    await detailIn(player.token, brine.id, longsword).expect(404);
    await detailIn(player.token, ashes.id, longsword).expect(200);
    expect(await resolveIn(player.token, ashes.id, [{ name: 'Stonemaker Blade' }, { name: 'Longsword', source: 'PHB' }]))
      .toEqual([blade, longsword]);
    expect(await resolveIn(player.token, brine.id, [{ name: 'Stonemaker Blade' }, { name: 'Longsword', source: 'PHB' }]))
      .toEqual([null, null]);

    // The GM sees both, marked as each campaign sees them; the library read keeps the defaults.
    const gmBrine = (await detailIn(gm.token, brine.id, longsword).expect(200)).body as { item: Item };
    expect(gmBrine.item.gm).toMatchObject({ hidden: true, libraryHidden: false, overridden: true });
    const gmLibrary = (await detailIn(gm.token, null, longsword).expect(200)).body as { item: Item };
    expect(gmLibrary.item.gm).toMatchObject({ hidden: false, libraryHidden: false });
    expect(gmLibrary.item.gm?.overridden).toBeUndefined();
    expect((await listIn(gm.token, brine.id)).total).toBe(19);

    // A library change reaches every campaign without an override; clearing an override follows it again.
    await setVisibility(longsword, null, { scope: 'library', hidden: true }).expect(200);
    await detailIn(player.token, ashes.id, longsword).expect(404);
    await setVisibility(blade, ashes.id, { scope: 'campaign', hidden: null }).expect(200);
    await detailIn(player.token, ashes.id, blade).expect(404);
    const [overrides] = await dnd5ePool.query<RowDataPacket[]>('SELECT item_id, campaign_id, is_hidden FROM item_campaigns');
    expect(overrides.map(row => ({ ...row }))).toEqual([{ item_id: longsword, campaign_id: brine.id, is_hidden: 1 }]);
  });

  test('a family hidden in one campaign hides its specifics and members there, and a reveal of a library-hidden family shows them', async () => {
    const { player, ashes, brine, hide, listIn, detailIn, membersIn, setVisibility, id } = await campaigns();
    const family = id('+1 Weapon|DMG');
    const specific = id('+1 Longsword|DMG');
    await setVisibility(family, brine.id, { scope: 'campaign', hidden: true }).expect(200);

    await detailIn(player.token, brine.id, family).expect(404);
    await detailIn(player.token, brine.id, specific).expect(404);
    expect((await listIn(player.token, brine.id, 'q=+1 longsword')).items.map(label)).not.toContain('+1 Longsword|DMG');
    expect((await membersIn(player.token, ashes.id, family)).total).toBe(2);
    await detailIn(player.token, ashes.id, specific).expect(200);

    await hide(family);
    await detailIn(player.token, ashes.id, specific).expect(404);
    await setVisibility(family, ashes.id, { scope: 'campaign', hidden: false }).expect(200);
    expect((await membersIn(player.token, ashes.id, family)).members.map(member => label(member.item)))
      .toEqual(['+1 Longsword|DMG', '+1 Pitchfork|DMG']);
    // A specific's own reveal does not escape its family's hiding.
    await setVisibility(specific, brine.id, { scope: 'campaign', hidden: false }).expect(200);
    await detailIn(player.token, brine.id, specific).expect(404);
  });

  test('a listed item exists in its campaigns only, each with its own visibility, and is created hidden unless the GM shows it', async () => {
    const { http, gm, player, ashes, brine, coast, listIn, detailIn, resolveIn, setVisibility, createIn, path } = await campaigns();
    const listed = await createIn(ashes.id, homebrew({ placement: { campaignIds: [brine.id, ashes.id], hidden: true } }));
    expect(listed.gm).toMatchObject({ hidden: true, campaignIds: [ashes.id, brine.id] });
    expect(listed.gm?.libraryHidden).toBeUndefined();
    const [[row]] = await dnd5ePool.query<RowDataPacket[]>('SELECT availability FROM items WHERE id = ?', [listed.id]);
    expect(row.availability).toBe('listed');
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT campaign_id, is_hidden FROM item_campaigns WHERE item_id = ? ORDER BY campaign_id', [listed.id]);
    expect(rows.map(entry => ({ ...entry }))).toEqual([{ campaign_id: ashes.id, is_hidden: 1 }, { campaign_id: brine.id, is_hidden: 1 }]);

    await detailIn(player.token, ashes.id, listed.id).expect(404);
    expect((await listIn(gm.token, ashes.id, 'q=whispering')).items.map(item => item.id)).toEqual([listed.id]);
    expect((await listIn(gm.token, brine.id, 'q=whispering')).items.map(item => item.id)).toEqual([listed.id]);
    // Outside its campaigns it is missing, also for the GM.
    await detailIn(gm.token, coast.id, listed.id).expect(404);
    await detailIn(gm.token, null, listed.id).expect(404);
    expect((await listIn(gm.token, coast.id, 'q=whispering')).total).toBe(0);
    await setVisibility(listed.id, coast.id, { scope: 'campaign', hidden: false }).expect(404);
    await setVisibility(listed.id, ashes.id, { scope: 'library', hidden: false }).expect(400);
    await setVisibility(listed.id, ashes.id, { scope: 'campaign', hidden: null }).expect(400);
    await asToken(http.put(path(coast.id, `/${listed.id}`)), gm.token).send(homebrew({ name: 'Moved' })).expect(404);
    await asToken(http.delete(path(coast.id, `/${listed.id}`)), gm.token).expect(404);

    // Shown in Ashes only: Brine keeps its own flag.
    await setVisibility(listed.id, ashes.id, { scope: 'campaign', hidden: false }).expect(200);
    await detailIn(player.token, ashes.id, listed.id).expect(200);
    await detailIn(player.token, brine.id, listed.id).expect(404);
    expect(await resolveIn(player.token, ashes.id, [{ name: 'Whispering Lantern' }])).toEqual([listed.id]);
    expect(await resolveIn(player.token, brine.id, [{ name: 'Whispering Lantern' }])).toEqual([null]);

    // An edit keeps the campaigns and the visibility.
    const edited = ((await asToken(http.put(path(brine.id, `/${listed.id}`)), gm.token).send(homebrew({ name: 'Hushed Lantern' })).expect(200))
      .body as { item: Item }).item;
    expect(edited).toMatchObject({ name: 'Hushed Lantern', gm: { hidden: true, campaignIds: [ashes.id, brine.id] } });

    // A new item's list includes the campaign it is created in, and names campaigns that exist.
    const listOf = (campaignIds: number[] | null) => homebrew({ name: 'Another Lantern', placement: { campaignIds, hidden: true } });
    await asToken(http.post(path(coast.id, '')), gm.token).send(listOf([ashes.id])).expect(400);
    await asToken(http.post(path(null, '')), gm.token).send(listOf([ashes.id])).expect(400);
    await asToken(http.post(path(ashes.id, '')), gm.token).send(listOf([ashes.id, 999_999])).expect(400);
    await asToken(http.post(path(ashes.id, '')), gm.token).send(listOf([])).expect(400);
    await asToken(http.post(path(ashes.id, '')), gm.token).send({ ...homebrew(), placement: undefined }).expect(400);
    const everywhere = await createIn(ashes.id, homebrew({ name: 'Open Lantern', placement: { campaignIds: null, hidden: true } }));
    expect(everywhere.gm).toMatchObject({ hidden: true, libraryHidden: true });
    expect(everywhere.gm?.campaignIds).toBeUndefined();
    await detailIn(gm.token, coast.id, everywhere.id).expect(200);
    await detailIn(player.token, brine.id, everywhere.id).expect(404);

    // A base item need not share the item's campaigns; where it is missing the item has no base.
    const ashenBase = await createIn(ashes.id, homebrew({ name: 'Ashen Blade', placement: { campaignIds: [ashes.id], hidden: false } }));
    const copy = await createIn(ashes.id, homebrew({ name: 'Plain Copy', baseItemId: ashenBase.id, placement: { campaignIds: null, hidden: false } }));
    expect(copy.base?.id).toBe(ashenBase.id);
    const inCoast = ((await detailIn(player.token, coast.id, copy.id).expect(200)).body as { item: Item }).item;
    expect(inCoast.base).toBeUndefined();
    expect(((await detailIn(player.token, ashes.id, copy.id).expect(200)).body as { item: Item }).item.base?.id).toBe(ashenBase.id);
  });

  test('the GM changes an item\'s campaigns: added campaigns keep its visibility there, and a removed one loses it', async () => {
    const { http, gm, player, ashes, brine, coast, detailIn, setVisibility, createIn, path, id } = await campaigns();
    const setCampaigns = (itemId: number, campaignId: number | null, campaignIds: unknown) =>
      asToken(http.put(path(campaignId, `/${itemId}/campaigns`)), gm.token).send({ campaignIds });
    const lantern = await createIn(ashes.id, homebrew({ placement: { campaignIds: [ashes.id], hidden: false } }));

    // Coast joins with the item's default (shown); after hiding it there, Brine joins shown and Coast stays hidden.
    const widened = ((await setCampaigns(lantern.id, ashes.id, [ashes.id, coast.id]).expect(200)).body as ItemCampaignsResult).item;
    expect(widened?.gm?.campaignIds).toEqual([ashes.id, coast.id]);
    await detailIn(player.token, coast.id, lantern.id).expect(200);
    await setVisibility(lantern.id, coast.id, { scope: 'campaign', hidden: true }).expect(200);
    await setCampaigns(lantern.id, ashes.id, [ashes.id, brine.id, coast.id]).expect(200);
    await detailIn(player.token, brine.id, lantern.id).expect(200);
    await detailIn(player.token, coast.id, lantern.id).expect(404);

    // Taken off Ashes: Ashes no longer has it, for the GM either.
    expect(((await setCampaigns(lantern.id, ashes.id, [brine.id, coast.id]).expect(200)).body as ItemCampaignsResult).item).toBeNull();
    await detailIn(gm.token, ashes.id, lantern.id).expect(404);
    await detailIn(player.token, ashes.id, lantern.id).expect(404);
    await setCampaigns(lantern.id, ashes.id, null).expect(404);

    // Every campaign again, from Brine: each listed campaign's flag becomes its override.
    const everywhere = ((await setCampaigns(lantern.id, brine.id, null).expect(200)).body as ItemCampaignsResult).item;
    expect(everywhere?.gm).toMatchObject({ hidden: false, libraryHidden: false, overridden: true });
    expect(everywhere?.gm?.campaignIds).toBeUndefined();
    await detailIn(player.token, ashes.id, lantern.id).expect(200);
    await detailIn(player.token, coast.id, lantern.id).expect(404);
    const inCoast = ((await detailIn(gm.token, coast.id, lantern.id).expect(200)).body as { item: Item }).item;
    expect(inCoast.gm).toMatchObject({ hidden: true, overridden: true });

    // Only concrete items that are not specifics are listed; the list must be valid.
    await setCampaigns(id('+1 Weapon|DMG'), ashes.id, [ashes.id]).expect(400);
    await setCampaigns(id('+1 Longsword|DMG'), ashes.id, [ashes.id]).expect(400);
    await setCampaigns(id('+1 Weapon|DMG'), ashes.id, null).expect(200);
    await setCampaigns(lantern.id, ashes.id, []).expect(400);
    await setCampaigns(lantern.id, ashes.id, [ashes.id, 999_999]).expect(400);
    await asToken(http.put(path(ashes.id, `/${lantern.id}/campaigns`)), player.token).send({ campaignIds: null }).expect(403);
    // An imported concrete item can be listed too.
    const longsword = id('Longsword|PHB');
    await setCampaigns(longsword, ashes.id, [ashes.id]).expect(200);
    await detailIn(player.token, brine.id, longsword).expect(404);
    await detailIn(player.token, ashes.id, longsword).expect(200);
  });

  test('a re-import keeps campaign overrides, library defaults and campaign lists', async () => {
    const { gm, player, ashes, brine, hide, detailIn, setVisibility, createIn, id } = await campaigns();
    const blade = id('Stonemaker Blade|HB');
    const longsword = id('Longsword|PHB');
    await hide(blade);
    await setVisibility(blade, ashes.id, { scope: 'campaign', hidden: false }).expect(200);
    await setVisibility(longsword, brine.id, { scope: 'campaign', hidden: true }).expect(200);
    const listed = await createIn(ashes.id, homebrew({ placement: { campaignIds: [ashes.id], hidden: false } }));

    for (const options of [{}, { force: true }]) {
      await reimport(options);
      await detailIn(player.token, ashes.id, blade).expect(200);
      await detailIn(player.token, brine.id, blade).expect(404);
      await detailIn(player.token, brine.id, longsword).expect(404);
      await detailIn(player.token, ashes.id, longsword).expect(200);
      await detailIn(player.token, ashes.id, listed.id).expect(200);
      await detailIn(player.token, brine.id, listed.id).expect(404);
      const library = ((await detailIn(gm.token, null, blade).expect(200)).body as { item: Item }).item;
      expect(library.gm).toMatchObject({ hidden: true, libraryHidden: true });
    }
    const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT COUNT(*) AS listed FROM items WHERE availability = 'listed'");
    expect(rows[0].listed).toBe(1);
  });
});
