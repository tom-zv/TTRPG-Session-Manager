import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import { defaultPlacement } from 'shared/domain/compendiumScope.js';
import type { Spell, SpellCampaignsResult, SpellCreateRequest, SpellInput, SpellSummary } from 'shared/domain/dnd5e/spell.js';
import { dnd5ePool } from '../../../src/db.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import type { FiveEToolsSpell } from 'src/imports/5etools/convert/spell-converter.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const path = '/api/dnd5e/spells';
// In every campaign and shown, as the catalog was before campaigns.
const SHARED: SpellCreateRequest['placement'] = { campaignIds: null, hidden: false };
const input: SpellInput = {
  name: 'Ember Lance', source: 'homebrew', level: 2, school: 'evocation', ritual: false, concentration: false,
  castingTime: '1 action', castingUnit: 'action', range: '60 feet', rangeFeet: 60,
  components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous',
  description: 'A lance of fire.', classes: ['Wizard'], damageTypes: ['fire'], saves: [], conditions: [], aliases: [],
};
const homebrew: SpellCreateRequest = { ...input, placement: SHARED };

test('creating an invalid spell returns the level field path', async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const response = await asToken(http.post(path), gm.token).send({ ...homebrew, level: 10 }).expect(400);
  expect(response.body).toEqual({
    message: 'Invalid spell data.',
    details: [{ path: 'level', message: 'Level must be a whole number from 0 (cantrip) to 9.' }],
  });
});

test('updating an invalid spell returns the components field path', async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const created = await asToken(http.post(path), gm.token).send(homebrew).expect(201);
  const { spell } = created.body as { spell: Spell };
  const response = await asToken(http.put(`${path}/${spell.id}`), gm.token)
    .send({ ...homebrew, components: { v: true, s: 'yes', m: false } }).expect(400);
  expect(response.body).toEqual({
    message: 'Invalid spell data.',
    details: [{ path: 'components', message: 'Components must say which of V, S and M apply.' }],
  });
});

// Trimmed 5etools records, imported in every campaign and shown.
const upstream = (name: string, text: string): FiveEToolsSpell => ({
  name, source: 'XPHB', page: 274, level: 3, school: 'V',
  time: [{ number: 1, unit: 'action' }],
  range: { type: 'point', distance: { type: 'feet', amount: 150 } },
  components: { v: true, s: true },
  duration: [{ type: 'instant' }],
  entries: [text],
}) as FiveEToolsSpell;

