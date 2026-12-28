import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { CompendiumPlacement } from 'shared/domain/compendiumScope.js';
import type { Item, ItemEffect, ItemInput } from 'shared/domain/dnd5e/item.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import type { DnD5eIdentifiedInventory, DnD5eInventoryItem } from 'shared/domain/encounters/dnd5e/inventory.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcCoveredLevels, pcSettledLevel } from 'shared/domain/encounters/dnd5e/pcLevels.js';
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

describe('retaking the first level after its hit die is removed', () => {
  async function undoFirst() {
    const made = await setup();
    const { build, entity } = resolveChangePlan(await made.read(), { kind: 'removeLevels', fromLevel: 1 }, new Map());
    await made.save({ build, entity });
    expect(await made.read()).toMatchObject({ build: { classes: [], startingHitPoints: 'max' }, entity: { hp: 1 } });
    return made;
  }

  test('a new class replaces the floor and a later Constitution increase counts the new die once', async () => {
    const made = await undoFirst();
    const wizard = 'wizard' as PcClassId;
    const { build } = await made.read();
    delete build.startingHitPoints;
    const taken = await made.save({ build: {
      ...build, startingClassId: wizard, classes: [{ id: wizard, origin: { name: 'Wizard' }, level: 1, hitDie: 6 }],
      levels: [{ level: 1, classId: wizard, hp: { method: 'max', value: 6 }, spells: [] }],
    }, entity: { hp: 8 } });
    const after = await made.save({ entity: { abilityScores: withCon(taken, 16) }, scoresCountForMaximum: true });
    expect(after.entity.hp).toBe(9);
    expect((await made.save()).entity.hp).toBe(9);
    const gone = resolveChangePlan(await made.read(), { kind: 'removeLevels', fromLevel: 1 }, new Map());
    const again = await made.save({ build: gone.build, entity: gone.entity });
    expect(again.entity.hp).toBe(1);
    expect(again.build.startingHitPoints).toBe('max');
  });

  test.each([1, 10])('a typed maximum of %i survives keeping the first level and undoing it', async hp => {
    const made = await undoFirst();
    const { build } = await made.save({ entity: { hp }, typedMaximum: true });
    expect(build.startingHitPoints).toBe('keep');
    const taken = await made.save({ build: {
      ...build, startingClassId: FIGHTER, classes: [{ id: FIGHTER, origin: { name: 'Fighter' }, level: 1, hitDie: 10 }],
      levels: [{ level: 1, classId: FIGHTER, spells: [] }],
    } });
    const gone = resolveChangePlan(taken, { kind: 'removeLevels', fromLevel: 1 }, new Map());
    await made.save({ build: gone.build, entity: gone.entity });
    expect(await made.read()).toMatchObject({ entity: { hp }, build: { startingHitPoints: 'keep' } });
  });

  test('typing the creation default in the stat block after undo counts as a choice', async () => {
    const made = await undoFirst();
    await made.editStatBlock({ hp: 10 });
    expect(await made.read()).toMatchObject({ entity: { hp: 10 }, build: { startingHitPoints: 'keep' } });
  });
});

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

test('54 typed in the stat block over the 10 the amulet still owes stays 54, and taking it off gives 44', async () => {
  const made = await setup();
  const amulet = await createAmulet(made);
  const [row] = await made.carry([{ name: 'Amulet', quantity: 1, itemId: amulet.id }]);
  const encounter = await enter(made);
  await made.command({ kind: 'attune', rowId: row.rowId, completedRest: true });
  await encounter.end();
  await made.editStatBlock({ hp: 54 });
  expect(await made.stored()).toMatchObject({ maximum: 54, credit: 10 });
  await made.save();
  await made.command({ kind: 'settleMaxHp' });
  expect(await made.stored()).toMatchObject({ maximum: 54, credit: 10 });
  await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
  expect(await made.stored()).toMatchObject({ maximum: 44, credit: 0 });
});

