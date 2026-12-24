import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { CompendiumPlacement } from 'shared/domain/compendiumScope.js';
import type { Item, ItemEffect, ItemInput } from 'shared/domain/dnd5e/item.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import type { DnD5eIdentifiedInventory, DnD5eInventoryItem } from 'shared/domain/encounters/dnd5e/inventory.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcCoveredLevels } from 'shared/domain/encounters/dnd5e/pcLevels.js';
import { expectedPcCommandDomains } from 'shared/domain/encounters/dnd5e/pcResources.js';
import type { PcBuild, PcBuildSave, PcClassId, PcLevelRecord, PcSheet, PcSheetCommand } from 'shared/DTO/pcSheets/types.js';
import type { SocketAck } from 'shared/sockets/types.js';
import encounterService from 'src/api/encounters/encounterService.js';
import { dnd5ePool } from 'src/db.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { reviewed } from '../../fixtures/lifecycle.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';

// Maximum HP follows Constitution from items through the HP credit. Fighter 5, CON 14 (+2), records 10 / 6 / 6 / 6 / 6:
// maximum 44. Constitution 19 (+4) gives 54.

const FIGHTER = 'fighter' as PcClassId;
const con = (mode: 'set' | 'bonus', value: number): ItemEffect => ({ kind: 'abilityScore', ability: 'con', mode, value });
const start: DnD5eEncounterEvent = { type: 'startCombat', values: {} };

