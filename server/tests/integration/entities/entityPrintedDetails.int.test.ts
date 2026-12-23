import { expect, test } from 'vitest';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { CreateEntityResponse, EntityOfficialResult } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import { disguisedDetails } from 'shared/domain/encounters/dnd5e/publicIdentity.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import type { FiveEToolsMonster } from 'src/imports/5etools/convert/types.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const path = '/api/dnd5e/entities';
const abilities = { str: 18, dex: 11, con: 16, int: 4, wis: 14, cha: 5 };
const spirit: FiveEToolsMonster = {
  name: 'Moss Spirit', source: 'XPHB', page: 323, size: ['S', 'M'], ...abilities,
  ac: [{ special: "11 + the spell's level" }],
  hp: { special: '30 + 5 for each spell level above 2' },
  speed: { walk: 30, fly: { number: 60, condition: '(Air only)' } },
  initiative: 0,
  pbNote: 'equals your Proficiency Bonus',
  gear: ['spear|xphb'],
  trait: [{ name: 'Pack Tactics', entries: ['It hunts in packs.'] }],
};
const printed = {
  ac: "11 + the spell's level", hp: '30 + 5 for each spell level above 2', speed: '30 ft., Fly 60 ft. (Air only)',
  size: 'Medium or Small', initiative: '+0 (10)', proficiencyBonus: 'equals your Proficiency Bonus', gear: 'Spear',
};
const without = (...stats: Array<keyof typeof printed>) =>
  Object.fromEntries(Object.entries(printed).filter(([stat]) => !(stats as string[]).includes(stat)));

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const send = (method: 'get' | 'post' | 'put', route: string, body: object = {}, token = gm.token) =>
    asToken(http[method](`${path}${route}`), token).send(body);
  const read = async (id: number) => ((await send('get', `/${id}`).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  const put = async (id: number, data: object) =>
    ((await send('put', `/${id}`, { data }).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  const run = async (options: { force?: boolean } = {}, monster = spirit) =>
    (await import5eToolsEntities([monster], { revision: 'rev-1', ...options })).results[0];
  const imported = async () => {
    const { entityId } = await run();
    if (entityId === undefined) throw new Error('The test creature was not imported.');
    return entityId;
  };
  return { http, gm, send, read, put, run, imported };
}

test('an import stores the printed lines beside unchanged numbers, and repeats write nothing', async () => {
  const { read, run, imported } = await setup();
  const id = await imported();
  expect(await read(id)).toMatchObject({ ac: 10, hp: 1, speeds: { walk: 30, fly: 60 }, size: 'small', printedDetails: printed });
  expect(await run()).toMatchObject({ status: 'unchanged' });
  // Upstream prints a plain number now: the old line goes with it.
  expect(await run({}, { ...spirit, ac: [13] })).toMatchObject({ status: 'updated', entityId: id });
  expect((await read(id)).printedDetails).toEqual(without('ac'));
});

test.each([
  ['Armor Class', { ac: 15 }, ['ac']],
  ['hit points', { hp: 40 }, ['hp']],
  ['the hit point formula', { hpFormula: '4d8' }, ['hp']],
  ['speed', { speeds: { walk: 30, fly: 30 } }, ['speed']],
  ['Dexterity', { abilityScores: { ...abilities, dex: 14 } }, ['initiative']],
  ['Strength', { abilityScores: { ...abilities, str: 20 } }, []],
  ['challenge rating', { cr: '4' }, ['proficiencyBonus']],
  ['size', { size: 'medium' }, ['size']],
  ['a trait', { traits: [{ name: 'Mine', description: 'Mine.' }] }, []],
] as Array<[string, object, Array<keyof typeof printed>]>)('changing %s drops only the line that described it', async (_name, change, dropped) => {
  const { read, put, imported } = await setup();
  const id = await imported();
  expect((await put(id, change)).printedDetails).toEqual(without(...dropped));
  expect((await read(id)).printedDetails).toEqual(without(...dropped));
});

test('a whole stat block saved by a client that knows no printed lines keeps those whose number stands', async () => {
  const { read, put, imported } = await setup();
  const id = await imported();
  const sheet = { ...(await read(id)), printedDetails: undefined };
  expect((await put(id, sheet)).printedDetails).toEqual(printed);
  expect((await put(id, { ...sheet, hp: 25 })).printedDetails).toEqual(without('hp'));
});

test('a client that sends the old line with a new number loses it, a line of its own stays, and null clears all', async () => {
  const { put, imported } = await setup();
  const id = await imported();
  expect((await put(id, { ac: 15, printedDetails: printed })).printedDetails).toEqual(without('ac'));
  // Undo in the editor sends the number back with its line.
  expect((await put(id, { ac: 10, printedDetails: printed })).printedDetails).toEqual(printed);
  expect((await put(id, { ac: 16, printedDetails: { ac: '16 (bark)' } })).printedDetails).toEqual({ ac: '16 (bark)' });
  expect((await put(id, { printedDetails: null })).printedDetails).toBeUndefined();
});

test('a malformed line is refused at its path and leaves the stored ones', async () => {
  const { send, read, imported } = await setup();
  const id = await imported();
  const bad = await send('put', `/${id}`, { data: { ac: 12, printedDetails: { ac: '<b>12</b>', luck: 'good', hp: 'x'.repeat(513), speed: 30 } } }).expect(400);
  expect((bad.body as { details: Array<{ path: string }> }).details.map(issue => issue.path))
    .toEqual(['printedDetails.ac', 'printedDetails.luck', 'printedDetails.hp', 'printedDetails.speed']);
  expect(await read(id)).toMatchObject({ ac: 10, printedDetails: printed });
});

test('an edited creature keeps its edit through imports, and reset or --force brings number and line back once', async () => {
  const { send, read, put, run, imported } = await setup();
  const id = await imported();
  await put(id, { ac: 15, hp: 40 });
  expect(await run()).toMatchObject({ status: 'skipped' });
  expect(await run()).toMatchObject({ status: 'skipped' });
  expect(await read(id)).toMatchObject({ ac: 15, hp: 40, printedDetails: without('ac', 'hp') });

  const { official } = (await send('get', `/${id}/official`).expect(200)).body as EntityOfficialResult;
  expect(official.printedDetails).toEqual(printed);
  const reset = (await send('post', `/${id}/reset`).expect(200)).body as { entity: DnD5eEntityDetails };
  expect(reset.entity).toMatchObject({ ac: 10, hp: 1, printedDetails: printed, origin: 'imported' });
  expect(await run()).toMatchObject({ status: 'unchanged' });

  await put(id, { ac: 15 });
  expect(await run({ force: true })).toMatchObject({ status: 'updated' });
  expect(await read(id)).toMatchObject({ ac: 10, printedDetails: printed });
});

test('reset clears a line the official version does not have', async () => {
  const { send, put, run } = await setup();
  const { entityId: id } = await run({}, { name: 'Plain Boar', source: 'XPHB', ac: [11], hp: { average: 13, formula: '2d8 + 4' }, speed: { walk: 40 }, size: ['M'], cr: '1/4' });
  if (id === undefined) throw new Error('The test creature was not imported.');
  expect((await put(id, { printedDetails: { ac: '11 (hide)' } })).printedDetails).toEqual({ ac: '11 (hide)' });
  expect(((await send('post', `/${id}/reset`).expect(200)).body as { entity: DnD5eEntityDetails }).entity.printedDetails).toBeUndefined();
});

test('both kinds of duplicate copy the lines, and homebrew may have its own', async () => {
  const { send, read, put, imported } = await setup();
  const id = await imported();
  const placement = { campaignIds: null, hidden: false };
  const short = (await send('post', `/${id}/duplicate`).expect(201)).body as CreateEntityResponse;
  expect((await read(short.entity.templateId)).printedDetails).toEqual(printed);
  // The copy is its own: an edit there leaves the original.
  await put(short.entity.templateId, { ac: 18 });
  expect((await read(id)).printedDetails).toEqual(printed);

  const full = (await send('post', `/${id}/duplicate`, { data: { name: 'Bog Spirit', ac: 14, printedDetails: without('ac') }, placement }).expect(201)).body as CreateEntityResponse;
  expect(full.entity).toMatchObject({ ac: 14, printedDetails: without('ac') });
  const own = (await send('post', '', { data: { name: 'Shell Golem', ac: 17, printedDetails: { ac: '17, or 21 in its shell' } }, placement }).expect(201)).body as CreateEntityResponse;
  expect(own.entity.printedDetails).toEqual({ ac: '17, or 21 in its shell' });
});

test('a player character has no printed lines, whether created as one or made one', async () => {
  const { send, put, imported } = await setup();
  const created = (await send('post', '', { data: { name: 'Wren', role: 'pc', printedDetails: { ac: '15 (mail)' } }, placement: { campaignIds: null, hidden: false } }).expect(201)).body as CreateEntityResponse;
  expect(created.entity.printedDetails).toBeUndefined();
  const id = await imported();
  expect((await put(id, { role: 'pc' })).printedDetails).toBeUndefined();
  expect((await put(id, { role: 'creature' })).printedDetails).toBeUndefined();
});

test('a player reads the lines where they read the numbers, and nowhere else', async () => {
  const { http, gm, send, read, imported } = await setup();
  const player = await createPlayer();
  const stranger = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const id = await imported();
  const detail = (token: string) => asToken(http.get(`${path}/${id}?campaignId=${campaign.id}`), token);
  const list = async () => asToken(http.get(`${path}/summary?campaignId=${campaign.id}`), player.token).expect(200);

  const shown = (await detail(player.token).expect(200)).body as { entity: DnD5eEntityDetails };
  expect(shown.entity).toMatchObject({ ac: 10, printedDetails: printed });
  expect(shown.entity.settings).toBeUndefined();
  await detail(stranger.token).expect(404);
  expect((await list()).text).not.toContain("the spell's level");
  expect(((await list()).body as { entities: DnD5eEntitySummary[] }).entities).toEqual([expect.objectContaining({ templateId: id, hpByRule: true })]);

  await send('put', `/${id}/visibility?campaignId=${campaign.id}`, { scope: 'campaign', hidden: true }).expect(200);
  for (const refused of [await detail(player.token), await send('get', `/${id}/official?campaignId=${campaign.id}`, {}, player.token)]) {
    expect([403, 404, 401]).toContain(refused.status);
    expect(refused.text).not.toContain("the spell's level");
  }
  const listed = await list();
  expect((listed.body as { entities: DnD5eEntitySummary[] }).entities).toEqual([]);

  // A disguised combatant keeps nothing of the sheet on a player's board but what the table rules need.
  expect(disguisedDetails(await read(id), 'Hooded Figure')).not.toHaveProperty('printedDetails');
});

test('a trait and an action keep a name of 255 characters, a longer one is refused', async () => {
  const { send, put, imported } = await setup();
  const id = await imported();
  const name = 'Ω'.repeat(255);
  expect(await put(id, { traits: [{ name, description: 'Long.' }], actions: [{ name, description: 'Long.', actionType: 'action' }] }))
    .toMatchObject({ traits: [{ name }], actions: [{ name }] });
  await send('put', `/${id}`, { data: { traits: [{ name: `${name}x`, description: 'Longer.' }] } }).expect(400);
});