// A level counts the amulet only once its roll is not owed, so the total is settled before the credit is worked out.
test.each([
  ['Details', []],
  ['the stat block', [{ hp: 65 }]],
  ['the stat block of an NPC', [{ role: 'npc' }, { hp: 65 }, { role: 'pc' }]],
  ['the save that makes the NPC a character again', [{ role: 'npc' }, { role: 'pc', hp: 65 }]],
] as const)('65 typed in %s over the amulet and an owed roll stays 65, and is 53 without the amulet', async (_, edits) => {
  const made = await setup();
  const { row } = await wearAmulet(made);
  const { build } = await made.read();
  await made.save({ build: { ...build, classes: [{ ...build.classes[0], level: 6 }], levels: [...build.levels!, { level: 6, classId: FIGHTER, spells: [], rollOwed: true }] } });
  expect(await made.stored()).toMatchObject({ maximum: 54, credit: 10 });
  if (edits.length === 0) {
    const sheet = await made.read();
    await made.save({ build: { ...sheet.build, levels: sheet.build.levels!.map(pcSettledLevel) }, entity: { hp: 65 }, typedMaximum: true });
  }
  for (const edit of edits) await made.editStatBlock(edit);
  expect(await made.stored()).toMatchObject({ maximum: 65, credit: 12 });
  await made.save();
  expect(await made.stored()).toMatchObject({ maximum: 65, credit: 12 });
  await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
  expect(await made.stored()).toMatchObject({ maximum: 53, credit: 0 });
});