describe('campaign scope', () => {
  // Ann belongs to Ashes, Brine and Coast; Ben to Ashes only.
  async function setup() {
    await import5eToolsSpells([upstream('Fireball', 'A bright streak.'), upstream('Lightning Bolt', 'A stroke of lightning.')]);
    const http = createHttpAgent();
    const gm = await createGm();
    const ann = await createPlayer();
    const ben = await createPlayer();
    const ashes = await createCampaign(gm.user, { name: 'Ashes', members: [ann.user, ben.user] });
    const brine = await createCampaign(gm.user, { name: 'Brine', members: [ann.user] });
    const coast = await createCampaign(gm.user, { name: 'Coast', members: [ann.user] });
    const at = (campaignId: number | null, route = '') =>
      `${path}${route}${campaignId === null ? '' : `?campaignId=${campaignId}`}`;
    const index = async (token: string, campaignId: number | null) =>
      ((await asToken(http.get(at(campaignId)), token).expect(200)).body as { spells: SpellSummary[] }).spells;
    const names = async (token: string, campaignId: number | null) => (await index(token, campaignId)).map(spell => spell.name);
    const detail = (token: string, campaignId: number | null, id: number) => asToken(http.get(at(campaignId, `/${id}`)), token);
    const gmSpell = async (campaignId: number | null, id: number) =>
      ((await detail(gm.token, campaignId, id).expect(200)).body as { spell: Spell }).spell;
    const setVisibility = (id: number, campaignId: number | null, body: object) =>
      asToken(http.put(at(campaignId, `/${id}/visibility`)), gm.token).send(body);
    const setCampaigns = (id: number, campaignId: number | null, campaignIds: number[] | null) =>
      asToken(http.put(at(campaignId, `/${id}/campaigns`)), gm.token).send({ campaignIds });
    const createIn = (campaignId: number | null, body: object) => asToken(http.post(at(campaignId)), gm.token).send(body);
    const library = await index(gm.token, null);
    const id = (name: string) => library.find(spell => spell.name === name)!.id;
    return { http, gm, ann, ben, ashes, brine, coast, at, index, names, detail, gmSpell, setVisibility, setCampaigns, createIn, id };
  }

  test('players name a campaign they belong to, and a GM without one reads the shared library', async () => {
    const { http, gm, ann, ben, brine, names, id } = await setup();
    await asToken(http.get(path), ann.token).expect(400);
    await asToken(http.get(`${path}/${id('Fireball')}`), ann.token).expect(400);
    await asToken(http.get(`${path}?campaignId=${brine.id}`), ben.token).expect(404);
    await asToken(http.get(`${path}?campaignId=999999`), gm.token).expect(404);
    await asToken(http.get(`${path}?campaignId=abc`), gm.token).expect(400);
    expect(await names(gm.token, null)).toEqual(['Fireball', 'Lightning Bolt']);
    // Players' answers carry no GM state.
    const [row] = (await asToken(http.get(`${path}?campaignId=${brine.id}`), ann.token).expect(200)).body.spells as SpellSummary[];
    expect(row.gm).toBeUndefined();
  });

  test('a shared spell revealed in one campaign and hidden in another changes the index and detail there only', async () => {
    const { gm, ann, ashes, brine, coast, names, detail, gmSpell, setVisibility, id } = await setup();
    const fireball = id('Fireball');
    const bolt = id('Lightning Bolt');
    // Hidden by default in every campaign, then revealed in Ashes; Lightning Bolt hidden in Brine only.
    await setVisibility(fireball, null, { scope: 'library', hidden: true }).expect(200);
    const revealed = (await setVisibility(fireball, ashes.id, { scope: 'campaign', hidden: false }).expect(200)).body as { spell: Spell };
    expect(revealed.spell.gm).toEqual({ hidden: false, libraryHidden: true, overridden: true });
    await setVisibility(bolt, brine.id, { scope: 'campaign', hidden: true }).expect(200);

    expect(await names(ann.token, ashes.id)).toEqual(['Fireball', 'Lightning Bolt']);
    expect(await names(ann.token, brine.id)).toEqual([]);
    expect(await names(ann.token, coast.id)).toEqual(['Lightning Bolt']);
    await detail(ann.token, ashes.id, fireball).expect(200);
    await detail(ann.token, brine.id, fireball).expect(404);
    await detail(ann.token, brine.id, bolt).expect(404);
    await detail(ann.token, coast.id, bolt).expect(200);

    // The GM sees both, marked as each campaign sees them; the library read keeps the defaults.
    expect(await names(gm.token, brine.id)).toEqual(['Fireball', 'Lightning Bolt']);
    expect((await gmSpell(brine.id, bolt)).gm).toEqual({ hidden: true, libraryHidden: false, overridden: true });
    expect((await gmSpell(null, fireball)).gm).toEqual({ hidden: true, libraryHidden: true });

    // Clearing an override follows the library default again.
    await setVisibility(fireball, ashes.id, { scope: 'campaign', hidden: null }).expect(200);
    await detail(ann.token, ashes.id, fireball).expect(404);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT spell_id, campaign_id, is_hidden FROM spell_campaigns');
    expect(rows.map(row => ({ ...row }))).toEqual([{ spell_id: bolt, campaign_id: brine.id, is_hidden: 1 }]);
    await setVisibility(fireball, null, { scope: 'campaign', hidden: true }).expect(400);
  });

  test('a new spell or duplicate defaults to the current campaign only, hidden, and placement is validated', async () => {
    const { http, gm, ann, ben, ashes, brine, coast, names, detail, gmSpell, createIn } = await setup();
    const created = ((await createIn(ashes.id, { ...input, placement: defaultPlacement(ashes.id) }).expect(201)).body as { spell: Spell }).spell;
    expect(created.gm).toEqual({ hidden: true, campaignIds: [ashes.id] });
    const [[stored]] = await dnd5ePool.query<RowDataPacket[]>('SELECT availability, is_hidden, locally_edited FROM spells WHERE id = ?', [created.id]);
    expect({ ...stored }).toEqual({ availability: 'listed', is_hidden: 1, locally_edited: 1 });
    expect(await names(ann.token, ashes.id)).not.toContain('Ember Lance');
    expect(await names(gm.token, ashes.id)).toContain('Ember Lance');
    expect(await names(gm.token, brine.id)).not.toContain('Ember Lance');
    expect(await names(gm.token, null)).not.toContain('Ember Lance');
    await detail(gm.token, brine.id, created.id).expect(404);

    // A duplicate the GM listed for Ashes and Brine and showed.
    const copy = ((await createIn(ashes.id, { ...input, name: 'Ember Lance II', placement: { campaignIds: [brine.id, ashes.id], hidden: false } })
      .expect(201)).body as { spell: Spell }).spell;
    expect(copy.gm).toEqual({ hidden: false, campaignIds: [ashes.id, brine.id] });
    expect(await names(ann.token, brine.id)).toContain('Ember Lance II');
    expect(await names(ben.token, ashes.id)).toContain('Ember Lance II');
    expect(await names(ann.token, coast.id)).not.toContain('Ember Lance II');
    // An edit keeps the campaigns and visibility.
    await asToken(http.put(`${path}/${copy.id}?campaignId=${brine.id}`), gm.token).send({ ...input, name: 'Ember Lance III' }).expect(200);
    expect((await gmSpell(brine.id, copy.id)).gm).toEqual({ hidden: false, campaignIds: [ashes.id, brine.id] });

    await createIn(ashes.id, { ...input, name: 'X1', placement: { campaignIds: [brine.id], hidden: true } }).expect(400);
    await createIn(null, { ...input, name: 'X2', placement: { campaignIds: [ashes.id], hidden: true } }).expect(400);
    await createIn(ashes.id, { ...input, name: 'X3', placement: { campaignIds: [ashes.id, 999999], hidden: true } }).expect(400);
    await createIn(ashes.id, { ...input, name: 'X4', placement: { campaignIds: [], hidden: true } }).expect(400);
    await createIn(ashes.id, { ...input, name: 'X5' }).expect(400);
    // Every campaign from the form: hidden by default.
    const everywhere = ((await createIn(ashes.id, { ...input, name: 'X6', placement: { campaignIds: null, hidden: true } }).expect(201)).body as { spell: Spell }).spell;
    expect(everywhere.gm).toEqual({ hidden: true, libraryHidden: true });
  });

  test('changing a spell’s campaigns keeps visibility, and a campaign taken off loses it, also for the GM', async () => {
    const { http, gm, ann, ashes, brine, coast, names, detail, gmSpell, setVisibility, setCampaigns, id } = await setup();
    const fireball = id('Fireball');
    await setVisibility(fireball, coast.id, { scope: 'campaign', hidden: true }).expect(200);

    // Listing Ashes and Coast: Ashes inherits the default (shown), Coast keeps its hidden override.
    const listed = (await setCampaigns(fireball, ashes.id, [coast.id, ashes.id]).expect(200)).body as SpellCampaignsResult;
    expect(listed.spell?.gm).toEqual({ hidden: false, campaignIds: [ashes.id, coast.id] });
    expect((await gmSpell(coast.id, fireball)).gm).toEqual({ hidden: true, campaignIds: [ashes.id, coast.id] });
    expect(await names(ann.token, brine.id)).not.toContain('Fireball');
    await detail(gm.token, brine.id, fireball).expect(404);
    await detail(gm.token, null, fireball).expect(404);
    // Writes from a campaign without the spell are 404.
    await setVisibility(fireball, brine.id, { scope: 'campaign', hidden: false }).expect(404);
    await asToken(http.put(`${path}/${fireball}?campaignId=${brine.id}`), gm.token).send(homebrew).expect(404);
    await asToken(http.delete(`${path}/${fireball}?campaignId=${brine.id}`), gm.token).expect(404);
    // A listed spell has no library default.
    await setVisibility(fireball, ashes.id, { scope: 'library', hidden: true }).expect(400);
    await setVisibility(fireball, ashes.id, { scope: 'campaign', hidden: null }).expect(400);

    // Taking off Ashes answers null there; the GM and players lose it in Ashes.
    const removed = (await setCampaigns(fireball, ashes.id, [coast.id]).expect(200)).body as SpellCampaignsResult;
    expect(removed).toEqual({ spell: null });
    await detail(gm.token, ashes.id, fireball).expect(404);
    await detail(ann.token, ashes.id, fireball).expect(404);
    await setCampaigns(fireball, ashes.id, null).expect(404);

    // Back to every campaign from Coast keeps Coast's hidden flag as its override.
    const shared = (await setCampaigns(fireball, coast.id, null).expect(200)).body as SpellCampaignsResult;
    expect(shared.spell?.gm).toEqual({ hidden: true, libraryHidden: false, overridden: true });
    expect(await names(ann.token, ashes.id)).toContain('Fireball');
    expect(await names(ann.token, coast.id)).not.toContain('Fireball');

    await setCampaigns(fireball, coast.id, []).expect(400);
    await setCampaigns(fireball, coast.id, [999999]).expect(400);
    await asToken(http.put(`${path}/${fireball}/campaigns?campaignId=${coast.id}`), ann.token).send({ campaignIds: null }).expect(403);
  });

  test('usage stays GM-only and follows the campaign', async () => {
    const { http, gm, ann, ashes, brine, setCampaigns, id } = await setup();
    const fireball = id('Fireball');
    await asToken(http.get(`${path}/${fireball}/usage?campaignId=${ashes.id}`), ann.token).expect(403);
    const usage = await asToken(http.get(`${path}/${fireball}/usage?campaignId=${ashes.id}`), gm.token).expect(200);
    expect(usage.body).toEqual({ entities: [], items: [], options: [], characters: [] });
    await setCampaigns(fireball, ashes.id, [ashes.id]).expect(200);
    await asToken(http.get(`${path}/${fireball}/usage?campaignId=${brine.id}`), gm.token).expect(404);
  });

  test('re-importing keeps campaign lists, overrides and library defaults', async () => {
    const { ann, ashes, brine, coast, names, gmSpell, setVisibility, setCampaigns, id } = await setup();
    const fireball = id('Fireball');
    const bolt = id('Lightning Bolt');
    await setVisibility(fireball, null, { scope: 'library', hidden: true }).expect(200);
    await setVisibility(fireball, ashes.id, { scope: 'campaign', hidden: false }).expect(200);
    await setCampaigns(bolt, brine.id, [brine.id]).expect(200);

    const result = await import5eToolsSpells([upstream('Fireball', 'A brighter streak.'), upstream('Lightning Bolt', 'A louder stroke.')]);
    expect(result.updated).toBe(2);
    expect((await gmSpell(ashes.id, fireball)).description).toBe('A brighter streak.');
    expect((await gmSpell(ashes.id, fireball)).gm).toEqual({ hidden: false, libraryHidden: true, overridden: true });
    expect((await gmSpell(brine.id, bolt)).gm).toEqual({ hidden: false, campaignIds: [brine.id] });
    expect(await names(ann.token, ashes.id)).toEqual(['Fireball']);
    expect(await names(ann.token, brine.id)).toEqual(['Lightning Bolt']);
    expect(await names(ann.token, coast.id)).toEqual([]);
  });
});
