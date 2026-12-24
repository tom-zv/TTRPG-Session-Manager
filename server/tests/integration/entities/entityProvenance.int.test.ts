import type { FiveEToolsMonster } from 'src/imports/5etools/convert/types.js';
import { statBlockHash, type CatalogReview } from "src/imports/5etools/catalogReview.js";
import { expect, test } from 'vitest';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { CreateEntityResponse, EntityOfficialResult } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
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
  expect(summary).toMatchObject({ imported: false, gm: { hidden: true, campaignIds: [campaign.id] } });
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
  expect(summary).toMatchObject({ imported: false, gm: { hidden: false } });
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

  // The run stops there and names the creature. The one after it is not attempted.
  const stopped = await import5eToolsEntities([frosty, goblin]);
  expect(stopped).toMatchObject({ total: 2, inserted: 0, failed: 1, stoppedAt: 'Frost Goblin|MM' });
  expect(stopped.results).toEqual([expect.objectContaining({ name: 'Frost Goblin', status: 'failed', error: expect.stringContaining('frostbitten') })]);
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

test('manual decisions survive official reset and repeat import independently of the stat block', async () => {
  const { send, get, importGoblin, importedId } = await setup();
  const id = await importedId();
  expect((await get(id)).catalog).toBeUndefined();
  const icon = { kind: 'manual', value: 'GiGoblinHead' };
  const roles = { kind: 'manual', value: [{ role: 'Skirmisher', evidence: 'Nimble Escape' }] };
  const save = (expectedRevision: number, fields: object) =>
    send('patch', `/${id}/catalog`, { expectedRevision, ...fields }).expect(200);
  await save(0, { icon });
  await save(1, { roles });
  expect(await get(id)).toMatchObject({ locallyEdited: false, catalog: { revision: 2, icon, roles } });
  await send('put', `/${id}`, { data: { hp: 25 } }).expect(200);
  await send('post', `/${id}/reset`).expect(200);
  await importGoblin({ revision: 'rev-1' });
  expect(await get(id)).toMatchObject({ hp: 7, locallyEdited: false, catalog: { revision: 2, icon, roles } });
  await save(2, { icon: { kind: 'clear' } });
  expect((await get(id)).catalog?.roles).toEqual(roles);
  await save(3, { roles: { kind: 'optOut' } });
  await importGoblin({ revision: 'rev-1' });
  expect((await get(id)).catalog).toEqual({ revision: 4, icon: { kind: 'clear' }, roles: { kind: 'optOut' } });
});

// Synthetic approvals from the disposable database only.
async function reviewedFixture(monster: FiveEToolsMonster & { name: string; source: string }, choices: Pick<CatalogReview, 'approvedIcon' | 'approvedRoles'>) {
  const { send, get, http, token, user } = await setup();
  const revision = 'edition-a';
  const { entityId: id } = (await import5eToolsEntities([monster], { revision })).results[0];
  if (!id) throw new Error('Missing fixture');
  const { official } = (await send('get', `/${id}/official`).expect(200)).body as EntityOfficialResult;
  const review: CatalogReview = {
    importKey: `${monster.name}|${monster.source}`.toLowerCase(), source: monster.source,
    importRevision: revision, statBlockHash: statBlockHash(official), ...choices,
  };
  const options = { revision, catalogReviews: new Map([[review.importKey, review]]) };
  const repeat = () => import5eToolsEntities([monster], options);
  const stored = async () => (await dnd5ePool.query<RowDataPacket[]>(
    'SELECT catalog FROM dnd5e.entities WHERE id = ?', [id]))[0][0].catalog as DnD5eEntityDetails['catalog'];
  return { id, send, get: () => get(id), http, token, user, review, options, repeat, stored };
}

/** What the row keeps of approved roles: the citation is only checked. */
const rolesOf = ({ approvedRoles = [] }: Pick<CatalogReview, 'approvedRoles'>) => approvedRoles.map(({ role, evidence }) => ({ role, evidence }));

const medusa = (source: string, attack: string) => ({
  name: 'Medusa', source, action: [{ name: attack, entries: ['Ranged attack.'] }],
});
const rays = medusa('XMM', 'Three rays');
const bow = medusa('MOT', 'Two longbow shots');
const artillery = (evidence: string) => ({ role: 'Artillery' as const, evidence, cites: evidence });
const rayChoices = { approvedIcon: 'GiMedusaHead', approvedRoles: [artillery('Three rays')] };

