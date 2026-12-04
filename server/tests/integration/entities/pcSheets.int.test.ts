import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eIdentifiedInventory } from 'shared/domain/encounters/dnd5e/inventory.js';
import type { Item, ItemInput } from 'shared/domain/dnd5e/item.js';
import type { PcBuild, PcClassId, PcGrantId, PcSheet, PcSheetConflict } from 'shared/DTO/pcSheets/types.js';
import { dnd5ePool } from 'src/db.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const WIZARD = 'wiz' as PcClassId;

const pcInput = (name: string) => ({
  name, size: 'medium', ac: 12, hp: 20, speed: 30, imageUrl: null,
  abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
});

const wizard = (build: PcBuild, level = 3): PcBuild => ({
  ...build, startingClassId: WIZARD, classes: [{ id: WIZARD, origin: { name: 'Wizard' }, level, hitDie: 6 }],
});

async function catalogOption(
  kind: string, name: string, options: { hidden?: boolean; campaignId?: number; text?: string; choices?: unknown[] } = {},
) {
  const content = JSON.stringify({ sections: [{ text: options.text ?? `${name} rules.` }], metadata: {}, choices: options.choices ?? [] });
  const [result] = await dnd5ePool.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.pc_catalog_options (kind, name, source, families, search_text, content, campaign_id, is_hidden)
     VALUES (?, ?, 'HB', '[]', '', ?, ?, ?)`,
    [kind, name, content, options.campaignId ?? null, options.hidden ? 1 : 0],
  );
  return result.insertId;
}

async function sheetRow(entityId: number) {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>(
    'SELECT build_revision, play_revision, carry_revision FROM dnd5e.pc_sheets WHERE entity_id = ?', [entityId],
  );
  return rows[0] ?? null;
}

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const owner = await createPlayer();
  const other = await createPlayer();
  const outsider = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [owner.user, other.user] });
  const elsewhere = await createCampaign(gm.user, { members: [owner.user] });

  const pc = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), owner.token)
    .send(pcInput('Lin')).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const id = pc.templateId;

  const sheetUrl = (path = '', campaignId = campaign.id, entityId = id) =>
    `/api/dnd5e/entities/${entityId}/pc-sheet${path}?campaignId=${campaignId}`;
  const get = (token: string, campaignId?: number, entityId?: number) =>
    asToken(http.get(sheetUrl('', campaignId, entityId)), token);
  const read = async (token = owner.token) => (await get(token).expect(200)).body as PcSheet;
  const saveBuild = (token: string, body: unknown, campaignId?: number, entityId?: number) =>
    asToken(http.put(sheetUrl('/build', campaignId, entityId)), token).send(body as object);
  const command = (token: string, body: unknown, campaignId?: number, entityId?: number) =>
    asToken(http.post(sheetUrl('/commands', campaignId, entityId)), token).send(body as object);
  const legacy = async (token = owner.token) =>
    ((await asToken(http.get(`/api/dnd5e/entities/mine/${id}?campaignId=${campaign.id}`), token).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  const updateMine = (data: unknown) =>
    asToken(http.put(`/api/dnd5e/entities/mine/${id}?campaignId=${campaign.id}`), owner.token).send({ data });
  const inventoryUrl = `/api/dnd5e/entities/${id}/inventory?campaignId=${campaign.id}`;
  const inventory = async (token = owner.token) =>
    (await asToken(http.get(inventoryUrl), token).expect(200)).body as DnD5eIdentifiedInventory;
  const replaceInventory = (items: unknown[], token = owner.token) =>
    asToken(http.put(inventoryUrl), token).send({ items }).expect(200);
  const revisions = (sheet: PcSheet) => sheet.revisions;

  return {
    http, gm, owner, other, outsider, campaign, elsewhere, id, sheetUrl, get, read, saveBuild, command, legacy, updateMine,
    inventory, replaceInventory, revisions,
  };
}

describe('who can read and write a character sheet', () => {
  test('the owner and the GM read it; other players, another campaign, a character outside the party and an NPC are the same 404, and nothing is written', async () => {
    const { http, gm, owner, other, outsider, campaign, elsewhere, id, get, read, saveBuild, command, updateMine } = await setup();
    await updateMine({ skills: { stealth: '+7' }, languages: ['Common', 'Elvish'], alignment: 'CG' }).expect(200);

    const sheet = await read();
    expect(sheet.revisions).toEqual({ build: 0, play: 0, inventory: 0 });
    expect(sheet.build.training.languages).toEqual(['Common', 'Elvish']);
    expect(sheet.build.story.alignment).toBe('CG');
    expect(sheet.calculated.skills.stealth.total).toBe(7);
    expect(sheet.vitals).toMatchObject({ currentHp: 20, maxHp: 20, tempHp: 0, conditions: [] });
    expect(sheet.context).toMatchObject({ campaignId: campaign.id, authority: { kind: 'persistent' }, capabilities: { editBuild: true } });
    expect(sheet.context.capabilities.commands).toEqual(expect.arrayContaining(['setCharges', 'spendCharge', 'rest', 'transferCoin']));
    expect((await read(gm.token)).entity.name).toBe('Lin');

    const npc = ((await asToken(http.post('/api/dnd5e/entities'), gm.token).send({
      data: { name: 'Goblin', role: 'npc', ac: 15, hp: 7, speeds: { walk: 30 }, size: 'small', alignment: 'NE', abilityScores: { str: 8, dex: 14, con: 10, int: 10, wis: 8, cha: 8 } },
      placement: { campaignIds: null, hidden: false },
    }).expect(201)).body as { insertId: number }).insertId;
    const save = { expectedRevision: 0, build: sheet.build };
    const spend = { kind: 'setInspiration', inspired: true, expected: { play: 0 } };
    for (const [token, campaignId, entityId] of [
      [other.token, campaign.id, id], [outsider.token, campaign.id, id], [owner.token, elsewhere.id, id], [gm.token, campaign.id, npc],
    ] as const) {
      await get(token, campaignId, entityId).expect(404);
      await saveBuild(token, save, campaignId, entityId).expect(404);
      await command(token, spend, campaignId, entityId).expect(404);
    }

    // Out of the party: the owner loses the sheet, the GM keeps it.
    await asToken(http.delete(`/api/campaigns/${campaign.id}/party/${id}`), gm.token).expect(204);
    await get(owner.token).expect(404);
    await command(owner.token, spend).expect(404);
    await read(gm.token);
    expect(await sheetRow(id)).toBeNull();
  });
});

describe('the build owns the stat-block fields it shares with the entity', () => {
  test('a build save writes them through, and legacy saves of them update the build and its revision', async () => {
    const { http, gm, owner, campaign, id, read, saveBuild, legacy, updateMine } = await setup();
    await updateMine({ skills: { stealth: '+7' } }).expect(200);
    const base = (await read()).build;

    const build: PcBuild = {
      ...wizard(base), training: { ...base.training, languages: ['Common', 'Draconic'] },
      story: { ...base.story, alignment: 'CG' }, skills: { arcana: { rank: 'proficient' } }, saves: { int: { rank: 'proficient' } },
    };
    const saved = (await saveBuild(owner.token, { expectedRevision: 0, build, entity: { hp: 24 } }).expect(200)).body as PcSheet;
    expect(saved.revisions.build).toBe(1);
    expect(saved.calculated.skills.arcana.total).toBe(5);
    // The legacy Stealth total stays a manual override until someone derives it.
    expect(saved.calculated.skills.stealth.total).toBe(7);

    const statBlock = await legacy();
    expect(statBlock).toMatchObject({
      hp: 24, languages: ['Common', 'Draconic'], alignment: 'CG', ac: 12, passivePerception: 10, controllerUserIds: [owner.user.id],
    });
    expect(statBlock.skills).toEqual({ arcana: '+5', stealth: '+7' });
    expect(statBlock.saves).toEqual({ int: '+5' });

    // An unchanged legacy round trip of written-through values is not a build change.
    await updateMine({ skills: statBlock.skills, saves: statBlock.saves, hp: 26 }).expect(200);
    expect((await read()).revisions.build).toBe(1);

    await updateMine({ languages: ['Common', 'Elvish'], skills: { ...statBlock.skills, arcana: '+9' } }).expect(200);
    let sheet = await read();
    expect(sheet.revisions.build).toBe(2);
    expect(sheet.build.training.languages).toEqual(['Common', 'Elvish']);
    expect(sheet.calculated.skills.arcana.total).toBe(9);

    await asToken(http.put(`/api/dnd5e/entities/${id}?campaignId=${campaign.id}`), gm.token).send({ data: { ac: 17 } }).expect(200);
    sheet = await read(gm.token);
    expect(sheet.revisions.build).toBe(3);
    expect(sheet.build.armor.manual).toBe(17);
    expect(sheet.calculated.ac.total).toBe(17);
    expect((await legacy()).languages).toEqual(['Common', 'Elvish']);

    const derived = (await saveBuild(gm.token, {
      expectedRevision: 3, build: { ...sheet.build, skills: { ...sheet.build.skills, arcana: { rank: 'expertise', totalOverride: null } } },
    }).expect(200)).body as PcSheet;
    expect(derived.calculated.skills.arcana.total).toBe(7);
    // A client that leaves overrides out keeps the stored choices: the written-through +7 is not pinned.
    const raised = (await saveBuild(gm.token, {
      expectedRevision: 4, build: { ...derived.build, skills: { arcana: { rank: 'expertise' } } },
      entity: { abilityScores: { ...derived.entity.abilityScores, int: 18 } },
    }).expect(200)).body as PcSheet;
    expect(raised.calculated.skills.arcana.total).toBe(8);
    expect(raised.calculated.skills.stealth.total).toBe(7);
  });
});

describe('build and play revisions are independent', () => {
  test('a slot spent and a later build save both survive, and of two saves from one revision exactly one wins', async () => {
    const { owner, gm, read, saveBuild, command } = await setup();
    const built = (await saveBuild(owner.token, { expectedRevision: 0, build: wizard((await read()).build) }).expect(200)).body as PcSheet;

    const spent = (await command(owner.token, { kind: 'spendPool', poolId: 'slot:1', amount: 1, expected: { build: 1, play: 0 } }).expect(200)).body as PcSheet;
    expect(spent.revisions).toMatchObject({ build: 1, play: 1 });
    await saveBuild(gm.token, { expectedRevision: 1, build: { ...built.build, story: { ...built.build.story, backstory: 'Raised by owls.' } } }).expect(200);

    const fresh = await read();
    expect(fresh.calculated.pools.find(pool => pool.id === 'slot:1')).toMatchObject({ capacity: 4, current: 3 });
    expect(fresh.build.story.backstory).toBe('Raised by owls.');

    const race = await Promise.all(['First', 'Second'].map(name =>
      saveBuild(owner.token, { expectedRevision: 2, build: { ...fresh.build, story: { ...fresh.build.story, notes: name } } })));
    expect(race.map(response => response.status).sort()).toEqual([200, 409]);
    const lost = race.find(response => response.status === 409)!.body as PcSheetConflict;
    expect(lost).toMatchObject({ reason: 'stale', domain: 'build', sheet: { revisions: { build: 3, play: 1 } } });
    const winner = (race.find(response => response.status === 200)!.body as PcSheet).build.story.notes;
    expect((await read()).build.story.notes).toBe(winner);

    const stale = (await command(owner.token, { kind: 'setXp', xp: 300, expected: { play: 0 } }).expect(409)).body as PcSheetConflict;
    expect(stale).toMatchObject({ reason: 'stale', domain: 'play', sheet: { play: { xp: 0 }, revisions: { play: 1 } } });
  });
});

describe('catalog references resolve on the server', () => {
  test('an unassignable option or an invalid class leaves entity and sheet rows unchanged; an accepted one keeps its approved text', async () => {
    const { owner, campaign, elsewhere, id, read, saveBuild, legacy } = await setup();
    const alert = await catalogOption('feat', 'Alert', {
      text: 'Add your proficiency bonus to initiative.',
      choices: [{ key: 'skill', label: 'Skill', kind: 'skill', count: 1, values: [{ value: 'arcana', label: 'Arcana' }, { value: 'history', label: 'History' }] }],
    });
    const hidden = await catalogOption('feat', 'Secret Feat', { hidden: true });
    const scopedAway = await catalogOption('feat', 'Away Feat', { campaignId: elsewhere.id });
    const base = (await read()).build;
    const feature = (catalogId: number, skill = 'arcana') => ({
      id: 'feat-1' as PcGrantId, name: 'Whatever', source: { name: 'Forged', catalogId }, category: 'feat' as const,
      choices: [{ key: 'skill', selections: [{ key: skill, label: 'Forged label' }] }], paragraphs: ['Forged text.'],
    });

    const classAsFeat = { ...wizard(base), classes: [{ id: WIZARD, origin: { name: 'Wizard', catalogId: alert }, level: 3, hitDie: 6 as const }] };
    const refused = await saveBuild(owner.token, { expectedRevision: 0, build: classAsFeat, entity: { name: 'Renamed' } }).expect(400);
    expect(refused.body.details).toEqual([expect.objectContaining({ path: 'build.classes.0.origin.catalogId' })]);
    for (const optionId of [hidden, scopedAway, 999_999]) {
      await saveBuild(owner.token, { expectedRevision: 0, build: { ...base, features: [feature(optionId)] } }).expect(400);
    }
    await saveBuild(owner.token, { expectedRevision: 0, build: wizard(base, 21) }).expect(400);
    const badChoice = await saveBuild(owner.token, { expectedRevision: 0, build: { ...base, features: [feature(alert, 'stealth')] } }).expect(400);
    expect(badChoice.body.details).toEqual([expect.objectContaining({ path: 'build.features.0.choices.0.selections.0.key' })]);
    expect(await sheetRow(id)).toBeNull();
    expect((await legacy()).name).toBe('Lin');

    const saved = (await saveBuild(owner.token, { expectedRevision: 0, build: { ...base, features: [feature(alert)] } }).expect(200)).body as PcSheet;
    expect(saved.build.features[0]).toMatchObject({
      name: 'Alert', source: { name: 'Alert', book: 'HB', catalogId: alert }, paragraphs: ['Add your proficiency bonus to initiative.'],
      choices: [{ key: 'skill', selections: [{ key: 'arcana', label: 'Arcana' }] }],
    });

    // A later catalog edit does not rewrite the acquired text, nor can the client.
    await dnd5ePool.execute(
      "UPDATE dnd5e.pc_catalog_options SET content = JSON_SET(content, '$.sections[0].text', 'Changed.') WHERE id = ?", [alert]);
    const resaved = (await saveBuild(owner.token, {
      expectedRevision: 1, build: { ...saved.build, features: [{ ...saved.build.features[0], name: 'Ever Ready', paragraphs: ['Forged.'] }] },
    }).expect(200)).body as PcSheet;
    expect(resaved.build.features[0]).toMatchObject({ name: 'Ever Ready', paragraphs: ['Add your proficiency bonus to initiative.'] });
    expect(campaign.id).toBeGreaterThan(0);
  });
});

describe('play commands', () => {
  test('pools spend to zero, refuse overuse and recover through short and long rests', async () => {
    const { owner, read, saveBuild, command } = await setup();
    await saveBuild(owner.token, { expectedRevision: 0, build: wizard((await read()).build) }).expect(200);
    const run = async (body: Record<string, unknown>, status = 200) => {
      const sheet = await read();
      return (await command(owner.token, { ...body, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(status)).body as PcSheet & PcSheetConflict;
    };

    await run({ kind: 'spendPool', poolId: 'slot:1', amount: 4 });
    const overuse = await run({ kind: 'spendPool', poolId: 'slot:1', amount: 1 }, 409);
    expect(overuse.reason).toBe('resource');
    await run({ kind: 'setHp', hp: 5 });

    const short = await run({ kind: 'rest', rest: { kind: 'short', completed: true, hitDice: [{ poolId: `hd:${WIZARD}`, roll: 4 }] } });
    expect(short.vitals.currentHp).toBe(10);
    expect(short.calculated.pools.find(pool => pool.id === `hd:${WIZARD}`)).toMatchObject({ current: 2 });
    expect(short.calculated.pools.find(pool => pool.id === 'slot:1')).toMatchObject({ current: 0 });

    await run({ kind: 'rest', rest: { kind: 'long', completed: true } });
    const rested = await read();
    expect(rested.vitals.currentHp).toBe(20);
    expect(rested.calculated.pools.find(pool => pool.id === 'slot:1')).toMatchObject({ current: 4 });
    expect(rested.calculated.pools.find(pool => pool.id === `hd:${WIZARD}`)).toMatchObject({ current: 3 });
    expect(rested.revisions.play).toBe(4);
  });

  test('two calls consuming the last item store one decrement', async () => {
    const { owner, command, inventory, replaceInventory } = await setup();
    await replaceInventory([{ name: 'Potion of Healing', quantity: 1 }]);
    const { items: [potion], revision } = await inventory();

    const race = await Promise.all([1, 2].map(() =>
      command(owner.token, { kind: 'consumeItem', rowId: potion.rowId, amount: 1, expected: { inventory: revision } })));
    expect(race.map(response => response.status).sort()).toEqual([200, 409]);
    expect(await inventory()).toEqual({ items: [], revision: revision + 1 });
  });

  test('a coin transfer moves gear and purse together, and a failure after the gear write stores neither', async () => {
    const { owner, id, read, command, inventory, replaceInventory } = await setup();
    await replaceInventory([{ name: 'Gold idol', quantity: 1 }, { name: 'Coin pouch', quantity: 10 }]);
    // The marker is server-owned and has no HTTP producer yet: classify the row as a GM import would.
    await dnd5ePool.execute(
      "UPDATE dnd5e.entities SET inventory = JSON_SET(inventory, '$[1].coinTransfer', JSON_OBJECT('denomination', 'gp')) WHERE id = ?", [id]);
    const { items: [idol, pouch] } = await inventory();
    const transfer = async (rowId: string, amount: number, status: number) => {
      const sheet = await read();
      return (await command(owner.token, { kind: 'transferCoin', coin: 'gp', amount, rowId, expected: { play: sheet.revisions.play, inventory: sheet.revisions.inventory } })
        .expect(status)).body as PcSheet & PcSheetConflict;
    };

    expect((await transfer(idol.rowId, 1, 409)).reason).toBe('eligibility');
    const moved = await transfer(pouch.rowId, 4, 200);
    expect(moved.play.coins.gp).toBe(4);
    expect(moved.inventory.items.find(row => row.rowId === pouch.rowId)?.quantity).toBe(6);

    const before = await read();
    await dnd5ePool.query(`CREATE TRIGGER pc_sheet_write_fails BEFORE INSERT ON dnd5e.pc_sheets FOR EACH ROW
      BEGIN IF NEW.entity_id = ${id} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected'; END IF; END`);
    try {
      await transfer(pouch.rowId, 2, 500);
    } finally {
      await dnd5ePool.query('DROP TRIGGER IF EXISTS pc_sheet_write_fails');
    }
    const after = await read();
    expect(after.revisions).toEqual(before.revisions);
    expect(after.play.coins.gp).toBe(4);
    expect(after.inventory.items.find(row => row.rowId === pouch.rowId)?.quantity).toBe(6);
  });

  test('gear commands split a tracked copy out of a stack, keep custom attunement server-owned, and set charges within capacity', async () => {
    const { http, gm, owner, id, campaign, read, command, inventory, replaceInventory } = await setup();
    await replaceInventory([{ name: 'Lucky charm', quantity: 2 }]);
    const { items: [stack] } = await inventory();
    const gear = async (body: Record<string, unknown>, status = 200) => {
      const sheet = await read();
      return (await command(owner.token, { ...body, expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory } })
        .expect(status)).body as PcSheet & PcSheetConflict;
    };

    const attuned = await gear({ kind: 'attune', rowId: stack.rowId, completedRest: true });
    const [rest, copy] = attuned.inventory.items;
    expect(rest).toMatchObject({ rowId: stack.rowId, quantity: 1 });
    expect(rest.copy).toBeUndefined();
    expect(copy).toMatchObject({ quantity: 1, copy: { attuned: true, customAttunement: { identity: stack.rowId } } });
    expect(copy.rowId).not.toBe(stack.rowId);
    // The other charm is the same custom item: one attuned copy per item.
    expect((await gear({ kind: 'attune', rowId: stack.rowId, completedRest: true }, 409)).reason).toBe('eligibility');
    await gear({ kind: 'attune', rowId: copy.rowId, completedRest: true, customAttunement: { identity: 'forged' } }, 400);

    const wand = ((await asToken(http.post('/api/dnd5e/items'), gm.token).send({
      placement: { campaignIds: null, hidden: false }, name: 'Wand of Sparks', source: 'HB', category: 'wand', rarity: 'uncommon',
      requiresAttunement: false, aliases: [], details: { description: 'Sparks.', charges: 3 },
    } satisfies ItemInput & { placement: unknown }).expect(201)).body as { item: Item }).item;
    await asToken(http.post(`/api/dnd5e/entities/${id}/inventory/items?campaignId=${campaign.id}`), owner.token)
      .send({ itemId: wand.id, quantity: 1 }).expect(201);
    const wandRow = (await inventory()).items.find(row => row.itemId === wand.id)!;
    const charges = async (body: Record<string, unknown>, status = 200) => {
      const sheet = await read();
      return (await command(owner.token, { ...body, rowId: wandRow.rowId, expected: { inventory: sheet.revisions.inventory } })
        .expect(status)).body as PcSheet & PcSheetConflict;
    };
    await charges({ kind: 'spendCharge', amount: 2 });
    expect((await inventory()).items.find(row => row.rowId === wandRow.rowId)?.copy).toEqual({ charges: { current: 1, max: 3 } });
    expect((await charges({ kind: 'spendCharge', amount: 2 }, 409)).reason).toBe('resource');
    await charges({ kind: 'setCharges', current: 4 }, 400);
    await charges({ kind: 'setCharges', current: 3 });
    expect((await inventory()).items.find(row => row.rowId === wandRow.rowId)?.copy).toEqual({ charges: { current: 3, max: 3 } });
  });

  test("a player's conflict carries only what their read shows", async () => {
    const { http, gm, owner, id, campaign, read, command } = await setup();
    const relic = ((await asToken(http.post('/api/dnd5e/items'), gm.token).send({
      placement: { campaignIds: null, hidden: true }, name: 'Sealed Relic', source: 'HB', category: 'wondrous item', rarity: 'rare',
      requiresAttunement: false, aliases: [], details: { description: 'Secret.' },
    } satisfies ItemInput & { placement: unknown }).expect(201)).body as { item: Item }).item;
    await asToken(http.post(`/api/dnd5e/entities/${id}/inventory/items?campaignId=${campaign.id}`), gm.token)
      .send({ itemId: relic.id, quantity: 1 }).expect(201);

    const sheet = await read();
    const stale = (await command(owner.token, { kind: 'consumeItem', rowId: sheet.inventory.items[0].rowId, amount: 1, expected: { inventory: 0 } })
      .expect(409)).body as PcSheetConflict;
    expect(stale.sheet.inventory.items).toEqual([expect.objectContaining({ name: 'Sealed Relic', quantity: 1 })]);
    expect(stale.sheet.inventory.items[0].itemId).toBeUndefined();
    expect(JSON.stringify(stale)).not.toContain('Secret');
    expect((await read(gm.token)).inventory.items[0].itemId).toBe(relic.id);
  });
});
