import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { EntityProvenanceField } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import type {
  DnD5eIdentifiedInventory,
  DnD5eIdentifiedInventoryItem,
  DnD5eInventoryConflict,
  DnD5eStoredInventoryItem,
} from 'shared/domain/encounters/dnd5e/inventory.js';
import type { Item, ItemInput } from 'shared/domain/dnd5e/item.js';
import { dnd5ePool } from 'src/db.js';
import encounterService from 'src/api/encounter/encounters/encounterService.js';
import type { InventoryViewer } from 'src/api/encounter/entities/entityModel.js';
import {
  lockInventoryForWrite,
  newInventoryRowId,
  storeLockedInventory,
  type InventorySplit,
  type StoreLockedInventoryResult,
} from 'src/api/encounter/entities/dnd5e/dnd5eInventoryModel.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

type NewEntity = Omit<DnD5eEntityDetails, 'templateId' | 'createdAt' | EntityProvenanceField>;

const pc = (name: string): NewEntity => ({
  name,
  role: 'pc',
  ac: 14,
  hp: 22,
  speeds: { walk: 30 },
  size: 'medium',
  alignment: 'neutral',
  abilityScores: { str: 10, dex: 14, con: 12, int: 16, wis: 10, cha: 8 },
});

const homebrew = (name: string): ItemInput & { placement: { campaignIds: null; hidden: boolean } } => ({
  placement: { campaignIds: null, hidden: false },
  name,
  source: 'HB',
  category: 'wondrous item',
  rarity: 'rare',
  requiresAttunement: true,
  aliases: [],
  details: { description: `${name} hums.` },
});