test('Medusas keep separate evidence and reject stale or cross-book approvals independently', async () => {
  const xmm = await reviewedFixture(rays, rayChoices);
  const mot = await reviewedFixture(bow, { ...rayChoices, approvedIcon: 'GiUnknownIcon', approvedRoles: [artillery('Two longbow shots')] });
  for (const row of [xmm, mot]) {
    await row.repeat();
    await row.repeat();
    expect(await row.stored()).toMatchObject({
      revision: 1, roles: { kind: 'suggested', value: rolesOf(row.review), statBlockHash: row.review.statBlockHash },
    });
    expect((await row.get()).catalog).toEqual(await row.stored());
  }
  expect((await mot.get()).iconKey).toBeUndefined();
  expect((await xmm.get()).iconKey).toBe('GiMedusaHead');
  mot.review.approvedIcon = 'GiMedusaHead';
  mot.review.approvedRoles = rayChoices.approvedRoles;
  await mot.repeat();
  expect(await mot.stored()).toEqual({ revision: 2, icon: expect.objectContaining({ value: 'GiMedusaHead' }) });

  await import5eToolsEntities([medusa('XMM', 'One ray')], xmm.options);
  expect(await xmm.stored()).toEqual({ revision: 2 });
  await xmm.repeat();
  await import5eToolsEntities([rays], { ...xmm.options, revision: 'edition-b' });
  expect(await xmm.stored()).toEqual({ revision: 4 });
  mot.review.source = 'XMM';
  await mot.repeat();
  expect(await mot.stored()).toEqual({ revision: 3 });
});

test('clear and opt-out survive fresh approvals, a renamed local edit, official refresh and force', async () => {
  const { id, get, send, repeat, stored, options, review } = await reviewedFixture(rays, rayChoices);
  await repeat();
  const icon = { kind: 'clear' };
  await send('patch', `/${id}/catalog`, { expectedRevision: 1, icon }).expect(200);
  review.approvedRoles = [{ role: 'Controller', evidence: 'Absent gaze', cites: 'Absent gaze' }];
  await repeat();
  expect(await stored()).toEqual({ revision: 3, icon });
  review.approvedRoles = rayChoices.approvedRoles;
  await repeat();
  expect((await get()).catalog).toMatchObject({ revision: 4, icon, roles: { value: rolesOf(rayChoices) } });
  await send('put', `/${id}`, { data: { name: 'Mask', source: 'MOT' } }).expect(200);
  await import5eToolsEntities([rays], { ...options, revision: 'edition-b' });
  expect(await get()).toMatchObject({ name: 'Mask', source: 'MOT', locallyEdited: true });
  expect(await stored()).toEqual({ revision: 5, icon });
  await import5eToolsEntities([rays], { ...options, force: true });
  expect(await stored()).toEqual({ revision: 5, icon });
  const roles = { kind: 'optOut' };
  await send('patch', `/${id}/catalog`, { expectedRevision: 5, roles }).expect(200);
  await repeat();
  expect((await get()).catalog).toEqual({ revision: 6, icon, roles });
});

test('Wolf abstains and an uploaded icon survives reapproval and withdrawal of defaults', async () => {
  const wolf = { name: 'Wolf', source: 'XMM' };
  const { id, http, token, repeat, get } = await reviewedFixture(wolf, { approvedIcon: 'GiWolfHead', approvedRoles: [] });
  await repeat();
  expect((await get()).catalog).toEqual({ revision: 1, icon: expect.objectContaining({ value: 'GiWolfHead' }) });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await asToken(http.patch(`${entitiesUrl}/${id}/catalog?revision=1`), token).set('Content-Type', 'image/png').send(png).expect(200);
  const saved = await get();
  expect(saved.iconKey).toMatch(/^upload:/);
  await repeat();
  await import5eToolsEntities([wolf]);
  expect((await get()).catalog).toEqual(saved.catalog);
  expect((await asToken(http.get(entitiesUrl + '/icons/' + saved.iconKey), token).expect(200)).body).toEqual(png);
});

test('manual roles outlast reviewed art and an edited duplicate never inherits the original approval', async () => {
  const { id, get, send, repeat, user, options } = await reviewedFixture(rays, rayChoices);
  const roles = { kind: 'manual', value: [{ role: 'Brute', evidence: 'GM choice' }] };
  await send('patch', `/${id}/catalog`, { expectedRevision: 0, roles }).expect(200);
  await repeat();
  expect((await get()).catalog).toMatchObject({ revision: 2, roles, icon: { value: 'GiMedusaHead' } });
  const campaign = await createCampaign(user, { members: [] });
  const copy = (await send('post', `/${id}/duplicate?campaignId=${campaign.id}`).expect(201)).body as CreateEntityResponse;
  const path = `/${copy.entity.templateId}?campaignId=${campaign.id}`;
  await send('put', path, { data: { hp: 42 } }).expect(200);
  await repeat();
  const { entity } = (await send('get', path).expect(200)).body as { entity: DnD5eEntityDetails };
  expect(entity).toMatchObject({ hp: 42, derivedFromId: id, imported: false });
  expect(entity.catalog).toBeUndefined();
  await import5eToolsEntities([rays], { revision: options.revision });
  expect((await get()).catalog).toEqual({ revision: 3, roles });
});

