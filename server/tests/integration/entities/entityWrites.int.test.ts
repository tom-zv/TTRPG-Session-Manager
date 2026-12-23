import type { EntityControllers } from 'shared/domain/encounters/coreEntity.js';
import type { RowDataPacket } from 'mysql2';
import { expect, test, vi } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { CreateEntityRequest } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { corePool, withTransaction } from 'src/db.js';
import { createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const entitiesUrl = '/api/dnd5e/entities';

async function setup() {
  const http = createHttpAgent();
  const { token } = await createGm();
  const post = (data: unknown) => asToken(http.post(entitiesUrl), token).send({ data, placement: { campaignIds: null, hidden: false } });
  const put = (id: number, data: unknown) => asToken(http.put(`${entitiesUrl}/${id}`), token).send({ data });
  const get = (id: number) => asToken(http.get(`${entitiesUrl}/${id}`), token);
  const create = async (data: Pick<CreateEntityRequest, 'name'> & Partial<CreateEntityRequest>) => {
    const response = await post(data).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity;
  };
  const assign = (id: number, userId: number) =>
    asToken(http.put(`${entitiesUrl}/${id}/controllers`), token).send({ userIds: [userId] });
  return { post, put, get, create, assign };
}

test('concurrent assignments on one PC return distinct revisions and a template edit cannot reset them', async () => {
  const { create, assign, get, put } = await setup();
  const pc = await create({ name: 'Bram', role: 'pc' });
  const players = await Promise.all([createPlayer(), createPlayer()]);
  const writes = await Promise.all(players.map(async ({ user }) => {
    const response = await assign(pc.templateId, user.id).expect(200);
    expect(response.body).toMatchObject({ controllerUserIds: [user.id] });
    return response.body as EntityControllers;
  }));
  writes.sort((a, b) => a.controllerRevision - b.controllerRevision);
  expect(writes.map(write => write.controllerRevision)).toEqual([1, 2]);
  await put(pc.templateId, { ...pc, controllerRevision: 99, controllerUserIds: [] }).expect(200);
  expect((await get(pc.templateId).expect(200)).body).toMatchObject({ entity: writes[1] });
});

test('assigning controllers to two different PCs at once saves both assignments', async () => {
  const { create, assign, get } = await setup();
  const bram = await create({ name: 'Bram', role: 'pc' });
  const aria = await create({ name: 'Aria', role: 'pc' });
  const [first, second] = await Promise.all([createPlayer(), createPlayer()]);

  // Hold the foreign key checks so both replacements delete from the empty table before either inserts.
  const writes: Promise<number>[] = [];
  try {
    await withTransaction(corePool, async blocker => {
      await blocker.execute('SELECT id FROM core.users WHERE id IN (?, ?) FOR UPDATE', [first.user.id, second.user.id]);
      writes.push(
        assign(bram.templateId, first.user.id).then(response => response.status),
        assign(aria.templateId, second.user.id).then(response => response.status),
      );
      await vi.waitFor(async () => {
        const [waits] = await blocker.query<RowDataPacket[]>(
          `SELECT DISTINCT w.REQUESTING_ENGINE_TRANSACTION_ID FROM performance_schema.data_lock_waits w
           JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
           WHERE l.OBJECT_SCHEMA = 'core' AND l.OBJECT_NAME = 'users'`,
        );
        expect(waits).toHaveLength(2);
      }, { timeout: 3000 });
    });
  } finally {
    // Drain both requests after releasing the locks even if the wait times out.
    await Promise.allSettled(writes);
  }

  expect(await Promise.all(writes)).toEqual([200, 200]);
  expect((await get(bram.templateId).expect(200)).body).toMatchObject({ entity: { controllerUserIds: [first.user.id] } });
  expect((await get(aria.templateId).expect(200)).body).toMatchObject({ entity: { controllerUserIds: [second.user.id] } });
});

test('POST and PUT return field issues for malformed writes and leave stored data intact', async () => {
  const { post, put, get, create } = await setup();
  const invalid = await post({ name: ' ', traits: {} }).expect(400);
  expect(invalid.body).toMatchObject({
    details: expect.arrayContaining([
      { path: 'name', message: expect.any(String) },
      { path: 'traits', message: expect.any(String) },
    ]),
  });
  const missing = await post(undefined).expect(400);
  expect(missing.body).toMatchObject({
    details: [{ path: '', message: expect.any(String) }],
  });

  const entity = await create({ name: 'Storm Herald' });
  const response = await put(entity.templateId, {
    name: 'Invalid rename',
    actions: [{ name: 'x'.repeat(256), description: 'The strike lands.', actionType: 'action' }],
    settings: { party: { member: 'yes' } },
  }).expect(400);
  expect(response.body).toMatchObject({
    details: expect.arrayContaining([
      { path: 'actions.0.name', message: expect.any(String) },
      { path: 'settings', message: expect.any(String) },
    ]),
  });
  const after = await get(entity.templateId).expect(200);
  expect(after.body).toMatchObject({ entity: { name: 'Storm Herald', actions: [] } });
});

test('both a detail read and a template update return 404 for a missing entity', async () => {
  const { get, put } = await setup();
  const detail = await get(999_999).expect(404);
  const update = await put(999_999, { name: 'Missing entity' }).expect(404);
  expect(detail.body).toMatchObject({ message: expect.any(String) });
  expect(update.body).toEqual(detail.body);
});

test('a partial PUT keeps omitted child collections and can clear a nullable scalar', async () => {
  const { create, put, get } = await setup();
  const entity = await create({
    name: 'Storm Herald',
    passivePerception: 12,
    senses: [' Darkvision 60 ft. ', 'DARKVISION 60 FT.'],
    traits: [{ name: 'Storm Shield', description: 'The winds shield the herald.' }],
    resistances: [{ damageType: 'lightning' }],
    immunities: [{ damageType: 'thunder' }],
    vulnerabilities: [{ damageType: 'fire' }],
    conditionImmunities: [{ conditionName: 'frightened' }],
    actions: [{ name: 'Strike', description: 'The strike lands.', actionType: 'action' }],
    spellcasting: [{ name: 'Magic', descriptions: [], frequencyGroups: [{
      frequency: 'will', spells: [{ name: 'Guidance' }],
    }] }],
  });

  const changed = await put(entity.templateId, { name: '  Gale Herald  ', passivePerception: null }).expect(200);
  expect(changed.body).toEqual({
    entity: { ...entity, name: 'Gale Herald', passivePerception: null }, renamed: expect.objectContaining({ total: 0 }),
  });
  const after = await get(entity.templateId).expect(200);
  expect(after.body).toEqual({ entity: changed.body.entity });
  expect(after.body).toMatchObject({ entity: { senses: ['Darkvision 60 ft.'] } });
});

test('a full PUT replaces child rows and can clear a collection without changing the entity ID', async () => {
  const { create, put, get } = await setup();
  const entity = await create({
    name: 'Storm Herald',
    traits: [{ name: 'Storm Shield', description: 'The winds shield the herald.' }],
    actions: [{ name: 'Strike', description: 'The strike lands.', actionType: 'action' }],
  });
  const updated = await put(entity.templateId, {
    ...entity,
    traits: [],
    actions: [{ name: 'Gust', description: '  The target is pushed. ', actionType: 'reaction' }],
  }).expect(200);

  const after = await get(entity.templateId).expect(200);
  expect(after.body).toEqual(updated.body);
  expect(after.body).toMatchObject({ entity: {
    templateId: entity.templateId,
    name: 'Storm Herald',
    traits: [],
    actions: [{ name: 'Gust', description: 'The target is pushed.', actionType: 'reaction' }],
  } });

  await put(entity.templateId, { actions: [] }).expect(200);
  const cleared = await get(entity.templateId).expect(200);
  expect(cleared.body).toMatchObject({ entity: { name: 'Storm Herald', actions: [] } });
});

test('a full monster re-import still removes traits and senses absent from the upstream record', async () => {
  const { get } = await setup();
  const monster = { name: 'Storm Herald', source: 'MM' };
  const imported = await import5eToolsEntities([{
    ...monster,
    senses: ['darkvision 60 ft.'],
    trait: [{ name: 'Storm Shield', entries: ['The winds shield the herald.'] }],
  }]);
  const id = imported.results[0].entityId;
  if (id === undefined) throw new Error('The test monster was not imported.');
  const before = await get(id).expect(200);
  expect(before.body).toMatchObject({ entity: { traits: [{ name: 'Storm Shield' }], senses: ['darkvision 60 ft.'] } });

  const replaced = await import5eToolsEntities([monster]);
  expect(replaced.results[0]).toMatchObject({ status: 'updated', entityId: id });
  const after = await get(id).expect(200);
  expect(after.body).toMatchObject({ entity: { traits: [], senses: [] } });
});

test('an entity whose speeds were cleared can echo its read snapshot back in a PUT', async () => {
  const { post, put, get } = await setup();
  const created = await post({ name: 'Storm Herald', speeds: null }).expect(201);
  const entity = (created.body as { entity: DnD5eEntityDetails }).entity;
  expect(entity.speeds).toEqual({ walk: 30 });

  await put(entity.templateId, { speeds: null }).expect(200);
  const legacy = await get(entity.templateId).expect(200);
  const snapshot = (legacy.body as { entity: DnD5eEntityDetails }).entity;
  expect(snapshot.speeds).toBeNull();

  const renamed = await put(entity.templateId, { ...snapshot, name: 'Gale Herald' }).expect(200);
  expect(renamed.body).toEqual({ entity: { ...snapshot, name: 'Gale Herald' }, renamed: expect.objectContaining({ total: 0 }) });
  const after = await get(entity.templateId).expect(200);
  expect(after.body).toEqual({ entity: renamed.body.entity });
});

test('a sense with an unpaired surrogate is rejected at its path before it reaches MySQL', async () => {
  const { post, create } = await setup();
  const rejected = await post({ name: 'Storm Herald', senses: ['\ud800', '�'] }).expect(400);
  expect(rejected.body).toMatchObject({ details: [{ path: 'senses.0', message: expect.any(String) }] });

  const entity = await create({ name: 'Storm Herald', senses: ['Ténèbres 😀 60 ft.', 'TÉNÈBRES 😀 60 FT.', '�'] });
  expect(entity.senses).toEqual(expect.arrayContaining(['Ténèbres 😀 60 ft.', '�']));
  expect(entity.senses).toHaveLength(2);
});

test('catalog saves reject malformed choices and stale edits, keeping a valid upload through refusals', async () => {
  const { create, get } = await setup();
  const pc = await create({ name: 'Bram', role: 'pc' });
  const http = createHttpAgent();
  const { token } = await createGm();
  const url = `${entitiesUrl}/${pc.templateId}/catalog`;
  const patch = (changes: object) => asToken(http.patch(url), token).send({ expectedRevision: 0, ...changes });
  const role = { role: 'Support', evidence: 'Healing word' };
  for (const value of [[], [role, role], [{ ...role, evidence: ' ' }], [{ ...role, role: 'Boss' }], [role, role, role]]) {
    await patch({ roles: { kind: 'manual', value } }).expect(400);
  }
  for (const value of ['GiNotARealIcon', 'https://invalid.test/foo', 'upload:1234']) {
    await patch({ icon: { kind: 'manual', value } }).expect(400);
  }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const upload = (revision: number, bytes: Buffer) => asToken(http.patch(url + '?revision=' + revision), token)
    .set('Content-Type', 'image/png').send(bytes);
  const saved = (await upload(0, png).expect(200)).body as { entity: DnD5eEntityDetails };
  expect(saved.entity.iconKey).toMatch(/^upload:/);
  await patch({ icon: { kind: 'clear' } }).expect(409);
  await upload(0, png).expect(409);
  await upload(1, Buffer.from('<svg/>')).expect(400);
  await upload(1, png.subarray(0, 36)).expect(400);
  await upload(1, Buffer.alloc(512 * 1024 + 1)).expect(413);
  await patch({ expectedRevision: 1, roles: { kind: 'manual', value: [role] } }).expect(200);
  expect((await get(pc.templateId)).body).toMatchObject({ entity: { role: 'pc', iconKey: saved.entity.iconKey } });
  const image = () => asToken(http.get(entitiesUrl + '/icons/' + saved.entity.iconKey), token).set('Accept-Encoding', 'br, gzip');
  const result = await image().expect(200).expect('Content-Type', /image\/png/);
  expect(result.body).toEqual(png);
  await patch({ expectedRevision: 2, icon: { kind: 'clear' } }).expect(200);
  await image().expect(404);
});