const GM_WRITER: InventoryViewer = { isGm: true, campaignId: null };

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const lin = ((await asToken(http.post('/api/dnd5e/entities'), gm.token)
    .send({ data: pc('Lin'), placement: { campaignIds: null, hidden: false } }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const createItem = async (name: string): Promise<Item> =>
    ((await asToken(http.post('/api/dnd5e/items'), gm.token).send(homebrew(name)).expect(201)).body as { item: Item }).item;

  const url = `/api/dnd5e/entities/${lin.templateId}/inventory`;
  const read = async () => (await asToken(http.get(url), gm.token).expect(200)).body as DnD5eIdentifiedInventory;
  const replace = (body: unknown) => asToken(http.put(url), gm.token).send(body as object);

  // A sheet command's shape: lock the list, build the next one from the locked rows, store it.
  const command = async (
    next: (rows: DnD5eIdentifiedInventoryItem[]) => DnD5eStoredInventoryItem[],
    { writer = GM_WRITER, splits }: { writer?: InventoryViewer; splits?: InventorySplit[] } = {},
  ): Promise<StoreLockedInventoryResult> => {
    const connection = await dnd5ePool.getConnection();
    try {
      await connection.beginTransaction();
      const locked = await lockInventoryForWrite(connection, lin.templateId, writer);
      if (!locked) throw new Error('Lin has no inventory');
      const result = await storeLockedInventory(connection, locked, next(locked.items), writer, { splits });
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  };

  // Lin as a player's character in a campaign's party, read and written as that player.
  const asPlayerCharacter = async () => {
    const player = await createPlayer();
    const campaign = await createCampaign(gm.user, { members: [player.user] });
    await asToken(http.put(`/api/dnd5e/entities/${lin.templateId}/controllers`), gm.token).send({ userIds: [player.user.id] }).expect(200);
    await asToken(http.put(`/api/campaigns/${campaign.id}/party/${lin.templateId}`), gm.token).expect(200);
    const writer: InventoryViewer = { isGm: false, party: { userId: player.user.id, campaignId: campaign.id } };
    const readAsPlayer = async () =>
      (await asToken(http.get(`${url}?campaignId=${campaign.id}`), player.token).expect(200)).body as DnD5eIdentifiedInventory;
    return { writer, readAsPlayer };
  };
  const hide = (id: number) =>
    asToken(http.put(`/api/dnd5e/items/${id}/visibility`), gm.token).send({ scope: 'library', hidden: true }).expect(200);

  return { http, gm, lin, createItem, read, replace, command, asPlayerCharacter, hide };
}

async function sheetRow(entityId: number) {
  const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT * FROM dnd5e.pc_sheets WHERE entity_id = ?', [entityId]);
  return rows[0];
}

describe('the PC sheet table', () => {
  test('build and play are separate sections with their own revisions, and the row goes with its character', async () => {
    const { http, gm, lin } = await setup();
    await dnd5ePool.execute(
      'INSERT INTO dnd5e.pc_sheets (entity_id, play, play_revision) VALUES (?, ?, 1)',
      [lin.templateId, JSON.stringify({ inspiration: true })],
    );
    expect(await sheetRow(lin.templateId)).toMatchObject({
      build: null, build_revision: 0, play: { inspiration: true }, play_revision: 1, carry_revision: 0,
      authority_initialized_at: null, bound_encounter_id: null, bound_instance_id: null,
    });

    await dnd5ePool.execute(
      'UPDATE dnd5e.pc_sheets SET build = ?, build_revision = build_revision + 1 WHERE entity_id = ?',
      [JSON.stringify({ classes: [{ name: 'Wizard', level: 3 }] }), lin.templateId],
    );
    expect(await sheetRow(lin.templateId)).toMatchObject({
      build: { classes: [{ name: 'Wizard', level: 3 }] }, build_revision: 1, play: { inspiration: true }, play_revision: 1,
    });

    await expect(dnd5ePool.execute('INSERT INTO dnd5e.pc_sheets (entity_id) VALUES (?)', [999_999])).rejects.toThrow(/foreign key/i);

    await asToken(http.delete(`/api/dnd5e/entities/${lin.templateId}`), gm.token).expect(200);
    expect(await sheetRow(lin.templateId)).toBeUndefined();
  });

  test('a binding is found by its encounter, and deleting that encounter clears it but keeps the sheet', async () => {
    const { gm, lin } = await setup();
    const campaign = await createCampaign(gm.user);
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'),
      campaign_id: campaign.id,
      name: 'Bridge',
      gm_notes: [],
    }, gm.user);
    await dnd5ePool.execute(
      'INSERT INTO dnd5e.pc_sheets (entity_id, play_revision, bound_encounter_id, bound_instance_id) VALUES (?, 3, ?, 2)',
      [lin.templateId, encounterId],
    );
    const [bound] = await dnd5ePool.query<RowDataPacket[]>(
      'SELECT entity_id, bound_instance_id FROM dnd5e.pc_sheets WHERE bound_encounter_id = ?', [encounterId],
    );
    expect(bound).toEqual([{ entity_id: lin.templateId, bound_instance_id: 2 }]);

    await encounterService.deleteEncounter(encounterId);
    expect(await sheetRow(lin.templateId)).toMatchObject({ bound_encounter_id: null, play_revision: 3 });
  });
});

describe('the locked inventory seam for sheet commands', () => {
  test('splitting one copy out of a stack keeps the stack ID, gives the copy a new ID and its state, in one revision', async () => {
    const { createItem, read, replace, command } = await setup();
    const wand = await createItem('Wand of Sparks');
    await replace({ items: [{ name: 'Wands', quantity: 3, itemId: wand.id }, { name: 'Rope', quantity: 1 }] }).expect(200);
    const [stack, rope] = (await read()).items;

    const result = await command(([stored, ...rest]) => [
      { ...stored, quantity: 2 },
      { name: stored.name, quantity: 1, itemId: stored.itemId, copy: { attuned: true, charges: { current: 7, max: 7 } } },
      ...rest,
    ]);
    expect(result.status).toBe('saved');

    const after = await read();
    expect(after.revision).toBe(2);
    expect(after.items.map(({ rowId, quantity, copy }) => ({ rowId, quantity, copy }))).toEqual([
      { rowId: stack.rowId, quantity: 2, copy: undefined },
      { rowId: expect.stringMatching(/^r-/), quantity: 1, copy: { attuned: true, charges: { current: 7, max: 7 } } },
      { rowId: rope.rowId, quantity: 1, copy: undefined },
    ]);
    expect(new Set(after.items.map(row => row.rowId)).size).toBe(3);
  });

  test('a command naming an unknown or repeated row, or exceeding the row limit, writes nothing', async () => {
    const { read, replace, command } = await setup();
    await replace({ items: [{ name: 'Rope', quantity: 1 }, { name: 'Torch', quantity: 1 }] }).expect(200);
    const before = await read();

    await expect(command(rows => [{ ...rows[0], rowId: 'r-unknown' }])).rejects.toThrow(/rowId/);
    await expect(command(rows => [rows[0], { ...rows[1], rowId: rows[0].rowId }])).rejects.toThrow(/rowId/);
    await expect(command(rows => [{ ...rows[0], quantity: 2, copy: { equipped: true } }])).rejects.toThrow(/single copy/);
    const full = Array.from({ length: 501 }, (_, index) => ({ name: `Pebble ${index}`, quantity: 1 }));
    expect(await command(() => full)).toEqual({ status: 'full' });
    expect(await read()).toEqual(before);
  });

  // 03-R3
  test("a player's split of a stack whose link they cannot see keeps that link on both rows, redacted for them", async () => {
    const { createItem, hide, read, replace, command, asPlayerCharacter } = await setup();
    const { writer, readAsPlayer } = await asPlayerCharacter();
    const lantern = await createItem('Whispering Lantern');
    const rod = await createItem('Rod of Embers');
    await replace({ items: [{ name: 'Lamps', quantity: 2, itemId: lantern.id }] }).expect(200);
    await hide(lantern.id);
    await hide(rod.id);
    const before = await read();
    const [stack] = before.items;
    const copyId = newInventoryRowId();
    const splits = [{ sourceRowId: stack.rowId, rowId: copyId }];
    const copy = (itemId: number) => ({ name: 'Lamps', quantity: 1, itemId, rowId: copyId, copy: { equipped: true as const } });

    // A new row may not link an item the player cannot see, not even the stack's; a split copy must
    // keep its stack's link, and the stack must give up the copy.
    expect(await command(rows => [...rows, { name: 'Lamps', quantity: 1, itemId: lantern.id }], { writer })).toEqual(
      { status: 'invalidLink', row: 2, reason: 'unavailable' },
    );
    expect(await command(rows => [...rows, { name: 'Rod', quantity: 1, itemId: rod.id }], { writer })).toEqual(
      { status: 'invalidLink', row: 2, reason: 'unavailable' },
    );
    await expect(command(([row]) => [{ ...row, quantity: 1 }, copy(rod.id)], { writer, splits })).rejects.toThrow(/split copy/);
    await expect(command(([row]) => [row, copy(lantern.id)], { writer, splits })).rejects.toThrow(/stored quantity/);
    await expect(command(([row]) => [{ ...row, quantity: 1 }, copy(lantern.id)], { writer })).rejects.toThrow(/rowId/);
    expect(await read()).toEqual(before);

    const result = await command(([row]) => [{ ...row, quantity: 1 }, copy(lantern.id)], { writer, splits });
    if (result.status !== 'saved') throw new Error(`split was ${result.status}`);
    expect(result.items.map(row => row.rowId)).toEqual([stack.rowId, copyId]);
    expect(JSON.stringify(result.inventory)).not.toMatch(/Whispering|itemId/);

    const after = await read();
    expect(after.revision).toBe(before.revision + 1);
    expect(after.items.map(({ rowId, quantity, itemId, copy: state }) => ({ rowId, quantity, itemId, copy: state }))).toEqual([
      { rowId: stack.rowId, quantity: 1, itemId: lantern.id, copy: undefined },
      { rowId: copyId, quantity: 1, itemId: lantern.id, copy: { equipped: true } },
    ]);
    expect(await readAsPlayer()).toEqual({
      items: [{ name: 'Lamps', quantity: 1, rowId: stack.rowId }, { name: 'Lamps', quantity: 1, rowId: copyId, copy: { equipped: true } }],
      revision: after.revision,
    });
  });
});

describe('whole-list replacement around tracked copies', () => {
  async function withTrackedWand() {
    const context = await setup();
    const wand = await context.createItem('Wand of Sparks');
    await context.replace({ items: [{ name: 'Rope', quantity: 1 }, { name: 'Wand', quantity: 1, itemId: wand.id }] }).expect(200);
    await context.command(rows => rows.map(row => (row.itemId === wand.id ? { ...row, copy: { equipped: true, charges: { current: 3, max: 7 } } } : row)));
    const tracked = await context.read();
    return { ...context, wand, tracked, wandRow: tracked.items[1] };
  }

  // What an editor that predates row IDs sends back for a read row.
  const oldClientRow = ({ name, quantity, notes, itemId }: DnD5eIdentifiedInventory['items'][number]) =>
    ({ name, quantity, ...(notes ? { notes } : {}), ...(itemId ? { itemId } : {}) });

  test('an older editor may reorder and edit plain rows around an unchanged copy, which keeps its ID and state', async () => {
    const { tracked, wandRow, replace, read } = await withTrackedWand();
    const saved = (await replace({
      items: [oldClientRow(wandRow), { name: 'Rope', quantity: 4 }, { name: 'Torch', quantity: 2 }],
      expectedRevision: tracked.revision,
    }).expect(200)).body as DnD5eIdentifiedInventory;

    expect(saved.items[0]).toEqual(wandRow);
    expect(saved.items[1].rowId).toBe(tracked.items[0].rowId);
    expect(await read()).toEqual(saved);
  });

  test('an older editor that drops, edits or cannot tell apart a tracked copy gets the 409 with current rows, and nothing changes', async () => {
    const { tracked, wandRow, replace, read, command } = await withTrackedWand();
    const rope = oldClientRow(tracked.items[0]);
    for (const items of [
      [rope],
      [rope, { ...oldClientRow(wandRow), notes: 'Cracked' }],
      [rope, { ...oldClientRow(wandRow), quantity: 2 }],
    ]) {
      const response = await replace({ items, expectedRevision: tracked.revision }).expect(409);
      expect((response.body as DnD5eInventoryConflict).items).toEqual(tracked.items);
    }
    expect(await read()).toEqual(tracked);

    // Two copies that look the same to the editor: an ID-less list cannot say which is which.
    await command(rows => [...rows, { name: 'Wand', quantity: 1, itemId: wandRow.itemId }]);
    const twins = await read();
    await replace({ items: [rope, oldClientRow(wandRow), oldClientRow(wandRow)], expectedRevision: twins.revision }).expect(409);
    expect(await read()).toEqual(twins);
  });

  test('a row naming the copy may rename it; restacking, relinking or removing it is a 409, and echoed state is ignored', async () => {
    const { tracked, wandRow, createItem, replace, read } = await withTrackedWand();
    const other = await createItem('Rod of Embers');
    const rope = tracked.items[0];
    for (const changed of [{ ...wandRow, quantity: 2 }, { ...wandRow, itemId: other.id }]) {
      await replace({ items: [rope, changed], expectedRevision: tracked.revision }).expect(409);
    }
    await replace({ items: [rope], expectedRevision: tracked.revision }).expect(409);
    expect(await read()).toEqual(tracked);

    const saved = (await replace({
      items: [{ ...rope, copy: { attuned: true } }, { ...wandRow, name: 'Sparky', copy: { charges: { current: 7, max: 7 } } }],
      expectedRevision: tracked.revision,
    }).expect(200)).body as DnD5eIdentifiedInventory;
    expect(saved.items.map(({ rowId, name, copy }) => ({ rowId, name, copy }))).toEqual([
      { rowId: rope.rowId, name: 'Rope', copy: undefined },
      { rowId: wandRow.rowId, name: 'Sparky', copy: { equipped: true, charges: { current: 3, max: 7 } } },
    ]);
  });
});

describe('coin transfer eligibility', () => {
  test('only a saved classification marks a row for transfer; a label or a write body never does', async () => {
    const { read, replace, command } = await setup();
    await replace({ items: [{ name: 'Gold coins', quantity: 40 }, { name: 'Gold idol', quantity: 1 }] }).expect(200);
    expect((await read()).items.some(row => row.coinTransfer !== undefined)).toBe(false);

    await command(([coins, idol]) => [{ ...coins, coinTransfer: { denomination: 'gp' } }, idol]);
    const marked = await read();
    expect(marked.items.map(row => row.coinTransfer)).toEqual([{ denomination: 'gp' }, undefined]);

    // An editor naming the rows keeps the marker on its row and cannot add one to another.
    const saved = (await replace({
      items: [{ ...marked.items[0], quantity: 35 }, { ...marked.items[1], coinTransfer: { denomination: 'gp' } }],
      expectedRevision: marked.revision,
    }).expect(200)).body as DnD5eIdentifiedInventory;
    expect(saved.items.map(row => [row.quantity, row.coinTransfer])).toEqual([[35, { denomination: 'gp' }], [1, undefined]]);

    // An ID-less edit that changes the coin row cannot prove it is the same row: the marker is not carried.
    const unproven = (await replace({
      items: [{ name: 'Gold coins', quantity: 30 }, { name: 'Gold idol', quantity: 1 }],
      expectedRevision: saved.revision,
    }).expect(200)).body as DnD5eIdentifiedInventory;
    expect(unproven.items.map(row => row.coinTransfer)).toEqual([undefined, undefined]);
  });

  // 03-R2
  test('when an editor without row IDs sends rows the marked row could be, the save is a 409 until it names the rows', async () => {
    const { read, replace, command } = await setup();
    await replace({ items: [{ name: 'Token', quantity: 4 }, { name: 'Token', quantity: 4 }, { name: 'Rope', quantity: 1 }] }).expect(200);
    await command(([marked, ...rest]) => [{ ...marked, coinTransfer: { denomination: 'gp' } }, ...rest]);
    const twins = await read();
    const [markedRow, twinRow, rope] = twins.items;
    expect(markedRow.coinTransfer).toEqual({ denomination: 'gp' });

    const idless = (rows: { name: string; quantity: number }[]) => rows.map(({ name, quantity }) => ({ name, quantity }));
    for (const items of [
      idless(twins.items),
      idless([markedRow, { ...twinRow, quantity: 3 }, rope]),
      idless([{ ...markedRow, quantity: 3 }, twinRow, rope]),
    ]) {
      const response = await replace({ items, expectedRevision: twins.revision }).expect(409);
      expect((response.body as DnD5eInventoryConflict).items).toEqual(twins.items);
    }
    expect(await read()).toEqual(twins);

    const saved = (await replace({
      items: [{ ...twinRow, quantity: 3 }, markedRow, rope],
      expectedRevision: twins.revision,
    }).expect(200)).body as DnD5eIdentifiedInventory;
    expect(saved.items.map(({ rowId, quantity, coinTransfer }) => ({ rowId, quantity, coinTransfer }))).toEqual([
      { rowId: twinRow.rowId, quantity: 3, coinTransfer: undefined },
      { rowId: markedRow.rowId, quantity: 4, coinTransfer: { denomination: 'gp' } },
      { rowId: rope.rowId, quantity: 1, coinTransfer: undefined },
    ]);
  });
});