test('in an encounter, scores typed at Origin owe nothing under the amulet and 5 without it, which the next Gear write that moves hit points books', async () => {
  const made = await setup();
  const { row, sheet } = await wearAmulet(made);
  const encounter = await enter(made);
  // 16 instead of 14 gives 5, and the amulet's 19 gives 5 less: 54 stays right.
  const worn = await made.save({ entity: { abilityScores: withCon(sheet, 16) }, scoresCountForMaximum: true, confirmedMaximum: { maximum: 54, credit: 5 } });
  expect(worn.calculated.hp).toEqual({ bonus: 5, owed: 0 });
  // 20 is above the amulet's 19: one more on each level.
  const raised = await made.save({ entity: { abilityScores: withCon(sheet, 20) }, scoresCountForMaximum: true });
  expect(raised.calculated.hp).toEqual({ bonus: 0, owed: 5 });
  await encounter.end();
  await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
  // Above 19 the amulet gives nothing, so taking it off books nothing.
  expect(await made.stored()).toMatchObject({ maximum: 54, credit: -5 });
  const belt = await createBelt(made);
  await made.carry([{ name: 'Belt', quantity: 1, itemId: belt.id, equipped: true }]);
  // 10 + 4 × 6 and +6 on five levels.
  expect(await made.stored()).toMatchObject({ maximum: 64, credit: 5 });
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

// Round 3, H2. 44 at level 5, then `owed` levels without their rolls and 58 typed at the next one: a die of 12 and +2.
describe('Undo of a typed total after a Constitution that moved no hit points', () => {
  async function totalOver(made: Made, owed: number) {
    const { build } = await made.read();
    const of = (levels: PcLevelRecord[]) => ({ ...build, classes: [{ ...build.classes[0], level: levels.length }], levels });
    const waiting = [...build.levels!, ...Array.from({ length: owed }, (_, index): PcLevelRecord => ({ level: 6 + index, classId: FIGHTER, spells: [], rollOwed: true }))];
    const by = waiting.length + 1;
    if (owed) await made.save({ build: of(waiting) });
    const { build: { hpCredit = 0 }, calculated } = await made.read();
    // The amulet's part of the levels the total counts is inside it too.
    const items = calculated.hp.bonus / 5;
    const total = 58 + hpCredit + items * (owed + 1);
    await made.save({
      build: of([...pcCoveredLevels(waiting, by, 2), { level: by, classId: FIGHTER, hp: { method: 'manual', value: 12 }, spells: [] }]), entity: { hp: total }, typedMaximum: true,
    });
    return total;
  }
  const undo = async (made: Made) => {
    const sheet = await made.read();
    const { build, entity } = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: sheet.build.levels!.length }, new Map());
    // The start's five levels, and what was owed before the total.
    return (await made.save({ build, entity })).vitals.maxHp;
  };

  // The undone level takes its die at the Constitution held now: 58 less 12 + 3, or less 12 + 1.
  test.each([[0, 16, 43], [1, 16, 43], [3, 16, 43], [0, 12, 45], [3, 12, 45]])(
    'with %i owed levels in it, typed as %i in the stat block: %i', async (owed, score, maximum) => {
      const made = await setup();
      await totalOver(made, owed);
      await made.editStatBlock({ abilityScores: withCon(await made.read(), score) });
      expect(await made.stored()).toMatchObject({ maximum: 58, credit: 0 });
      expect(await undo(made)).toBe(maximum);
    });

  test('typed on the sheet without a maximum, or while the character was an NPC: 43', async () => {
    const made = await setup();
    await totalOver(made, 3);
    await made.save({ entity: { abilityScores: withCon(await made.read(), 16) } });
    expect(await undo(made)).toBe(43);

    const npc = await setup();
    await totalOver(npc, 3);
    const { entity: { abilityScores } } = await npc.read();
    await npc.editStatBlock({ role: 'npc' });
    await npc.editStatBlock({ abilityScores: { ...abilityScores, con: 16 } });
    await npc.editStatBlock({ role: 'pc' });
    expect(await undo(npc)).toBe(43);
  });

  test('typed beside a new maximum, that maximum is final for every level: 67 undoes to 52, from the stat block as from Details', async () => {
    const made = await setup();
    await totalOver(made, 3);
    await made.editStatBlock({ abilityScores: withCon(await made.read(), 16), hp: 67 });
    expect((await made.read()).build.levels?.some(({ rollOwed, covered }) => rollOwed || covered)).toBe(false);
    // Only the undone level's own 12 + 3 go.
    expect(await undo(made)).toBe(52);

    const details = await setup();
    await totalOver(details, 3);
    const { build, entity } = await details.read();
    await details.save({
      build: { ...build, levels: build.levels!.map(pcSettledLevel) }, entity: { hp: 67, abilityScores: { ...entity.abilityScores, con: 16 } }, typedMaximum: true,
    });
    expect(await undo(details)).toBe(52);
  });

  test('typed in the stat block in one encounter and back in the next save, the total undoes to its start', async () => {
    const made = await setup();
    await totalOver(made, 3);
    const encounter = await enter(made);
    const sheet = await made.read();
    await made.editStatBlock({ abilityScores: withCon(sheet, 16) });
    expect((await made.read()).calculated.hp.owed).toBe(0);
    await encounter.end();
    await made.editStatBlock({ abilityScores: withCon(sheet, 14) });
    expect(await undo(made)).toBe(44);
  });

  test('scores typed at Origin move the maximum, so the levels keep what they gained: 49', async () => {
    const made = await setup();
    await totalOver(made, 3);
    // Nine levels gain 1 each.
    await made.save({ entity: { abilityScores: withCon(await made.read(), 16), hp: 67 }, scoresCountForMaximum: true });
    expect(await made.stored()).toMatchObject({ maximum: 67 });
    expect(await undo(made)).toBe(49);
  });

  // 16 takes from the amulet's part what it gives itself, so the maximum follows with the credit: 54 as before, 49 without the amulet.
  test.each([0, 1, 3])('under the amulet %i owed levels undo to 54, and to 49 once it is off', async owed => {
    const made = await setup();
    const { row, sheet } = await wearAmulet(made);
    const total = await totalOver(made, owed);
    await made.editStatBlock({ abilityScores: withCon(sheet, 16) });
    expect((await made.stored()).maximum).toBe(total);
    expect(await undo(made)).toBe(54);
    await made.command({ kind: 'endAttunement', rowId: row.rowId, completedRest: true });
    expect((await made.stored()).maximum).toBe(49);
  });

  // Start B of the review: one step in an encounter is owed on every level, settled, and stays on the levels that stay.
  test.each([[0, true], [1, true], [3, true], [3, false]])('raised in an encounter, %i owed levels undo to 49 (settled before: %s)', async (owed, settled) => {
    const made = await setup();
    await totalOver(made, owed);
    const encounter = await enter(made);
    await made.save({ entity: { abilityScores: withCon(await made.read(), 16) }, scoresCountForMaximum: true });
    await encounter.end();
    if (settled) await made.command({ kind: 'settleMaxHp' });
    expect((await made.stored()).maximum).toBe(settled ? 58 + 6 + owed : 58);
    expect(await undo(made)).toBe(49);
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
