import { describe, expect, test } from "vitest";
import type {
  PcBuild, PcClass, PcConditionId, PcInventoryRow, PcManualPoolId, PcSheet, PcSheetCommand, PcSheetCommandKind,
  PcSpellGrantId, PcSpellSourceId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { applyPcSheetCommand, type PcCommandResult } from "./pcResources.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet, type PcSheetInput } from "./pcSheet.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 12,
  abilityScores: { str: 8, dex: 14, con: 8, int: 18, wis: 12, cha: 14 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

const wizard: PcClass = { id: "w" as PcClass["id"], origin: { name: "Wizard" }, level: 4, hitDie: 6, spellcasting: "full" };
const warlock: PcClass = { id: "p" as PcClass["id"], origin: { name: "Warlock" }, level: 2, hitDie: 8, spellcasting: "pact" };
const ward = "ward" as PcManualPoolId;
const focus = "focus" as PcManualPoolId;
const wizardSource = "book" as PcSpellSourceId;
const warlockSource = "patron" as PcSpellSourceId;
const bookSpell = "book spell" as PcSpellGrantId;
const pactSpell = "pact spell" as PcSpellGrantId;
const build: PcBuild = {
  ...initialPcBuild(entity),
  classes: [wizard, warlock],
  pools: [
    { id: ward, label: "Ward", capacity: 4, source: { name: "Rune" }, recovery: [
      { on: "short", kind: "fixed", amount: 1 }, { on: "long", kind: "all" },
    ] },
    { id: focus, label: "Focus", capacity: 3, source: { name: "Relic" }, recovery: [
      { on: "short", kind: "choice", amount: 2, condition: "Meditation" }, { on: "dawn", kind: "manual" },
    ] },
  ],
  spellSources: [
    { id: wizardSource, origin: wizard.origin, classId: wizard.id, spells: [
      { id: bookSpell, name: "Witch Bolt", level: 1, availability: "preparable" },
      { id: "ritual" as PcSpellGrantId, name: "Detect Magic", level: 1, availability: "learned", ritual: true, inSpellbook: true },
    ], ritualFromSpellbook: true },
    { id: warlockSource, origin: warlock.origin, classId: warlock.id, spells: [
      { id: pactSpell, name: "Witch Bolt", level: 1, availability: "alwaysPrepared", freeUsePoolId: ward, dcOverride: 17 },
    ] },
  ],
};

function projection(commands: PcSheetCommandKind[], input: Partial<PcSheetInput> = {}): PcSheet {
  return projectPcSheet({
    entity, build,
    context: { campaignId: 3, authority: { kind: "persistent" }, capabilities: { editBuild: true, commands, liveActions: false } },
    ...input,
  });
}

function commit(sheet: PcSheet, result: PcCommandResult): PcSheet {
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({
    entity: sheet.entity, build: sheet.build, play: result.change.play ?? sheet.play,
    currentHp: result.change.currentHp ?? sheet.vitals.currentHp, inventory: result.change.items ?? sheet.inventory.items,
    revisions: result.revisions, context: sheet.context,
  });
}

describe("PC sheet commands", () => {
  test("casts the same spell from both sources using the opposite pool and keeps source values", () => {
    const sheet = projection(["cast"], { play: { ...initialPcPlayState(), preparedSpellIds: [bookSpell] } });
    const usePact = {
      kind: "cast", sourceId: wizardSource, spellId: bookSpell, payment: { kind: "slot", poolId: `pact:${warlock.id}` },
      expected: { build: 0, play: 0 },
    } as const;
    const first = applyPcSheetCommand(sheet, usePact);
    expect(first).toMatchObject({ ok: true, cast: { attack: 7, dc: 15 }, change: { play: { spent: { [`pact:${warlock.id}`]: 1 } } } });
    const updated = commit(sheet, first);
    expect(applyPcSheetCommand(updated, usePact)).toMatchObject({ ok: false, issue: { reason: "stale", domain: "play" } });
    const useSpellcasting = applyPcSheetCommand(updated, {
      kind: "cast", sourceId: warlockSource, spellId: pactSpell, payment: { kind: "slot", poolId: "slot:2" },
      expected: { build: 0, play: 1 },
    });
    expect(useSpellcasting).toMatchObject({
      ok: true, cast: { castLevel: 2, attack: 5, dc: 17 },
      change: { play: { spent: { "slot:2": 1, [`pact:${warlock.id}`]: 1 } } },
    });
    const freeCast = applyPcSheetCommand(updated, {
      kind: "cast", sourceId: warlockSource, spellId: pactSpell, payment: { kind: "freeUse", poolId: ward },
      expected: { build: 0, play: 1 },
    });
    expect(freeCast).toMatchObject({ ok: true, cast: { castLevel: 1, dc: 17 }, change: { play: { spent: { [ward]: 1 } } } });
    expect(applyPcSheetCommand(updated, {
      kind: "cast", sourceId: wizardSource, spellId: "ritual" as PcSpellGrantId, payment: { kind: "ritual" },
      expected: { build: 0, play: 1 },
    })).toMatchObject({ ok: true, change: {}, revisions: updated.revisions });
  });

  test("preparation is scoped to the granting source and excludes always-prepared spells", () => {
    const prepared = "prepared" as PcSpellGrantId;
    const always = "always" as PcSpellGrantId;
    const source = build.spellSources[0];
    const sheet = projection(["setPrepared"], {
      build: { ...build, spellSources: [{ ...source, preparedLimit: 1, spells: [
        ...source.spells, { id: prepared, name: "Shield", level: 1, availability: "preparable" },
        { id: always, name: "Feather Fall", level: 1, availability: "alwaysPrepared" },
      ] }, build.spellSources[1]] },
    });
    const command = {
      kind: "setPrepared", sourceId: wizardSource, spellId: prepared, prepared: true, expected: { play: 0, build: 0 },
    } as const;
    const updated = commit(sheet, applyPcSheetCommand(sheet, command));
    expect(updated.play.preparedSpellIds).toEqual([prepared]);
    expect(updated.calculated.spells.find(spell => spell.id === always)?.prepared).toBe(true);
    expect(applyPcSheetCommand(updated, { ...command, spellId: bookSpell, expected: { play: 1, build: 0 } }))
      .toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    expect(applyPcSheetCommand(updated, { ...command, spellId: pactSpell, expected: { play: 1, build: 0 } }))
      .toMatchObject({ ok: false, issue: { reason: "eligibility" } });
  });

  test("short rest spends mixed Hit Dice, applies recovery choices and consumes Arcane Recovery once", () => {
    const sheet = projection(["rest"], { currentHp: 6, play: {
      ...initialPcPlayState(), spent: { [ward]: 3, [focus]: 2, "slot:2": 1, [`pact:${warlock.id}`]: 2 },
    } });
    const rest: PcSheetCommand = {
      kind: "rest", expected: { build: 0, play: 0 }, rest: {
        kind: "short", completed: true, hitDice: [{ poolId: `hd:${wizard.id}`, roll: 1 }, { poolId: `hd:${warlock.id}`, roll: 8 }],
        recoveries: [{ poolId: focus, amount: 1, conditionMet: true }],
        arcaneRecovery: { classId: wizard.id, slots: [{ poolId: "slot:2", amount: 1 }] },
      },
    };
    const result = applyPcSheetCommand(sheet, rest);
    expect(result).toMatchObject({ ok: true, rest: { completed: "short", healed: 8 } });
    const updated = commit(sheet, result);
    expect(updated.vitals.currentHp).toBe(14);
    expect(updated.play.spent).toEqual({
      [ward]: 2, [focus]: 1, [`hd:${wizard.id}`]: 1, [`hd:${warlock.id}`]: 1, [`arcane-recovery:${wizard.id}`]: 1,
    });
    expect(applyPcSheetCommand(updated, {
      kind: "rest", expected: { build: 0, play: 1 }, rest: {
        kind: "short", completed: true, arcaneRecovery: { classId: wizard.id, slots: [{ poolId: "slot:2", amount: 1 }] },
      },
    })).toMatchObject({ ok: false, issue: { reason: "resource" } });
  });

  test("an interrupted rest has no effect until an hour qualifies for short-rest benefits", () => {
    const sheet = projection(["rest"], { currentHp: 6, play: { ...initialPcPlayState(), spent: { [ward]: 3 } } });
    const expected = { build: 0, play: 0 };
    expect(applyPcSheetCommand(sheet, {
      kind: "rest", expected, rest: { kind: "short", completed: false },
    })).toMatchObject({ ok: true, change: {}, revisions: expected, rest: { completed: null } });
    expect(applyPcSheetCommand(sheet, {
      kind: "rest", expected, rest: { kind: "long", completed: false, completedShortRest: {} },
    })).toMatchObject({ ok: true, change: { play: { spent: { [ward]: 2 } } }, rest: { completed: "short" } });
  });

  test("a long rest restores all spent HD, clears ordinary temp HP, and only expires eligible effects", () => {
    const timed = { id: "timed" as PcConditionId, name: "Mage Armor", expiresAt: "2026-12-04T15:00:00Z" };
    const untilRest = { id: "rest" as PcConditionId, name: "Warding Shell", expiresOn: "long" } as const;
    const sheet = projection(["rest"], { currentHp: 6, play: {
      ...initialPcPlayState(), tempHp: 4, exhaustion: 2, conditions: [timed, untilRest],
      spent: { [focus]: 2, [ward]: 4, [`hd:${wizard.id}`]: 3, [`hd:${warlock.id}`]: 2, [`pact:${warlock.id}`]: 2 },
    } });
    const result = applyPcSheetCommand(sheet, {
      kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "long", completed: true },
    }, { asOf: Date.parse("2026-12-04T14:00:00Z") });
    const updated = commit(sheet, result);
    expect(updated.vitals).toMatchObject({ currentHp: 20, exhaustion: 1, tempHp: 0, conditions: [timed] });
    expect(updated.play.spent).toEqual({ [focus]: 2 });
    expect(result).toMatchObject({ rest: { completed: "long", expires: [untilRest] } });
  });

  test("an invalid compound rest, empty pool, negative amount and impossible coin spend leave the input intact", () => {
    const sheet = projection(["rest", "spendPool", "spendCoin"], {
      currentHp: 6, play: { ...initialPcPlayState(), spent: { [ward]: 4 } },
    });
    const initial = structuredClone(sheet);
    const expected = { build: 0, play: 0 };
    expect(applyPcSheetCommand(sheet, {
      kind: "rest", expected, rest: { kind: "short", completed: true, hitDice: [
        { poolId: `hd:${wizard.id}`, roll: 3 }, { poolId: `hd:${warlock.id}`, roll: 9 },
      ] },
    })).toMatchObject({ ok: false, issue: { kind: "invalid", issues: [{ field: "rest.hitDice.roll" }] } });
    expect(applyPcSheetCommand(sheet, {
      kind: "spendPool", expected, poolId: ward, amount: 1,
    })).toMatchObject({ ok: false, issue: { reason: "resource" } });
    expect(applyPcSheetCommand(sheet, {
      kind: "spendCoin", expected, coin: "gp", amount: -1,
    })).toMatchObject({ ok: false, issue: { kind: "invalid" } });
    expect(applyPcSheetCommand(sheet, {
      kind: "spendCoin", expected, coin: "gp", amount: 1,
    })).toMatchObject({ ok: false, issue: { reason: "stock" } });
    expect(sheet).toEqual(initial);
  });

  test("attunement prohibits a fourth item or a duplicate and splits only the chosen copy", () => {
    const items: PcInventoryRow[] = [1, 2, 3].map(id => ({
      rowId: String(id), name: `Ring ${id}`, quantity: 1, copy: { attuned: true },
    }));
    items.push({ rowId: "stack", name: "Another ring", quantity: 2 });
    const itemRules = new Map([
      ["1", { attunement: { identity: "red ring" } }], ["stack", { attunement: { identity: "red ring" } }],
    ]);
    const command = {
      kind: "attune", expected: { build: 0, inventory: 0 }, rowId: "stack", completedRest: true,
    } as const;
    const sheet = projection(["attune"], { inventory: items });
    const initial = structuredClone(sheet);
    expect(applyPcSheetCommand(sheet, command, { itemRules, splitRowId: "new" }))
      .toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    expect(sheet).toEqual(initial);
    const oneSlotOpen = projection(["attune"], { inventory: items.filter(item => item.rowId !== "3") });
    expect(applyPcSheetCommand(oneSlotOpen, command, { itemRules, splitRowId: "new" }))
      .toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    itemRules.set("stack", { attunement: { identity: "blue ring" } });
    const updated = commit(oneSlotOpen, applyPcSheetCommand(oneSlotOpen, command, { itemRules, splitRowId: "new" }));
    expect(updated.inventory.items.slice(-2)).toEqual([
      { rowId: "stack", name: "Another ring", quantity: 1 },
      { rowId: "new", name: "Another ring", quantity: 1, copy: { attuned: true } },
    ]);
  });

  test("charges follow the split copy and the untracked remainder can be consumed by its own ID", () => {
    const sheet = projection(["spendCharge", "consumeItem"], { inventory: [
      { rowId: "bundle", name: "Talisman", quantity: 2 },
    ] });
    const command = { kind: "spendCharge", rowId: "bundle", amount: 2, expected: { inventory: 0 } } as const;
    const updated = commit(sheet, applyPcSheetCommand(sheet, command, {
      splitRowId: "copy", itemRules: new Map([["bundle", { chargeCapacity: 3 }]]),
    }));
    expect(updated.inventory.items).toEqual([
      { rowId: "bundle", name: "Talisman", quantity: 1 },
      { rowId: "copy", name: "Talisman", quantity: 1, copy: { charges: { current: 1, max: 3 } } },
    ]);
    expect(applyPcSheetCommand(updated, { ...command, rowId: "copy", expected: { inventory: 1 } }))
      .toMatchObject({ ok: false, issue: { reason: "resource" } });
    const consumed = commit(updated, applyPcSheetCommand(updated, {
      kind: "consumeItem", rowId: "bundle", amount: 1, expected: { inventory: 1 },
    }));
    expect(consumed.inventory.items).toEqual([updated.inventory.items[1]]);
  });

  test("consumption leaves attuned and charge-tracked copies intact", () => {
    const inventory: PcInventoryRow[] = [
      { rowId: "ring", name: "Ring", quantity: 1, copy: { attuned: true } },
      { rowId: "wand", name: "Wand", quantity: 1, copy: { charges: { current: 1, max: 3 } } },
    ];
    const sheet = projection(["consumeItem"], { inventory });
    const before = structuredClone(sheet);
    for (const { rowId } of inventory) {
      expect(applyPcSheetCommand(sheet, {
        kind: "consumeItem", rowId, amount: 1, expected: { inventory: 0 },
      })).toMatchObject({ ok: false, issue: { reason: "eligibility", domain: "inventory" } });
    }
    expect(sheet).toEqual(before);
  });

  test("fully recharging a copy clears charge tracking at its default capacity", () => {
    const sheet = projection(["setCharges"], { inventory: [
      { rowId: "wand", name: "Wand", quantity: 1, itemId: 42, copy: { charges: { current: 1, max: 3 } } },
      { rowId: "charm", name: "Charm", quantity: 1, chargeCapacity: 3, copy: { charges: { current: 3, max: 3 } } },
      { rowId: "ring", name: "Ring", quantity: 1, chargeCapacity: 3, copy: { attuned: true, charges: { current: 1, max: 3 } } },
    ] });
    const itemRules = new Map([["wand", { chargeCapacity: 3 }]]);
    let updated = sheet;
    for (const rowId of ["wand", "charm", "ring"]) {
      updated = commit(updated, applyPcSheetCommand(updated, {
        kind: "setCharges", rowId, current: 3, expected: { inventory: updated.revisions.inventory },
      }, { itemRules }));
    }
    expect(updated.inventory.items.map(row => row.copy)).toEqual([undefined, undefined, { attuned: true }]);
    expect(updated.revisions.inventory).toBe(3);
  });

  test("sets only the selected copy's current charges within its maximum and checks revisions", () => {
    const sheet = projection(["setCharges"], { inventory: [
      { rowId: "wand", name: "Wand", quantity: 1, copy: { attuned: true, charges: { current: 0, max: 3 } } },
      { rowId: "spare", name: "Wand", quantity: 1, copy: { charges: { current: 1, max: 3 } } },
      { rowId: "stone", name: "Stone", quantity: 1 },
    ] });
    const before = structuredClone(sheet);
    const command = { kind: "setCharges", rowId: "wand", current: 3, expected: { inventory: 0 } } as const;
    expect(applyPcSheetCommand(sheet, { ...command, current: 4 })).toMatchObject({ ok: false, issue: { kind: "invalid" } });
    expect(applyPcSheetCommand(sheet, { ...command, current: -1 })).toMatchObject({ ok: false, issue: { kind: "invalid" } });
    expect(applyPcSheetCommand(sheet, { ...command, rowId: "stone" })).toMatchObject({ ok: false, issue: { reason: "resource" } });
    expect(sheet).toEqual(before);
    const result = applyPcSheetCommand(sheet, command);
    expect(result.ok).toBe(true);
    const updated = commit(sheet, result);
    expect(updated.inventory.items[0].copy).toEqual({ attuned: true, charges: { current: 3, max: 3 } });
    expect(updated.inventory.items.slice(1)).toEqual(sheet.inventory.items.slice(1));
    expect(updated.revisions).toEqual({ build: 0, play: 0, inventory: 1 });
    expect(applyPcSheetCommand(updated, command)).toMatchObject({ ok: false, issue: { reason: "stale" } });
    const cleared = commit(updated, applyPcSheetCommand(updated, { ...command, current: 0, expected: { inventory: 1 } }));
    expect(cleared.inventory.items).toEqual(sheet.inventory.items);
    expect(sheet).toEqual(before);
  });

  test("a marked custom item can attune and only one copy of its identity can be attuned", () => {
    const marker = { customAttunement: { identity: "moonstone" } };
    const inventory = [
      { rowId: "first", name: "Moonstone", quantity: 1, copy: marker },
      { rowId: "second", name: "Renamed Moonstone", quantity: 1, copy: marker },
      { rowId: "plain", name: "Moonstone", quantity: 1 },
    ];
    const sheet = projection(["attune", "endAttunement"], { inventory });
    const command = { kind: "attune", rowId: "first", completedRest: true, expected: { build: 0, inventory: 0 } } as const;
    expect(applyPcSheetCommand(sheet, { ...command, rowId: "plain" })).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    const result = applyPcSheetCommand(sheet, command);
    expect(result.ok).toBe(true);
    const updated = commit(sheet, result);
    expect(updated.inventory.items[0].copy).toEqual({ ...marker, attuned: true });
    expect(applyPcSheetCommand(updated, { ...command, rowId: "second", expected: { build: 0, inventory: 1 } }))
      .toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    const ended = commit(updated, applyPcSheetCommand(updated, {
      kind: "endAttunement", rowId: "first", completedRest: true, expected: { inventory: 1 },
    }));
    expect(ended.inventory.items).toEqual(inventory);

    const full = projection(["attune"], { inventory: [...inventory, ...[1, 2, 3].map(n => ({
      rowId: `occupied-${n}`, name: "Other item", quantity: 1, copy: { attuned: true as const },
    }))] });
    expect(applyPcSheetCommand(full, command)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
  });

  test("a sheet without permission cannot change inspiration", () => {
    const sheet = projection([]);
    expect(applyPcSheetCommand(sheet, {
      kind: "setInspiration", expected: { play: 0 }, inspired: true,
    })).toMatchObject({ ok: false, issue: { reason: "capability" } });
  });

  test("a rest cannot heal from zero HP or spend an extra die after reaching full HP", () => {
    const expected = { build: 0, play: 0 };
    expect(applyPcSheetCommand(projection(["rest"], { currentHp: 0 }), {
      kind: "rest", expected, rest: { kind: "long", completed: true },
    })).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    const sheet = projection(["rest"], { currentHp: 19 });
    const hitDice = [{ poolId: `hd:${wizard.id}`, roll: 3 }, { poolId: `hd:${wizard.id}`, roll: 2 }] as const;
    const before = structuredClone(sheet);
    expect(applyPcSheetCommand(sheet, {
      kind: "rest", expected, rest: { kind: "short", completed: true, hitDice: [...hitDice] },
    })).toMatchObject({ ok: false, issue: { reason: "resource" } });
    expect(sheet).toEqual(before);
  });

  test("Arcane Recovery rounds an odd Wizard level up and caps eligible slots at level five", () => {
    const sheet = projection(["rest"], {
      build: { ...build, classes: [{ ...wizard, level: 11 }] },
      play: { ...initialPcPlayState(), spent: { "slot:1": 1, "slot:5": 1, "slot:6": 1 } },
    });
    const recover = (slots: { poolId: `slot:${number}`; amount: number }[]) => applyPcSheetCommand(sheet, {
      kind: "rest", expected: { build: 0, play: 0 },
      rest: { kind: "short", completed: true, arcaneRecovery: { classId: wizard.id, slots } },
    });
    expect(recover([{ poolId: "slot:6", amount: 1 }])).toMatchObject({ ok: false, issue: { reason: "resource" } });
    const result = recover([{ poolId: "slot:5", amount: 1 }, { poolId: "slot:1", amount: 1 }]);
    expect(result.ok).toBe(true);
    const updated = commit(sheet, result);
    expect(updated.play.spent).toEqual({ "slot:6": 1, [`arcane-recovery:${wizard.id}`]: 1 });
  });

  test("a short rest keeps temporary HP and effects that last until a long rest", () => {
    const long = { id: "long" as PcConditionId, name: "Long effect", expiresOn: "long" } as const;
    const short = { id: "short" as PcConditionId, name: "Short effect", expiresOn: "short" } as const;
    const sheet = projection(["rest"], {
      play: { ...initialPcPlayState(), tempHp: 4, conditions: [short, long] },
    });
    const result = applyPcSheetCommand(sheet, {
      kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "short", completed: true },
    });
    expect(commit(sheet, result).vitals).toMatchObject({ tempHp: 4, conditions: [long] });
    expect(result).toMatchObject({ rest: { expires: [short] } });
  });

  test("live projection uses encounter vitals and blocks a rest while allowing a durable pool spend", () => {
    const sheet = projection([], { context: {
      campaignId: 3, capabilities: { editBuild: true, commands: ["rest", "spendPool"], liveActions: true },
      authority: {
        kind: "live", encounterId: 9, instanceId: 4, operationVersion: 11,
        vitals: { currentHp: 8, maxHp: 20, tempHp: 2, conditions: [], exhaustion: 0 },
        combat: { deathSaveSuccesses: 0, deathSaveFailures: 0, reactionUsed: true, conditions: null, isConcentrating: false },
      },
    } });
    expect(sheet.vitals).toMatchObject({ currentHp: 8, tempHp: 2 });
    expect(applyPcSheetCommand(sheet, {
      kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "long", completed: true },
    })).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
    const updated = commit(sheet, applyPcSheetCommand(sheet, {
      kind: "spendPool", expected: { build: 0, play: 0 }, poolId: ward, amount: 1,
    }));
    expect(updated.vitals.currentHp).toBe(8);
    expect(updated.play.spent).toEqual({ [ward]: 1 });
  });
});
