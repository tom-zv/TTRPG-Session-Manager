import { expect, test } from 'vitest';
import { buildSpellLookup, resolveSpell, validateSpellInput, type SpellInput } from './spell.js';

const valid: SpellInput = {
  name: 'Ember Lance', source: 'homebrew', level: 2, school: 'evocation', ritual: false, concentration: false,
  castingTime: '1 action', castingUnit: 'action', range: '60 feet', rangeFeet: 60,
  components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous',
  description: 'A lance of fire.', classes: ['Wizard'], damageTypes: ['fire'], saves: [], conditions: [], aliases: [],
};

test('a complete spell validates to the submitted snapshot', () => {
  expect(validateSpellInput(valid)).toEqual({ ok: true, value: valid });
});

test('a malformed spell reports every problem at its input path', () => {
  expect(validateSpellInput({
    ...valid,
    name: ' ',
    level: 10,
    school: 'chronomancy',
    castingUnit: 'turn',
    material: 'a ruby',
    classes: ['Wizard', ''],
    attack: 'thrown',
  })).toEqual({
    ok: false,
    issues: [
      { path: 'name', message: 'Name is required.' },
      { path: 'level', message: 'Level must be a whole number from 0 (cantrip) to 9.' },
      { path: 'school', message: 'Choose a school of magic.' },
      { path: 'castingUnit', message: 'Choose a casting time unit.' },
      { path: 'material', message: 'A material or its cost needs the M component.' },
      { path: 'classes.1', message: 'Classes must be a list of names.' },
      { path: 'attack', message: 'Spell attack must be melee or ranged.' },
    ],
  });
});

test('bad components identify the group and a non-object identifies the whole spell', () => {
  expect(validateSpellInput({ ...valid, components: { v: true, s: 'yes', m: false } })).toEqual({
    ok: false, issues: [{ path: 'components', message: 'Components must say which of V, S and M apply.' }],
  });
  expect(validateSpellInput(null)).toEqual({
    ok: false, issues: [{ path: '', message: 'The spell must be an object.' }],
  });
});

test('a reference with an id never becomes a same-name spell; without an id, or without known ids, the name decides', () => {
  const shield = { name: 'Shield', source: 'XPHB', aliases: [] };
  const lookup = buildSpellLookup([{ ...shield, id: 2 }]);
  expect(resolveSpell(lookup, { spellId: 2, name: 'Old Name' })?.id).toBe(2);
  // Spell 1 is deleted, or hidden from this viewer.
  expect(resolveSpell(lookup, { spellId: 1, name: 'Shield' })).toBeUndefined();
  expect(resolveSpell(lookup, { spellId: 1, name: 'Shield', source: 'XPHB' })).toBeUndefined();
  expect(resolveSpell(lookup, { name: 'Shield' })?.id).toBe(2);
  expect(resolveSpell(buildSpellLookup([shield]), { spellId: 1, name: 'Shield' })).toEqual(shield);
});
