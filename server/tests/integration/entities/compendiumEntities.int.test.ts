import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { EntityProvenanceField } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { startSocketServer } from '../../support/socket.js';
import { dnd5ePool } from '../../../src/db.js';

type NewEntity = Omit<DnD5eEntityDetails, 'templateId' | 'createdAt' | EntityProvenanceField>;

const baseEntity = (name: string, patch: Partial<NewEntity> = {}): NewEntity => ({
  name,
  role: 'creature',
  ac: 12,
  hp: 20,
  speeds: { walk: 30 },
  size: 'medium',
  alignment: 'neutral',
  abilityScores: { str: 10, dex: 12, con: 12, int: 10, wis: 10, cha: 10 },
  ...patch,
});

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const other = await createPlayer();

  const create = async (entity: NewEntity): Promise<DnD5eEntityDetails> => {
    const response = await asToken(http.post('/api/dnd5e/entities'), gm.token).send({ data: entity, placement: { campaignIds: null, hidden: false } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity;
  };
  const assign = (entityId: number, userIds: number[]) =>
    asToken(http.put(`/api/dnd5e/entities/${entityId}/controllers`), gm.token).send({ userIds }).expect(200);

  // All in Ashes' party except Dax and Mara: the player runs Bram, the PC Dax outside
  // the party and the NPC Mara; the other player runs Aria. Both players are on the roster.
  const bram = await create(baseEntity('Bram', { role: 'pc', hp: 33 }));
  const aria = await create(baseEntity('Aria', { role: 'pc', hp: 40 }));
  const dax = await create(baseEntity('Dax', { role: 'pc', hp: 25 }));
  const mara = await create(baseEntity('Mara', { role: 'npc', cr: '2', creatureType: 'humanoid' }));
  await assign(bram.templateId, [player.user.id]);
  await assign(dax.templateId, [player.user.id]);
  await assign(mara.templateId, [player.user.id]);
  await assign(aria.templateId, [other.user.id]);
  const ashes = await createCampaign(gm.user, { name: 'Ashes', members: [player.user, other.user] });
  const toParty = (campaignId: number, entityId: number) =>
    asToken(http.put(`/api/campaigns/${campaignId}/party/${entityId}`), gm.token).expect(200);
  const fromParty = (campaignId: number, entityId: number) =>
    asToken(http.delete(`/api/campaigns/${campaignId}/party/${entityId}`), gm.token).expect(204);
  for (const entity of [bram, aria]) await toParty(ashes.id, entity.templateId);

  // My Characters, by default in Ashes.
  const mine = (token: string, campaignId = ashes.id) =>
    asToken(http.get(`/api/dnd5e/entities/mine?campaignId=${campaignId}`), token);
  const mineById = (token: string, id: number, campaignId = ashes.id) =>
    asToken(http.get(`/api/dnd5e/entities/mine/${id}?campaignId=${campaignId}`), token);

  return { http, gm, player, other, bram, aria, dax, mara, ashes, create, toParty, fromParty, mine, mineById };
}

describe('entity summaries', () => {
  test('a created entity appears in the summary list with its type and size', async () => {
    const { http, gm, aria, create } = await setup();
    const goblin = await create(baseEntity('Goblin', { cr: '1/4', creatureType: 'humanoid', size: 'small', hp: 7 }));

    const response = await asToken(http.get('/api/dnd5e/entities/summary'), gm.token).expect(200);
    const summaries = (response.body as { entities: DnD5eEntitySummary[] }).entities;
    expect(summaries.find(item => item.templateId === goblin.templateId)).toEqual({
      origin: 'homebrew',
      templateId: goblin.templateId,
      name: 'Goblin',
      role: 'creature',
      hp: 7,
      cr: '1/4',
      creatureType: 'humanoid',
      size: 'small',
      featuredNpc: false,
      source: 'homebrew',
      imported: false,
      locallyEdited: false,
      gm: { hidden: false, libraryHidden: false },
    });
    expect(summaries.find(item => item.templateId === aria.templateId)).toMatchObject({ role: 'pc', size: 'medium' });
  });

  test('an update is reflected in the next summary read', async () => {
    const { http, gm, mara } = await setup();
    await asToken(http.put(`/api/dnd5e/entities/${mara.templateId}`), gm.token)
      .send({ data: { ...mara, creatureType: 'fey', size: 'small' } })
      .expect(200);

    const response = await asToken(http.get('/api/dnd5e/entities/summary'), gm.token).expect(200);
    const summaries = (response.body as { entities: DnD5eEntitySummary[] }).entities;
    expect(summaries.find(item => item.templateId === mara.templateId)).toMatchObject({ creatureType: 'fey', size: 'small' });
  });
});

describe('featured NPCs', () => {
  const summaryOf = async (http: ReturnType<typeof createHttpAgent>, token: string, id: number) => {
    const response = await asToken(http.get('/api/dnd5e/entities/summary'), token).expect(200);
    return (response.body as { entities: DnD5eEntitySummary[] }).entities.find(item => item.templateId === id);
  };

  test('only an NPC with the featured setting is a featured NPC in the summary list', async () => {
    const { http, gm, create } = await setup();
    const nyx = await create(baseEntity('Nyx', { role: 'npc', settings: { compendium: { featured: true } } }));
    const wolf = await create(baseEntity('Wolf', { settings: { compendium: { featured: true } } }));
    const pc = await create(baseEntity('Kael', { role: 'pc', settings: { compendium: { featured: true } } }));

    expect(await summaryOf(http, gm.token, nyx.templateId)).toMatchObject({ role: 'npc', featuredNpc: true });
    expect(await summaryOf(http, gm.token, wolf.templateId)).toMatchObject({ role: 'creature', featuredNpc: false });
    expect(await summaryOf(http, gm.token, pc.templateId)).toMatchObject({ role: 'pc', featuredNpc: false });
  });

  test('featuring an NPC through a full save keeps its other settings and its assigned player', async () => {
    const { http, gm, player, mara } = await setup();
    const withDeathSaves = { ...mara, settings: { combat: { deathSaves: true } } };
    await asToken(http.put(`/api/dnd5e/entities/${mara.templateId}`), gm.token).send({ data: withDeathSaves }).expect(200);

    await asToken(http.put(`/api/dnd5e/entities/${mara.templateId}`), gm.token)
      .send({ data: { ...withDeathSaves, settings: { combat: { deathSaves: true }, compendium: { featured: true } } } })
      .expect(200);

    expect(await summaryOf(http, gm.token, mara.templateId)).toMatchObject({ featuredNpc: true });
    const detail = await asToken(http.get(`/api/dnd5e/entities/${mara.templateId}`), gm.token).expect(200);
    expect((detail.body as { entity: DnD5eEntityDetails }).entity).toMatchObject({
      settings: { combat: { deathSaves: true }, compendium: { featured: true } },
      controllerUserIds: [player.user.id],
    });
  });

  test('a featured NPC changed to a creature is no longer featured, and changing it back restores it', async () => {
    const { http, gm, create } = await setup();
    const nyx = await create(baseEntity('Nyx', { role: 'npc', settings: { compendium: { featured: true } } }));
    const save = (role: NewEntity['role']) =>
      asToken(http.put(`/api/dnd5e/entities/${nyx.templateId}`), gm.token).send({ data: { ...nyx, role } }).expect(200);

    await save('creature');
    expect(await summaryOf(http, gm.token, nyx.templateId)).toMatchObject({ featuredNpc: false });
    await save('npc');
    expect(await summaryOf(http, gm.token, nyx.templateId)).toMatchObject({ featuredNpc: true });
  });

  test('a stored setting the schema no longer has is left out of reads, so the template saves and copies as read', async () => {
    const { http, gm, bram } = await setup();
    await dnd5ePool.execute('UPDATE dnd5e.entities SET settings = ? WHERE id = ?',
      [JSON.stringify({ party: { member: true }, combat: { deathSaves: true } }), bram.templateId]);

    const read = (await asToken(http.get(`/api/dnd5e/entities/${bram.templateId}`), gm.token).expect(200)).body as { entity: DnD5eEntityDetails };
    expect(read.entity.settings).toEqual({ combat: { deathSaves: true } });
    await asToken(http.put(`/api/dnd5e/entities/${bram.templateId}`), gm.token).send({ data: read.entity }).expect(200);
    // A copy is posted with the settings it was read with.
    const copy: Record<string, unknown> = { ...read.entity, name: 'Bram copy' };
    for (const key of ['templateId', 'createdAt', 'source', 'page', 'imported', 'locallyEdited', 'controllerUserIds']) delete copy[key];
    await asToken(http.post('/api/dnd5e/entities'), gm.token).send({ data: copy, placement: { campaignIds: null, hidden: false } }).expect(201);
    const patched = await asToken(http.patch(`/api/dnd5e/entities/${bram.templateId}/settings`), gm.token)
      .send({ combat: { deathSaves: false } }).expect(200);
    expect(patched.body).toEqual({ settings: { combat: { deathSaves: false } } });
  });

  test('a setting outside the schema is rejected', async () => {
    const { http, gm, mara } = await setup();
    const response = await asToken(http.put(`/api/dnd5e/entities/${mara.templateId}`), gm.token)
      .send({ data: { ...mara, settings: { compendium: { featured: 'yes' } } } });
    expect(response.status).toBe(400);
  });
});

describe('My Characters', () => {
  const ids = (response: { body: unknown }) => (response.body as { entities: DnD5eEntitySummary[] }).entities.map(item => item.templateId);

  test("a player lists exactly the PCs they run in the campaign's party, not one outside it", async () => {
    const { player, bram, mine } = await setup();

    const response = await mine(player.token).expect(200);
    expect((response.body as { entities: DnD5eEntitySummary[] }).entities).toEqual([
      expect.objectContaining({ templateId: bram.templateId, name: 'Bram', role: 'pc' }),
    ]);
  });

  test('a player reads their party character in the entity-detail shape', async () => {
    const { player, bram, mineById } = await setup();

    const response = await mineById(player.token, bram.templateId).expect(200);
    expect((response.body as { entity: DnD5eEntityDetails }).entity).toMatchObject({
      templateId: bram.templateId,
      name: 'Bram',
      role: 'pc',
      hp: 33,
      controllerUserIds: [player.user.id],
    });
  });

  test("an assigned NPC, the player's PC outside the party, another player's PC and a missing ID are the same 404", async () => {
    const { player, aria, dax, mara, mineById } = await setup();

    const responses = await Promise.all([mara.templateId, dax.templateId, aria.templateId, 999_999].map(id =>
      mineById(player.token, id).expect(404)));
    const bodies = responses.map(response => response.body as unknown);
    expect(bodies[0]).toEqual({ message: expect.any(String) });
    for (const body of bodies) expect(body).toEqual(bodies[0]);
  });

  test('the other player sees only their own party character, and a GM who runs none sees none', async () => {
    const { gm, other, aria, bram, mine, mineById } = await setup();

    expect(ids(await mine(other.token).expect(200))).toEqual([aria.templateId]);
    await mineById(other.token, bram.templateId).expect(404);
    expect(ids(await mine(gm.token).expect(200))).toEqual([]);
  });

  test("each campaign shows the player's characters in its own party; another campaign's direct link is a 404", async () => {
    const { http, gm, player, bram, dax, ashes, toParty, mine, mineById } = await setup();
    // The same account is in Brine too, where its character is Dax.
    const brine = await createCampaign(gm.user, { name: 'Brine', members: [player.user] });
    await toParty(brine.id, dax.templateId);

    expect(ids(await mine(player.token, ashes.id).expect(200))).toEqual([bram.templateId]);
    expect(ids(await mine(player.token, brine.id).expect(200))).toEqual([dax.templateId]);
    await mineById(player.token, bram.templateId, brine.id).expect(404);
    await mineById(player.token, dax.templateId, ashes.id).expect(404);
    await asToken(http.get(`/api/dnd5e/entities/${bram.templateId}/inventory?campaignId=${brine.id}`), player.token).expect(404);
    await asToken(http.get(`/api/dnd5e/entities/${dax.templateId}/inventory?campaignId=${brine.id}`), player.token).expect(200);
  });

  test('taking a character out of the party removes it from the list, its sheet and its inventory; adding it back restores them', async () => {
    const { http, player, bram, ashes, toParty, fromParty, mine, mineById } = await setup();
    const inventory = () => asToken(http.get(`/api/dnd5e/entities/${bram.templateId}/inventory?campaignId=${ashes.id}`), player.token);

    await fromParty(ashes.id, bram.templateId);
    expect(ids(await mine(player.token).expect(200))).toEqual([]);
    await mineById(player.token, bram.templateId).expect(404);
    await inventory().expect(404);

    await toParty(ashes.id, bram.templateId);
    expect(ids(await mine(player.token).expect(200))).toEqual([bram.templateId]);
    await mineById(player.token, bram.templateId).expect(200);
    await inventory().expect(200);
  });

  test('a campaign the player is not in is a 404 for every read, even for a character they run there', async () => {
    const { http, gm, player, other, bram, ashes, mine, mineById } = await setup();
    await startSocketServer();
    await asToken(http.delete(`/api/campaigns/${ashes.id}/members/${player.user.id}`), gm.token).expect(204);

    await mine(player.token).expect(404);
    await mineById(player.token, bram.templateId).expect(404);
    await asToken(http.get(`/api/dnd5e/entities/${bram.templateId}/inventory?campaignId=${ashes.id}`), player.token).expect(404);
    // The roster change touched nothing else: the party still holds Bram.
    const party = await asToken(http.get(`/api/campaigns/${ashes.id}/party`), gm.token).expect(200);
    expect((party.body as { party: { entityId: number }[] }).party.map(member => member.entityId)).toContain(bram.templateId);
    expect(ids(await mine(other.token).expect(200))).toHaveLength(1);
  });

  test('unassigning a PC removes it from the list and its sheet', async () => {
    const { http, gm, player, bram, mine, mineById } = await setup();
    await asToken(http.put(`/api/dnd5e/entities/${bram.templateId}/controllers`), gm.token).send({ userIds: [] }).expect(200);

    expect(ids(await mine(player.token).expect(200))).toEqual([]);
    await mineById(player.token, bram.templateId).expect(404);
  });

  test('changing a party PC to an NPC removes it from the list and its sheet', async () => {
    const { http, gm, player, bram, mine, mineById } = await setup();
    await asToken(http.put(`/api/dnd5e/entities/${bram.templateId}`), gm.token)
      .send({ data: { ...bram, role: 'npc' } })
      .expect(200);

    expect(ids(await mine(player.token).expect(200))).toEqual([]);
    await mineById(player.token, bram.templateId).expect(404);
  });

  test('both reads need a signed-in user and a campaign, and a malformed ID is a 400', async () => {
    const { http, player, bram, mine, mineById } = await setup();

    expect((await http.get('/api/dnd5e/entities/mine')).status).toBe(401);
    expect((await http.get(`/api/dnd5e/entities/mine/${bram.templateId}`)).status).toBe(401);
    expect((await asToken(http.get('/api/dnd5e/entities/mine'), player.token)).status).toBe(400);
    expect((await asToken(http.get(`/api/dnd5e/entities/mine/${bram.templateId}`), player.token)).status).toBe(400);
    expect((await mineById(player.token, Number.NaN)).status).toBe(400);
    expect((await mine(player.token, 999_999)).status).toBe(404);
  });
});

// Reads add each row's server-owned rowId (covered in linkedInventory); these cases compare the rest.
const withoutIds = <T extends { rowId?: string }>(rows: T[]) => rows.map(({ rowId: _rowId, ...row }) => row);

describe('inventory', () => {
  const potions = [
    { name: 'Potion of healing', quantity: 2, notes: 'From the temple' },
    { name: 'Iron key', quantity: 1, notes: 'Opens the crypt' },
    { name: 'Potion of healing', quantity: 1 },
  ];
  type Http = ReturnType<typeof createHttpAgent>;
  // A player reads in Ashes; a GM's read ignores the campaign.
  const read = (http: Http, token: string, id: number, campaignId?: number) =>
    asToken(http.get(`/api/dnd5e/entities/${id}/inventory${campaignId === undefined ? '' : `?campaignId=${campaignId}`}`), token);
  const write = (http: Http, token: string, id: number, body: unknown) =>
    asToken(http.put(`/api/dnd5e/entities/${id}/inventory`), token).send(body as object);

  test('a PC with no stored inventory reads as an empty list', async () => {
    const { http, gm, bram } = await setup();
    const response = await read(http, gm.token, bram.templateId).expect(200);
    expect(response.body).toEqual({ items: [], revision: 0 });
  });

  test('a GM saves a list and reads it back in order, duplicates kept, text trimmed', async () => {
    const { http, gm, bram } = await setup();
    const sent = [{ ...potions[0], name: '  Potion of healing ', notes: ' From the temple ' }, potions[1], { ...potions[2], notes: '   ' }];

    const saved = await write(http, gm.token, bram.templateId, { items: sent }).expect(200);
    expect({ ...saved.body, items: withoutIds(saved.body.items) }).toEqual({ items: potions, revision: 1 });
    expect(withoutIds((await read(http, gm.token, bram.templateId).expect(200)).body.items)).toEqual(potions);
  });

  test('the controlling player reads their party PC inventory; without the campaign, or as another player, neither a read nor a write reaches it', async () => {
    const { http, gm, player, other, bram, ashes } = await setup();
    await write(http, gm.token, bram.templateId, { items: potions }).expect(200);

    expect(withoutIds((await read(http, player.token, bram.templateId, ashes.id).expect(200)).body.items)).toEqual(potions);
    const noCampaign = await read(http, player.token, bram.templateId).expect(404);
    const unassigned = await read(http, other.token, bram.templateId, ashes.id).expect(404);
    const missing = await read(http, other.token, 999_999, ashes.id).expect(404);
    expect(unassigned.body).toEqual(missing.body);
    expect(noCampaign.body).toEqual(missing.body);
    expect((await write(http, player.token, bram.templateId, { items: [] }).expect(404)).body).toEqual(missing.body);
    expect(withoutIds((await read(http, gm.token, bram.templateId).expect(200)).body.items)).toEqual(potions);
  });

  test('a featured NPC has an inventory for the GM only, even when the NPC is assigned to a player', async () => {
    const { http, gm, player, mara, ashes } = await setup();
    await write(http, gm.token, mara.templateId, { items: potions }).expect(404);

    await asToken(http.put(`/api/dnd5e/entities/${mara.templateId}`), gm.token)
      .send({ data: { ...mara, settings: { compendium: { featured: true } } } }).expect(200);
    await write(http, gm.token, mara.templateId, { items: potions }).expect(200);

    expect(withoutIds((await read(http, gm.token, mara.templateId).expect(200)).body.items)).toEqual(potions);
    await read(http, player.token, mara.templateId, ashes.id).expect(404);
  });

  test('ordinary NPCs, creatures and missing entities have no inventory to read or write', async () => {
    const { http, gm, mara, create } = await setup();
    const wolf = await create(baseEntity('Wolf'));

    const statuses: number[] = [];
    for (const id of [mara.templateId, wolf.templateId, 999_999]) {
      statuses.push((await read(http, gm.token, id)).status, (await write(http, gm.token, id, { items: potions })).status);
    }
    expect(statuses).toEqual([404, 404, 404, 404, 404, 404]);
  });

  test('an invalid list is a 400 and leaves the saved inventory unchanged', async () => {
    const { http, gm, bram } = await setup();
    await write(http, gm.token, bram.templateId, { items: potions }).expect(200);

    const invalid: unknown[] = [
      { items: [...potions, { name: 'Rope', quantity: 0 }] },
      { items: [{ name: 'Rope', quantity: 1.5 }] },
      { items: [{ name: 'Rope', quantity: '2' }] },
      { items: [{ name: 'Rope', quantity: Number.MAX_SAFE_INTEGER + 1 }] },
      { items: [{ name: '   ', quantity: 1 }] },
      { items: [{ name: 'Rope', quantity: 1, notes: 5 }] },
      { items: 'Rope' },
      {},
    ];
    for (const body of invalid) {
      await write(http, gm.token, bram.templateId, body).expect(400);
    }
    expect(withoutIds((await read(http, gm.token, bram.templateId).expect(200)).body.items)).toEqual(potions);
  });

  test('removing Featured or the PC role hides the inventory, and restoring eligibility brings the same items back', async () => {
    const { http, gm, player, bram, ashes, create } = await setup();
    const nyx = await create(baseEntity('Nyx', { role: 'npc', settings: { compendium: { featured: true } } }));
    await write(http, gm.token, nyx.templateId, { items: potions }).expect(200);
    await write(http, gm.token, bram.templateId, { items: potions.slice(0, 1) }).expect(200);
    const save = (entity: DnD5eEntityDetails) =>
      asToken(http.put(`/api/dnd5e/entities/${entity.templateId}`), gm.token).send({ data: entity }).expect(200);

    await save({ ...nyx, settings: { compendium: { featured: false } } });
    await read(http, gm.token, nyx.templateId).expect(404);
    await write(http, gm.token, nyx.templateId, { items: [] }).expect(404);
    await save(nyx);
    expect(withoutIds((await read(http, gm.token, nyx.templateId).expect(200)).body.items)).toEqual(potions);

    await save({ ...bram, role: 'creature' });
    await read(http, player.token, bram.templateId, ashes.id).expect(404);
    await save(bram);
    expect(withoutIds((await read(http, player.token, bram.templateId, ashes.id).expect(200)).body.items)).toEqual(potions.slice(0, 1));
  });

  test('a full template save keeps the inventory, and template reads carry no inventory', async () => {
    const { http, gm, player, bram, mineById } = await setup();
    await write(http, gm.token, bram.templateId, { items: potions }).expect(200);

    const updated = await asToken(http.put(`/api/dnd5e/entities/${bram.templateId}`), gm.token)
      .send({ data: { ...bram, ac: 17 } }).expect(200);
    expect((updated.body as { entity: DnD5eEntityDetails }).entity.ac).toBe(17);
    expect(withoutIds((await read(http, gm.token, bram.templateId).expect(200)).body.items)).toEqual(potions);

    const reads = [
      updated,
      await asToken(http.get(`/api/dnd5e/entities/${bram.templateId}`), gm.token).expect(200),
      await asToken(http.post('/api/dnd5e/entities/batch'), gm.token).send({ entityIds: [bram.templateId] }).expect(200),
      await asToken(http.get('/api/dnd5e/entities/summary'), gm.token).expect(200),
      await mineById(player.token, bram.templateId).expect(200),
    ];
    for (const response of reads) {
      expect(JSON.stringify(response.body)).not.toContain('Potion of healing');
    }
  });

  test('inventory needs a signed-in user, and a malformed ID is a 400', async () => {
    const { http, gm, bram } = await setup();
    expect((await http.get(`/api/dnd5e/entities/${bram.templateId}/inventory`)).status).toBe(401);
    expect((await read(http, gm.token, Number.NaN)).status).toBe(400);
  });
});

test('players cannot edit or read tactical evidence, even through their own character or a live batch', async () => {
  const { http, gm, player, bram, ashes, mineById } = await setup();
  const id = bram.templateId;
  const base = '/api/dnd5e/entities';
  const url = base + '/' + id + '/catalog?campaignId=' + ashes.id;
  const data = { expectedRevision: 0, icon: { kind: 'manual', value: 'ttrpg:badger' },
    roles: { kind: 'manual', value: [{ role: 'Artillery', evidence: 'Secret shot' }] } };
  await asToken(http.patch(url), player.token).send(data).expect(403);
  await asToken(http.patch(url), gm.token).send(data).expect(200);
  const batch = await asToken(http.post(base + '/batch'), player.token).send({ entityIds: [id] }).expect(200);
  expect(batch.body).toMatchObject({ entities: [{ iconKey: 'ttrpg:badger' }] });
  const browse = await asToken(http.get(base + '/' + id + '?campaignId=' + ashes.id), player.token).expect(200);
  for (const response of [batch, browse, await mineById(player.token, id).expect(200)]) {
    expect(response.text).not.toMatch(/Secret shot|Artillery|"catalog"/);
  }
});
