import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { EntityProvenanceField } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import { INVENTORY_LIMITS, type DnD5eIdentifiedInventory, type DnD5eInventory, type DnD5eInventoryConflict } from 'shared/domain/encounters/dnd5e/inventory.js';
import type { Item, ItemInput, ItemListResult } from 'shared/domain/dnd5e/item.js';
import { dnd5ePool } from '../../../src/db.js';
import { import5eToolsItems } from 'src/imports/5etools/5eToolsItemImportService.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { itemSources } from '../../fixtures/5eToolsItems.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

// Row IDs are covered by the 'row identity' tests; the other cases compare rows without them.
const withoutIds = <T extends { rowId?: string }>(rows: T[]) => rows.map(({ rowId: _rowId, ...row }) => row);
const plain = (inventory: DnD5eInventory) => ({ ...inventory, items: withoutIds(inventory.items) });

type NewEntity = Omit<DnD5eEntityDetails, 'templateId' | 'createdAt' | EntityProvenanceField>;

const entity = (name: string, patch: Partial<NewEntity> = {}): NewEntity => ({
  name,
  role: 'pc',
  ac: 12,
  hp: 20,
  speeds: { walk: 30 },
  size: 'medium',
  alignment: 'neutral',
  abilityScores: { str: 10, dex: 12, con: 12, int: 10, wis: 10, cha: 10 },
  ...patch,
});