async function setup() {
  const http = createHttpAgent();
  const [gm, owner] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [owner.user] });
  const scope = `?campaignId=${campaign.id}`;
  const id = ((await asToken(http.post(`/api/dnd5e/entities/mine${scope}`), owner.token).send({
    name: 'Brann', size: 'medium', ac: 12, hp: 44, speed: 30, imageUrl: null, abilityScores: { str: 14, dex: 14, con: 14, int: 10, wis: 10, cha: 10 },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId;
  await asToken(http.post(`/api/dnd5e/party-levels${scope}`), gm.token).send({ grants: [{ entityId: id, toLevel: 20 }] }).expect(200);

  const url = `/api/dnd5e/entities/${id}`;
  const read = async () => (await asToken(http.get(`${url}/pc-sheet${scope}`), owner.token).expect(200)).body as PcSheet;
  const command = async (body: { kind: PcSheetCommand['kind'] } & Record<string, unknown>) => {
    const { revisions } = await read();
    const expected = Object.fromEntries(expectedPcCommandDomains(body.kind).map(domain => [domain, revisions[domain]]));
    return (await asToken(http.post(`${url}/pc-sheet/commands${scope}`), owner.token).send({ ...body, expected }).expect(200)).body as PcSheet;
  };
  /** A build save over the sheet as it is now. */
  const save = async (change: Partial<PcBuildSave> = {}, status = 200) => {
    const { build, revisions } = await read();
    return (await asToken(http.put(`${url}/pc-sheet/build${scope}`), owner.token)
      .send({ expectedRevision: revisions.build, build, ...change }).expect(status)).body as PcSheet;
  };
  const carry = async (items: DnD5eInventoryItem[]) =>
    ((await asToken(http.put(`${url}/inventory${scope}`), owner.token).send({ items }).expect(200)).body as DnD5eIdentifiedInventory).items;
  const createItem = async (input: Partial<ItemInput>, placement: CompendiumPlacement = { campaignIds: null, hidden: false }) => ((await asToken(http.post(
    `/api/dnd5e/items${placement.campaignIds ? `?campaignId=${placement.campaignIds[0]}` : ''}`), gm.token).send({
    name: 'Thing', source: 'HB', category: 'wondrous item', rarity: 'uncommon', requiresAttunement: false, aliases: [], details: {}, ...input, placement,
  }).expect(201)).body as { item: Item }).item;
  const editStatBlock = (data: Partial<DnD5eEntityDetails>) => asToken(http.put(`${url}${scope}`), gm.token).send({ data }).expect(200);
  /** The GM's Gear save in the Compendium with no campaign selected. */
  const carryWithoutCampaign = async (items: DnD5eInventoryItem[]) =>
    ((await asToken(http.put(`${url}/inventory`), gm.token).send({ items }).expect(200)).body as DnD5eIdentifiedInventory).items;
  const deleteItem = (itemId: number) => asToken(http.delete(`/api/dnd5e/items/${itemId}`), gm.token).expect(204);
  /** What is stored, read past the API. */
  const stored = async () => {
    const [[row]] = await dnd5ePool.execute<RowDataPacket[]>(
      `SELECT e.hp, e.current_hp, s.build, s.build_revision, s.play_revision, s.carry_revision
       FROM dnd5e.entities e JOIN dnd5e.pc_sheets s ON s.entity_id = e.id WHERE e.id = ?`, [id]);
    return {
      maximum: row.hp as number, credit: (row.build as PcBuild).hpCredit ?? 0, currentHp: row.current_hp as number | null,
      revisions: { build: row.build_revision as number, play: row.play_revision as number, carry: row.carry_revision as number },
    };
  };

  const levels = [10, 6, 6, 6, 6].map((value, index): PcLevelRecord =>
    ({ level: index + 1, classId: FIGHTER, hp: { method: index ? 'average' : 'max', value }, spells: [] }));
  const { build } = await read();
  await save({ build: { ...build, startingClassId: FIGHTER, classes: [{ id: FIGHTER, origin: { name: 'Fighter' }, level: 5, hitDie: 10 }], levels } });
  expect(await stored()).toMatchObject({ maximum: 44, credit: 0, currentHp: null });
  return { gm, campaign, id, read, command, save, carry, carryWithoutCampaign, createItem, editStatBlock, deleteItem, stored };
}

type Made = Awaited<ReturnType<typeof setup>>;
const createAmulet = (made: Made) =>
  made.createItem({ name: 'Amulet of Health', requiresAttunement: true, details: { effects: [con('set', 19)] } });
const createBelt = (made: Made) => made.createItem({ name: 'Sturdy Belt', details: { effects: [con('bonus', 2)] } });

/** Carries the amulet and attunes to it: 54, with 10 credited. */
async function wearAmulet(made: Made) {
  const amulet = await createAmulet(made);
  const [row] = await made.carry([{ name: 'Amulet', quantity: 1, itemId: amulet.id }]);
  const sheet = await made.command({ kind: 'attune', rowId: row.rowId, completedRest: true });
  return { amulet, row, sheet };
}

/** The character in a started encounter, which holds its hit points until `end`. */
async function enter(made: Made) {
  const sockets = await startSocketServer();
  const encounterId = await encounterService.insertEncounter('dnd5e', {
    system_id: await encounterService.getSystemId('dnd5e'), campaign_id: made.campaign.id, name: 'Bridge', gm_notes: [],
  }, made.gm.user);
  const socket = await sockets.connect('/encounter', made.gm.token);
  expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
  const apply = async (...events: DnD5eEncounterEvent[]) =>
    expect(await emitWithAck(socket, 'encounter:request', encounterRequest(events, { encounterId })) as SocketAck).toEqual({ success: true });
  await apply(addEntity(made.id), start);
  return { end: async () => apply(await reviewed(encounterId, 'endCombat')) };
}

const withCon = (sheet: PcSheet, score: number) => ({ ...sheet.entity.abilityScores, con: score });

describe('the Amulet of Health on a level 5 character with Constitution 14', () => {
  test('attuning raises maximum HP by 10 at once, ending the attunement takes it back, and the answer holds the stored revisions', async () => {
    const made = await setup();
    const before = await made.stored();
    const { row, sheet } = await wearAmulet(made);
    expect(sheet.calculated.abilities.con.score).toBe(19);
    expect(sheet.vitals).toMatchObject({ maxHp: 54, currentHp: 54 });
    expect(sheet.calculated.hp).toEqual({ bonus: 10, owed: 0 });
    const worn = await made.stored();
    expect(worn).toEqual({ maximum: 54, credit: 10, currentHp: null, revisions: {
      build: before.revisions.build + 1, play: before.revisions.play + 1, carry: before.revisions.carry + 1,
    } });
    expect(sheet.revisions).toMatchObject({ build: worn.revisions.build, play: worn.revisions.play });

    const off = await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
    expect(off.vitals).toMatchObject({ maxHp: 44, currentHp: 44 });
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
  });

  test('an unrelated Gear edit and a build save move nothing, and deleting the row takes the hit points off', async () => {
    const made = await setup();
    const { row } = await wearAmulet(made);
    const worn = await made.stored();
    await made.carry([row, { name: 'Rope', quantity: 1 }]);
    await made.save();
    expect(await made.stored()).toEqual(worn);
    await made.carry([]);
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
  });

  test('a score typed on the sheet or by the GM moves no HP, and the amulet later gives back only what it still gives', async () => {
    const made = await setup();
    const { row, sheet } = await wearAmulet(made);
    await made.save({ entity: { abilityScores: withCon(sheet, 16) } });
    expect(await made.stored()).toMatchObject({ maximum: 54, credit: 5 });
    // Above 19 the amulet does nothing.
    await made.editStatBlock({ abilityScores: withCon(sheet, 20) });
    expect(await made.stored()).toMatchObject({ maximum: 54, credit: 0 });
    await made.editStatBlock({ abilityScores: withCon(sheet, 16) });
    expect(await made.stored()).toMatchObject({ maximum: 54, credit: 5 });
    await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
    expect(await made.stored()).toMatchObject({ maximum: 49, credit: 0 });
  });

  test('a typed maximum is stored as typed, and ending the attunement takes the item\'s part off it', async () => {
    const made = await setup();
    const { row } = await wearAmulet(made);
    await made.save({ entity: { hp: 60 }, typedMaximum: true, confirmedMaximum: { maximum: 60, credit: 10 } });
    expect(await made.stored()).toMatchObject({ maximum: 60, credit: 10 });
    await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
    expect(await made.stored()).toMatchObject({ maximum: 50, credit: 0 });
  });

  test('a character who wore it before keeps an unrelated Gear edit from moving HP, and settles by hand', async () => {
    const made = await setup();
    const { row } = await wearAmulet(made);
    // As stored before items counted.
    await dnd5ePool.execute("UPDATE dnd5e.pc_sheets SET build = JSON_REMOVE(build, '$.hpCredit') WHERE entity_id = ?", [made.id]);
    await dnd5ePool.execute('UPDATE dnd5e.entities SET hp = 44 WHERE id = ?', [made.id]);
    await made.carry([row, { name: 'Rope', quantity: 1 }]);
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
    expect((await made.read()).calculated.hp).toEqual({ bonus: 10, owed: 10 });
    expect((await made.command({ kind: 'settleMaxHp' })).vitals.maxHp).toBe(54);
    expect(await made.stored()).toMatchObject({ maximum: 54, credit: 10 });
  });

  test('deleting the catalog item leaves its part to settle, once', async () => {
    const made = await setup();
    const { amulet, row } = await wearAmulet(made);
    await made.deleteItem(amulet.id);
    await made.carry([row, { name: 'Rope', quantity: 1 }]);
    expect(await made.stored()).toMatchObject({ maximum: 54, credit: 10 });
    expect((await made.command({ kind: 'settleMaxHp' })).vitals.maxHp).toBe(44);
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
  });
});

test.each([
  ['the save that makes it an NPC', [{ role: 'npc', con: 16 }, { role: 'pc' }]],
  ['a save while it is an NPC', [{ role: 'npc' }, { con: 16 }, { role: 'pc' }]],
  ['the save that makes it a character again', [{ role: 'npc' }, { role: 'pc', con: 16 }]],
] as const)('Constitution typed in %s moves no HP then or at the next build save', async (_, steps) => {
  const made = await setup();
  const { row } = await wearAmulet(made);
  const { entity } = await made.read();
  for (const step of steps) {
    await made.editStatBlock({
      ...('role' in step ? { role: step.role } : {}), ...('con' in step ? { abilityScores: { ...entity.abilityScores, con: step.con } } : {}),
    });
  }
  // From 16 the amulet gives +1 a level, so 5 of the 54 are the character's own.
  expect(await made.stored()).toMatchObject({ maximum: 54, credit: 5 });
  await made.save();
  expect(await made.stored()).toMatchObject({ maximum: 54, credit: 5 });
  await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
  expect(await made.stored()).toMatchObject({ maximum: 49, credit: 0 });
});

describe('an item equipped in Gear', () => {
  test('+2 Constitution counts with the equipped flag: a wounded character stays, a full one stays full, a lower maximum clamps', async () => {
    const made = await setup();
    const belt = await createBelt(made);
    const [row] = await made.carry([{ name: 'Belt', quantity: 1, itemId: belt.id }]);
    await made.command({ kind: 'setHp', hp: 30 });
    await made.carry([{ ...row, equipped: true }]);
    expect(await made.stored()).toMatchObject({ maximum: 49, credit: 5, currentHp: 30 });
    await made.command({ kind: 'setHp', hp: 49 });
    await made.carry([{ ...row, equipped: false }]);
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0, currentHp: 44 });
    await made.carry([{ ...row, equipped: true }]);
    expect(await made.stored()).toMatchObject({ maximum: 49, credit: 5, currentHp: 49 });
  });

  test('consuming the last equipped one takes its hit points, and the answer shows them', async () => {
    const made = await setup();
    const belt = await createBelt(made);
    const [row] = await made.carry([{ name: 'Belt', quantity: 1, itemId: belt.id, equipped: true }]);
    expect(await made.stored()).toMatchObject({ maximum: 49, credit: 5 });
    const sheet = await made.command({ kind: 'consumeItem', rowId: row.rowId, amount: 1 });
    expect(sheet.vitals.maxHp).toBe(44);
    const { maximum, revisions } = await made.stored();
    expect({ maximum, build: revisions.build, play: revisions.play }).toEqual({ maximum: 44, build: sheet.revisions.build, play: sheet.revisions.play });
  });

  test('an item that lowers Constitution books a negative credit, which later saves accept and unequipping gives back', async () => {
    const made = await setup();
    const curse = await made.createItem({ name: 'Withering Band', details: { effects: [con('bonus', -4)] } });
    const [row] = await made.carry([{ name: 'Band', quantity: 1, itemId: curse.id, equipped: true }]);
    const worn = await made.stored();
    expect(worn).toMatchObject({ maximum: 34, credit: -10 });
    await made.save({ confirmedMaximum: { maximum: 34, credit: -10 } });
    expect(await made.stored()).toEqual(worn);
    await made.carry([{ ...row, equipped: false }]);
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
  });
});

test('levels taken while wearing the amulet count it, and taking them back returns the maximum', async () => {
  const made = await setup();
  await wearAmulet(made);
  const { build } = await made.read();
  const sixth: PcLevelRecord = { level: 6, classId: FIGHTER, hp: { method: 'average', value: 6 }, spells: [] };
  const six = { ...build, classes: [{ ...build.classes[0], level: 6 }], levels: [...build.levels!, sixth] };
  // The level's own gain is sent, 6 + 2. The amulet adds its 2.
  await made.save({ build: six, entity: { hp: 62 }, confirmedMaximum: { maximum: 64, credit: 12 } });
  expect(await made.stored()).toMatchObject({ maximum: 64, credit: 12 });
  await made.save({ build, entity: { hp: 56 }, confirmedMaximum: { maximum: 54, credit: 10 } });
  expect(await made.stored()).toMatchObject({ maximum: 54, credit: 10 });
});

test('while an encounter holds the character the amount stays owed, a typed score moves none of it, and it is settled once after', async () => {
  const made = await setup();
  const amulet = await createAmulet(made);
  const [row] = await made.carry([{ name: 'Amulet', quantity: 1, itemId: amulet.id }]);
  const encounter = await enter(made);

  const before = await made.stored();
  const bound = await made.command({ kind: 'attune', rowId: row.rowId, completedRest: true });
  expect(bound.vitals.maxHp).toBe(44);
  expect(bound.calculated.hp).toEqual({ bonus: 10, owed: 10 });
  expect(await made.stored()).toEqual(before);

  const typed = await made.save({ entity: { abilityScores: withCon(bound, 16) } });
  expect(typed.calculated.hp).toEqual({ bonus: 5, owed: 10 });
  expect(await made.stored()).toMatchObject({ maximum: 44, credit: -5 });

  await encounter.end();
  expect((await made.command({ kind: 'settleMaxHp' })).vitals.maxHp).toBe(54);
  expect(await made.stored()).toMatchObject({ maximum: 54, credit: 5 });
});

describe('a roll owed below a typed total', () => {
  /** Level 6 taken without its roll, then 58 typed at level 7: 44, 12 + 2, and nothing yet from level 6. */
  async function typedTotal(made: Made) {
    const { build } = await made.read();
    const owed: PcLevelRecord = { level: 6, classId: FIGHTER, spells: [], rollOwed: true };
    const six = await made.save({ build: { ...build, classes: [{ ...build.classes[0], level: 6 }], levels: [...build.levels!, owed] } });
    const seventh: PcLevelRecord = { level: 7, classId: FIGHTER, hp: { method: 'manual', value: 12 }, spells: [] };
    await made.save({
      build: { ...six.build, classes: [{ ...build.classes[0], level: 7 }], levels: [...pcCoveredLevels(six.build.levels!, 7, 2), seventh] },
      entity: { hp: 58 }, typedMaximum: true, confirmedMaximum: { maximum: 58, credit: 0 },
    });
    expect(await made.stored()).toMatchObject({ maximum: 58, credit: 0 });
    return owed;
  }

  test('the amulet adds 2 on all seven levels, Undo of the total leaves five of them and the roll owed, and taking it off gives 44', async () => {
    const made = await setup();
    const owed = await typedTotal(made);
    const { row, sheet } = await wearAmulet(made);
    expect(await made.stored()).toMatchObject({ maximum: 72, credit: 14 });
    expect(sheet.build.levels?.[5]).toEqual({ ...owed, covered: { by: 7, modifier: 2 } });
    const { build, entity } = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 7 }, new Map());
    const undone = await made.save({ build, entity, confirmedMaximum: { maximum: 54, credit: 10 } });
    expect(undone.build.levels?.at(-1)).toEqual(owed);
    await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
  });

  test('in an encounter the amulet\'s 14 stay owed and are settled once after it', async () => {
    const made = await setup();
    await typedTotal(made);
    const encounter = await enter(made);
    const { sheet } = await wearAmulet(made);
    expect(sheet.vitals.maxHp).toBe(58);
    expect(sheet.calculated.hp).toEqual({ bonus: 14, owed: 14 });
    await encounter.end();
    expect((await made.command({ kind: 'settleMaxHp' })).vitals.maxHp).toBe(72);
    expect(await made.stored()).toMatchObject({ maximum: 72, credit: 14 });
  });
});

