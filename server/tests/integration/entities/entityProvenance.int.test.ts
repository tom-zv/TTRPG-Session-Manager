import { expect, test } from 'vitest';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { CreateEntityResponse, EntityOfficialResult } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsEntities } from 'src/services/5etools/5eToolsEntityImportService.js';
import type { RowDataPacket } from 'mysql2/promise';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const entitiesUrl = '/api/dnd5e/entities';
const goblin = { name: 'Storm Goblin', source: 'MM', page: 166, hp: { average: 7, formula: '2d6' } };

async function setup() {
  const http = createHttpAgent();
  const { token, user } = await createGm();
  const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: unknown) => {
    const request = asToken(http[method](`${entitiesUrl}${path}`), token);
    return body === undefined ? request : request.send(body as object);
  };
  const get = async (id: number) => ((await send('get', `/${id}`).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  const summaries = async () => ((await send('get', '/summary').expect(200)).body as { entities: DnD5eEntitySummary[] }).entities;
  const importGoblin = async (options: { force?: boolean; revision?: string } = {}, monster = goblin) =>
    (await import5eToolsEntities([monster], options)).results[0];
  const importedId = async () => {
    const result = await importGoblin({ revision: 'rev-1' });
    if (result.entityId === undefined) throw new Error('The test monster was not imported.');
    return result.entityId;
  };
  return { http, token, user, send, get, summaries, importGoblin, importedId };
}

test('resetting an edited imported entity restores the official version and leaves role and settings alone', async () => {
  const { send, get, importedId } = await setup();
  const id = await importedId();
  await send('put', `/${id}`, { data: { hp: 99, name: 'Custom Goblin', role: 'npc', traits: [{ name: 'Mine', description: 'Mine.' }] } }).expect(200);
  expect(await get(id)).toMatchObject({ origin: 'edited', locallyEdited: true, role: 'npc', hp: 99 });

  const official = (await send('get', `/${id}/official`).expect(200)).body as EntityOfficialResult;
  expect(official.official).toMatchObject({ name: 'Storm Goblin', hp: 7, source: 'MM', traits: [] });
  expect(official.official).not.toHaveProperty('role');
  expect(official.official).not.toHaveProperty('settings');

  const reset = await send('post', `/${id}/reset`).expect(200);
  expect((reset.body as { entity: DnD5eEntityDetails }).entity).toMatchObject({
    name: 'Storm Goblin', hp: 7, origin: 'imported', locallyEdited: false, role: 'npc', traits: [],
  });
  expect(await get(id)).toMatchObject({ origin: 'imported', hp: 7, role: 'npc' });
});

test('a forced import refreshes the stat block but keeps the GM-set role (X3)', async () => {
  const { send, get, importGoblin, importedId } = await setup();
  const id = await importedId();
  await send('put', `/${id}`, { data: { role: 'npc', hp: 50 } }).expect(200);

  const result = await importGoblin({ force: true, revision: 'rev-2' }, { ...goblin, hp: { average: 11, formula: '3d6 + 1' } });
  expect(result).toMatchObject({ status: 'updated', entityId: id });
  expect(await get(id)).toMatchObject({ hp: 11, role: 'npc', origin: 'imported', importRevision: 'rev-2' });
});

test('an import refreshes the official version of an edited entity without touching the live row', async () => {
  const { send, get, importGoblin, importedId } = await setup();
  const id = await importedId();
  await send('put', `/${id}`, { data: { hp: 50 } }).expect(200);

  expect(await importGoblin({ revision: 'rev-3' }, { ...goblin, hp: { average: 12, formula: '3d6 + 2' } }))
    .toMatchObject({ status: 'skipped', entityId: id });
  expect(await get(id)).toMatchObject({ hp: 50, importRevision: 'rev-3' });
  const official = (await send('get', `/${id}/official`).expect(200)).body as EntityOfficialResult;
  expect(official.official).toMatchObject({ hp: 12 });
  expect((await send('post', `/${id}/reset`).expect(200)).body).toMatchObject({ entity: { hp: 12, origin: 'imported' } });
});

test('a deleted imported entity leaves lists and reads, and a re-import does not bring it back', async () => {
  const { send, summaries, importGoblin, importedId } = await setup();
  const id = await importedId();
  expect((await summaries()).map(entity => entity.templateId)).toContain(id);

  await send('delete', `/${id}`).expect(200);
  expect((await summaries()).map(entity => entity.templateId)).not.toContain(id);
  await send('get', `/${id}`).expect(404);
  await send('put', `/${id}`, { data: { hp: 3 } }).expect(404);
  await send('post', `/${id}/reset`).expect(404);
  await send('delete', `/${id}`).expect(404);

  expect(await importGoblin({ force: true })).toMatchObject({ status: 'skipped', entityId: id, reason: 'deleted in the app' });
  expect((await summaries()).map(entity => entity.templateId)).not.toContain(id);
  const [[row]] = await dnd5ePool.query<import('mysql2/promise').RowDataPacket[]>(
    'SELECT deleted_at IS NOT NULL AS deleted, official IS NOT NULL AS has_official FROM dnd5e.entities WHERE id = ?', [id],
  );
  expect(row).toMatchObject({ deleted: 1, has_official: 1 });
});

test('a duplicate is a hidden homebrew copy that names its original', async () => {
  const { http, token, user, send, get, importedId } = await setup();
  const id = await importedId();
  const campaign = await createCampaign(user, { members: [] });

  const copy = await send('post', `/${id}/duplicate?campaignId=${campaign.id}`, { source: 'Circle' }).expect(201);
  const { entity, summary } = copy.body as CreateEntityResponse;
  expect(entity).toMatchObject({
    name: 'Storm Goblin (copy)', source: 'Circle', origin: 'homebrew', imported: false, derivedFromId: id, hp: 7,
  });
  expect(summary).toMatchObject({ origin: 'homebrew', gm: { hidden: true, campaignIds: [campaign.id] } });
  expect(await get(entity.templateId)).toMatchObject({ derivedFromId: id });
  const sources = (await asToken(http.get('/api/dnd5e/sources'), token).expect(200)).body as { sources: Array<{ code: string; kind: string }> };
  expect(sources.sources).toContainEqual(expect.objectContaining({ code: 'Circle', kind: 'homebrew' }));

  // Homebrew has no official version.
  await send('get', `/${entity.templateId}/official?campaignId=${campaign.id}`).expect(409);
  await send('post', `/${entity.templateId}/reset?campaignId=${campaign.id}`).expect(409);
  // A copy of a deleted original is not offered, and the copy survives deleting the original.
  await send('delete', `/${id}`).expect(200);
  await send('post', `/${id}/duplicate`).expect(404);
  expect(await get(entity.templateId)).toMatchObject({ derivedFromId: id });
});

test('a duplicate draft saved as a full create input is that new entity and names its original, which a create body cannot', async () => {
  const { http, user, send, get, importedId } = await setup();
  const id = await importedId();
  const shared = { campaignIds: null, hidden: false };
  const derivedFrom = async (entityId: number) =>
    (await dnd5ePool.query<RowDataPacket[]>('SELECT derived_from_id FROM dnd5e.entities WHERE id = ?', [entityId]))[0][0]?.derived_from_id as number | null;

  const draft = { data: { name: 'Rune Goblin', source: 'IRONVALE', hp: 12 }, placement: shared };
  const { entity, summary } = (await send('post', `/${id}/duplicate`, draft).expect(201)).body as CreateEntityResponse;
  // The input's stat block and placement, not the original's (hp 7) or a short duplicate's (hidden).
  expect(entity).toMatchObject({ name: 'Rune Goblin', source: 'IRONVALE', hp: 12, origin: 'homebrew', derivedFromId: id });
  expect(summary).toMatchObject({ origin: 'homebrew', gm: { hidden: false } });
  expect(await get(entity.templateId)).toMatchObject({ derivedFromId: id });

  await send('post', `/${id}/duplicate`, { ...draft, data: { name: '' } }).expect(400);
  const [[{ copies }]] = await dnd5ePool.query<RowDataPacket[]>('SELECT COUNT(*) AS copies FROM dnd5e.entities WHERE derived_from_id = ?', [id]);
  expect(copies).toBe(1);

  // A create body cannot name an original.
  const plain = (await send('post', '', { data: { name: 'Plain Goblin', derivedFromId: id }, placement: shared, derivedFromId: id })
    .expect(201)).body as CreateEntityResponse;
  expect(plain.entity).not.toHaveProperty('derivedFromId');
  expect(await derivedFrom(plain.insertId)).toBeNull();

  // Only a GM who can read the original, and never a player character.
  const player = await createPlayer();
  await asToken(http.post(`${entitiesUrl}/${id}/duplicate`), player.token).send(draft).expect(403);
  const [here, there] = [await createCampaign(user), await createCampaign(user)];
  const secret = (await send('post', `?campaignId=${here.id}`, { data: { name: 'Secret Goblin' }, placement: { campaignIds: [here.id], hidden: false } })
    .expect(201)).body as CreateEntityResponse;
  await send('post', `/${secret.insertId}/duplicate?campaignId=${there.id}`, { data: { name: 'Leaked Goblin' }, placement: { campaignIds: [there.id], hidden: false } })
    .expect(404);
  const hero = (await send('post', '', { data: { name: 'Hero', role: 'pc' }, placement: shared }).expect(201)).body as CreateEntityResponse;
  await send('post', `/${hero.insertId}/duplicate`, { data: { name: 'Hero Copy' }, placement: shared }).expect(400);
  const [[{ strays }]] = await dnd5ePool.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS strays FROM core.entities WHERE name IN ('Leaked Goblin', 'Hero Copy')");
  expect(strays).toBe(0);
});

test('a player character cannot be duplicated', async () => {
  const { send } = await setup();
  const created = await send('post', '', { data: { name: 'Hero', role: 'pc' }, placement: { campaignIds: null, hidden: false } }).expect(201);
  const refused = await send('post', `/${(created.body as CreateEntityResponse).insertId}/duplicate`).expect(400);
  expect(refused.body).toMatchObject({ message: 'A player character cannot be duplicated.' });
});

test('damage types, sizes and conditions come from the vocabulary', async () => {
  const { http, token, send } = await setup();
  const term = (kind: string, code: string) => asToken(http.post(`/api/dnd5e/vocabulary/${kind}/${code}`), token).send({ label: code });
  const create = (data: object) => send('post', '', { data: { name: 'Echo', ...data }, placement: { campaignIds: null, hidden: false } });

  const sonic = { resistances: [{ damageType: 'sonic' }] };
  const refused = await create(sonic).expect(400);
  expect((refused.body as { details: Array<{ path: string }> }).details.map(issue => issue.path)).toContain('resistances.0.damageType');
  await create({ size: 'colossal' }).expect(400);
  await create({ conditionImmunities: [{ conditionName: 'bewitched' }] }).expect(400);

  await term('damageType', 'sonic').expect(201);
  await term('creatureSize', 'colossal').expect(201);
  await term('condition', 'bewitched').expect(201);
  const created = await create({ ...sonic, size: 'colossal', conditionImmunities: [{ conditionName: 'Bewitched' }] }).expect(201);
  expect((created.body as CreateEntityResponse).entity).toMatchObject({
    size: 'colossal', resistances: [{ damageType: 'sonic' }], conditionImmunities: [{ conditionName: 'bewitched' }],
  });

  for (const [kind, code] of [['damageType', 'sonic'], ['creatureSize', 'colossal'], ['condition', 'bewitched']]) {
    const refusal = await asToken(http.delete(`/api/dnd5e/vocabulary/${kind}/${code}`), token).expect(409);
    expect(refusal.body).toMatchObject({ count: 1 });
  }
});

test('a write that names a new source registers it as a homebrew source', async () => {
  const { http, token, send, get } = await setup();
  const created = await send('post', '', { data: { name: 'Orrery', source: 'Brine' }, placement: { campaignIds: null, hidden: false } }).expect(201);
  const id = (created.body as CreateEntityResponse).insertId;
  await send('put', `/${id}`, { data: { source: 'Salt' } }).expect(200);
  expect(await get(id)).toMatchObject({ source: 'Salt' });
  const sources = (await asToken(http.get('/api/dnd5e/sources'), token).expect(200)).body as { sources: Array<{ code: string }> };
  expect(sources.sources.map(source => source.code)).toEqual(expect.arrayContaining(['Brine', 'Salt']));
  await send('put', `/${id}`, { data: { source: 'x'.repeat(33) } }).expect(400);
});

test('an imported monster with an unknown condition, size or damage type fails until the term is added', async () => {
  const { http, token, send } = await setup();
  const term = (kind: string, code: string) => asToken(http.post(`/api/dnd5e/vocabulary/${kind}/${code}`), token).send({ label: code });
  const frosty = { ...goblin, name: 'Frost Goblin', conditionImmune: ['frostbitten'] };

  await expect(import5eToolsEntities([frosty])).rejects.toThrow(/frostbitten/);
  const tolerated = await import5eToolsEntities([frosty], { continueOnError: true });
  expect(tolerated).toMatchObject({ inserted: 0, failed: 1 });
  expect(tolerated.results[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('condition "frostbitten"') });
  const listed = async () => ((await send('get', '/summary').expect(200)).body as { entities: DnD5eEntitySummary[] }).entities;
  expect((await listed()).map(entity => entity.name)).not.toContain('Frost Goblin');

  await term('condition', 'frostbitten').expect(201);
  const accepted = await import5eToolsEntities([frosty]);
  expect(accepted).toMatchObject({ inserted: 1, failed: 0 });
  expect((await listed()).map(entity => entity.name)).toContain('Frost Goblin');
});

test('a soft-deleted entity answers 404 on its secondary endpoints and keeps its stored row', async () => {
  const { send } = await setup();
  const created = await send('post', '', {
    data: { name: 'Mayor Hale', role: 'npc', settings: { compendium: { featured: true } } },
    placement: { campaignIds: null, hidden: false },
  }).expect(201);
  const id = (created.body as CreateEntityResponse).insertId;
  const user = await createGm();
  await send('put', `/${id}/inventory`, { items: [{ name: 'Rope', quantity: 1 }] }).expect(200);

  const stored = async () => {
    const [[row]] = await dnd5ePool.query<import('mysql2/promise').RowDataPacket[]>(
      `SELECT c.availability, c.is_hidden, e.settings, e.inventory, e.inventory_revision,
              (SELECT COUNT(*) FROM core.user_entities WHERE entity_id = c.id) AS controllers,
              (SELECT COUNT(*) FROM core.entity_campaigns WHERE entity_id = c.id) AS campaign_rows
       FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id WHERE c.id = ?`, [id],
    );
    return row;
  };
  await send('delete', `/${id}`).expect(200);
  const before = await stored();

  await send('put', `/${id}/campaigns`, { campaignIds: null }).expect(404);
  await send('put', `/${id}/visibility`, { scope: 'library', hidden: true }).expect(404);
  await send('patch', `/${id}/settings`, { compendium: { featured: false } }).expect(404);
  await send('put', `/${id}/controllers`, { userIds: [user.user.id] }).expect(404);
  await send('get', `/${id}/inventory`).expect(404);
  await send('put', `/${id}/inventory`, { items: [{ name: 'Gold', quantity: 5 }], expectedRevision: 1 }).expect(404);
  await send('post', `/${id}/inventory/items`, { itemId: 1, quantity: 5 }).expect(404);

  expect(await stored()).toEqual(before);
});
