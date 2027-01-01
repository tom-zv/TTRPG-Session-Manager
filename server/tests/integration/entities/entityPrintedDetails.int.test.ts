import type { RowDataPacket } from 'mysql2/promise';
import { expect, test, vi } from 'vitest';
import type { Item } from 'shared/domain/dnd5e/item.js';
import type { Spell } from 'shared/domain/dnd5e/spell.js';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { CreateEntityResponse, EntityOfficialResult } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import { disguisedDetails } from 'shared/domain/encounters/dnd5e/publicIdentity.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { corePool, dnd5ePool, withTransaction } from 'src/db.js';
import type { FiveEToolsMonster } from 'src/imports/5etools/convert/types.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { createCompendium } from '../../support/compendium.js';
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
  summonedBySpell: 'Summon Beast|XPHB',
  environment: ['planar, feywild', 'forest'],
  treasure: ['implements'],
  trait: [{ name: 'Pack Tactics', entries: ['It hunts in packs.'] }],
};
const printed = {
  ac: "11 + the spell's level", hp: '30 + 5 for each spell level above 2', speed: '30 ft., Fly 60 ft. (Air only)',
  size: 'Medium or Small', initiative: '+0 (10)', proficiencyBonus: 'equals your Proficiency Bonus', gear: '{@item Spear|XPHB}',
  summonedBy: '{@spell Summon Beast|XPHB}',
};
const classification = { habitat: ['forest', 'planar, feywild'], treasure: ['implements'] };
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

test('a creature imported before gear and summoner were references gets them once, and saves them back as they were', async () => {
  const { read, put, run, imported } = await setup();
  const id = await imported();
  await dnd5ePool.execute(`UPDATE entities SET
    printed_details = JSON_REMOVE(JSON_SET(printed_details, '$.gear', 'Spear'), '$.summonedBy'),
    official = JSON_REMOVE(JSON_SET(official, '$.printedDetails.gear', 'Spear'), '$.printedDetails.summonedBy') WHERE id = ?`, [id]);
  expect((await read(id)).printedDetails).toEqual({ ...without('summonedBy'), gear: 'Spear' });
  expect(await run()).toMatchObject({ status: 'updated' });
  expect(await run()).toMatchObject({ status: 'unchanged' });

  const sheet = await read(id);
  expect(sheet.printedDetails).toEqual(printed);
  expect(await put(id, sheet)).toMatchObject({ printedDetails: printed, classification });
});

test('habitat and treasure read with the stat block, change with no write, and stay with the original', async () => {
  const { http, gm, send, read, put, imported } = await setup();
  const player = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const id = await imported();
  expect((await put(id, { ac: 14, classification: { habitat: ['desert'] } })).classification).toEqual(classification);
  const copy = (await send('post', `/${id}/duplicate`).expect(201)).body as CreateEntityResponse;
  expect(await read(copy.entity.templateId)).not.toHaveProperty('classification');

  const page = (await asToken(http.get(`${path}/${id}?campaignId=${campaign.id}`), player.token).expect(200)).body as { entity: DnD5eEntityDetails };
  expect(page.entity.classification).toEqual(classification);
  // What a player's encounter reads says nothing of them.
  await corePool.execute('INSERT INTO user_entities (user_id, entity_id) VALUES (?, ?)', [player.user.id, id]);
  const batch = (await asToken(http.post(`${path}/batch`), player.token).send({ entityIds: [id] }).expect(200)).body as { entities: DnD5eEntityDetails[] };
  expect(batch.entities).toEqual([expect.objectContaining({ templateId: id, ac: 14 })]);
  expect(batch.entities[0]).not.toHaveProperty('classification');
});

test('renaming an item or a spell repairs the gear and the summoner that name it, and the item knows its creature', async () => {
  const { send, campaign, createItem, itemInput, createEntity } = await createCompendium();
  const spell = {
    name: 'Call Moss', source: 'homebrew', level: 2, school: 'conjuration', ritual: false, concentration: false, range: '90 feet',
    castingTime: '1 action', castingUnit: 'action', components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: '1 hour',
    description: 'Moss comes.', classes: [], damageTypes: [], saves: [], conditions: [], aliases: [],
  };
  const net = await createItem('Moss Net');
  const call = ((await send('post', '/spells', { ...spell, placement: { campaignIds: null, hidden: false } }).expect(201)).body as { spell: Spell }).spell;
  const { templateId } = await createEntity('Moss Spirit', { printedDetails: {
    ac: '12 (Moss Net)', gear: '{@item Moss Net|homebrew|Moss Nets} (2), {@item Spear|XPHB}', summonedBy: '{@spell Call Moss|homebrew}',
  } });
  expect((await send('get', `/items/${net.id}/usage?campaignId=${campaign.id}`).expect(200)).body).toMatchObject({ entities: [{ id: templateId }] });

  expect((await send('put', `/items/${net.id}`, itemInput('Moss Web')).expect(200)).body).toMatchObject({ renamed: { entities: 1, total: 1 } });
  expect((await send('put', `/spells/${call.id}`, { ...spell, name: 'Beckon Moss' }).expect(200)).body).toMatchObject({ renamed: { entities: 1, total: 1 } });
  expect(((await send('get', `/entities/${templateId}`).expect(200)).body as { entity: DnD5eEntityDetails }).entity.printedDetails).toEqual({
    ac: '12 (Moss Net)', gear: '{@item Moss Web|homebrew|Moss Nets} (2), {@item Spear|XPHB}', summonedBy: '{@spell Beckon Moss|homebrew}',
  });
});

