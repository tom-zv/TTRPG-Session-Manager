import { spellAttackBonus, weaponBonus } from 'shared/domain/dnd5e/statChange.js';
import { describe, expect, test } from 'vitest';
import {
  BUILT_IN_ITEM_VOCABULARY,
  ITEM_RELATION_MEMBER_LIMIT,
  itemAliasKey,
  itemRecharge,
  validateItemInput,
  validateItemRelationsInput,
  type ItemInput,
} from './item.js';

const valid = (): ItemInput => ({
  name: 'Ember Blade',
  source: 'homebrew',
  page: 12,
  category: 'melee weapon',
  rarity: 'rare',
  requiresAttunement: true,
  attunementNote: 'by a sorcerer',
  valueCp: 50000,
  weightLb: 3,
  aliases: ['Cinder Sword'],
  baseItemId: 4,
  details: {
    description: 'While you hold it, the blade sheds dim light.',
    weaponCategory: 'martial',
    damage: { dice: '1d8', type: 'slashing', versatileDice: '1d10' },
    properties: ['Versatile'],
    mastery: ['Sap'],
    bonusWeapon: '+1',
    charges: 3,
    recharge: 'dawn',
    rechargeAmount: '1d3',
    spells: [{ name: 'Burning Hands', source: 'XPHB' }, { name: 'Light' }],
  },
});

const errorsOf = (input: unknown): string[] => {
  const result = validateItemInput(input);
  return result.ok ? [] : result.issues.map(issue => issue.message);
};

describe('GM item input', () => {
  test('a complete item validates to the same item', () => {
    expect(validateItemInput(valid())).toEqual({ ok: true, value: valid() });
  });

  test('optional attunement retains its note and cannot also be required', () => {
    expect(validateItemInput({ ...valid(), requiresAttunement: false, attunementNote: ' optional ' }))
      .toMatchObject({ ok: true, value: { requiresAttunement: false, attunementNote: 'Optional' } });
    expect(validateItemInput({ ...valid(), attunementNote: 'Optional' }).ok).toBe(false);
  });

  test('text is trimmed and blank optional fields are dropped', () => {
    const input = {
      ...valid(), name: '  Ember Blade ', category: '', attunementNote: '   ', aliases: [' Cinder Sword '],
      details: { description: ' Glows. ', range: '', bonusAc: '  ' },
    };
    const result = validateItemInput(input);
    expect(result.ok && result.value).toEqual({
      ...valid(), category: undefined, attunementNote: undefined, details: { description: 'Glows.' },
    });
    expect(result.ok && Object.keys(result.value)).not.toContain('category');
    expect(result.ok && Object.keys(result.value.details)).toEqual(['description']);
  });

  test('stored upstream data and unknown fields sent back by a client never reach the validated item', () => {
    const echoed = {
      ...valid(), id: 9, kind: 'named', gm: { hidden: true }, importKey: 'named:ember blade|homebrew',
      details: { ...valid().details, upstream: { reqAttuneTags: [{ class: 'sorcerer' }] }, curse: true },
    };
    const result = validateItemInput(echoed);
    expect(result).toEqual({ ok: true, value: valid() });
  });

  test('values and weights keep exact fractions up to four decimal places', () => {
    const result = validateItemInput({ ...valid(), valueCp: 10000000.0005, weightLb: 0.075 });
    expect(result.ok && [result.value.valueCp, result.value.weightLb]).toEqual([10000000.0005, 0.075]);
    expect(errorsOf({ ...valid(), weightLb: 0.00001 })).toEqual([expect.stringMatching(/^Weight/)]);
    expect(errorsOf({ ...valid(), valueCp: 0.00000000001 })).toEqual([expect.stringMatching(/^Value/)]);
    expect(errorsOf({ ...valid(), valueCp: 1.23456 })).toEqual([expect.stringMatching(/^Value/)]);
  });

  test('initial charges can be a formula without evaluating it', () => {
    const result = validateItemInput({ ...valid(), details: { charges: ' 1d6 + 1 ' } });
    expect(result.ok && result.value.details.charges).toBe('1d6 + 1');
  });

  test('accent-distinct aliases can be stored under distinct keys', () => {
    const aliases = ['Resume', 'Résumé'];
    const result = validateItemInput({ ...valid(), aliases });
    expect(result.ok && result.value.aliases).toEqual(aliases);
    expect(aliases.map(itemAliasKey)).toEqual(['resume', 'résumé']);
    expect(errorsOf({ ...valid(), aliases: ['Résumé', 'Re\u0301sume\u0301'] }))
      .toContainEqual(expect.stringMatching(/must not repeat/));
  });

  const malformed: [string, unknown, RegExp][] = [
    ['not an object', 'Ember Blade', /must be an object/],
    ['blank name', { ...valid(), name: '   ' }, /^Name is required/],
    ['name too long', { ...valid(), name: 'x'.repeat(256) }, /^Name can be at most/],
    ['missing source', { ...valid(), source: undefined }, /^Source is required/],
    ['upstream type code as category', { ...valid(), category: 'M' }, /item category/],
    ['unknown rarity', { ...valid(), rarity: 'mythic' }, /rarity/],
    ['attunement not a flag', { ...valid(), requiresAttunement: 'yes' }, /^Requires attunement/],
    ['attunement note without attunement', { ...valid(), requiresAttunement: false }, /attunement note/i],
    ['negative value', { ...valid(), valueCp: -1 }, /^Value/],
    ['weight as text', { ...valid(), weightLb: '3' }, /^Weight/],
    ['fractional page', { ...valid(), page: 1.5 }, /^Page/],
    ['missing aliases', { ...valid(), aliases: undefined }, /^Aliases/],
    ['repeated alias', { ...valid(), aliases: ['Cinder Sword', 'cinder sword'] }, /must not repeat/],
    ['base item id out of range', { ...valid(), baseItemId: 2 ** 31 }, /^Base item/],
    ['details missing', { ...valid(), details: undefined }, /^Details/],
    ['unknown weapon category', { ...valid(), details: { weaponCategory: 'exotic' } }, /Weapon category/],
    ['damage without dice', { ...valid(), details: { damage: { type: 'fire' } } }, /^Damage dice/],
    ['negative charges', { ...valid(), details: { charges: -1 } }, /^Charges/],
    ['armor class as text', { ...valid(), details: { armorClass: '18' } }, /^Armor class/],
    ['spell without a name', { ...valid(), details: { spells: [{ source: 'XPHB' }] } }, /^Spell 1/],
    ['properties not names', { ...valid(), details: { properties: [3] } }, /^Properties/],
  ];
  test.each(malformed)('a malformed item is rejected with a message naming the problem: %s', (_label, input, message) => {
    expect(validateItemInput(input).ok).toBe(false);
    expect(errorsOf(input)).toContainEqual(expect.stringMatching(message));
  });

  test('every problem is reported at once', () => {
    expect(errorsOf({ name: '', source: '', rarity: 'x', requiresAttunement: 1, aliases: 'a', details: [] })).toHaveLength(6);
  });

  test('issues identify nested fields and the offending list entries', () => {
    expect(validateItemInput({
      ...valid(),
      aliases: ['Cinder Sword', 'cinder sword'],
      details: { damage: { type: 'fire' }, spells: [{ name: 'Light' }, { name: '' }, 42] },
    })).toEqual({
      ok: false,
      issues: [
        { path: 'aliases.1', message: 'Aliases must not repeat.' },
        { path: 'details.damage.dice', message: 'Damage dice is required.' },
        { path: 'details.spells.1.name', message: 'Spell 2 is required.' },
        { path: 'details.spells.2', message: 'Spell 3 must name a spell.' },
      ],
    });
  });
});

