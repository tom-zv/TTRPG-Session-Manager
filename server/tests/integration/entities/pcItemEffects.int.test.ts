import { describe, expect, test } from 'vitest';
import type { ItemDetails, ItemInput, Item } from 'shared/domain/dnd5e/item.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eIdentifiedInventory, DnD5eInventoryItem } from 'shared/domain/encounters/dnd5e/inventory.js';
import { expectedPcCommandDomains } from 'shared/domain/encounters/dnd5e/pcResources.js';
import type { PcSheet, PcSheetCommand, PcSheetConflict } from 'shared/DTO/pcSheets/types.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const CLOAK: Partial<ItemInput> = {
  name: 'Cloak of Protection', category: 'wondrous item', requiresAttunement: true,
  details: { effects: [{ kind: 'armorClass', mode: 'bonus', value: 1 }, { kind: 'saves', bonus: 1 }] },
};
const SHIELD: Partial<ItemInput> = {
  name: 'Oak Shield', category: 'shield', details: { effects: [{ kind: 'armorClass', mode: 'bonus', value: 2 }] },
};

async function setup(ac = 12) {
  const http = createHttpAgent();
  const gm = await createGm();
  const owner = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [owner.user] });
  const scope = `?campaignId=${campaign.id}`;
  const id = ((await asToken(http.post(`/api/dnd5e/entities/mine${scope}`), owner.token).send({
    name: 'Lin', size: 'medium', ac, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId;

  const entityUrl = `/api/dnd5e/entities/${id}`;
  const read = async (token = owner.token) => (await asToken(http.get(`${entityUrl}/pc-sheet${scope}`), token).expect(200)).body as PcSheet;
  const command = async (body: { kind: PcSheetCommand['kind'] } & Record<string, unknown>, status = 200) => {
    const { revisions } = await read();
    const expected = Object.fromEntries(expectedPcCommandDomains(body.kind).map(domain => [domain, revisions[domain]]));
    return (await asToken(http.post(`${entityUrl}/pc-sheet/commands${scope}`), owner.token).send({ ...body, expected })
      .expect(status)).body as PcSheet & PcSheetConflict;
  };
  /** The first save of the build, which says nothing about armor. */
  const saveBuild = async () => {
    const { build, revisions } = await read();
    return (await asToken(http.put(`${entityUrl}/pc-sheet/build${scope}`), owner.token)
      .send({ expectedRevision: revisions.build, build }).expect(200)).body as PcSheet;
  };
  /** Saves the build with a derived Armor Class. */
  const deriveAc = async () => {
    const { build, revisions } = await read();
    return (await asToken(http.put(`${entityUrl}/pc-sheet/build${scope}`), owner.token)
      .send({ expectedRevision: revisions.build, build: { ...build, armor: { ...build.armor, manual: null } } }).expect(200)).body as PcSheet;
  };
  const carry = async (items: DnD5eInventoryItem[], token = owner.token) =>
    ((await asToken(http.put(`${entityUrl}/inventory${scope}`), token).send({ items }).expect(200)).body as DnD5eIdentifiedInventory).items;
  const statBlock = async () =>
    ((await asToken(http.get(`/api/dnd5e/entities/mine/${id}${scope}`), owner.token).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  const editStatBlock = (data: Partial<DnD5eEntityDetails>) =>
    asToken(http.put(`${entityUrl}${scope}`), gm.token).send({ data }).expect(200);

  const itemInput = (input: Partial<ItemInput>) =>
    ({ name: 'Thing', source: 'HB', category: 'gear', rarity: 'uncommon', requiresAttunement: false, aliases: [], details: {}, ...input });
  const createItem = async (input: Partial<ItemInput>) =>
    ((await asToken(http.post('/api/dnd5e/items'), gm.token)
      .send({ ...itemInput(input), placement: { campaignIds: null, hidden: false } }).expect(201)).body as { item: Item }).item;
  const hideItem = (itemId: number, hidden: boolean) =>
    asToken(http.put(`/api/dnd5e/items/${itemId}/visibility`), gm.token).send({ scope: 'library', hidden }).expect(200);
  const deleteItem = (itemId: number) => asToken(http.delete(`/api/dnd5e/items/${itemId}`), gm.token).expect(204);
  return { http, gm, read, command, saveBuild, deriveAc, carry, statBlock, editStatBlock, itemInput, createItem, hideItem, deleteItem };
}

describe('worn items on the sheet and the stat block', () => {
  test('stored Bracers of Defense raise the stat block only while no armor is worn', async () => {
    const { read, deriveAc, carry, statBlock, createItem } = await setup();
    await deriveAc();
    const bracers = await createItem({
      name: 'Bracers of Defense', category: 'wondrous item', details: { effects: [{ kind: 'armorClass', mode: 'bonus', value: 2, when: 'noArmorOrShield' }] },
    });
    const leather = await createItem({ name: 'Leather', category: 'light armor', details: { effects: [{ kind: 'armorClass', mode: 'base', value: 11 }] } });
    const rows = await carry([
      { name: 'Bracers of Defense', quantity: 1, itemId: bracers.id, equipped: true }, { name: 'Leather', quantity: 1, itemId: leather.id },
    ]);
    expect((await read()).calculated.ac.total).toBe(14);
    expect((await statBlock()).ac).toBe(14);

    await carry([rows[0], { ...rows[1], equipped: true }]);
    expect((await read()).calculated.itemModifiers.filter(modifier => modifier.overruled)).toMatchObject([{ item: 'Bracers of Defense' }]);
    expect((await statBlock()).ac).toBe(13);
  });

  test('equipping a shield raises the calculated Armor Class, names the item and reaches the stat block', async () => {
    const { gm, read, deriveAc, carry, statBlock, createItem } = await setup();
    await deriveAc();
    const shield = await createItem(SHIELD);
    const [row] = await carry([{ name: 'Old shield', quantity: 1, itemId: shield.id }]);
    expect((await read()).calculated.ac.total).toBe(12);

    await carry([{ ...row, equipped: true }]);
    for (const token of [undefined, gm.token]) {
      const { calculated } = await read(token);
      expect(calculated.ac.total).toBe(14);
      expect(calculated.itemModifiers).toMatchObject([{ rowId: row.rowId, item: 'Old shield', effect: { kind: 'armorClass', value: 2 } }]);
    }
    expect((await statBlock()).ac).toBe(14);

    // A client that does not know the flag keeps it; false clears it.
    await carry([{ name: 'Old shield', quantity: 1, itemId: shield.id, rowId: row.rowId }]);
    expect((await read()).calculated.ac.total).toBe(14);
    await carry([{ ...row, equipped: false }]);
    expect((await read()).calculated.ac.total).toBe(12);
    expect((await statBlock()).ac).toBe(12);
  });

  test('a character whose Armor Class was typed keeps it', async () => {
    const { read, carry, statBlock, createItem } = await setup();
    const shield = await createItem(SHIELD);
    await carry([{ name: 'Shield', quantity: 1, itemId: shield.id, equipped: true }]);
    expect((await read()).calculated.ac).toMatchObject({ total: 12, manual: 12 });
    expect((await statBlock()).ac).toBe(12);
  });

  test('a character still at the Armor Class its Dexterity gives follows the armor it puts on after its first build', async () => {
    const { read, saveBuild, carry, statBlock, createItem } = await setup(12);
    expect((await saveBuild()).calculated.ac.total).toBe(12);
    const shield = await createItem(SHIELD);
    await carry([{ name: 'Shield', quantity: 1, itemId: shield.id, equipped: true }]);
    expect((await read()).calculated.ac.total).toBe(14);
    expect((await statBlock()).ac).toBe(14);
  });

  test('a shield put on before the first build counts once that build is saved', async () => {
    const { saveBuild, carry, statBlock, createItem } = await setup(12);
    const shield = await createItem(SHIELD);
    await carry([{ name: 'Shield', quantity: 1, itemId: shield.id, equipped: true }]);
    expect((await saveBuild()).calculated.ac.total).toBe(14);
    expect((await statBlock()).ac).toBe(14);
  });

  test.each([10, 15])('an Armor Class of %i typed before the first build stays, whatever is put on', async ac => {
    const { read, saveBuild, carry, statBlock, createItem } = await setup(ac);
    await saveBuild();
    const shield = await createItem(SHIELD);
    await carry([{ name: 'Shield', quantity: 1, itemId: shield.id, equipped: true }]);
    expect((await read()).calculated.ac).toMatchObject({ total: ac, manual: ac });
    expect((await statBlock()).ac).toBe(ac);
  });

  test('attuning applies the item, ending it stops it, and a GM save of the shown numbers pins none of them', async () => {
    const { read, command, deriveAc, carry, statBlock, editStatBlock, createItem, hideItem } = await setup();
    await deriveAc();
    const cloak = await createItem(CLOAK);
    const [{ rowId }] = await carry([{ name: 'Cloak', quantity: 1, itemId: cloak.id, equipped: true }]);
    expect((await read()).calculated).toMatchObject({ ac: { total: 12 }, saves: { dex: { total: 2 } } });

    const attuned = await command({ kind: 'attune', rowId, completedRest: true });
    expect(attuned.calculated).toMatchObject({ ac: { total: 13 }, saves: { dex: { total: 3 } } });
    expect(attuned.entity.ac).toBe(13);
    const shown = await statBlock();
    expect(shown).toMatchObject({ ac: 13, saves: { dex: '+3', str: '+0' } });

    // The item is hidden after the stat block was written, so the GM's form still holds the old totals.
    await hideItem(cloak.id, true);
    const { ac, saves, skills } = shown;
    await editStatBlock({ ac, saves, skills });
    expect((await read()).calculated).toMatchObject({ ac: { total: 12 }, saves: { dex: { total: 2 } } });
    expect((await statBlock()).ac).toBe(12);

    await hideItem(cloak.id, false);
    expect((await read()).calculated.ac.total).toBe(13);
    expect((await command({ kind: 'endAttunement', rowId, completedRest: true })).calculated.ac.total).toBe(12);
    expect((await statBlock()).ac).toBe(12);
  });

  test('a hidden or deleted item contributes nothing for player or GM, and its row keeps the saved name', async () => {
    const { gm, read, command, deriveAc, carry, createItem, hideItem, deleteItem } = await setup();
    await deriveAc();
    const shield = await createItem(SHIELD);
    const cloak = await createItem(CLOAK);
    const [, cloakRow] = await carry([
      { name: 'Family shield', quantity: 1, itemId: shield.id, equipped: true }, { name: 'Grey cloak', quantity: 1, itemId: cloak.id },
    ]);
    const expectNothing = async () => {
      for (const token of [undefined, gm.token]) {
        const { calculated, inventory } = await read(token);
        expect(calculated.ac.total).toBe(12);
        expect(calculated.itemModifiers).toEqual([]);
        expect(inventory.items[0].name).toBe('Family shield');
      }
    };
    expect((await read()).calculated.ac.total).toBe(14);
    await hideItem(shield.id, true);
    await expectNothing();
    await hideItem(shield.id, false);
    await deleteItem(shield.id);
    await expectNothing();

    // A deleted item has no attunement rules either.
    await deleteItem(cloak.id);
    expect((await command({ kind: 'attune', rowId: cloakRow.rowId, completedRest: true }, 409)).reason).toBe('eligibility');
  });
});

test('a long rest that spans a dawn recharges a wand with rolled charges, and the wand offers its spell', async () => {
  const { read, command, carry, createItem } = await setup();
  const wand = await createItem({
    name: 'Wand of Embers', category: 'wand',
    details: {
      charges: 20, recharge: 'dawn', rechargeAmount: '1d6 + 1',
      effects: [{ kind: 'spell', name: 'Ember Burst', cost: { kind: 'charges', amount: 1 } }],
    },
  });
  const [{ rowId }] = await carry([{ name: 'Wand', quantity: 1, itemId: wand.id, equipped: true }]);
  expect((await read()).calculated.itemSpells).toMatchObject([{ rowId, spells: [{ name: 'Ember Burst', cost: { kind: 'charges', amount: 1 } }] }]);
  await command({ kind: 'spendCharge', rowId, amount: 15 });

  const charges = (sheet: PcSheet) => sheet.inventory.items[0].copy?.charges?.current;
  expect(charges(await command({ kind: 'rest', rest: { kind: 'long', completed: true } }))).toBe(5);
  const rested = await command({ kind: 'rest', rest: { kind: 'long', completed: true, dawn: true } });
  expect(charges(rested)).toBeGreaterThanOrEqual(7);
  expect(charges(rested)).toBeLessThanOrEqual(12);
  expect(charges(await read())).toBe(charges(rested));
  expect(rested.inventory.items[0].equipped).toBe(true);
});

test('spells that share one use spend it together: the second is refused until the next dawn', async () => {
  const { read, command, carry, createItem } = await setup();
  const cost = { kind: 'charges', amount: 1 } as const;
  const staff = await createItem({
    name: 'Rooted Staff', category: 'staff',
    details: {
      charges: 1, recharge: 'dawn',
      effects: [{ kind: 'spell', name: 'Hold Person', saveDc: 12, cost }, { kind: 'spell', name: 'Speak with Plants', cost }],
    },
  });
  const [{ rowId }] = await carry([{ name: 'Staff', quantity: 1, itemId: staff.id, equipped: true }]);
  expect((await read()).calculated.itemSpells[0].spells).toEqual([
    { name: 'Hold Person', saveDc: 12, cost }, { name: 'Speak with Plants', cost },
  ]);

  const charges = (sheet: PcSheet) => sheet.inventory.items[0].copy?.charges?.current;
  expect(charges(await command({ kind: 'spendCharge', rowId, amount: 1 }))).toBe(0);
  await command({ kind: 'spendCharge', rowId, amount: 1 }, 409);
  expect(charges(await read())).toBe(0);
  await command({ kind: 'rest', rest: { kind: 'long', completed: true, dawn: true } });
  // A full item stores no count.
  expect(charges(await read()) ?? 1).toBe(1);
  expect(charges(await command({ kind: 'spendCharge', rowId, amount: 1 }))).toBe(0);
});

describe('stored effects', () => {
  test('a spell keeps its fixed save DC and attack bonus through a read, an edit and a save', async () => {
    const { http, gm, itemInput, createItem } = await setup();
    const effects: ItemDetails['effects'] = [
      { kind: 'spell', name: 'Banishment', saveDc: 20, cost: { kind: 'perRest', uses: 1, rest: 'dawn' } },
      { kind: 'spell', name: 'Ray of Frost', attackBonus: 5, cost: { kind: 'atWill' } },
    ];
    const { id } = await createItem({ name: 'Chime', details: { effects } });
    const get = async () => ((await asToken(http.get(`/api/dnd5e/items/${id}`), gm.token).expect(200)).body as { item: Item }).item.details;
    const stored = await get();
    expect(stored.effects).toEqual(effects);
    await asToken(http.put(`/api/dnd5e/items/${id}`), gm.token)
      .send(itemInput({ name: 'Chime', details: { ...stored, description: 'Brass.' } })).expect(200);
    expect(await get()).toMatchObject({ description: 'Brass.', effects });
    const refused = { ...stored, effects: [{ ...effects[0], saveDc: 0 }] };
    await asToken(http.put(`/api/dnd5e/items/${id}`), gm.token).send(itemInput({ name: 'Chime', details: refused })).expect(400);
  });

  test('an item save without effects keeps them and an empty list removes them', async () => {
    const { http, gm, itemInput, createItem } = await setup();
    const { id } = await createItem(SHIELD);
    const save = async (details: ItemDetails) =>
      ((await asToken(http.put(`/api/dnd5e/items/${id}`), gm.token).send(itemInput({ ...SHIELD, details })).expect(200)).body as { item: Item }).item.details;
    expect(await save({ description: 'Oak.' })).toMatchObject({ description: 'Oak.', effects: SHIELD.details?.effects });
    expect((await save({ effects: [] })).effects ?? []).toEqual([]);
  });

  test('a vocabulary term that an effect uses cannot be deleted', async () => {
    const { http, gm, createItem, deleteItem } = await setup();
    const terms = '/api/dnd5e/vocabulary';
    const used: [string, ItemDetails['effects']][] = [
      [`${terms}/damageType/sonic`, [{ kind: 'defense', mode: 'resist', value: 'sonic' }]],
      [`${terms}/condition/dazed`, [{ kind: 'defense', mode: 'conditionImmune', value: 'dazed' }]],
    ];
    for (const [path, effects] of used) {
      await asToken(http.post(path), gm.token).send({ label: 'Homebrew' }).expect(201);
      const { id } = await createItem({ name: path, details: { effects } });
      expect((await asToken(http.delete(path), gm.token).expect(409)).body).toMatchObject({ count: 1 });
      await deleteItem(id);
      await asToken(http.delete(path), gm.token).expect(204);
    }
  });
});