const spellInput = (name: string) => ({
  name, source: 'homebrew', level: 3, school: 'transmutation', ritual: false, concentration: true, range: 'Touch',
  castingTime: '1 action', castingUnit: 'action', components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: '10 minutes',
  description: 'Rules.', classes: [], damageTypes: [], saves: [], conditions: [], aliases: ['Soar'],
});

/** Creatures whose lines tag the record named `name` or only say the word, and a rename that shows which of them it locks. */
async function namesakes(tag: 'spell' | 'item', name: string) {
  const { send, campaign, itemInput, createEntity } = await createCompendium();
  const [route, input] = tag === 'spell' ? ['/spells', spellInput] as const : ['/items', (own: string) => itemInput(own)] as const;
  const { id } = ((await send('post', route, { ...input(name), placement: { campaignIds: null, hidden: false } }).expect(201)).body as Record<string, Spell | Item>)[tag];
  const creature = async (label: string, patch: object) => (await createEntity(label, patch)).templateId;
  const plain: number[] = [];
  for (let at = 0; at < 24; at += 1) {
    plain.push(await creature(`Bystander ${at}`, at % 4 === 3 ? { legendaryHeader: [`It may use ${name} twice.`] }
      : { printedDetails: { speed: `30 ft., ${name} 60 ft.`, summonedBy: '{@spell Call Moss|homebrew}' } }));
  }
  const lower = name.toLowerCase();
  const tagged = {
    line: await creature('Line', { printedDetails: { gear: `{@item Spear|XPHB}, {@${tag} ${name}|homebrew} (2)`, summonedBy: `{@${tag} ${name}}` } }),
    mixed: await creature('Mixed', { printedDetails: { speed: `${name} 60 ft.`, summonedBy: `{@${tag.toUpperCase()} ${lower}|HOMEBREW|“up”}` } }),
    header: await creature('Header', { legendaryHeader: ['First.', `Then {@${tag} ${name}||${lower}}.`] }),
    // Hidden from the players, and in one campaign only.
    hidden: await creature('Hidden', { printedDetails: { ac: `12 (with {@${tag} ${name}})` } }),
  };
  await send('put', `/entities/${tagged.hidden}/visibility?campaignId=${campaign.id}`, { scope: 'campaign', hidden: true }).expect(200);
  // Another family, another source and an alias: none of them means the record.
  const others = await creature('Others', { printedDetails: {
    gear: `{@creature ${name}|homebrew}, {@${tag} ${name}|XPHB}`, summonedBy: `{@${tag} Soar|homebrew}, {@condition ${name}}`,
  } });
  const deleted = await creature('Deleted', { printedDetails: { gear: `{@${tag} ${name}|homebrew}` } });
  await send('delete', `/entities/${deleted}`).expect(200);

  const stored = async () => {
    const [rows] = await dnd5ePool.query<Array<RowDataPacket & { id: number; lines: unknown }>>(
      'SELECT id, JSON_ARRAY(printed_details, legendary_header) AS `lines` FROM entities ORDER BY id');
    return new Map(rows.map(row => [row.id, row.lines]));
  };
  const rename = (to: string) => send('put', `${route}/${id}`, input(to));
  /** Runs a rename up to its commit, calls `held` with the creatures it holds, and commits or fails. */
  async function renameHolding(to: string, held: (locked: number[]) => Promise<void>) {
    const connection = await dnd5ePool.getConnection();
    const checkout = vi.spyOn(dnd5ePool, 'getConnection').mockResolvedValueOnce(connection);
    const commit = connection.commit.bind(connection);
    const committing = vi.spyOn(connection, 'commit').mockImplementationOnce(async () => {
      const [rows] = await connection.query<Array<RowDataPacket & { id: string }>>(
        `SELECT DISTINCT LOCK_DATA AS id FROM performance_schema.data_locks
         WHERE OBJECT_NAME = 'entities' AND INDEX_NAME = 'PRIMARY' AND LOCK_TYPE = 'RECORD'`);
      await held(rows.map(row => Number(row.id)).sort((a, b) => a - b));
      await commit();
    });
    try {
      const response = await rename(to);
      expect(committing).toHaveBeenCalledOnce();
      return response;
    } finally {
      committing.mockRestore();
      checkout.mockRestore();
    }
  }
  return { send, plain, tagged, others, deleted, stored, rename, renameHolding };
}