describe('Gear saved in the Compendium with no campaign selected', () => {
  test('an item placed only in the character\'s campaign still counts: its hit points leave with it, and the answer shows no more of it', async () => {
    const made = await setup();
    const placement = { campaignIds: [made.campaign.id], hidden: false };
    const { build } = await made.read();
    await made.save({ build: { ...build, armor: { ...build.armor, manual: null } } });
    const belt = await made.createItem({ name: 'Sturdy Belt', details: { effects: [con('bonus', 2)] } }, placement);
    const ward = await made.createItem({ name: 'Ward', details: { effects: [{ kind: 'armorClass', mode: 'bonus', value: 1 }] } }, placement);
    const rows = await made.carry([{ name: 'Belt', quantity: 1, itemId: belt.id, equipped: true }, { name: 'Ward', quantity: 1, itemId: ward.id, equipped: true }]);
    expect(await made.stored()).toMatchObject({ maximum: 49, credit: 5 });
    expect((await made.read()).entity.ac).toBe(13);

    const [kept] = await made.carryWithoutCampaign(rows.filter(row => row.itemId === ward.id));
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
    expect((await made.read()).entity.ac).toBe(13);
    expect(kept).toMatchObject({ catalogOutOfScope: true });
    expect(kept).not.toHaveProperty('rules');
    expect(kept).not.toHaveProperty('item');
    // A character every campaign has can also be edited there: that writes the sheet's fields again, the ward's point among them.
    await dnd5ePool.execute("UPDATE core.entities SET availability = 'all' WHERE id = ?", [made.id]);
    await asToken(createHttpAgent().put(`/api/dnd5e/entities/${made.id}`), made.gm.token).send({ data: { languages: ['Common', 'Elvish'] } }).expect(200);
    expect((await made.read()).entity.ac).toBe(13);
    await made.carryWithoutCampaign([]);
    expect((await made.read()).entity.ac).toBe(12);
  });

  test('an item the campaign hides, or one of a campaign the character is not in, gives nothing', async () => {
    const made = await setup();
    const elsewhere = await createCampaign(made.gm.user);
    const belts = await Promise.all([{ campaignIds: [made.campaign.id], hidden: true }, { campaignIds: [elsewhere.id], hidden: false }]
      .map(placement => made.createItem({ name: 'Sturdy Belt', details: { effects: [con('bonus', 2)] } }, placement)));
    await made.carryWithoutCampaign(belts.map(({ id }) => ({ name: 'Belt', quantity: 1, itemId: id, equipped: true })));
    expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
  });
});
