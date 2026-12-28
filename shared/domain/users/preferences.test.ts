import { expect, test } from 'vitest';
import { resolveAiEnabled, resolveCombatFeedback, validatePreferencesPatch, mergeUserPreferences, type UserPreferences, type UserPreferencesPatch } from './preferences.js';
import { playViewOf, shownInView } from './playViews.js';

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

test("a GM's Play choices merge per character and entry, and null gives an entry or a whole character back to the player", () => {
  const current: UserPreferences = { theme: "dark", playViews: { 7: { ward: false, "spell:a:shield": true }, 8: { parry: false } } };
  const before = structuredClone(current);
  const merge = (playViews: unknown) => mergeUserPreferences(current, validatePreferencesPatch({ playViews })).playViews;
  expect(merge({ 7: { ward: true } })).toEqual({ 7: { ward: true, "spell:a:shield": true }, 8: { parry: false } });
  expect(merge({ 7: { ward: null, "spell:b:shield": false } })).toEqual({ 7: { "spell:a:shield": true, "spell:b:shield": false }, 8: { parry: false } });
  expect(merge({ 8: { parry: null } })).toEqual({ 7: current.playViews![7] });
  expect(merge({ 7: null, 9: { dodge: false } })).toEqual({ 8: { parry: false }, 9: { dodge: false } });
  expect(mergeUserPreferences(current, { feedback: { sound: true } }).playViews).toEqual(current.playViews);
  expect(current).toEqual(before);
});

test("Play choices refuse keys that would not last or could not be stored", () => {
  for (const playViews of [null, [], { neris: {} }, { 0: {} }, { 7: [] }, { 7: true }, { 7: { ward: "hide" } }, { 7: { "": true } },
    { 7: { ["x".repeat(301)]: true } }, { 7: { "legacy:action:0": false } }, { 7: JSON.parse('{"__proto__":true}') as unknown }]) {
    expect(() => validatePreferencesPatch({ playViews })).toThrow();
  }
  // The longest real key: two IDs at their own limit.
  expect(() => validatePreferencesPatch({ playViews: { 7: { [`spell:${"a".repeat(128)}:${"b".repeat(128)}`]: false } } })).not.toThrow();
  // A positional key that was stored anyway is not applied: inserting an action would have moved it to another one.
  expect(shownInView(playViewOf({ 7: { "legacy:action:0": false, gone: true } }, 7), { key: "legacy:action:0", shown: true })).toBe(true);
});

test("AI is off until it is switched on with a plain yes, and switching it keeps every other choice", () => {
  expect([undefined, {}, { ai: { enabled: 1 } }, { ai: { enabled: "true" } }, { ai: true }].map(resolveAiEnabled)).toEqual(Array(5).fill(false));
  const current: UserPreferences = { theme: "dark", playViews: { 7: { ward: false } } };
  const on = mergeUserPreferences(current, validatePreferencesPatch({ ai: { enabled: true } }));
  expect([on, resolveAiEnabled(on)]).toEqual([{ ...current, ai: { enabled: true } }, true]);
  expect(resolveAiEnabled(mergeUserPreferences(on, validatePreferencesPatch({ ai: { enabled: false } })))).toBe(false);
  for (const ai of [null, true, [], { enabled: 1 }, { enabled: null }, { unlocked: true }, { choices: {} }]) {
    expect(() => validatePreferencesPatch({ ai })).toThrow();
  }
});

test("a model choice replaces that agent's whole choice and leaves the other agents and AI settings alone", () => {
  const codex = { modelId: "deep", options: { effort: "high" } };
  const current: UserPreferences = { theme: "dark", ai: { enabled: true, provider: "codex", choices: { claude: { modelId: "large", options: { effort: "low", fast: true } }, codex } } };
  const before = structuredClone(current);
  const claude = { modelId: "large", options: {} };
  expect(mergeUserPreferences(current, { ai: { choices: { claude } } })).toEqual({ theme: "dark", ai: { enabled: true, provider: "codex", choices: { claude, codex } } });
  expect(mergeUserPreferences({}, { ai: { choices: { claude } } })).toEqual({ ai: { choices: { claude } } });
  expect(mergeUserPreferences(current, { ai: { enabled: false } }).ai).toEqual({ ...current.ai, enabled: false });
  expect(current).toEqual(before);
});