test.each([
  ['spell', 'Fly'], ['item', 'Shield'], ['spell', '"Fly" \\ 50%_up'],
] as const)('renaming the %s %s holds only the creatures with a tag, and the others stay editable', async (tag, name) => {
  const { send, plain, tagged, others, stored, renameHolding } = await namesakes(tag, name);
  const before = await stored();
  const locks: number[][] = [];

  // A failure at the commit takes back every repair.
  await renameHolding('Soaring', async locked => {
    locks.push(locked);
    throw new Error('The connection was lost.');
  }).then(response => expect(response.status).toBe(500));
  expect(await stored()).toEqual(before);

  const renamed = await renameHolding('Soaring', async locked => {
    locks.push(locked);
    expect(locked).not.toContain(plain[0]);
    await send('put', `/entities/${plain[0]}`, { data: { printedDetails: { speed: `${name} 90 ft.` } } }).expect(200);
  });
  // The tags of another source and family are read again under the lock, and stay.
  const holding = [...Object.values(tagged), others];
  expect(locks).toEqual([holding, holding]);
  expect(renamed.body).toMatchObject({ renamed: { entities: 4, characters: 0, items: 0, options: 0, spells: 0, total: 4 } });
  expect(await stored()).toEqual(new Map<number, unknown>([
    ...before,
    [plain[0], [{ speed: `${name} 90 ft.` }, null]],
    [tagged.line, [{ gear: `{@item Spear|XPHB}, {@${tag} Soaring|homebrew} (2)`, summonedBy: `{@${tag} Soaring}` }, null]],
    [tagged.mixed, [{ speed: `${name} 60 ft.`, summonedBy: `{@${tag.toUpperCase()} Soaring|homebrew|“up”}` }, null]],
    [tagged.header, [null, ['First.', `Then {@${tag} Soaring}.`]]],
    [tagged.hidden, [{ ac: `12 (with {@${tag} Soaring})` }, null]],
  ]));
});

test('a tag whose letters MySQL and the app pair differently is still repaired', async () => {
  const { createEntity, send } = await createCompendium();
  const spell = ((await send('post', '/spells', { ...spellInput('İce Wing'), placement: { campaignIds: null, hidden: false } }).expect(201)).body as { spell: Spell }).spell;
  const { templateId } = await createEntity('Drake', { printedDetails: {
    speed: 'İce Wing 60 ft.', summonedBy: `{@spell ${'İce Wing'.toLowerCase()}|homebrew}`,
  } });
  expect((await send('put', `/spells/${spell.id}`, spellInput('Frost Wing')).expect(200)).body).toMatchObject({ renamed: { entities: 1, total: 1 } });
  expect(((await send('get', `/entities/${templateId}`).expect(200)).body as { entity: DnD5eEntityDetails }).entity.printedDetails)
    .toEqual({ speed: 'İce Wing 60 ft.', summonedBy: '{@spell Frost Wing|homebrew}' });
});

test('a rename waits for an edit of a tagged creature and repairs the lines that edit left', async () => {
  const { tagged, stored, rename } = await namesakes('spell', 'Fly');
  let renaming: Promise<{ status: number; body: unknown }> | undefined;
  try {
    await withTransaction(dnd5ePool, async editor => {
      await editor.execute('UPDATE entities SET printed_details = ? WHERE id = ?', [JSON.stringify({ speed: 'Fly 60 ft.' }), tagged.line]);
      await editor.execute('UPDATE entities SET printed_details = ? WHERE id = ?', [JSON.stringify({ gear: '{@spell fly|homebrew}, Fly' }), tagged.mixed]);
      renaming = rename('Soaring').then(({ status, body }) => ({ status, body: body as unknown }));
      await vi.waitFor(async () => {
        const [waits] = await editor.query<RowDataPacket[]>('SELECT 1 FROM performance_schema.data_lock_waits');
        expect(waits).not.toEqual([]);
      }, { timeout: 3000 });
    });
  } finally {
    await renaming;
  }
  expect(await renaming).toMatchObject({ status: 200, body: { renamed: { entities: 3, total: 3 } } });
  const after = await stored();
  expect(after.get(tagged.line)).toEqual([{ speed: 'Fly 60 ft.' }, null]);
  expect(after.get(tagged.mixed)).toEqual([{ gear: '{@spell Soaring|homebrew}, Fly' }, null]);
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

test('a player character without a build has no printed lines, whether created as one or made one', async () => {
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
