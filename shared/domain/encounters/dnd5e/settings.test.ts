import { expect, test } from 'vitest';
import { readEntitySettings, validateEncounterSettingsPatch, validateEntitySettingsPatch, resolveCampaignSettings, resolveEncounterSettings, usesDeathSaves } from './settings.js';

test("campaign defaults fill every rule while old snapshots keep sparse automation", () => {
  const partial = { automation: { expiry: false, zeroHpTransfer: "auto" }, visibility: { monsterHp: "bad" } };
  const settings = resolveCampaignSettings(partial);
  expect(settings).toEqual({
    automation: { expiry: false, recurringSaves: true, concentrationChecks: true, concentrationLoss: true,
      impliedConditions: true, immunityWarnings: true, zeroHpTransfer: "auto" },
    visibility: { monsterHp: "status" },
  });
  expect(validateEncounterSettingsPatch(settings)).toEqual(settings);
  expect(resolveEncounterSettings(partial)).toEqual({ automation: partial.automation, visibility: { monsterHp: "status" } });
  expect(() => validateEncounterSettingsPatch({ automation: { monsterHp: "hidden" } })).toThrow();
});

test("Encounter and entity settings writes accept sparse supported values and reject unknown groups, keys, invalid enums, nonboolean values and malformed containers.", () => {
  for (const value of [{}, { automation: {} }, { visibility: {} }, { automation: { zeroHpTransfer: 'auto' } },
    { automation: { zeroHpTransfer: 'manual' }, visibility: { monsterHp: 'exact' } },
    ...['status', 'hidden'].map(monsterHp => ({ visibility: { monsterHp } }))]) expect(validateEncounterSettingsPatch(value)).toEqual(value);
  for (const value of [{}, { combat: {} }, { compendium: {} }, { combat: { deathSaves: false }, compendium: { featured: true } },
    { combat: { deathSaves: true }, compendium: { featured: false } }]) expect(validateEntitySettingsPatch(value)).toEqual(value);
  for (const validate of [validateEncounterSettingsPatch, validateEntitySettingsPatch]) {
    for (const value of [null, [], 'x', 1, false, { unknown: {} }]) expect(() => validate(value)).toThrow();
  }
  for (const value of [{ automation: null }, { automation: [] }, { automation: true }, { visibility: 'status' },
    { visibility: { hp: 'exact' } }, { visibility: { monsterHp: false } }, { visibility: { monsterHp: 'bad' } },
    { automation: { zeroHpTransfer: 'sometimes' } }, { automation: { zeroHpTransfer: null } }]) expect(() => validateEncounterSettingsPatch(value)).toThrow();
  for (const value of [{ combat: null }, { combat: [] }, { compendium: false }, { combat: { other: true } },
    { combat: { deathSaves: 'false' } }, { combat: { deathSaves: 0 } }, { compendium: { featured: null } },
    // Party membership is per campaign, not an entity setting.
    { party: { member: true } }]) expect(() => validateEntitySettingsPatch(value)).toThrow();
});

test("Resolving encounter settings fills missing or invalid leaves from defaults while preserving valid siblings and producing independent results.", () => {
  const defaults = { automation: { zeroHpTransfer: 'manual' }, visibility: { monsterHp: 'status' } };
  for (const value of [undefined, null, [], false, { automation: { zeroHpTransfer: 'bad' } }, { visibility: null }]) expect(resolveEncounterSettings(value)).toEqual(defaults);
  const stored = { automation: { zeroHpTransfer: 'bad', future: true }, visibility: { monsterHp: 'hidden' }, unknown: {} };
  const before = structuredClone(stored);
  expect(resolveEncounterSettings(stored)).toEqual({ automation: { zeroHpTransfer: 'manual' }, visibility: { monsterHp: 'hidden' } });
  expect(resolveEncounterSettings({ automation: { zeroHpTransfer: 'auto' }, visibility: { monsterHp: 'bad' } })).toEqual({ automation: { zeroHpTransfer: 'auto' }, visibility: { monsterHp: 'status' } });
  const first = resolveEncounterSettings(stored); (first.visibility as { monsterHp: string }).monsterHp = 'exact';
  (first.automation as { zeroHpTransfer: string }).zeroHpTransfer = 'auto';
  expect(resolveEncounterSettings(stored).visibility.monsterHp).toBe('hidden'); expect(resolveEncounterSettings()).toEqual(defaults);
  expect(stored).toEqual(before);
});

test("PCs always use death saves, NPCs use them only when enabled, and creatures never use them.", () => {
  for (const role of ['pc', 'npc', 'creature']) {
    for (const enabled of [undefined, false, true]) {
      for (const member of [false, true]) {
        const settings = enabled === undefined ? undefined : { combat: { deathSaves: enabled }, party: { member } };
        expect(usesDeathSaves({ role, settings })).toBe(role === 'pc' || (role === 'npc' && enabled === true));
      }
    }
  }
});


test("Reading stored entity settings keeps valid known leaves sparse and drops unknown or invalid ones, so the read can be saved back.", () => {
  const stored = { party: { member: true }, combat: { deathSaves: true, other: 1 }, compendium: { featured: 'yes' }, extra: 5 };
  const read = readEntitySettings(stored);
  expect(read).toEqual({ combat: { deathSaves: true } });
  expect(validateEntitySettingsPatch(read)).toEqual(read);
  expect(readEntitySettings(null)).toEqual({});
  expect(readEntitySettings({ compendium: { featured: false } })).toEqual({ compendium: { featured: false } });
});

test("live automation keeps explicit off values through sparse edits and a snapshot reload", () => {
  const stored = { automation: { zeroHpTransfer: "auto", recurringSaves: false, concentrationLoss: false,
    immunityWarnings: true, expiry: "false" }, visibility: { monsterHp: "hidden" } };
  const settings = resolveEncounterSettings(stored);
  const patch = validateEncounterSettingsPatch({ automation: { expiry: false, concentrationLoss: true } });
  expect(resolveEncounterSettings({ ...settings, automation: { ...settings.automation, ...patch.automation } }))
    .toEqual({ automation: { zeroHpTransfer: "auto", recurringSaves: false, concentrationLoss: true,
      immunityWarnings: true, expiry: false }, visibility: { monsterHp: "hidden" } });
  expect(() => validateEncounterSettingsPatch(stored)).toThrow();
});