test('Priest support and Goblin Boss mobility use their own abilities and keep role priority', async () => {
  const priest = await reviewedFixture({
    name: 'Priest', source: 'XMM', bonus: [{ name: 'Divine Aid', entries: ['Heal an ally.'] }],
  }, { approvedRoles: [{ role: 'Support', evidence: 'Divine Aid', cites: 'Divine Aid' }] });
  const boss = await reviewedFixture({
    name: 'Goblin Boss', source: 'XMM',
    bonus: [{ name: 'Nimble Escape', entries: ['Disengage or Hide.'] }],
    trait: [{ name: 'Surprise Strike', entries: ['Extra damage from hiding.'] }],
    reaction: [{ name: 'Redirect Attack', entries: ['An ally takes the hit instead.'] }],
  }, { approvedRoles: [{ role: 'Skirmisher', evidence: 'Nimble Escape', cites: 'Nimble Escape' }, { role: 'Ambusher', evidence: 'Surprise Strike', cites: 'Surprise Strike' }] });
  for (const row of [priest, boss]) {
    await row.repeat();
    expect((await row.get()).catalog?.roles).toMatchObject({ kind: 'suggested', value: rolesOf(row.review) });
  }
  boss.review.approvedRoles = priest.review.approvedRoles;
  await boss.repeat();
  expect(await boss.stored()).toEqual({ revision: 2 });
});

async function expectStableApproval(row: Awaited<ReturnType<typeof reviewedFixture>>) {
  for (let pass = 0; pass < 2; pass++) {
    await row.repeat();
    expect(await row.stored()).toMatchObject({
      revision: 1,
      icon: { kind: 'suggested', value: row.review.approvedIcon },
      roles: { kind: 'suggested', value: rolesOf(row.review) },
    });
  }
}

test('a linked spell keeps an approval across repeats but changing its name or source withdraws both choices', async () => {
  await import5eToolsSpells([{
    name: 'Fireball', source: 'XPHB', level: 3, school: 'V', time: [{ number: 1, unit: 'action' }],
    range: { type: 'point', distance: { type: 'feet', amount: 150 } }, components: { v: true, s: true },
    duration: [{ type: 'instant' }], entries: ['A bright streak.'],
  }]);
  const caster = (spell: string) => ({
    name: 'Mage', source: 'XMM',
    spellcasting: [{ name: 'Spellcasting', ability: 'int', daily: { '2e': [`{@spell ${spell}}`] } }],
  });
  const row = await reviewedFixture(caster('Fireball|XPHB'), {
    approvedIcon: 'GiFireSpellCast', approvedRoles: [artillery('Fireball')],
  });
  expect((await row.get()).spellcasting?.[0].frequencyGroups?.[0].spells[0].spellId).toBeGreaterThan(0);
  await expectStableApproval(row);
  await import5eToolsEntities([caster('Lightning Bolt|XPHB')], row.options);
  expect(await row.stored()).toEqual({ revision: 2 });
  await row.repeat();
  expect(await row.stored()).toMatchObject({ revision: 3, icon: {}, roles: {} });
  await import5eToolsEntities([caster('Fireball|PHB')], row.options);
  expect(await row.stored()).toEqual({ revision: 4 });
});

test('alphabetizing senses keeps approvals but a changed sense range withdraws them', async () => {
  const monster = { ...rays, senses: ['truesight 60 ft.', 'darkvision 120 ft.'] };
  const row = await reviewedFixture(monster, rayChoices);
  await expectStableApproval(row);
  await import5eToolsEntities([{ ...monster, senses: ['truesight 30 ft.', 'darkvision 120 ft.'] }], row.options);
  expect(await row.stored()).toEqual({ revision: 2 });
});

test('a GM portrait retained by official reset survives reviewed reimports', async () => {
  const row = await reviewedFixture(rays, rayChoices);
  const imageUrl = '/images/gm.png';
  await row.send('put', `/${row.id}`, { data: { imageUrl } }).expect(200);
  await row.send('post', `/${row.id}/reset`).expect(200);
  expect(await row.get()).toMatchObject({ imageUrl, locallyEdited: false });
  await expectStableApproval(row);
  expect((await row.get()).imageUrl).toBe(imageUrl);
});
