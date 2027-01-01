import { describe, expect, test } from 'vitest';
import {
  resolveInventoryRowIds,
  validateExpectedRevision,
  validateInventory,
  validateInventoryAppend,
  validateStoredInventory,
} from './inventory.js';

describe('inventory rows', () => {
  test('a legacy free-text list validates to the same rows, with no link added', () => {
    const legacy = [
      { name: 'Potion of healing', quantity: 2, notes: 'From the temple' },
      { name: 'Iron key', quantity: 1 },
      { name: 'Potion of healing', quantity: 1 },
    ];
    const validated = validateInventory(structuredClone(legacy));
    expect(validated).toEqual(legacy);
    expect(validated.some(row => 'itemId' in row)).toBe(false);
  });

  test('a row linked to a catalog item keeps its link and saved name; a null link is a free-text row', () => {
    const rows = [
      { name: ' Longsword +1 ', quantity: 1, itemId: 42 },
      { name: 'Rope', quantity: 1, itemId: null, notes: ' 50 feet ' },
    ];
    expect(validateInventory(rows)).toEqual([
      { name: 'Longsword +1', quantity: 1, itemId: 42 },
      { name: 'Rope', quantity: 1, notes: '50 feet' },
    ]);
    expect('itemId' in validateInventory(rows)[1]).toBe(false);
  });

  test('a link that is not a catalog item id rejects the whole list and names the row', () => {
    for (const itemId of [0, -3, 1.5, '42', true, 2 ** 31, {}]) {
      expect(() => validateInventory([{ name: 'Rope', quantity: 1 }, { name: 'Sword', quantity: 1, itemId }]))
        .toThrow(/^Item 2: itemId/);
    }
  });
});

describe('row identity in a write', () => {
  test('rows may name their row ID; rows that omit it, as older clients do, stay valid', () => {
    expect(validateInventory([
      { name: 'Rope', quantity: 1, rowId: 'r-3f2a' },
      { name: 'Torch', quantity: 2 },
      { name: 'Key', quantity: 1, rowId: null },
    ])).toEqual([
      { name: 'Rope', quantity: 1, rowId: 'r-3f2a' },
      { name: 'Torch', quantity: 2 },
      { name: 'Key', quantity: 1 },
    ]);
  });

  test('a malformed or repeated row ID rejects the whole list and names the row', () => {
    for (const rowId of ['', 7, 'has space', 'x'.repeat(65), {}, true]) {
      expect(() => validateInventory([{ name: 'Rope', quantity: 1 }, { name: 'Torch', quantity: 1, rowId }])).toThrow(/^Item 2: rowId/);
    }
    expect(() => validateInventory([{ name: 'Rope', quantity: 1, rowId: 'r-1' }, { name: 'Rope', quantity: 1, rowId: 'r-1' }]))
      .toThrow(/^Item 2: rowId appears more than once/);
  });

  test('server-owned copy state and catalog details echoed by a client are dropped from a write', () => {
    const [row] = validateInventory([{
      name: 'Wand', quantity: 1, rowId: 'r-9', copy: { attuned: true, customAttunement: { identity: 'x' }, charges: { current: 0, max: 7 } },
      item: { name: 'Wand of Webs', source: 'XDMG' },
    }]);
    expect(row).toEqual({ name: 'Wand', quantity: 1, rowId: 'r-9' });
  });

  test('a quantity must be a whole number from 1 to the largest safe integer', () => {
    expect(validateInventory([{ name: 'Arrows', quantity: Number.MAX_SAFE_INTEGER }])[0].quantity).toBe(Number.MAX_SAFE_INTEGER);
    for (const quantity of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2', null, Number.POSITIVE_INFINITY]) {
      expect(() => validateInventory([{ name: 'Arrows', quantity }])).toThrow(/^Item 1: quantity/);
    }
  });
});