// In every campaign and shown; PUT ignores the placement.
const homebrew = (name: string): ItemInput & { placement: { campaignIds: number[] | null; hidden: boolean } } => ({
  placement: { campaignIds: null, hidden: false },
  name,
  source: 'HB',
  category: 'wondrous item',
  rarity: 'rare',
  requiresAttunement: false,
  aliases: [],
  details: { description: `${name} hums.` },
});

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const other = await createPlayer();

  const create = async (data: NewEntity): Promise<DnD5eEntityDetails> =>
    ((await asToken(http.post('/api/dnd5e/entities'), gm.token).send({ data, placement: { campaignIds: null, hidden: false } }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const bram = await create(entity('Bram'));
  await asToken(http.put(`/api/dnd5e/entities/${bram.templateId}/controllers`), gm.token).send({ userIds: [player.user.id] }).expect(200);
  // The player reads Bram's inventory as their character in this campaign's party.
  const campaign = await createCampaign(gm.user, { members: [player.user, other.user] });
  await asToken(http.put(`/api/campaigns/${campaign.id}/party/${bram.templateId}`), gm.token).expect(200);

  const createItem = async (name: string): Promise<Item> =>
    ((await asToken(http.post('/api/dnd5e/items'), gm.token).send(homebrew(name)).expect(201)).body as { item: Item }).item;
  const hide = (id: number, hidden = true) =>
    asToken(http.put(`/api/dnd5e/items/${id}/visibility`), gm.token).send({ scope: 'library', hidden }).expect(200);
  const removeItem = (id: number) => asToken(http.delete(`/api/dnd5e/items/${id}`), gm.token).expect(204);

  const url = (id: number) => `/api/dnd5e/entities/${id}/inventory`;
  const read = (token: string, id = bram.templateId) => asToken(http.get(`${url(id)}?campaignId=${campaign.id}`), token);
  const readIdentified = async (token: string, id = bram.templateId) => (await read(token, id).expect(200)).body as DnD5eIdentifiedInventory;
  const readBody = async (token: string, id = bram.templateId) => plain(await readIdentified(token, id));
  const replace = (body: unknown, id = bram.templateId, token = gm.token) => asToken(http.put(url(id)), token).send(body as object);
  const append = (body: unknown, id = bram.templateId, token = gm.token) => asToken(http.post(`${url(id)}/items`), token).send(body as object);

  return { http, gm, player, other, bram, campaign, url, create, createItem, hide, removeItem, read, readBody, readIdentified, replace, append };
}

// Import the fixture catalog and find an item by name and source, as the GM sees it.
async function importCatalog(http: ReturnType<typeof createHttpAgent>, gmToken: string) {
  await import5eToolsItems(buildItemImportPlan(itemSources()), { revision: 'fixture' });
  const all = (await asToken(http.get('/api/dnd5e/items?specifics=true&limit=100'), gmToken).expect(200)).body as ItemListResult;
  return (name: string, source: string) => {
    const found = all.items.find(item => item.name === name && item.source === source);
    if (!found) throw new Error(`${name}|${source} was not imported`);
    return found;
  };
}

// Reserve the next pool connection the app checks out, so a test can pause it at a known statement.
async function pauseAfterStatement<T>(sql: string, whilePaused: () => Promise<void>, request: () => Promise<T>): Promise<T> {
  const connection: PoolConnection = await dnd5ePool.getConnection();
  let checkedOut = false;
  const checkout = vi.spyOn(dnd5ePool, 'getConnection').mockImplementationOnce(async () => {
    checkedOut = true;
    return connection;
  });
  const execute = connection.execute.bind(connection);
  let reached = false;
  const barrier = vi.spyOn(connection, 'execute').mockImplementation((async (statement: string, values?: unknown) => {
    const result = await execute(statement, values as never);
    if (!reached && String(statement).includes(sql)) {
      reached = true;
      await whilePaused();
    }
    return result;
  }) as typeof connection.execute);
  try {
    const result = await request();
    expect(reached).toBe(true);
    return result;
  } finally {
    barrier.mockRestore();
    checkout.mockRestore();
    if (!checkedOut) connection.release();
  }
}

// Resolves once some transaction waits for a row lock, or once `settled` is true (no lock was needed).
async function untilBlockedOrSettled(settled: () => boolean): Promise<void> {
  await vi.waitFor(async () => {
    if (settled()) return;
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT COUNT(*) AS waiting FROM performance_schema.data_lock_waits');
    expect(Number(rows[0].waiting)).toBeGreaterThan(0);
  }, { timeout: 5000, interval: 20 });
}

// The statement that locks the entity row for an inventory write.
const LOCK_SQL = 'FROM dnd5e.entities e WHERE e.id = ?';

describe('legacy and linked rows', () => {
  test('a stored free-text list from before links reads as revision 0 and saves unchanged without expectedRevision', async () => {
    const { bram, gm, player, readBody, replace } = await setup();
    const legacy = [{ name: 'Iron key', quantity: 1, notes: 'Opens the crypt' }, { name: 'Rope', quantity: 2 }];
    await dnd5ePool.execute('UPDATE dnd5e.entities SET inventory = ?, inventory_revision = NULL WHERE id = ?', [JSON.stringify(legacy), bram.templateId]);

    expect(await readBody(gm.token)).toEqual({ items: legacy, revision: 0 });
    expect(await readBody(player.token)).toEqual({ items: legacy, revision: 0 });
    const saved = (await replace({ items: legacy }).expect(200)).body as DnD5eInventory;
    expect(plain(saved)).toEqual({ items: legacy, revision: 1 });
  });

  test('a GM links a row to a concrete item; both viewers see its current name while the saved label stays', async () => {
    const { gm, player, createItem, readBody, replace, http } = await setup();
    const lantern = await createItem('Whispering Lantern');
    await replace({ items: [{ name: 'Old lamp', quantity: 1, itemId: lantern.id }, { name: 'Rope', quantity: 1 }] }).expect(200);

    const linked = { name: 'Old lamp', quantity: 1, itemId: lantern.id, item: { name: 'Whispering Lantern', source: 'HB', category: 'wondrous item', rarity: 'rare' }, rules: { category: 'wondrous item', name: 'Whispering Lantern' } };
    expect((await readBody(gm.token)).items).toEqual([linked, { name: 'Rope', quantity: 1 }]);
    expect((await readBody(player.token)).items).toEqual([linked, { name: 'Rope', quantity: 1 }]);

    await asToken(http.put(`/api/dnd5e/items/${lantern.id}`), gm.token).send(homebrew('Hushing Lantern')).expect(200);
    expect((await readBody(player.token)).items[0]).toEqual({ ...linked, item: { name: 'Hushing Lantern', source: 'HB', category: 'wondrous item', rarity: 'rare' }, rules: { category: 'wondrous item', name: 'Hushing Lantern' } });
  });

  test('a link to a missing, deleted, family or group item is a 400 naming the row, and nothing is written', async () => {
    const { http, gm, createItem, removeItem, readBody, replace } = await setup();
    const find = await importCatalog(http, gm.token);
    const gone = await createItem('Lost Ring');
    await removeItem(gone.id);
    await replace({ items: [{ name: 'Rope', quantity: 1 }] }).expect(200);

    for (const itemId of [999_999, gone.id, find('+1 Weapon', 'DMG').id, find('Armor of Resistance', 'DMG').id]) {
      const response = await replace({ items: [{ name: 'Rope', quantity: 1 }, { name: 'Thing', quantity: 1, itemId }] }).expect(400);
      expect((response.body as { message: string }).message).toMatch(/^Item 2:/);
    }
    expect(await readBody(gm.token)).toEqual({ items: [{ name: 'Rope', quantity: 1 }], revision: 1 });
  });
});

describe('hidden and deleted catalog items', () => {
  test('a hidden linked item keeps its label, quantity and notes for the player but withholds its link', async () => {
    const { gm, player, createItem, hide, readBody, replace } = await setup();
    const lantern = await createItem('Whispering Lantern');
    await replace({ items: [{ name: 'Strange lamp', quantity: 2, notes: 'Warm', itemId: lantern.id }] }).expect(200);
    await hide(lantern.id);

    const playerView = await readBody(player.token);
    expect(playerView.items).toEqual([{ name: 'Strange lamp', quantity: 2, notes: 'Warm' }]);
    expect(JSON.stringify(playerView)).not.toContain('Whispering');
    expect(JSON.stringify(playerView)).not.toContain('itemId');
    expect((await readBody(gm.token)).items).toEqual([
      { name: 'Strange lamp', quantity: 2, notes: 'Warm', itemId: lantern.id, item: { name: 'Whispering Lantern', source: 'HB', category: 'wondrous item', rarity: 'rare', hidden: true } },
    ]);

    await hide(lantern.id, false);
    expect((await readBody(player.token)).items[0].item).toEqual({ name: 'Whispering Lantern', source: 'HB', category: 'wondrous item', rarity: 'rare' });
  });

  test('hiding a magic variant family hides its specific in the inventory from the player only', async () => {
    const { http, gm, player, hide, readBody, append } = await setup();
    const find = await importCatalog(http, gm.token);
    const specific = find('+1 Longsword', 'DMG');
    await append({ itemId: specific.id, quantity: 1 }).expect(201);
    await hide(find('+1 Weapon', 'DMG').id);

    expect((await readBody(player.token)).items).toEqual([{ name: '+1 Longsword', quantity: 1 }]);
    expect((await readBody(gm.token)).items[0]).toEqual({
      name: '+1 Longsword', quantity: 1, itemId: specific.id, item: { name: '+1 Longsword', source: 'DMG', ...(specific.category ? { category: specific.category } : {}), rarity: specific.rarity, hidden: true },
    });
  });

  test('a deleted item stays linked for the GM as history, unresolved, and an editor round trip keeps it', async () => {
    const { gm, player, createItem, removeItem, readBody, replace } = await setup();
    const ring = await createItem('Lost Ring');
    await replace({ items: [{ name: 'Ring', quantity: 1, itemId: ring.id }] }).expect(200);
    await removeItem(ring.id);

    const gmView = await readBody(gm.token);
    expect(gmView.items).toEqual([{ name: 'Ring', quantity: 1, itemId: ring.id }]);
    expect((await readBody(player.token)).items).toEqual([{ name: 'Ring', quantity: 1 }]);

    // The GM's editor sends back what it read, with a quantity change.
    const saved = (await replace({ items: [{ ...gmView.items[0], quantity: 3 }], expectedRevision: gmView.revision }).expect(200)).body as DnD5eInventory;
    expect(withoutIds(saved.items)).toEqual([{ name: 'Ring', quantity: 3, itemId: ring.id }]);
  });

  // 06-F001
  test('a deleted item stays linked only as often as it was: rows may move or detach, but another link is a 400', async () => {
    const { gm, createItem, removeItem, readBody, replace } = await setup();
    const ring = await createItem('Lost Ring');
    await replace({ items: [{ name: 'Ring', quantity: 1, itemId: ring.id }, { name: 'Ring', quantity: 2, itemId: ring.id }] }).expect(200);
    await removeItem(ring.id);

    // Both historical links survive a reorder with a new free-text row between them.
    const moved = [{ name: 'Ring', quantity: 2, itemId: ring.id }, { name: 'Rope', quantity: 1 }, { name: 'Ring', quantity: 1, itemId: ring.id }];
    await replace({ items: moved, expectedRevision: 1 }).expect(200);

    const third = await replace({ items: [...moved, { name: 'Ring', quantity: 3, itemId: ring.id }], expectedRevision: 2 }).expect(400);
    expect(third.body).toEqual({ message: 'Item 4: the linked catalog item is not available' });
    expect(await readBody(gm.token)).toEqual({ items: moved, revision: 2 });

    // Detaching one spends that link: it cannot come back.
    const detached = [moved[0], moved[1], { name: 'Ring', quantity: 1 }];
    await replace({ items: detached, expectedRevision: 2 }).expect(200);
    const relink = await replace({ items: [moved[0], moved[1], moved[2]], expectedRevision: 3 }).expect(400);
    expect(relink.body).toEqual({ message: 'Item 3: the linked catalog item is not available' });
    expect((await readBody(gm.token)).revision).toBe(3);
  });

  // 03-R4
  test('a row named by its ID keeps only its own deleted link: handing it to another named row is a 400', async () => {
    const { gm, createItem, removeItem, readIdentified, replace } = await setup();
    const lamp = await createItem('Old Lamp');
    await replace({ items: [{ name: 'Lamp', quantity: 1, itemId: lamp.id }, { name: 'Rope', quantity: 1 }] }).expect(200);
    await removeItem(lamp.id);
    const before = await readIdentified(gm.token);
    const [lampRow, ropeRow] = before.items;
    expect(lampRow.itemId).toBe(lamp.id);

    const handedOver = await replace({
      items: [{ ...lampRow, itemId: undefined }, { ...ropeRow, itemId: lamp.id }],
      expectedRevision: before.revision,
    }).expect(400);
    expect(handedOver.body).toEqual({ message: 'Item 2: the linked catalog item is not available' });
    expect(await readIdentified(gm.token)).toEqual(before);

    // The row itself may still move and then detach.
    const moved = (await replace({ items: [ropeRow, lampRow], expectedRevision: before.revision }).expect(200)).body as DnD5eIdentifiedInventory;
    expect(moved.items).toEqual([ropeRow, lampRow]);
    await replace({ items: [ropeRow, { ...lampRow, itemId: undefined }], expectedRevision: moved.revision }).expect(200);
    expect((await readIdentified(gm.token)).items).toEqual([ropeRow, { name: 'Lamp', quantity: 1, rowId: lampRow.rowId }]);
  });
});

describe('appending a catalog item', () => {
  test('a GM appends a concrete item under its current name; the revision moves on and the rest of the list stays', async () => {
    const { gm, createItem, readBody, replace, append } = await setup();
    const lantern = await createItem('Whispering Lantern');
    await replace({ items: [{ name: 'Rope', quantity: 1 }] }).expect(200);

    const response = await append({ itemId: lantern.id, quantity: 2, notes: ' Lit ' }).expect(201);
    const expected = {
      items: [{ name: 'Rope', quantity: 1 }, { name: 'Whispering Lantern', quantity: 2, notes: 'Lit', itemId: lantern.id, item: { name: 'Whispering Lantern', source: 'HB', category: 'wondrous item', rarity: 'rare' }, rules: { category: 'wondrous item', name: 'Whispering Lantern' } }],
      revision: 2,
    };
    expect(plain(response.body as DnD5eInventory)).toEqual(expected);
    expect(await readBody(gm.token)).toEqual(expected);
  });

  test('a hidden item given under another name shows the player only that name until it is shown', async () => {
    const { player, createItem, hide, readBody, append } = await setup();
    const lantern = await createItem('Whispering Lantern');
    await hide(lantern.id);
    await append({ itemId: lantern.id, quantity: 1, name: 'Strange lamp' }).expect(201);
    expect((await readBody(player.token)).items).toEqual([{ name: 'Strange lamp', quantity: 1 }]);

    await hide(lantern.id, false);
    expect((await readBody(player.token)).items).toMatchObject([{ name: 'Strange lamp', itemId: lantern.id, item: { name: 'Whispering Lantern' } }]);
  });

  test('a GM can give a hidden item; deleted, family and missing items are 404 and nothing is written', async () => {
    const { http, gm, createItem, hide, removeItem, readBody, append } = await setup();
    const find = await importCatalog(http, gm.token);
    const secret = await createItem('Secret Blade');
    await hide(secret.id);
    await append({ itemId: secret.id, quantity: 1 }).expect(201);

    const gone = await createItem('Lost Ring');
    await removeItem(gone.id);
    for (const itemId of [gone.id, find('+1 Weapon', 'DMG').id, 999_999]) {
      const response = await append({ itemId, quantity: 1 }).expect(404);
      expect(response.body).toEqual({ message: 'Item not found' });
    }
    expect((await readBody(gm.token)).revision).toBe(1);
  });

  test('appends reach only a PC or featured NPC (for a player, theirs in the named campaign), with a valid body, below the list limit', async () => {
    const { gm, player, other, bram, create, createItem, append, replace, readBody } = await setup();
    const lantern = await createItem('Whispering Lantern');
    const wolf = await create(entity('Wolf', { role: 'creature' }));
    const mara = await create(entity('Mara', { role: 'npc' }));

    // A player's write names the campaign whose party holds their character; another player's never reaches it.
    await append({ itemId: lantern.id, quantity: 1 }, bram.templateId, player.token).expect(404);
    await append({ itemId: lantern.id, quantity: 1 }, bram.templateId, other.token).expect(404);
    for (const id of [wolf.templateId, mara.templateId, 999_999]) {
      expect((await append({ itemId: lantern.id, quantity: 1 }, id).expect(404)).body).toEqual({ message: 'Inventory not found' });
    }
    for (const body of [{ quantity: 1 }, { itemId: lantern.id, quantity: 0 }, { itemId: 'x', quantity: 1 }, []]) {
      await append(body).expect(400);
    }

    const full = Array.from({ length: 500 }, (_, index) => ({ name: `Pebble ${index + 1}`, quantity: 1 }));
    await replace({ items: full }).expect(200);
    await append({ itemId: lantern.id, quantity: 1 }).expect(400);
    const after = await readBody(gm.token);
    expect(after.items).toHaveLength(500);
    expect(after.revision).toBe(1);
  });

  test('two concurrent appends both survive, in the order they took the lock', async () => {
    const { gm, createItem, readBody, append } = await setup();
    const lantern = await createItem('Whispering Lantern');
    const ring = await createItem('Lost Ring');

    let second: Promise<unknown> | undefined;
    let secondDone = false;
    // The first append holds the entity's row lock; the second starts and must wait for it.
    await pauseAfterStatement(LOCK_SQL, async () => {
      second = append({ itemId: ring.id, quantity: 1 }).expect(201).then(() => { secondDone = true; });
      await untilBlockedOrSettled(() => secondDone);
    }, () => append({ itemId: lantern.id, quantity: 1 }).expect(201));
    await second;

    const final = await readBody(gm.token);
    expect(final.items.map(row => row.name)).toEqual(['Whispering Lantern', 'Lost Ring']);
    expect(final.revision).toBe(2);
  });
});

describe('revision-checked replacement', () => {
  // 06-F002. A client may send any text escaped as \uXXXX, which is the largest encoding of a valid row.
  const escapeChar = (char: string) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
  const escaped = (body: unknown) => JSON.stringify(body).replace(/[\u0080-\uffff]/g, escapeChar)
    // 03-R5. Row IDs are plain ASCII, but a client may escape them, and their key, all the same.
    .replace(/"rowId":"([A-Za-z0-9_-]+)"/g, (_, id: string) => `"${'rowId'.replace(/./g, escapeChar)}":"${id.replace(/./g, escapeChar)}"`);
  const sendRaw = (request: ReturnType<ReturnType<typeof createHttpAgent>['put']>, body: string) =>
    request.set('Content-Type', 'application/json').send(body);

  test('a full inventory grown through appends round-trips through a revision-checked replacement; a larger body is a 413', async () => {
    const { http, gm, bram, createItem, readBody, readIdentified, append } = await setup();
    const lantern = await createItem('Whispering Lantern');
    const url = `/api/dnd5e/entities/${bram.templateId}/inventory`;
    const row = (index: number) => ({ name: `${index}`.padEnd(255, 'é'), quantity: 1, notes: 'é'.repeat(2000) });
    const rows = Array.from({ length: 498 }, (_, index) => row(index + 1));

    await sendRaw(asToken(http.put(url), gm.token), escaped({ items: rows, expectedRevision: 0 })).expect(200);
    await append({ itemId: lantern.id, quantity: 1, notes: 'é'.repeat(2000) }).expect(201);
    await append({ itemId: lantern.id, quantity: 2 }).expect(201);

    const grown = await readIdentified(gm.token);
    expect(grown.items).toHaveLength(500);
    expect(grown.revision).toBe(3);
    // The editor sends every row back at the name and notes limits, links and row IDs included,
    // under the revision it read. With the IDs, that is more than rows without them could need.
    const writeShaped = grown.items.map(({ item: _item, ...entry }, index) => ({ ...entry, name: row(index + 1).name, notes: row(index + 1).notes }));
    const body = escaped({ items: writeShaped, expectedRevision: 3 });
    expect(body).not.toContain('"rowId"');
    expect(body.length).toBeGreaterThan(INVENTORY_LIMITS.items * ((INVENTORY_LIMITS.name + INVENTORY_LIMITS.notes) * 6 + 256) + 1024);
    const saved = (await sendRaw(asToken(http.put(url), gm.token), body).expect(200)).body as DnD5eInventory;
    expect(saved.revision).toBe(4);
    expect(saved.items.slice(-2).map(entry => entry.itemId)).toEqual([lantern.id, lantern.id]);
    expect(saved.items.map(entry => entry.rowId)).toEqual(grown.items.map(entry => entry.rowId));

    const tooLarge = await sendRaw(asToken(http.put(url), gm.token), body + ' '.repeat(1_000_000)).expect(413);
    expect(tooLarge.body).toEqual({ message: 'Inventory request body is too large.' });
    expect((await readBody(gm.token)).revision).toBe(4);
  });

  test('the append route keeps the default body limit', async () => {
    const { http, gm, bram, createItem, readBody } = await setup();
    const lantern = await createItem('Whispering Lantern');
    const padded = JSON.stringify({ itemId: lantern.id, quantity: 1 }) + ' '.repeat(150_000);
    const response = await asToken(http.post(`/api/dnd5e/entities/${bram.templateId}/inventory/items`), gm.token)
      .set('Content-Type', 'application/json').send(padded);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect((await readBody(gm.token)).revision).toBe(0);
  });

  test('a stale expectedRevision is a 409 with the stored list and revision, and writes nothing', async () => {
    const { gm, createItem, readBody, replace, append } = await setup();
    const lantern = await createItem('Whispering Lantern');
    const loaded = (await replace({ items: [{ name: 'Rope', quantity: 1 }] }).expect(200)).body as DnD5eInventory;
    // An item page gives the character something after the sheet's editor loaded revision 1.
    await append({ itemId: lantern.id, quantity: 1 }).expect(201);

    const stale = await replace({ items: [], expectedRevision: loaded.revision }).expect(409);
    const current = await readBody(gm.token);
    expect(current.revision).toBe(2);
    expect(current.items.map(row => row.name)).toEqual(['Rope', 'Whispering Lantern']);
    const conflict = stale.body as DnD5eInventoryConflict;
    expect(conflict.message).toEqual(expect.any(String));
    expect({ items: withoutIds(conflict.items), revision: conflict.revision }).toEqual(current);
  });

  test('a matching expectedRevision replaces the list and increments the revision', async () => {
    const { gm, readBody, replace } = await setup();
    await replace({ items: [{ name: 'Rope', quantity: 1 }] }).expect(200);
    const saved = (await replace({ items: [{ name: 'Torch', quantity: 3 }], expectedRevision: 1 }).expect(200)).body as DnD5eInventory;
    expect(plain(saved)).toEqual({ items: [{ name: 'Torch', quantity: 3 }], revision: 2 });
    expect(await readBody(gm.token)).toEqual(plain(saved));
  });

  test('an append that waits on a replacement lands after it, so the replacement cannot erase it', async () => {
    const { gm, createItem, readBody, replace, append } = await setup();
    const lantern = await createItem('Whispering Lantern');

    let appended: Promise<unknown> | undefined;
    let appendDone = false;
    await pauseAfterStatement(LOCK_SQL, async () => {
      appended = append({ itemId: lantern.id, quantity: 1 }).expect(201).then(() => { appendDone = true; });
      await untilBlockedOrSettled(() => appendDone);
    }, () => replace({ items: [{ name: 'Torch', quantity: 1 }], expectedRevision: 0 }).expect(200));
    await appended;

    const final = await readBody(gm.token);
    expect(final.items.map(row => row.name)).toEqual(['Torch', 'Whispering Lantern']);
    expect(final.revision).toBe(2);
  });

  test('a malformed expectedRevision is a 400; a player replaces only with their campaign named; a template save keeps list and revision', async () => {
    const { http, gm, player, bram, readBody, replace } = await setup();
    await replace({ items: [{ name: 'Rope', quantity: 1 }] }).expect(200);
    for (const expectedRevision of [null, -1, '1', 1.5]) {
      await replace({ items: [], expectedRevision }).expect(400);
    }
    await replace({ items: [], expectedRevision: 1 }, bram.templateId, player.token).expect(404);

    await asToken(http.put(`/api/dnd5e/entities/${bram.templateId}`), gm.token).send({ data: { ...bram, ac: 18 } }).expect(200);
    expect(await readBody(gm.token)).toEqual({ items: [{ name: 'Rope', quantity: 1 }], revision: 1 });
  });
});

describe('campaign-scoped catalog links', () => {
  test('GM reads and write responses reflect each campaign, and players see saved labels for unavailable links', async () => {
    const { http, gm, player, bram, campaign: ashes, url, createItem, replace } = await setup();
    // Bram is in the party of both campaigns, so his player reads his inventory in either.
    const brine = await createCampaign(gm.user, { name: 'Brine', members: [player.user] });
    await asToken(http.put(`/api/campaigns/${brine.id}/party/${bram.templateId}`), gm.token).expect(200);
    const lantern = await createItem('Whispering Lantern');
    const ashenKey = ((await asToken(http.post(`/api/dnd5e/items?campaignId=${ashes.id}`), gm.token)
      .send({ ...homebrew('Ashen Key'), placement: { campaignIds: [ashes.id], hidden: false } }).expect(201)).body as { item: Item }).item;
    // Brine hides the shared lantern; the key is listed for Ashes only.
    await asToken(http.put(`/api/dnd5e/items/${lantern.id}/visibility?campaignId=${brine.id}`), gm.token)
      .send({ scope: 'campaign', hidden: true }).expect(200);
    await replace({ items: [
      { name: 'Old lamp', quantity: 1, itemId: lantern.id },
      { name: 'Small key', quantity: 1, notes: 'From the warden', itemId: ashenKey.id },
    ] }).expect(200);

    const readIn = async (campaignId: number) =>
      withoutIds(((await asToken(http.get(`${url(bram.templateId)}?campaignId=${campaignId}`), player.token).expect(200)).body as DnD5eInventory).items);
    expect(await readIn(ashes.id)).toEqual([
      { name: 'Old lamp', quantity: 1, itemId: lantern.id, item: { name: 'Whispering Lantern', source: 'HB', category: 'wondrous item', rarity: 'rare' }, rules: { category: 'wondrous item', name: 'Whispering Lantern' } },
      { name: 'Small key', quantity: 1, notes: 'From the warden', itemId: ashenKey.id, item: { name: 'Ashen Key', source: 'HB', category: 'wondrous item', rarity: 'rare' }, rules: { category: 'wondrous item', name: 'Ashen Key' } },
    ]);
    expect(await readIn(brine.id)).toEqual([
      { name: 'Old lamp', quantity: 1 },
      { name: 'Small key', quantity: 1, notes: 'From the warden' },
    ]);

    const gmInventory = (campaignId: number) => `${url(bram.templateId)}?campaignId=${campaignId}`;
    const rows = [
      { name: 'Old lamp', quantity: 1, itemId: lantern.id },
      { name: 'Small key', quantity: 1, notes: 'From the warden', itemId: ashenKey.id },
    ];
    const lamp = { name: 'Whispering Lantern', source: 'HB', category: 'wondrous item', rarity: 'rare' };
    const key = { name: 'Ashen Key', source: 'HB', category: 'wondrous item', rarity: 'rare' };
    const [lampRules, keyRules] = [lamp, key].map(({ name, category }) => ({ name, category }));
    const inAshes = [{ ...rows[0], item: lamp, rules: lampRules }, { ...rows[1], item: key, rules: keyRules }];
    const inBrine = [{ ...rows[0], item: { ...lamp, hidden: true } }, { ...rows[1], catalogOutOfScope: true }];
    const gmRows = async (path: string) => withoutIds(((await asToken(http.get(path), gm.token).expect(200)).body as DnD5eInventory).items);
    expect(await gmRows(gmInventory(ashes.id))).toEqual(inAshes);
    expect(await gmRows(gmInventory(brine.id))).toEqual(inBrine);
    expect(await gmRows(url(bram.templateId))).toEqual([inAshes[0], inBrine[1]]);

    const changed = { ...rows[1], quantity: 2 };
    const saved = await asToken(http.put(gmInventory(brine.id)), gm.token).send({ items: [rows[0], changed], expectedRevision: 1 }).expect(200);
    expect(plain(saved.body as DnD5eInventory)).toEqual({ revision: 2, items: [inBrine[0], { ...inBrine[1], quantity: 2 }] });
    const rejected = await asToken(http.put(gmInventory(brine.id)), gm.token).send({ items: [], expectedRevision: 1 }).expect(409);
    expect(rejected.body).toMatchObject(saved.body);
    expect((await gmRows(gmInventory(ashes.id)))[1]).toEqual({ ...changed, item: key, rules: keyRules });
    const appended = await asToken(http.post(`${url(bram.templateId)}/items?campaignId=${ashes.id}`), gm.token)
      .send({ itemId: ashenKey.id, quantity: 1 }).expect(201);
    expect(withoutIds((appended.body as DnD5eInventory).items)[2]).toEqual({ name: 'Ashen Key', quantity: 1, itemId: ashenKey.id, item: key, rules: keyRules });
  });
});

describe('row identity', () => {
  const ids = (inventory: DnD5eIdentifiedInventory) => inventory.items.map(row => row.rowId);

  test('rows stored before IDs read with the same IDs every time and for every viewer, and the next save keeps them', async () => {
    const { bram, gm, player, readIdentified, replace } = await setup();
    const legacy = [{ name: 'Rope', quantity: 1 }, { name: 'Rope', quantity: 1 }, { name: 'Iron key', quantity: 1, notes: 'Crypt' }];
    await dnd5ePool.execute('UPDATE dnd5e.entities SET inventory = ?, inventory_revision = 4 WHERE id = ?', [JSON.stringify(legacy), bram.templateId]);

    const first = await readIdentified(gm.token);
    expect(new Set(ids(first)).size).toBe(3);
    expect(ids(await readIdentified(gm.token))).toEqual(ids(first));
    expect(ids(await readIdentified(player.token))).toEqual(ids(first));

    // An older editor sends the list back without IDs, the key moved first: every row keeps its ID.
    const saved = (await replace({ items: [legacy[2], legacy[0], legacy[1]], expectedRevision: 4 }).expect(200)).body as DnD5eIdentifiedInventory;
    expect(ids(saved)).toEqual([first.items[2].rowId, first.items[0].rowId, first.items[1].rowId]);
    expect(ids(await readIdentified(player.token))).toEqual(ids(saved));
    const [stored] = await dnd5ePool.query<RowDataPacket[]>('SELECT inventory FROM dnd5e.entities WHERE id = ?', [bram.templateId]);
    expect((stored[0].inventory as Array<{ rowId?: string }>).map(row => row.rowId)).toEqual(ids(saved));
  });

  test('a row named by ID keeps its identity through reorders and edits, even among repeated names with different links', async () => {
    const { gm, createItem, readIdentified, replace } = await setup();
    const [silver, gold] = [await createItem('Silver Ring'), await createItem('Gold Ring')];
    await replace({ items: [
      { name: 'Ring', quantity: 1, itemId: silver.id }, { name: 'Ring', quantity: 1, itemId: gold.id }, { name: 'Rope', quantity: 1 },
    ] }).expect(200);
    const [silverRow, goldRow, ropeRow] = (await readIdentified(gm.token)).items;

    const saved = (await replace({ items: [
      { rowId: goldRow.rowId, name: 'Ring', quantity: 1, itemId: gold.id, notes: 'Engraved' },
      { name: 'Torch', quantity: 2 },
      { rowId: ropeRow.rowId, name: 'Silk rope', quantity: 3 },
      { rowId: silverRow.rowId, name: 'Ring', quantity: 1 },
    ], expectedRevision: 1 }).expect(200)).body as DnD5eIdentifiedInventory;

    expect(saved.items.map(({ rowId, name, itemId, notes }) => ({ rowId, name, itemId, notes }))).toEqual([
      { rowId: goldRow.rowId, name: 'Ring', itemId: gold.id, notes: 'Engraved' },
      { rowId: expect.stringMatching(/^r-/), name: 'Torch', itemId: undefined, notes: undefined },
      { rowId: ropeRow.rowId, name: 'Silk rope', itemId: undefined, notes: undefined },
      // The GM detached the silver ring's link; the row is still the same carried row.
      { rowId: silverRow.rowId, name: 'Ring', itemId: undefined, notes: undefined },
    ]);
    expect(new Set(ids(saved)).size).toBe(4);
    expect(await readIdentified(gm.token)).toEqual(saved);
  });

  test('a row ID from another inventory, a forged one or a repeated one is a 400, and nothing is written', async () => {
    const { gm, bram, create, readIdentified, replace } = await setup();
    const mara = await create(entity('Mara', { role: 'npc', settings: { compendium: { featured: true } } }));
    await replace({ items: [{ name: 'Lute', quantity: 1 }] }, mara.templateId).expect(200);
    await replace({ items: [{ name: 'Rope', quantity: 1 }, { name: 'Torch', quantity: 1 }] }).expect(200);
    const before = await readIdentified(gm.token);
    const [maraLute] = (await readIdentified(gm.token, mara.templateId)).items;
    const [rope, torch] = before.items;

    for (const rowId of [maraLute.rowId, `l-${bram.templateId}-1-0`, 'r-0000']) {
      const response = await replace({ items: [{ ...rope }, { name: 'Torch', quantity: 1, rowId }], expectedRevision: 1 }).expect(400);
      expect((response.body as { message: string }).message).toMatch(/^Item 2: rowId/);
    }
    await replace({ items: [{ ...rope }, { ...torch, rowId: rope.rowId }], expectedRevision: 1 }).expect(400);
    expect(await readIdentified(gm.token)).toEqual(before);
  });

  test('a stale replacement is a 409 carrying the identified rows; an append keeps every ID and adds a new one', async () => {
    const { gm, createItem, readIdentified, replace, append } = await setup();
    const lantern = await createItem('Whispering Lantern');
    await replace({ items: [{ name: 'Rope', quantity: 1 }] }).expect(200);
    const loaded = await readIdentified(gm.token);

    const appended = (await append({ itemId: lantern.id, quantity: 1 }).expect(201)).body as DnD5eIdentifiedInventory;
    expect(appended.items[0].rowId).toBe(loaded.items[0].rowId);
    expect(appended.items[1].rowId).toMatch(/^r-/);
    expect(appended.items[1].rowId).not.toBe(loaded.items[0].rowId);

    const stale = await replace({ items: [{ ...loaded.items[0], quantity: 5 }], expectedRevision: loaded.revision }).expect(409);
    expect({ items: (stale.body as DnD5eInventoryConflict).items, revision: (stale.body as DnD5eInventoryConflict).revision }).toEqual(appended);
    expect(await readIdentified(gm.token)).toEqual(appended);
  });

  test('a featured NPC keeps the same inventory API, with or without row IDs', async () => {
    const { gm, create, readBody, readIdentified, replace, append, createItem } = await setup();
    const mara = await create(entity('Mara', { role: 'npc', settings: { compendium: { featured: true } } }));
    const lantern = await createItem('Whispering Lantern');

    await replace({ items: [{ name: 'Lute', quantity: 1 }, { name: 'Coin purse', quantity: 1, notes: '12 gp' }] }, mara.templateId).expect(200);
    await append({ itemId: lantern.id, quantity: 1 }, mara.templateId).expect(201);
    const read = await readIdentified(gm.token, mara.templateId);
    await replace({ items: [{ name: 'Lute', quantity: 2 }, ...read.items.slice(1).map(asOldClientRow)], expectedRevision: 2 }, mara.templateId).expect(200);

    expect(await readBody(gm.token, mara.templateId)).toEqual({ revision: 3, items: [
      { name: 'Lute', quantity: 2 },
      { name: 'Coin purse', quantity: 1, notes: '12 gp' },
      { name: 'Whispering Lantern', quantity: 1, itemId: lantern.id, item: { name: 'Whispering Lantern', source: 'HB', category: 'wondrous item', rarity: 'rare' }, rules: { category: 'wondrous item', name: 'Whispering Lantern' } },
    ] });
    expect(ids(await readIdentified(gm.token, mara.templateId))).toEqual(ids(read));
  });
});

// What an editor that predates row IDs sends back for a read row.
function asOldClientRow<T extends { rowId?: string; item?: unknown }>({ rowId: _rowId, item: _item, ...row }: T) {
  return row;
}