describe('an effect limited to a wielder', () => {
  const effect = spellAttackBonus(2);
  const withWielder = (wielder: unknown) => ({ ...valid(), details: { effects: [{ ...effect, wielder }] } });

  test('is stored with the effect', () => {
    const wielder = { classes: ['Cleric', 'Paladin'], alignment: 'good' };
    const result = validateItemInput(withWielder(wielder));
    expect(result.ok && result.value.details.effects).toEqual([{ ...effect, wielder }]);
  });

  test.each([
    ['not an object', 'Cleric'], ['no class', { classes: [], alignment: 'good' }], ['classes missing', { alignment: 'evil' }],
    ['another alignment', { classes: ['Cleric'], alignment: 'neutral' }],
  ])('is rejected: %s', (_label, wielder) => {
    expect(validateItemInput(withWielder(wielder)).ok).toBe(false);
  });
});

test('only damage of one of several types can be marked as one for each copy', () => {
  const types = { kind: 'add', to: 'damage', amount: { count: 1, sides: 6 }, types: ['cold', 'fire'] };
  const effects = (effect: object) => {
    const result = validateItemInput({ ...valid(), details: { effects: [effect] } });
    return result.ok ? result.value.details.effects : result.issues.map(({ path }) => path);
  };
  expect(effects({ ...types, fixed: true })).toEqual([{ ...types, fixed: true }]);
  expect(effects({ ...types, fixed: false })).toEqual(['details.effects.0.fixed']);
  expect(effects({ kind: 'add', to: 'damage', amount: 1, type: 'fire', fixed: true })).toEqual(['details.effects.0.fixed']);
  expect(effects({ kind: 'add', to: 'ac', amount: 1, fixed: true })).toEqual(['details.effects.0.fixed']);
});

