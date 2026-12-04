import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eIdentifiedInventory, DnD5eInventory } from 'shared/domain/encounters/dnd5e/inventory.js';
import type { Item, ItemInput } from 'shared/domain/dnd5e/item.js';
import type { PlayerCharacterInput } from 'shared/domain/encounters/dnd5e/playerCharacter.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const input = (name: string, patch: Partial<PlayerCharacterInput> = {}): PlayerCharacterInput => ({
  name,
  size: 'medium',
  ac: 15,
  hp: 24,
  speed: 30,
  abilityScores: { str: 10, dex: 16, con: 14, int: 10, wis: 12, cha: 8 },
  imageUrl: null,
  ...patch,
});

// Row IDs have their own cases below; the other inventory cases compare rows without them.
const withoutIds = <T extends { rowId?: string }>(rows: T[]) => rows.map(({ rowId: _rowId, ...row }) => row);

const homebrew = (name: string): ItemInput & { placement: { campaignIds: null; hidden: boolean } } => ({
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
  const outsider = await createPlayer();
  const ashes = await createCampaign(gm.user, { name: 'Ashes', members: [player.user, other.user] });

  const createMine = (token: string, body: unknown, campaignId = ashes.id) =>
    asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaignId}`), token).send(body as object);
  const updateMine = (token: string, id: number, data: unknown, campaignId = ashes.id) =>
    asToken(http.put(`/api/dnd5e/entities/mine/${id}?campaignId=${campaignId}`), token).send({ data });
  const mine = async (token: string) =>
    ((await asToken(http.get(`/api/dnd5e/entities/mine?campaignId=${ashes.id}`), token).expect(200)).body as { entities: DnD5eEntitySummary[] }).entities;
  const created = async (token: string, name: string) =>
    ((await createMine(token, input(name)).expect(201)).body as { entity: DnD5eEntityDetails }).entity;

  const inventoryUrl = (id: number) => `/api/dnd5e/entities/${id}/inventory?campaignId=${ashes.id}`;
  const readInventory = async (token: string, id: number) =>
    (await asToken(http.get(inventoryUrl(id)), token).expect(200)).body as DnD5eIdentifiedInventory;
  const replaceInventory = (token: string, id: number, body: unknown) =>
    asToken(http.put(inventoryUrl(id)), token).send(body as object);
  const appendInventory = (token: string, id: number, body: unknown) =>
    asToken(http.post(`/api/dnd5e/entities/${id}/inventory/items?campaignId=${ashes.id}`), token).send(body as object);
  const createItem = async (name: string): Promise<Item> =>
    ((await asToken(http.post('/api/dnd5e/items'), gm.token).send(homebrew(name)).expect(201)).body as { item: Item }).item;
  const hideItem = (id: number) =>
    asToken(http.put(`/api/dnd5e/items/${id}/visibility`), gm.token).send({ scope: 'library', hidden: true }).expect(200);

  return {
    http, gm, player, other, outsider, ashes, createMine, updateMine, mine, created,
    readInventory, replaceInventory, appendInventory, createItem, hideItem,
  };
}

describe('a player creates their character', () => {
  test('it is a PC they run in the campaign party, hidden from other players browsing there', async () => {
    const { http, gm, player, other, ashes, createMine, mine } = await setup();

    const response = await createMine(player.token, input('  Thalia  ')).expect(201);
    const thalia = (response.body as { entity: DnD5eEntityDetails }).entity;
    expect(thalia).toMatchObject({
      name: 'Thalia', role: 'pc', ac: 15, hp: 24, size: 'medium', speeds: { walk: 30 },
      abilityScores: { str: 10, dex: 16, con: 14, int: 10, wis: 12, cha: 8 }, controllerUserIds: [player.user.id],
    });
    expect((await mine(player.token)).map(entity => entity.templateId)).toEqual([thalia.templateId]);
    expect(await mine(other.token)).toEqual([]);

    const party = (await asToken(http.get(`/api/campaigns/${ashes.id}/party`), gm.token).expect(200)).body as { party: Array<{ entityId: number }> };
    expect(party.party.map(member => member.entityId)).toContain(thalia.templateId);
    const browse = (await asToken(http.get(`/api/dnd5e/entities/summary?campaignId=${ashes.id}`), other.token).expect(200)).body as { entities: DnD5eEntitySummary[] };
    expect(browse.entities.map(entity => entity.templateId)).not.toContain(thalia.templateId);
  });

  test('invalid input is a 400 by field, and a campaign the player is not in is the campaign 404; nothing is created', async () => {
    const { player, outsider, createMine, mine, ashes } = await setup();

    const invalid = await createMine(player.token, { ...input(' '), ac: -1, abilityScores: { str: 31 } }).expect(400);
    expect((invalid.body as { details: Array<{ path: string }> }).details.map(issue => issue.path)).toEqual(
      expect.arrayContaining(['name', 'ac', 'abilityScores.str', 'abilityScores.dex']),
    );
    await createMine(outsider.token, input('Stray'), ashes.id).expect(404);
    expect(await mine(player.token)).toEqual([]);
  });
});

describe('a player edits their character', () => {
  test('they save the whole sheet like a GM; another player, a GM-only field or the role are refused', async () => {
    const { http, gm, player, other, ashes, updateMine, created } = await setup();
    const thalia = await created(player.token, 'Thalia');

    const traits = [{ name: 'Lucky', description: 'Reroll a 1.' }];
    const saved = (await updateMine(player.token, thalia.templateId, { name: 'Thalia Vane', hp: 31, traits, languages: ['Common', 'Elvish'] })
      .expect(200)).body as { entity: DnD5eEntityDetails };
    expect(saved.entity).toMatchObject({ name: 'Thalia Vane', hp: 31, ac: 15, languages: ['Common', 'Elvish'] });
    expect(saved.entity.traits).toEqual([expect.objectContaining({ name: 'Lucky', description: 'Reroll a 1.' })]);

    await updateMine(other.token, thalia.templateId, { hp: 1 }).expect(404);
    expect((await updateMine(player.token, thalia.templateId, { role: 'npc' }).expect(400)).body.details).toEqual([expect.objectContaining({ path: 'role' })]);
    expect((await updateMine(player.token, thalia.templateId, { settings: {} }).expect(400)).body.details).toEqual([expect.objectContaining({ path: 'settings' })]);
    await asToken(http.put(`/api/dnd5e/entities/${thalia.templateId}?campaignId=${ashes.id}`), player.token).send({ data: { hp: 1 } }).expect(403);

    const stored = (await asToken(http.get(`/api/dnd5e/entities/${thalia.templateId}`), gm.token).expect(200)).body as { entity: DnD5eEntityDetails };
    expect(stored.entity).toMatchObject({ name: 'Thalia Vane', hp: 31, role: 'pc' });
  });

  test('a character taken out of the party, or run by someone else, is the same 404', async () => {
    const { http, gm, player, other, ashes, updateMine, created } = await setup();
    const thalia = await created(player.token, 'Thalia');
    const missing = (await updateMine(player.token, 999_999, { hp: 2 }).expect(404)).body;
    await asToken(http.put(`/api/dnd5e/entities/${thalia.templateId}/controllers`), gm.token).send({ userIds: [other.user.id] }).expect(200);
    expect((await updateMine(player.token, thalia.templateId, { hp: 2 }).expect(404)).body).toEqual(missing);

    await asToken(http.put(`/api/dnd5e/entities/${thalia.templateId}/controllers`), gm.token).send({ userIds: [player.user.id] }).expect(200);
    await asToken(http.delete(`/api/campaigns/${ashes.id}/party/${thalia.templateId}`), gm.token).expect(204);
    expect((await updateMine(player.token, thalia.templateId, { hp: 2 }).expect(404)).body).toEqual(missing);
    const stored = (await asToken(http.get(`/api/dnd5e/entities/${thalia.templateId}`), gm.token).expect(200)).body as { entity: DnD5eEntityDetails };
    expect(stored.entity.hp).toBe(24);
  });
});

describe("a player's inventory", () => {
  test('they replace and append to their character’s list in the campaign; another player cannot', async () => {
    const { player, other, gm, created, createItem, readInventory, replaceInventory, appendInventory } = await setup();
    const thalia = await created(player.token, 'Thalia');
    const rope = await createItem('Elven Rope');

    await replaceInventory(player.token, thalia.templateId, { items: [{ name: 'Bedroll', quantity: 1 }], expectedRevision: 0 }).expect(200);
    const appended = (await appendInventory(player.token, thalia.templateId, { itemId: rope.id, quantity: 2 }).expect(201)).body as DnD5eInventory;
    expect(withoutIds(appended.items)).toEqual([
      { name: 'Bedroll', quantity: 1 },
      { name: 'Elven Rope', quantity: 2, itemId: rope.id, item: { name: 'Elven Rope', source: 'HB' } },
    ]);

    await replaceInventory(other.token, thalia.templateId, { items: [] }).expect(404);
    await appendInventory(other.token, thalia.templateId, { itemId: rope.id, quantity: 1 }).expect(404);
    expect((await readInventory(gm.token, thalia.templateId)).revision).toBe(2);
  });

  test('a player links only items they can see, and their save keeps the links their read leaves out', async () => {
    const { player, gm, created, createItem, hideItem, readInventory, replaceInventory, appendInventory } = await setup();
    const thalia = await created(player.token, 'Thalia');
    const lantern = await createItem('Whispering Lantern');
    await hideItem(lantern.id);
    await replaceInventory(gm.token, thalia.templateId, { items: [{ name: 'Strange lamp', quantity: 1, itemId: lantern.id }] }).expect(200);

    expect((await appendInventory(player.token, thalia.templateId, { itemId: lantern.id, quantity: 1 }).expect(404)).body).toEqual({ message: 'Item not found' });
    await replaceInventory(player.token, thalia.templateId, {
      items: [{ name: 'Strange lamp', quantity: 1, itemId: lantern.id }, { name: 'Lamp copy', quantity: 1, itemId: lantern.id }],
    }).expect(400);

    // The player's read has the row without its link; they edit it and add another.
    const seen = await readInventory(player.token, thalia.templateId);
    expect(withoutIds(seen.items)).toEqual([{ name: 'Strange lamp', quantity: 1 }]);
    const saved = (await replaceInventory(player.token, thalia.templateId, {
      items: [{ name: 'Torch', quantity: 3 }, { name: 'Strange lamp', quantity: 2, notes: 'Warm' }],
      expectedRevision: seen.revision,
    }).expect(200)).body as DnD5eInventory;
    expect(JSON.stringify(saved)).not.toContain('Whispering');
    expect(withoutIds((await readInventory(gm.token, thalia.templateId)).items)).toEqual([
      { name: 'Torch', quantity: 3 },
      { name: 'Strange lamp', quantity: 2, notes: 'Warm', itemId: lantern.id, item: { name: 'Whispering Lantern', source: 'HB', hidden: true } },
    ]);
  });

  // 03-R1
  test('an editor without row IDs gives a hidden link back to a same-name row before an unchanged plain row takes it', async () => {
    const { player, gm, created, createItem, hideItem, readInventory, replaceInventory } = await setup();
    const thalia = await created(player.token, 'Thalia');
    const lantern = await createItem('Whispering Lantern');
    await hideItem(lantern.id);
    await replaceInventory(gm.token, thalia.templateId, {
      items: [{ name: 'Lamp', quantity: 1, itemId: lantern.id }, { name: 'Lamp', quantity: 2 }],
    }).expect(200);

    const seen = await readInventory(player.token, thalia.templateId);
    expect(withoutIds(seen.items)).toEqual([{ name: 'Lamp', quantity: 1 }, { name: 'Lamp', quantity: 2 }]);
    const saved = (await replaceInventory(player.token, thalia.templateId, {
      items: [{ name: 'Lamp', quantity: 2 }],
      expectedRevision: seen.revision,
    }).expect(200)).body as DnD5eIdentifiedInventory;
    expect(JSON.stringify(saved)).not.toMatch(/Whispering|itemId/);

    // As before row IDs: the first unlinked Lamp keeps the first Lamp's hidden link, and its identity.
    expect((await readInventory(gm.token, thalia.templateId)).items).toEqual([
      { name: 'Lamp', quantity: 2, itemId: lantern.id, item: { name: 'Whispering Lantern', source: 'HB', hidden: true }, rowId: seen.items[0].rowId },
    ]);
    expect((await readInventory(player.token, thalia.templateId)).items).toEqual([{ name: 'Lamp', quantity: 2, rowId: seen.items[0].rowId }]);
  });

  test('a hidden link stays on the row the player names by ID through renames and reorders, and they see only its label', async () => {
    const { player, gm, created, createItem, hideItem, readInventory, replaceInventory } = await setup();
    const thalia = await created(player.token, 'Thalia');
    const lantern = await createItem('Whispering Lantern');
    await hideItem(lantern.id);
    await replaceInventory(gm.token, thalia.templateId, {
      items: [{ name: 'Strange lamp', quantity: 1, itemId: lantern.id }, { name: 'Strange lamp', quantity: 1 }],
    }).expect(200);

    const seen = await readInventory(player.token, thalia.templateId);
    const [hiddenRow, plainRow] = seen.items;
    expect(withoutIds(seen.items)).toEqual([{ name: 'Strange lamp', quantity: 1 }, { name: 'Strange lamp', quantity: 1 }]);

    // Renamed and moved: matching by name would give the link to the wrong lamp; the ID does not.
    const saved = (await replaceInventory(player.token, thalia.templateId, {
      items: [plainRow, { ...hiddenRow, name: 'Humming lamp', notes: 'Found in the vault' }],
      expectedRevision: seen.revision,
    }).expect(200)).body as DnD5eIdentifiedInventory;
    expect(saved.items).toEqual([plainRow, { ...hiddenRow, name: 'Humming lamp', notes: 'Found in the vault' }]);
    expect(JSON.stringify(saved)).not.toMatch(/Whispering|itemId/);

    const gmView = await readInventory(gm.token, thalia.templateId);
    expect(gmView.items.map(({ rowId, name, itemId }) => ({ rowId, name, itemId }))).toEqual([
      { rowId: plainRow.rowId, name: 'Strange lamp', itemId: undefined },
      { rowId: hiddenRow.rowId, name: 'Humming lamp', itemId: lantern.id },
    ]);
  });
});
