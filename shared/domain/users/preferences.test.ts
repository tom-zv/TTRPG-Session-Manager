import { expect, test } from 'vitest';
import { resolveCombatFeedback, validatePreferencesPatch, mergeUserPreferences, type UserPreferences, type UserPreferencesPatch } from './preferences.js';

test("Preferences accept only sparse encounter defaults for DnD5e and reject unsupported namespaces, systems, nested settings and malformed containers.", () => {
  for (const value of [{}, { encounterDefaults: {} }, { encounterDefaults: { dnd5e: {} } },
    { encounterDefaults: { dnd5e: { automation: { zeroHpTransfer: 'manual' }, visibility: { monsterHp: 'hidden' } } } }]) expect(validatePreferencesPatch(value)).toEqual(value);
  for (const value of [null, [], false, 'x', { theme: 'dark' }, { encounterDefaults: null }, { encounterDefaults: [] },
    { encounterDefaults: { unknown: {} } }, { encounterDefaults: { dnd5e: null } }, { encounterDefaults: { dnd5e: [] } },
    { encounterDefaults: { dnd5e: { unknown: {} } } }, { encounterDefaults: { dnd5e: { automation: { zeroHpTransfer: false } } } },
    { encounterDefaults: { dnd5e: { automation: { extra: true } } } },
    ...['toString', '__proto__', 'constructor'].map(system => ({ encounterDefaults: JSON.parse(`{"${system}":{}}`) as unknown }))]) expect(() => validatePreferencesPatch(value)).toThrow();
});

test("Updating personal encounter defaults merges provided leaves without adding unresolved defaults, mutating inputs or losing other preference namespaces.", () => {
  const current: UserPreferences = { theme: 'dark', audio: { volume: 0.5 }, encounterDefaults: { dnd5e: {
    automation: { zeroHpTransfer: 'auto' }, visibility: { monsterHp: 'hidden' } } } };
  const patch: UserPreferencesPatch = { encounterDefaults: { dnd5e: { automation: { zeroHpTransfer: 'manual' } } } };
  const before = structuredClone(current); const patchBefore = structuredClone(patch);
  expect(mergeUserPreferences(current, patch)).toEqual({ theme: 'dark', audio: { volume: 0.5 }, encounterDefaults: { dnd5e: {
    automation: { zeroHpTransfer: 'manual' }, visibility: { monsterHp: 'hidden' } } } });
  for (const empty of [{}, { encounterDefaults: {} }, { encounterDefaults: { dnd5e: {} } }]) expect(mergeUserPreferences(current, empty)).toEqual(current);
  expect(mergeUserPreferences({}, patch)).toEqual(patch);
  expect(mergeUserPreferences({}, {})).toEqual({}); expect(mergeUserPreferences({}, { encounterDefaults: {} })).toEqual({ encounterDefaults: {} });
  expect(current).toEqual(before); expect(patch).toEqual(patchBefore);
});


test("combat cues and wake lock each require an explicit opt-in", () => {
  const off = { sound: false, vibration: false, keepAwake: false };
  expect(resolveCombatFeedback()).toEqual(off);
  expect(resolveCombatFeedback({ feedback: { sound: 1, vibration: "true", keepAwake: null } })).toEqual(off);
  const current = { feedback: { sound: true, keepAwake: true, future: 7 }, theme: "dark" };
  const patch = validatePreferencesPatch({ feedback: { vibration: true, sound: false } });
  const merged = mergeUserPreferences(current, patch);
  expect(merged).toEqual({ feedback: { ...current.feedback, vibration: true, sound: false }, theme: "dark" });
  expect(resolveCombatFeedback(merged)).toEqual({ sound: false, vibration: true, keepAwake: true });
  expect(current.feedback.sound).toBe(true);
  expect(mergeUserPreferences({}, patch)).toEqual(patch);
});

test("feedback rejects malformed, unknown and inherited setting names even alongside a valid choice", () => {
  for (const feedback of [null, [], true, { vibration: 1 }, { keepAwake: "true" }, { sound: null },
    ...["volume", "constructor", "toString", "__proto__"].map(key => ({ sound: true, [key]: false }))]) {
    expect(() => validatePreferencesPatch({ feedback })).toThrow();
  }
  expect(() => validatePreferencesPatch({ feedback: { sound: true }, userId: 7 })).toThrow();
});