describe('item vocabulary', () => {
  const custom = {
    ...BUILT_IN_ITEM_VOCABULARY,
    itemCategory: [...BUILT_IN_ITEM_VOCABULARY.itemCategory, 'sidearm'],
    itemRarity: [...BUILT_IN_ITEM_VOCABULARY.itemRarity, 'mythic'],
    itemProperty: [...BUILT_IN_ITEM_VOCABULARY.itemProperty, 'Barbed'],
    damageType: [...BUILT_IN_ITEM_VOCABULARY.damageType, 'sonic'],
  };
  const unusual = (): ItemInput => ({
    ...valid(),
    category: 'sidearm',
    rarity: 'mythic',
    details: { properties: ['barbed'], damage: { dice: '1d6', type: 'Sonic' } },
  });

  test('a term outside the list is refused at its path until the list names it', () => {
    const refused = validateItemInput(unusual());
    expect(refused.ok ? [] : refused.issues.map(issue => issue.path)).toEqual(
      expect.arrayContaining(['category', 'rarity', 'details.properties.0', 'details.damage.type']),
    );
    expect(validateItemInput(unusual(), custom)).toMatchObject({
      ok: true,
      value: { category: 'sidearm', rarity: 'mythic', details: { properties: ['Barbed'], damage: { type: 'sonic' } } },
    });
  });

  test('a term is stored as its code whatever case the form sent', () => {
    expect(validateItemInput({ ...valid(), rarity: 'Very Rare', category: 'Melee Weapon' })).toMatchObject({
      ok: true,
      value: { rarity: 'very rare', category: 'melee weapon' },
    });
  });

  test('a known property may carry a qualifier in brackets; an unknown one still may not', () => {
    const withProperties = (properties: string[]) => validateItemInput({ ...valid(), details: { properties } });
    expect(withProperties(['two-handed (unless mounted)'])).toMatchObject({
      ok: true,
      value: { details: { properties: ['Two-Handed (unless mounted)'] } },
    });
    expect(withProperties(['Barbed (unless mounted)']).ok).toBe(false);
  });

  test('a relations body is a list of distinct item IDs', () => {
    expect(validateItemRelationsInput({ memberIds: [3, 1] })).toEqual({ ok: true, value: { memberIds: [3, 1] } });
    for (const memberIds of [[1, 1], [0], [1.5], ['2'], 'x', Array.from({ length: ITEM_RELATION_MEMBER_LIMIT + 1 }, (_, i) => i + 1)]) {
      expect(validateItemRelationsInput({ memberIds }).ok).toBe(false);
    }
    expect(validateItemRelationsInput({}).ok).toBe(false);
  });
});