describe('stored rows', () => {
  test('a stored copy keeps its server-owned state and drops legacy equipped flags and empty state', () => {
    expect(validateStoredInventory([
      { name: 'Wand', quantity: 1, rowId: 'r-1', copy: { equipped: true, attuned: true, charges: { current: 2, max: 7 } } },
      { name: 'Shield', quantity: 1, copy: { equipped: true } },
      { name: 'Charm', quantity: 1, rowId: 'r-2', copy: { attuned: true, customAttunement: { identity: 'charm-1' } } },
    ])).toEqual([
      { name: 'Wand', quantity: 1, rowId: 'r-1', copy: { attuned: true, charges: { current: 2, max: 7 } } },
      { name: 'Shield', quantity: 1 },
      { name: 'Charm', quantity: 1, rowId: 'r-2', copy: { attuned: true, customAttunement: { identity: 'charm-1' } } },
    ]);
    const bow = { name: 'Bow', quantity: 1, rowId: 'r-3', copy: { damageType: 'fire' } };
    expect(validateStoredInventory([bow])).toEqual([bow]);
  });

  test('custom items keep optional catalog-aligned metadata; linked items ignore it', () => {
    expect(validateInventory([
      { name: 'Sunblade', quantity: 1, category: 'melee weapon', rarity: 'rare', requiresAttunement: true, chargeCapacity: 5 },
      { name: 'Linked', quantity: 1, itemId: 42, category: 'ring', rarity: 'legendary', requiresAttunement: true, chargeCapacity: 3 },
    ])).toEqual([
      { name: 'Sunblade', quantity: 1, category: 'melee weapon', rarity: 'rare', requiresAttunement: true, chargeCapacity: 5 },
      { name: 'Linked', quantity: 1, itemId: 42 },
    ]);
  });

  test('copy state belongs to one copy, and charges stay within their bounds', () => {
    const bad = [
      { name: 'Wand', quantity: 2, copy: { attuned: true } },
      { name: 'Wand', quantity: 1, copy: { charges: { current: 8, max: 7 } } },
      { name: 'Wand', quantity: 1, copy: { charges: { current: -1, max: 7 } } },
      { name: 'Wand', quantity: 1, copy: { charges: { current: 0, max: 0 } } },
      { name: 'Wand', quantity: 1, copy: { charges: { current: 1, max: 1000 } } },
      { name: 'Wand', quantity: 1, copy: { attuned: 'yes' } },
      { name: 'Charm', quantity: 1, copy: { customAttunement: { identity: '' } } },
      { name: 'Charm', quantity: 1, copy: { customAttunement: 'charm-1' } },
      { name: 'Bow', quantity: 1, copy: { damageType: 'plaid' } },
      { name: 'Bow', quantity: 2, copy: { damageType: 'fire' } },
    ];
    for (const row of bad) expect(() => validateStoredInventory([row])).toThrow(/^Item 1:/);
  });

  test('rows stored before IDs read with IDs that repeat across reads and differ by entity, revision and position', () => {
    const legacy = validateStoredInventory([{ name: 'Rope', quantity: 1 }, { name: 'Rope', quantity: 1 }]);
    const first = resolveInventoryRowIds(12, 3, legacy).map(row => row.rowId);
    expect(resolveInventoryRowIds(12, 3, legacy).map(row => row.rowId)).toEqual(first);
    expect(new Set(first).size).toBe(2);
    expect(resolveInventoryRowIds(13, 3, legacy).map(row => row.rowId)).not.toContain(first[0]);
    expect(resolveInventoryRowIds(12, 4, legacy).map(row => row.rowId)).not.toContain(first[0]);
  });

  test('persisted IDs are kept, and a repeated stored ID still yields unique identities', () => {
    const stored = validateStoredInventory([
      { name: 'Rope', quantity: 1, rowId: 'r-a' },
      { name: 'Torch', quantity: 1 },
      { name: 'Key', quantity: 1, rowId: 'r-a' },
    ]);
    const ids = resolveInventoryRowIds(5, 9, stored).map(row => row.rowId);
    expect(ids[0]).toBe('r-a');
    expect(new Set(ids).size).toBe(3);
  });
});

describe('inventory revisions', () => {
  test('an omitted expectedRevision means an unconditional replacement; a whole revision is kept as sent', () => {
    expect(validateExpectedRevision(undefined)).toBeUndefined();
    expect(validateExpectedRevision(0)).toBe(0);
    expect(validateExpectedRevision(17)).toBe(17);
  });

  test('a malformed expectedRevision is rejected rather than treated as omitted', () => {
    for (const value of [null, -1, 2.5, '3', false, 2 ** 32, Number.NaN]) {
      expect(() => validateExpectedRevision(value)).toThrow(/expectedRevision/);
    }
  });
});

describe('appending a catalog item', () => {
  test('an append names a catalog item and a quantity, with trimmed optional notes', () => {
    expect(validateInventoryAppend({ itemId: 7, quantity: 3, notes: '  spare  ' })).toEqual({ itemId: 7, quantity: 3, notes: 'spare' });
    expect(validateInventoryAppend({ itemId: 7, quantity: 1, notes: '   ' })).toEqual({ itemId: 7, quantity: 1 });
  });

  test('an append may name its row, but a blank name is rejected instead of falling back to the item name', () => {
    expect(validateInventoryAppend({ itemId: 7, quantity: 1, name: ' Strange lamp ' })).toEqual({ itemId: 7, quantity: 1, name: 'Strange lamp' });
    for (const name of ['', '   ', null, 5, 'x'.repeat(256)]) {
      expect(() => validateInventoryAppend({ itemId: 7, quantity: 1, name })).toThrow();
    }
  });

  test('an append without a valid catalog item or quantity is rejected', () => {
    for (const body of [null, [], {}, { quantity: 1 }, { itemId: null, quantity: 1 }, { itemId: 0, quantity: 1 },
      { itemId: 7 }, { itemId: 7, quantity: 0 }, { itemId: 7, quantity: 1, notes: 5 }]) {
      expect(() => validateInventoryAppend(body)).toThrow();
    }
  });
});
