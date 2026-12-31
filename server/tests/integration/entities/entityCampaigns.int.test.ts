import { confirmation } from "../../fixtures/lifecycle.js";
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import { defaultPlacement, type CompendiumPlacement } from 'shared/domain/compendiumScope.js';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { CreateEntityResponse, EntityProvenanceField, EntityScopeResult } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import type { EntityRef, EntityResolveResult } from 'shared/domain/dnd5e/references.js';
import { corePool } from '../../../src/db.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';

type NewEntity = Omit<DnD5eEntityDetails, 'templateId' | 'createdAt' | EntityProvenanceField>;

const sheet = (name: string, patch: Partial<NewEntity> = {}): NewEntity => ({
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

// In every campaign and shown, as the catalog was before campaigns.
const SHARED: CompendiumPlacement = { campaignIds: null, hidden: false };
const path = '/api/dnd5e/entities';

// Ann is in Ashes, Brine and Coast; Ben in Ashes only. Ann runs Wren, a PC in the Ashes party.
async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const ann = await createPlayer();
  const ben = await createPlayer();
  const ashes = await createCampaign(gm.user, { name: 'Ashes', members: [ann.user, ben.user] });
  const brine = await createCampaign(gm.user, { name: 'Brine', members: [ann.user] });
  const coast = await createCampaign(gm.user, { name: 'Coast', members: [ann.user] });
  const at = (campaignId: number | null, route = '') => `${path}${route}${campaignId === null ? '' : `?campaignId=${campaignId}`}`;

  const createIn = (campaignId: number | null, entity: NewEntity, placement: unknown = SHARED) =>
    asToken(http.post(at(campaignId)), gm.token).send({ data: entity, placement });
  const create = async (entity: NewEntity, placement: CompendiumPlacement = SHARED, campaignId: number | null = null) =>
    ((await createIn(campaignId, entity, placement).expect(201)).body as CreateEntityResponse);
  const summaries = async (token: string, campaignId: number | null) =>
    ((await asToken(http.get(at(campaignId, '/summary')), token).expect(200)).body as { entities: DnD5eEntitySummary[] }).entities;
  const names = async (token: string, campaignId: number | null) => (await summaries(token, campaignId)).map(entity => entity.name);
  const gmState = async (campaignId: number | null, id: number) =>
    (await summaries(gm.token, campaignId)).find(entity => entity.templateId === id)?.gm;
  const detail = (token: string, campaignId: number | null, id: number) => asToken(http.get(at(campaignId, `/${id}`)), token);
  const setVisibility = (id: number, campaignId: number | null, body: object) =>
    asToken(http.put(at(campaignId, `/${id}/visibility`)), gm.token).send(body);
  const setCampaigns = (id: number, campaignId: number | null, campaignIds: number[] | null) =>
    asToken(http.put(at(campaignId, `/${id}/campaigns`)), gm.token).send({ campaignIds });

  const goblin = (await create(sheet('Goblin', { cr: '1/4', creatureType: 'humanoid' }))).entity;
  const mayor = (await create(sheet('Mayor Hale', { role: 'npc', settings: { compendium: { featured: true } } }))).entity;
  const wren = (await create(sheet('Wren', { role: 'pc', hp: 30 }))).entity;
  await asToken(http.put(`${path}/${wren.templateId}/controllers`), gm.token).send({ userIds: [ann.user.id] }).expect(200);
  await asToken(http.put(`/api/campaigns/${ashes.id}/party/${wren.templateId}`), gm.token).expect(200);

  return {
    http, gm, ann, ben, ashes, brine, coast, at, goblin, mayor, wren,
    createIn, create, summaries, names, gmState, detail, setVisibility, setCampaigns,
  };
}

describe('entity campaign scope', () => {
  test('players browse in a campaign they belong to, read reference sheets, and get no GM state', async () => {
    const { http, gm, ann, ben, brine, at, mayor, wren, summaries, detail } = await setup();
    await asToken(http.get(`${path}/summary`), ann.token).expect(400);
    await asToken(http.get(`${path}/${mayor.templateId}`), ann.token).expect(400);
    await asToken(http.get(at(brine.id, '/summary')), ben.token).expect(404);
    await asToken(http.get(at(999999, '/summary')), gm.token).expect(404);
    await asToken(http.get(`${path}/summary?campaignId=abc`), gm.token).expect(400);

    const listed = await summaries(ann.token, brine.id);
    expect(listed.map(entity => entity.name)).toEqual(['Goblin', 'Mayor Hale', 'Wren']);
    expect(listed.every(entity => entity.gm === undefined)).toBe(true);

    // The reference sheet leaves out the GM's settings and who runs the entity; the GM's template has them.
    const reference = (await detail(ann.token, brine.id, wren.templateId).expect(200)).body as { entity: DnD5eEntityDetails };
    expect(reference.entity).toMatchObject({ templateId: wren.templateId, name: 'Wren', role: 'pc', hp: 30 });
    expect(reference.entity.controllerUserIds).toBeUndefined();
    expect(reference.entity.controllerRevision).toBeUndefined();
    expect((await detail(ann.token, brine.id, mayor.templateId).expect(200)).body.entity.settings).toBeUndefined();
    const template = (await detail(gm.token, null, wren.templateId).expect(200)).body as { entity: DnD5eEntityDetails };
    expect(template.entity.controllerUserIds).toEqual([ann.user.id]);
    expect(template.entity.controllerRevision).toBe(1);
  });

  test('a shared entity revealed in one campaign and hidden in another changes the list and sheet there only', async () => {
    const { ann, gm, ashes, brine, coast, goblin, mayor, names, gmState, detail, setVisibility } = await setup();
    await setVisibility(mayor.templateId, null, { scope: 'library', hidden: true }).expect(200);
    const revealed = (await setVisibility(mayor.templateId, ashes.id, { scope: 'campaign', hidden: false }).expect(200)).body as EntityScopeResult;
    expect(revealed.entity).toMatchObject({ templateId: mayor.templateId, gm: { hidden: false, libraryHidden: true, overridden: true } });
    await setVisibility(goblin.templateId, brine.id, { scope: 'campaign', hidden: true }).expect(200);

    expect(await names(ann.token, ashes.id)).toEqual(['Goblin', 'Mayor Hale', 'Wren']);
    expect(await names(ann.token, brine.id)).toEqual(['Wren']);
    expect(await names(ann.token, coast.id)).toEqual(['Goblin', 'Wren']);
    await detail(ann.token, ashes.id, mayor.templateId).expect(200);
    const hidden = await detail(ann.token, brine.id, mayor.templateId).expect(404);
    // Hidden reads like missing.
    expect(hidden.body).toEqual((await detail(ann.token, brine.id, 999999).expect(404)).body);
    await detail(ann.token, brine.id, goblin.templateId).expect(404);

    // The GM sees every entity there, marked as that campaign sees it; the library keeps the defaults.
    expect(await names(gm.token, brine.id)).toEqual(['Goblin', 'Mayor Hale', 'Wren']);
    expect(await gmState(brine.id, goblin.templateId)).toEqual({ hidden: true, libraryHidden: false, overridden: true });
    expect(await gmState(null, mayor.templateId)).toEqual({ hidden: true, libraryHidden: true });

    // Clearing the override follows the library default again.
    await setVisibility(mayor.templateId, ashes.id, { scope: 'campaign', hidden: null }).expect(200);
    await detail(ann.token, ashes.id, mayor.templateId).expect(404);
    await setVisibility(mayor.templateId, null, { scope: 'campaign', hidden: true }).expect(400);
  });

  test('a new entity defaults to the current campaign only, hidden; a duplicate can list more and show; placement is validated', async () => {
    const { gm, ann, ashes, brine, coast, createIn, create, names, gmState, detail } = await setup();
    const created = await create(sheet('Ash Wraith'), defaultPlacement(ashes.id), ashes.id);
    expect(created.summary.gm).toEqual({ hidden: true, campaignIds: [ashes.id] });
    const [[stored]] = await corePool.query<RowDataPacket[]>('SELECT availability, is_hidden FROM core.entities WHERE id = ?', [created.insertId]);
    expect({ ...stored }).toEqual({ availability: 'listed', is_hidden: 1 });
    expect(await names(gm.token, ashes.id)).toContain('Ash Wraith');
    expect(await names(ann.token, ashes.id)).not.toContain('Ash Wraith');
    expect(await names(gm.token, brine.id)).not.toContain('Ash Wraith');
    expect(await names(gm.token, null)).not.toContain('Ash Wraith');

    const copy = await create(sheet('Ash Wraith II'), { campaignIds: [brine.id, ashes.id], hidden: false }, ashes.id);
    expect(copy.summary.gm).toEqual({ hidden: false, campaignIds: [ashes.id, brine.id] });
    await detail(ann.token, brine.id, copy.insertId).expect(200);
    await detail(ann.token, coast.id, copy.insertId).expect(404);
    // A template edit keeps the list.
    await asToken(createHttpAgent().put(`${path}/${copy.insertId}?campaignId=${brine.id}`), gm.token)
      .send({ data: { ...copy.entity, hp: 9 } }).expect(200);
    expect(await gmState(brine.id, copy.insertId)).toEqual({ hidden: false, campaignIds: [ashes.id, brine.id] });

    // Every campaign, hidden by default.
    const everywhere = await create(sheet('Shade'), { campaignIds: null, hidden: true }, ashes.id);
    expect(everywhere.summary.gm).toEqual({ hidden: true, libraryHidden: true });

    await createIn(ashes.id, sheet('Nope'), { campaignIds: [brine.id], hidden: true }).expect(400);
    await createIn(null, sheet('Nope'), { campaignIds: [ashes.id], hidden: true }).expect(400);
    await createIn(ashes.id, sheet('Nope'), { campaignIds: [ashes.id, 999999], hidden: true }).expect(400);
    await createIn(ashes.id, sheet('Nope'), { campaignIds: [], hidden: true }).expect(400);
    await asToken(createHttpAgent().post(`${path}?campaignId=${ashes.id}`), gm.token).send({ data: sheet('Nope') }).expect(400);
    expect(await names(gm.token, ashes.id)).not.toContain('Nope');
  });

  test('changing the campaign list keeps each campaign\'s visibility and takes the entity away from a campaign left off', async () => {
    const { http, gm, ann, ashes, brine, coast, mayor, names, gmState, detail, setVisibility, setCampaigns } = await setup();
    await setVisibility(mayor.templateId, coast.id, { scope: 'campaign', hidden: true }).expect(200);
    const listed = (await setCampaigns(mayor.templateId, ashes.id, [ashes.id, coast.id]).expect(200)).body as EntityScopeResult;
    expect(listed.entity?.gm).toEqual({ hidden: false, campaignIds: [ashes.id, coast.id] });
    expect(await gmState(coast.id, mayor.templateId)).toEqual({ hidden: true, campaignIds: [ashes.id, coast.id] });
    expect(await names(gm.token, brine.id)).not.toContain('Mayor Hale');
    await setVisibility(mayor.templateId, ashes.id, { scope: 'library', hidden: true }).expect(400);

    // Off Ashes: gone there for the GM and the players, and nothing changes it from there.
    const removed = (await setCampaigns(mayor.templateId, ashes.id, [coast.id]).expect(200)).body as EntityScopeResult;
    expect(removed.entity).toBeNull();
    expect(await names(gm.token, ashes.id)).not.toContain('Mayor Hale');
    await detail(ann.token, ashes.id, mayor.templateId).expect(404);
    await detail(gm.token, ashes.id, mayor.templateId).expect(404);
    const scopedDetail = await detail(gm.token, coast.id, mayor.templateId).expect(200);
    expect(scopedDetail.body.entity.settings).toMatchObject({ compendium: { featured: true } });
    await setVisibility(mayor.templateId, ashes.id, { scope: 'campaign', hidden: false }).expect(404);
    await setCampaigns(mayor.templateId, ashes.id, null).expect(404);
    await asToken(http.put(`${path}/${mayor.templateId}?campaignId=${ashes.id}`), gm.token).send({ data: { hp: 3 } }).expect(404);
    await asToken(http.delete(`${path}/${mayor.templateId}?campaignId=${ashes.id}`), gm.token).expect(404);

    // Back to every campaign: Coast keeps its hidden flag as an override.
    await setCampaigns(mayor.templateId, coast.id, null).expect(200);
    expect(await gmState(coast.id, mayor.templateId)).toEqual({ hidden: true, libraryHidden: false, overridden: true });
    expect(await names(ann.token, ashes.id)).toContain('Mayor Hale');

    await asToken(http.put(`${path}/${mayor.templateId}/campaigns?campaignId=${ashes.id}`), ann.token).send({ campaignIds: null }).expect(403);
    await setCampaigns(mayor.templateId, ashes.id, []).expect(400);
    await setCampaigns(mayor.templateId, ashes.id, [ashes.id, 999999]).expect(400);
  });

  test('imports are in every campaign and shown, and a re-import keeps the GM\'s choices', async () => {
    const { ann, ashes, brine, names, setVisibility, setCampaigns } = await setup();
    const monster = { name: 'Storm Goblin', source: 'MM', page: 166, hp: { average: 7, formula: '2d6' } };
    const [first] = (await import5eToolsEntities([monster])).results;
    const id = first.entityId!;
    expect(await names(ann.token, ashes.id)).toContain('Storm Goblin');

    await setCampaigns(id, ashes.id, [ashes.id]).expect(200);
    await setVisibility(id, ashes.id, { scope: 'campaign', hidden: true }).expect(200);
    await import5eToolsEntities([{ ...monster, hp: { average: 9, formula: '2d8' } }], { force: true });
    const [[stored]] = await corePool.query<RowDataPacket[]>(
      'SELECT c.availability, ec.is_hidden FROM core.entities c JOIN core.entity_campaigns ec ON ec.entity_id = c.id WHERE c.id = ?',
      [id]
    );
    expect({ ...stored }).toEqual({ availability: 'listed', is_hidden: 1 });
    expect(await names(ann.token, ashes.id)).not.toContain('Storm Goblin');
    expect(await names(ann.token, brine.id)).not.toContain('Storm Goblin');
  });
});

describe('paths that do not follow the catalog', () => {
  test('a hidden party PC stays in its controller\'s My Characters with its inventory', async () => {
    const { http, gm, ann, ashes, wren, names, detail, setVisibility } = await setup();
    await asToken(http.put(`${path}/${wren.templateId}/inventory`), gm.token)
      .send({ items: [{ name: 'Rope', quantity: 1 }] }).expect(200);
    await setVisibility(wren.templateId, ashes.id, { scope: 'campaign', hidden: true }).expect(200);

    expect(await names(ann.token, ashes.id)).not.toContain('Wren');
    await detail(ann.token, ashes.id, wren.templateId).expect(404);
    const mine = (await asToken(http.get(`${path}/mine?campaignId=${ashes.id}`), ann.token).expect(200)).body as { entities: DnD5eEntitySummary[] };
    expect(mine.entities.map(entity => entity.name)).toEqual(['Wren']);
    await asToken(http.get(`${path}/mine/${wren.templateId}?campaignId=${ashes.id}`), ann.token).expect(200);
    const inventory = await asToken(http.get(`${path}/${wren.templateId}/inventory?campaignId=${ashes.id}`), ann.token).expect(200);
    // Reads add each row's server-owned rowId (covered in linkedInventory).
    expect(inventory.body.items).toEqual([{ name: 'Rope', quantity: 1, rowId: expect.any(String) }]);
  });

  test('an encounter keeps its template after a campaign removal and only an in-scope delete reports the usage', async () => {
    const { http, gm, ann, ashes, brine, mayor, setCampaigns } = await setup();
    const { body: { insertId: encounterId } } = await asToken(http.post('/api/dnd5e/encounters'), gm.token)
      .send({ campaignId: ashes.id, data: { name: 'Town square' } }).expect(201);
    const socket = await (await startSocketServer()).connect('/encounter', gm.token);
    expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
    expect(await emitWithAck(socket, 'encounter:request', {
      encounterId,
      requestId: crypto.randomUUID(),
      requestedEvents: [{ type: 'addEntity', values: { templateId: mayor.templateId, name: mayor.name, hp: mayor.hp } }],
    })).toMatchObject({ success: true });
    await setCampaigns(mayor.templateId, ashes.id, [brine.id]).expect(200);

    const remove = (campaignId: number) => asToken(http.delete(`${path}/${mayor.templateId}?campaignId=${campaignId}`), gm.token);
    await remove(ashes.id).expect(404);
    const inUse = await remove(brine.id).expect(409);
    expect(inUse.body.message).toMatch(/used in 1 encounter/);

    const batch = await asToken(http.post(`${path}/batch`), ann.token).send({ entityIds: [mayor.templateId] }).expect(200);
    expect(batch.body.entities).toMatchObject([{ templateId: mayor.templateId, name: mayor.name }]);

    await asToken(http.delete(`/api/dnd5e/encounters/${encounterId}`), gm.token).send(await confirmation(encounterId, "deleteEncounter")).expect(200);
    await remove(brine.id).expect(200, { success: true });
  });

  test('the encounter template path serves a hidden entity and spell warnings include casters from every affected campaign', async () => {
    const { http, gm, ann, ashes, brine, mayor, setVisibility, setCampaigns, create } = await setup();
    await setVisibility(mayor.templateId, ashes.id, { scope: 'campaign', hidden: true }).expect(200);
    const batch = await asToken(http.post(`${path}/batch`), ann.token).send({ entityIds: [mayor.templateId] }).expect(200);
    expect((batch.body as { entities: DnD5eEntityDetails[] }).entities.map(entity => entity.name)).toEqual(['Mayor Hale']);

    // Casters of a spell list only the entities in the GM's campaign.
    const caster = (await create(sheet('Ember Mage', {
      spellcasting: [{ name: 'Spellcasting', descriptions: [], frequencyGroups: [{ frequency: 'will', spells: [{ name: 'Ember Lance' }] }] }],
    }))).entity;
    const spell = await asToken(http.post(`/api/dnd5e/spells?campaignId=${ashes.id}`), gm.token).send({
      name: 'Ember Lance', source: 'homebrew', level: 2, school: 'evocation', ritual: false, concentration: false,
      castingTime: '1 action', castingUnit: 'action', range: '60 feet', rangeFeet: 60,
      components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous',
      description: 'A lance of fire.', classes: [], damageTypes: [], saves: [], conditions: [], aliases: [],
      placement: SHARED,
    }).expect(201);
    const spellId = (spell.body as { spell: { id: number } }).spell.id;
    const casters = async (campaignId: number, query = '') =>
      ((await asToken(http.get(`/api/dnd5e/spells/${spellId}/usage?campaignId=${campaignId}${query}`), gm.token).expect(200)).body as
        { entities: Array<{ name: string }> }).entities.map(entity => entity.name);
    expect(await casters(brine.id)).toEqual(['Ember Mage']);
    await setCampaigns(caster.templateId, ashes.id, [ashes.id]).expect(200);
    expect(await casters(ashes.id)).toEqual(['Ember Mage']);
    expect(await casters(brine.id)).toEqual([]);
    expect(await casters(brine.id, '&scope=affected')).toEqual(['Ember Mage']);
    const setSpellCampaigns = (campaignIds: number[]) =>
      asToken(http.put(`/api/dnd5e/spells/${spellId}/campaigns?campaignId=${brine.id}`), gm.token)
        .send({ campaignIds }).expect(200);
    await setSpellCampaigns([ashes.id, brine.id]);
    expect(await casters(brine.id, '&scope=affected')).toEqual(['Ember Mage']);
    await setSpellCampaigns([brine.id]);
    expect(await casters(brine.id, '&scope=affected')).toEqual([]);
  });
});

describe('entity references', () => {
  async function references() {
    const context = await setup();
    const { http, at } = context;
    const ask = (token: string, campaignId: number | null, refs: unknown) =>
      asToken(http.post(at(campaignId, '/resolve')), token).send({ refs });
    const resolve = async (token: string, campaignId: number | null, ...refs: EntityRef[]) =>
      ((await ask(token, campaignId, refs).expect(200)).body as EntityResolveResult).results;
    const ids = async (token: string, campaignId: number | null, ...refs: EntityRef[]) =>
      (await resolve(token, campaignId, ...refs)).map(result => result.entity?.templateId ?? null);
    return { ...context, ask, resolve, ids };
  }

  test('answer in order with an identity, by name and source in any case, and never with a player character', async () => {
    const { gm, ann, ashes, goblin, mayor, resolve } = await references();
    const refs = [{ name: 'MAYOR hale' }, { name: 'Göblin' }, { name: 'Wren' }, { name: 'goblin', source: 'HOMEBREW' }, { name: 'Goblin', source: 'MM' }];
    for (const token of [ann.token, gm.token]) {
      expect(await resolve(token, ashes.id, ...refs)).toEqual([
        { ref: refs[0], entity: { templateId: mayor.templateId, name: 'Mayor Hale', role: 'npc', size: 'medium', source: 'homebrew' } },
        { ref: refs[1], entity: null },
        { ref: refs[2], entity: null },
        { ref: refs[3], entity: { templateId: goblin.templateId, name: 'Goblin', role: 'creature', creatureType: 'humanoid', size: 'medium', source: 'homebrew' } },
        { ref: refs[4], entity: null },
      ]);
    }
    expect(await resolve(ann.token, ashes.id)).toEqual([]);
  });

  test('a player cannot tell a hidden creature from a missing one; a GM is told it is hidden', async () => {
    const { gm, ann, ashes, brine, goblin, resolve, ids, setVisibility, setCampaigns } = await references();
    await setVisibility(goblin.templateId, ashes.id, { scope: 'campaign', hidden: true }).expect(200);
    const [hidden, missing] = await resolve(ann.token, ashes.id, { name: 'Goblin' }, { name: 'Gremlin' });
    expect({ ...hidden, ref: null }).toEqual({ ...missing, ref: null });
    expect((await resolve(gm.token, ashes.id, { name: 'Goblin' }))[0].entity).toMatchObject({ templateId: goblin.templateId, hidden: true });
    // Hidden in Ashes only.
    expect(await ids(ann.token, brine.id, { name: 'Goblin' })).toEqual([goblin.templateId]);

    await setCampaigns(goblin.templateId, brine.id, [brine.id]).expect(200);
    for (const token of [ann.token, gm.token]) expect(await ids(token, ashes.id, { name: 'Goblin' })).toEqual([null]);
    // The library holds only what every campaign has.
    expect(await ids(gm.token, null, { name: 'Goblin' }, { name: 'Mayor Hale' })).toEqual([null, expect.any(Number)]);
  });

  test('two creatures that fit are no match for anyone, also when a player sees only one of them', async () => {
    const { http, gm, ann, ashes, goblin, at, create, ids, setVisibility } = await references();
    const twin = (await create(sheet('Goblin'))).entity;
    const other = (await create({ ...sheet('Goblin'), source: 'ASH' } as NewEntity)).entity;
    await setVisibility(twin.templateId, ashes.id, { scope: 'campaign', hidden: true }).expect(200);
    const refs = [{ name: 'Goblin' }, { name: 'Goblin', source: 'homebrew' }, { name: 'Goblin', source: 'ash' }];
    for (const token of [ann.token, gm.token]) expect(await ids(token, ashes.id, ...refs)).toEqual([null, null, other.templateId]);

    // A deleted twin no longer counts.
    await asToken(http.delete(at(ashes.id, `/${twin.templateId}`)), gm.token).expect(200);
    expect(await ids(ann.token, ashes.id, ...refs)).toEqual([null, goblin.templateId, other.templateId]);
  });

  test('are refused where the list is, and past the limit', async () => {
    const { http, ann, ben, gm, ashes, brine, at, ask } = await references();
    const refs = [{ name: 'Goblin' }];
    for (const [token, campaignId] of [[ann.token, null], [ben.token, brine.id], [gm.token, 999_999]] as const) {
      const list = await asToken(http.get(at(campaignId, '/summary')), token);
      const answer = await ask(token, campaignId, refs);
      expect([400, 404]).toContain(answer.status);
      expect([answer.status, answer.body]).toEqual([list.status, list.body]);
    }
    await http.post(at(ashes.id, '/resolve')).send({ refs }).expect(401);
    await ask(ann.token, ashes.id, Array.from({ length: 100 }, () => refs[0])).expect(200);
    await ask(ann.token, ashes.id, Array.from({ length: 101 }, () => refs[0])).expect(400);
    for (const bad of [undefined, 'Goblin', [{}], [{ name: ' ' }], [{ name: 'x'.repeat(129) }], [{ name: 'Goblin', source: 5 }]]) {
      await ask(ann.token, ashes.id, bad).expect(400);
    }
  });
});