describe('item effects', () => {
  const withEffects = (effects: unknown, vocabulary?: typeof BUILT_IN_ITEM_VOCABULARY) =>
    validateItemInput({ ...valid(), details: { effects } }, vocabulary);

  test('every kind of effect is kept, with unknown fields dropped and terms stored as their code', () => {
    const effects = [
      { kind: 'base', to: 'ac', base: 14, abilities: ['dex'], dexCap: 2, requires: 'equipped' },
      { kind: 'add', to: 'ac', amount: 2, needs: 'noArmorOrShield' },
      ...weaponBonus(1, 2),
      { kind: "add", to: "save", amount: -2 },
      { kind: 'abilityScore', ability: 'str', mode: 'bonus', value: 2, max: 20, requires: 'carried' },
      { kind: 'defense', mode: 'resist', value: 'fire' },
      { kind: "gives", to: "speed", mode: 'fly', amount: 60 },
      { kind: 'spell', spellId: 4, name: 'Fireball', source: 'XPHB', level: 5, cost: { kind: 'charges', amount: 3 } },
      { kind: 'spell', name: 'Light', cost: { kind: 'perRest', uses: 1, rest: 'dawn' } },
      { kind: 'spell', name: 'Skull Call', level: 6, saveDc: 17, attackBonus: 9, cost: { kind: 'atWill' } },
    ];
    const result = withEffects([{ ...effects[0], extra: 1 }, ...effects.slice(1, 6), { ...effects[6], value: ' FIRE ' }, ...effects.slice(7)]);
    expect(result.ok && result.value.details.effects).toEqual(effects);
    expect(withEffects([])).toMatchObject({ ok: true, value: { details: { effects: [] } } });
  });

  test('a row keeps every field that another owner of rows has', () => {
    const effects = [
      { kind: 'add', to: 'ac', amount: 1, reach: 10 }, { kind: 'add', to: 'check', amount: 1, perAttuned: true },
      { kind: 'add', to: 'initiative', amount: { of: 'proficiency' }, rank: 'full' }, { kind: 'add', to: 'hpMax', amount: 5, current: true },
    ];
    const result = withEffects(effects);
    expect(result.ok && result.value.details.effects).toEqual(effects);
  });

  test('an item gives no number that somebody has to type or that grows with a slot', () => {
    for (const row of [{ to: 'speed', amount: { ask: 'the roll' } }, { to: 'hpMax', amount: { ask: 'the roll' } }, { to: 'hpMax', amount: { by: 'slot', steps: [[1, 5]] } }]) {
      const result = withEffects([{ kind: 'add', ...row }]);
      expect(result.ok ? [] : result.issues.map(issue => issue.path)).toEqual(['details.effects.0.amount']);
    }
  });

  test('a speed is taken as it is sent, so an empty limit is refused and never read as no limit', () => {
    const speed = { kind: 'add', to: 'speed', amount: 10 };
    const paths = (row: object) => {
      const result = withEffects([row]);
      return result.ok ? [] : result.issues.map(issue => issue.path);
    };
    expect(paths({ ...speed, when: 'in the dark', only: { modes: ['walk'] }, requires: 'carried' })).toEqual([]);
    expect([{ only: null }, { only: '' }, { when: '' }, { while: null }, { louder: 1 }].map(more => paths({ ...speed, ...more }).length)).toEqual([1, 1, 1, 1, 1]);
    expect(paths({ kind: 'times', to: 'speed', by: 2, while: 'stunned' })).toEqual(['details.effects.0.amount']);
    const stored = withEffects([{ when: 'in the dark', mode: 'swim', amount: 30, to: 'speed', kind: 'gives' }]);
    expect(stored.ok && JSON.stringify(stored.value.details.effects)).toBe('[{"kind":"gives","to":"speed","amount":30,"mode":"swim","when":"in the dark"}]');
  });

  test('a problem names the field of the effect it is in', () => {
    const result = withEffects([
      { kind: 'curse' }, { kind: 'add', to: 'ac' }, { kind: 'add', to: 'attack', only: { with: ['this'] } }, { kind: 'defense', mode: 'conditionImmune', value: 'fire' },
      { kind: 'spell', name: 'Light', cost: { kind: 'charges', amount: 0 } }, { kind: "add", to: "save", amount: 1, requires: 'worn' },
      { kind: 'spell', name: 'Light', saveDc: 14.5, attackBonus: 99, cost: { kind: 'atWill' } }, { kind: 'spell', name: 'Light', saveDc: 0, cost: { kind: 'atWill' } },
      { kind: 'add', to: 'ac', amount: 2, needs: 'raining' },
    ]);
    expect(result.ok ? [] : result.issues.map(issue => issue.path)).toEqual([
      'details.effects.0.kind', 'details.effects.1.amount', 'details.effects.2.amount', 'details.effects.3.value',
      'details.effects.4.cost.amount', 'details.effects.5.requires',
      'details.effects.6.saveDc', 'details.effects.6.attackBonus', 'details.effects.7.saveDc', 'details.effects.8.needs',
    ]);
  });

  test("the GM's own damage types and conditions are accepted once they are in the vocabulary", () => {
    const effects = [{ kind: 'defense', mode: 'resist', value: 'void' }, { kind: 'defense', mode: 'conditionImmune', value: 'hexed' }];
    expect(withEffects(effects).ok).toBe(false);
    expect(withEffects(effects, { ...BUILT_IN_ITEM_VOCABULARY, damageType: ['void'], condition: ['hexed'] }).ok).toBe(true);
  });

  test('recharge text reads as a rule, and text the app cannot apply as none', () => {
    expect(itemRecharge({ recharge: 'dawn', rechargeAmount: '1d6 + 4' })).toEqual({ on: 'dawn', amount: { count: 1, sides: 6, plus: 4 } });
    expect(itemRecharge({ recharge: 'midnight', rechargeAmount: '1d4 - 1' })).toEqual({ on: 'dawn', amount: { count: 1, sides: 4, plus: -1 } });
    expect(itemRecharge({ recharge: 'restShort', rechargeAmount: '3' })).toEqual({ on: 'short', amount: 3 });
    expect(itemRecharge({ recharge: 'restLong' })).toEqual({ on: 'long' });
    expect(itemRecharge({ recharge: 'special', rechargeAmount: '3' })).toBeUndefined();
    expect(itemRecharge({ recharge: 'dawn', rechargeAmount: 'half the rest' })).toBeUndefined();
    expect(itemRecharge({ rechargeAmount: '3' })).toBeUndefined();
  });
});
