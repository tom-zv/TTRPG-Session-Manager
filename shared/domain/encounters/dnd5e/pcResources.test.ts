import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type {
  PcBuild, PcCastingPayment, PcClass, PcConditionId, PcFeature, PcInventoryRow, PcItemRules, PcManualPoolId, PcPoolId, PcSheet, PcSheetCommand, PcSheetCommandKind,
  PcRecoveryRule, PcSpellId, PcSpellSourceId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { resolveAcquirePlan } from "./pcAcquire/plan.js";
import { applyAcquireLines } from "./pcAcquire/apply.js";
import { pcCastingFixture } from "./pcCastingFixtures.testSupport.js";
import { pcHeldSpellUse, pcSpellUseMark, pcSpellUsePayments } from "./pcFeatSpellSlot.js";
import { pcSpellMark } from "./pcSpellGrants.js";
import { recoverPcInitiative } from "./pcInitiativeRecovery.js";
import { recoveryOffers } from "./pcRecoveryOffers.js";
import { applyPcSheetCommand, calculatePcSheetPreview, previewPcSheetCommand, type PcCommandResult } from "./pcResources.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState, projectPcSheet, type PcSheetInput } from "./pcSheet.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 12,
  abilityScores: { str: 8, dex: 14, con: 8, int: 18, wis: 12, cha: 14 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

const wizard: PcClass = { id: "w" as PcClass["id"], origin: { name: "Wizard" }, level: 4, hitDie: 6, rulesClass: "wizard", spellcasting: "full" };
const warlock: PcClass = { id: "p" as PcClass["id"], origin: { name: "Warlock" }, level: 2, hitDie: 8, rulesClass: "warlock", spellcasting: "pact" };
const ward = "ward" as PcManualPoolId;
const focus = "focus" as PcManualPoolId;
const wizardSource = "book" as PcSpellSourceId;
const warlockSource = "patron" as PcSpellSourceId;
const bookSpell = "book spell" as PcSpellId;
const pactSpell = "pact spell" as PcSpellId;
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
      { id: "ritual" as PcSpellId, name: "Detect Magic", level: 1, availability: "learned", ritual: true, inSpellbook: true },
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
      kind: "cast", sourceId: wizardSource, spellId: "ritual" as PcSpellId, payment: { kind: "ritual" },
      expected: { build: 0, play: 1 },
    })).toMatchObject({ ok: true, change: {}, revisions: updated.revisions });
  });

  test("preparation is scoped to the granting source and excludes always-prepared spells", () => {
    const prepared = "prepared" as PcSpellId;
    const always = "always" as PcSpellId;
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

  test("a rest uses the owning class level for automatic, chosen and dawn recovery and never grants combat benefits", () => {
    const atLevel = (level: number) => projection(["rest"], {
      play: { ...initialPcPlayState(), spent: { [ward]: 4, [focus]: 3 } },
      build: { ...build, classes: [{ ...wizard, level }, warlock], pools: [
        { ...build.pools[0], scaling: { kind: "fixed", amount: 4, classId: wizard.id }, recovery: [
          { on: "short", kind: "fixed", amount: 1, fromLevel: 5 }, { on: "long", kind: "all", fromLevel: 5 },
          { on: "initiative", kind: "floor", amount: 4 },
        ] },
        { ...build.pools[1], scaling: { kind: "fixed", amount: 3, classId: wizard.id }, recovery: [
          { on: "short", kind: "choice", amount: 2, fromLevel: 5 }, { on: "dawn", kind: "manual", fromLevel: 5 },
        ] },
      ] },
    });
    const rest = (sheet: PcSheet, kind: "short" | "long", choose = false) => applyPcSheetCommand(sheet, {
      kind: "rest", expected: { build: 0, play: 0 },
      rest: kind === "long" ? { kind, completed: true, dawn: true } :
        { kind, completed: true, recoveries: choose ? [{ poolId: focus, amount: 1 }] : [] },
    });
    const before = atLevel(4);
    const after = atLevel(5);
    expect(rest(before, "short", true)).toMatchObject({ ok: false, issue: { reason: "resource" } });
    for (const kind of ["short", "long"] as const) {
      expect(commit(before, rest(before, kind)).play.spent).toEqual(before.play.spent);
    }
    expect(commit(after, rest(after, "short", true)).play.spent).toEqual({ [ward]: 3, [focus]: 2 });
    expect(commit(after, rest(after, "long")).play.spent).toEqual({});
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

  test("a long rest that spans a dawn refills every dawn pool, described or not", () => {
    const relic = "relic" as PcManualPoolId;
    const sheet = projection(["rest"], {
      build: { ...build, pools: [...build.pools, {
        id: relic, label: "Relic", capacity: 5, source: { name: "Relic" },
        recovery: [{ on: "dawn", kind: "manual", description: "All uses return at dawn." }],
      }] },
      play: { ...initialPcPlayState(), spent: { [focus]: 2, [relic]: 3 } },
    });
    const spentAfter = (dawn?: boolean) => commit(sheet, applyPcSheetCommand(sheet, {
      kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "long", completed: true, dawn },
    })).play.spent;
    expect(spentAfter(true)).toEqual({});
    expect(spentAfter(false)).toEqual({ [focus]: 2, [relic]: 3 });
    expect(spentAfter()).toEqual({ [focus]: 2, [relic]: 3 });
  });

  test.each([
    ["a long rest", { on: "long", kind: "all" }, false],
    ["a dawn", { on: "dawn", kind: "manual" }, true],
  ] as const)("%s refills a scaled pool that has no uses at the current level, a level change alone does not", (_, rule, dawn) => {
    const runes = "runes" as PcManualPoolId;
    const atLevel = (level: number, play: PcSheet["play"]) => projection(["rest"], { play, build: {
      ...build, classes: [{ ...wizard, level }], spellSources: [], pools: [{
        id: runes, label: "Runes", capacity: 0, scaling: { kind: "table", by: "classLevel", table: [0, 3], classId: wizard.id },
        source: { name: "Rune" }, recovery: [rule],
      }],
    } });
    const remaining = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.id === runes)?.current;
    const lowered = atLevel(1, { ...initialPcPlayState(), spent: { [runes]: 3 } });
    expect(remaining(atLevel(2, lowered.play))).toBe(0);
    const rested = commit(lowered, applyPcSheetCommand(lowered, {
      kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "long", completed: true, dawn },
    }));
    expect(remaining(atLevel(2, rested.play))).toBe(3);
  });

  test("a known caster pays for a known spell with a slot, while a prepared caster's book entries stay uncastable", () => {
    const hex = "hex" as PcSpellId;
    const copied = "copied" as PcSpellId;
    const pactGift = "gift" as PcSpellId;
    const cast = (preparation: "known" | "prepared" | undefined, spellId: PcSpellId) => {
      const seer: PcClass = preparation
        ? { ...wizard, level: 1, spellcasting: undefined, rules: { spellcasting: { progression: "full", preparation, countByLevel: [1] } } }
        : { ...wizard, level: 1 };
      const sheet = projection(["cast"], { build: { ...build, classes: [seer], pools: [], spellSources: [{
        id: wizardSource, origin: seer.origin, classId: seer.id, spells: [
          { id: "spark" as PcSpellId, name: "Spark", level: 0, availability: "learned" },
          { id: hex, name: "Hex", level: 1, availability: "learned" },
          { id: copied, name: "Alarm", level: 1, availability: "learned", inSpellbook: true },
          { id: pactGift, name: "Disguise Self", level: 1, availability: "learned", atWill: true, withSlot: false },
          { id: "later" as PcSpellId, name: "Web", level: 2, availability: "learned" },
        ],
      }] } });
      return { preparation: sheet.calculated.spellPreparation[0], result: applyPcSheetCommand(sheet, {
        kind: "cast", sourceId: wizardSource, spellId, payment: { kind: "slot", poolId: "slot:1" }, expected: { build: 0, play: 0 },
      }) };
    };
    const known = cast("known", hex);
    expect(known.preparation).toMatchObject({ known: true, count: 1, limit: 1 });
    expect(known.result).toMatchObject({ ok: true, cast: { castLevel: 1 }, change: { play: { spent: { "slot:1": 1 } } } });
    for (const { preparation, result } of [cast("prepared", hex), cast(undefined, hex)]) {
      expect(preparation.count).toBe(0);
      expect(result).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    }
    for (const spellId of [copied, pactGift]) {
      expect(cast("known", spellId).result).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    }
  });

  test("restoring a scaled pool whose maximum shrank gives back a use at once", () => {
    const runes = "runes" as PcManualPoolId;
    const sheet = projection(["restorePool", "rest"], {
      build: { ...build, pools: [{
        id: runes, label: "Runes", capacity: 0, scaling: { kind: "formula", by: "classLevel", factor: 1, classId: wizard.id },
        source: { name: "Rune" }, recovery: [{ on: "short", kind: "fixed", amount: 1 }],
      }], spellSources: [] },
      play: { ...initialPcPlayState(), spent: { [runes]: 9 } },
    });
    const expected = { build: 0, play: 0 };
    for (const result of [
      applyPcSheetCommand(sheet, { kind: "restorePool", poolId: runes, amount: 1, expected }),
      applyPcSheetCommand(sheet, { kind: "rest", rest: { kind: "short", completed: true }, expected }),
    ]) {
      expect(commit(sheet, result).calculated.pools.find(pool => pool.id === runes)).toMatchObject({ capacity: 4, current: 1 });
    }
  });

  test("a d20 Hit Die heals its full roll", () => {
    const giant: PcClass = { ...wizard, hitDie: 20 };
    const sheet = projection(["rest"], { build: { ...build, classes: [giant, warlock] }, currentHp: 1 });
    const result = applyPcSheetCommand(sheet, { kind: "rest", expected: { build: 0, play: 0 }, rest: {
      kind: "short", completed: true, hitDice: [{ poolId: `hd:${giant.id}`, roll: 18 }],
    } });
    expect(result).toMatchObject({ ok: true, change: { currentHp: 18 } });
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

  test("one copy gets its damage type, which can be changed and taken back, and only where its item has one to choose", () => {
    const row = { kind: "add", to: "damage", amount: 1, types: ["cold", "fire"] } as const;
    const fixed = { effects: [{ ...row, types: [...row.types], fixed: true as const }] };
    const sheet = projection(["setDamageType"], { inventory: [
      { rowId: "bow", name: "Bow", quantity: 1, rules: fixed, copy: { attuned: true } },
      { rowId: "darts", name: "Dart", quantity: 3, equipped: true, rules: fixed },
      { rowId: "flail", name: "Flail", quantity: 1, rules: { effects: [{ ...row, types: [...row.types] }] } },
    ] });
    const choose = (from: PcSheet, rowId: string, damageType?: string) => applyPcSheetCommand(from,
      { kind: "setDamageType", rowId, ...(damageType && { damageType }), expected: { inventory: from.revisions.inventory } }, { splitRowId: "one" });
    for (const [rowId, type] of [["bow", "acid"], ["flail", "fire"]]) expect(choose(sheet, rowId, type)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    const fire = commit(sheet, choose(sheet, "bow", "fire")), cold = commit(fire, choose(fire, "bow", "cold"));
    expect([fire, cold, commit(cold, choose(cold, "bow"))].map(({ inventory }) => inventory.items[0].copy)).toEqual([
      { attuned: true, damageType: "fire" }, { attuned: true, damageType: "cold" }, { attuned: true }]);
    expect(choose(cold, "bow", "cold")).toMatchObject({ ok: true, change: {}, revisions: cold.revisions });
    expect(commit(sheet, choose(sheet, "darts", "fire")).inventory.items.slice(1, 3)).toMatchObject([
      { rowId: "darts", quantity: 2 }, { rowId: "one", quantity: 1, equipped: true, copy: { damageType: "fire" } }]);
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

  test("a granted level is a play write that needs the capability and a level from 0 to 20", () => {
    const sheet = projection(["grantLevel"]);
    const result = applyPcSheetCommand(sheet, { kind: "grantLevel", level: 3, expected: { play: 0 } });
    expect(result).toMatchObject({ ok: true, change: { play: { grantedLevel: 3 } } });
    const granted = commit(sheet, result);
    expect(granted.revisions).toMatchObject({ build: 0, play: 1 });
    expect(applyPcSheetCommand(granted, { kind: "grantLevel", level: 0, expected: { play: 1 } }))
      .toMatchObject({ ok: true, change: { play: { grantedLevel: 0 } } });
    expect(applyPcSheetCommand(sheet, { kind: "grantLevel", level: 21, expected: { play: 0 } })).toMatchObject({ ok: false, issue: { kind: "invalid" } });
    expect(applyPcSheetCommand(projection([]), { kind: "grantLevel", level: 3, expected: { play: 0 } }))
      .toMatchObject({ ok: false, issue: { reason: "capability" } });
  });

  test("a granted level survives other play commands", () => {
    const sheet = projection(["grantLevel", "setXp"]);
    const granted = commit(sheet, applyPcSheetCommand(sheet, { kind: "grantLevel", level: 4, expected: { play: 0 } }));
    const next = commit(granted, applyPcSheetCommand(granted, { kind: "setXp", xp: 300, expected: { play: 1 } }));
    expect(next.play).toMatchObject({ xp: 300, grantedLevel: 4 });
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

  test("each catalog recovery uses its own class level and a failed second slot rolls back the whole rest", () => {
    const rules = { arcaneRecovery: true, spellcasting: { progression: "full", ability: "int", preparation: "prepared" } } as const;
    const classes = [1, 5].map((level, i) => ({
      ...wizard, id: (i ? "senior" : "junior") as PcClass["id"], level, origin: { name: "Scholar", catalogId: i + 1, choices: [] }, rules,
    }));
    const sheet = projection(["rest"], {
      build: { ...build, classes, spellSources: [] },
      play: { ...initialPcPlayState(), spent: { "slot:1": 2, "slot:2": 1 } },
    });
    const recover = (classId: PcClass["id"]) => applyPcSheetCommand(sheet, {
      kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "short", completed: true, arcaneRecovery: {
        classId, slots: [{ poolId: "slot:1", amount: 1 }, { poolId: "slot:2", amount: 1 }],
      } },
    });
    const before = structuredClone(sheet);
    expect(recover(classes[0].id)).toMatchObject({ ok: false, issue: { reason: "resource" } });
    expect(sheet).toEqual(before);
    const rested = commit(sheet, recover(classes[1].id));
    expect(rested.play.spent).toEqual({ "slot:1": 1, "arcane-recovery:senior": 1 });
    expect(rested.calculated.pools.filter(pool => pool.kind === "arcaneRecovery").map(pool => pool.current)).toEqual([1, 0]);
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
        combat: { deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: true, conditions: null, isConcentrating: false },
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

describe("refreshing an origin", () => {
  const origin = { name: "Wizard", catalogId: 12, catalogRevision: 1, choices: [] };
  const sheet = projection(["refreshOrigin"], { build: { ...build, classes: [{ ...wizard, origin }] }, revisions: { build: 4 } });
  const command = { kind: "refreshOrigin", originRef: `class:${wizard.id}`, expected: { build: 4 } } as const;
  const option: PcCatalogOptionDetail = {
    id: 12, kind: "class", name: "Wizard", source: "XPHB", origin: "edited", revision: 2, sections: [], choices: [], references: [],
    metadata: { hitDie: { count: 1, faces: 8 } },
  };

  test("changes the build only, under its expected revision", () => {
    expect(applyPcSheetCommand(sheet, command, { refresh: { option } })).toMatchObject({
      ok: true, revisions: { build: 5, play: 0, inventory: 0 }, change: { build: { classes: [{ hitDie: 8, origin: { catalogRevision: 2 } }] } },
    });
    expect(applyPcSheetCommand(sheet, { ...command, expected: { build: 3 } }, { refresh: { option } }))
      .toMatchObject({ ok: false, issue: { reason: "stale", domain: "build" } });
  });

  test("is refused without the option, and for an option the origin does not link", () => {
    for (const options of [{}, { refresh: { option: { ...option, id: 13 } } }]) {
      expect(applyPcSheetCommand(sheet, command, options)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    }
  });
});

describe("items recharging on a rest", () => {
  const wand = (current: number, max = 7): PcInventoryRow =>
    ({ rowId: "wand", name: "Wand", quantity: 1, copy: { attuned: true, charges: { current, max } } });
  const rest = (kind: "short" | "long", recharge: PcItemRules["recharge"], options: { dawn?: boolean; rollDie?: (sides: number) => number; max?: number } = {}) => {
    const sheet = projection(["rest"], { inventory: [wand(1, options.max)] });
    const result = applyPcSheetCommand(sheet, {
      kind: "rest", expected: { build: 0, play: 0 },
      rest: kind === "long" ? { kind, completed: true, dawn: options.dawn } : { kind, completed: true },
    }, { itemRules: new Map([["wand", { chargeCapacity: 7, ...(recharge ? { recharge } : {}) }]]), rollDie: options.rollDie });
    return commit(sheet, result);
  };
  const charges = (sheet: PcSheet) => sheet.inventory.items[0].copy?.charges?.current;

  test("dawn charges come back only with a dawn, rolled and up to the maximum", () => {
    const rule = { on: "dawn", amount: { count: 1, sides: 6, plus: 1 } } as const;
    expect(charges(rest("long", rule, { rollDie: () => 3 }))).toBe(1);
    const rested = rest("long", rule, { dawn: true, rollDie: sides => sides - 3 });
    expect(charges(rested)).toBe(5);
    expect(rested.revisions.inventory).toBe(1);
    // At the item's capacity the copy is no longer tracked, but stays attuned.
    expect(rest("long", rule, { dawn: true, rollDie: () => 6 }).inventory.items[0].copy).toEqual({ attuned: true });
  });

  test("a short-rest item recharges on both rests, a long-rest one only on a long rest, and one without a rule never", () => {
    expect(charges(rest("short", { on: "short", amount: 2 }))).toBe(3);
    expect(charges(rest("long", { on: "short", amount: 2 }))).toBe(3);
    expect(charges(rest("short", { on: "long", amount: 2 }))).toBe(1);
    expect(charges(rest("long", { on: "long", amount: 2 }))).toBe(3);
    expect(charges(rest("long", undefined, { dawn: true }))).toBe(1);
  });

  test("a copy with its own maximum stays tracked when a recharge lands on the item's capacity", () => {
    const rested = rest("long", { on: "long", amount: 6 }, { max: 10 });
    expect(rested.inventory.items[0].copy?.charges).toEqual({ current: 7, max: 10 });
  });

  test("a preview without dice leaves a rolled recharge out, and a roll below zero takes no charge", () => {
    const rule = { on: "long", amount: { count: 1, sides: 4, plus: -3 } } as const;
    expect(charges(rest("long", rule))).toBe(1);
    expect(charges(rest("long", rule, { rollDie: () => 1 }))).toBe(1);
  });
});

describe("15-R1: an item spell's uses after its effect is linked to the spell", () => {
  const ring = (spellId?: number): PcInventoryRow => ({
    rowId: "ring", name: "Ring", quantity: 1, equipped: true, copy: { attuned: true },
    rules: { effects: [{ kind: "spell", name: "Misty Step", ...(spellId !== undefined ? { spellId } : {}), cost: { kind: "perRest", uses: 2, rest: "long" } }] },
  });
  const uses = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.kind === "item")?.current;
  const spentBeforeLink = (spellId?: number) => projection(["spendPool", "rest"], {
    inventory: [ring(spellId)], play: { ...initialPcPlayState(), spent: { "item:ring:misty step": 1 } },
  });

  test("a use spent under the spell's name stays spent once the effect names the spell's ID", () => {
    expect(uses(spentBeforeLink())).toBe(1);
    expect(uses(spentBeforeLink(31))).toBe(1);
  });

  test("the next spend counts from the old use and replaces it, and a rest returns every use", () => {
    const linked = spentBeforeLink(31);
    const poolId = linked.calculated.itemSpells[0].spells[0].poolId!;
    const spent = commit(linked, applyPcSheetCommand(linked, { kind: "spendPool", poolId, amount: 1, expected: { build: 0, play: 0 } }));
    expect(uses(spent)).toBe(0);
    expect(spent.play.spent).toEqual({ [poolId]: 2 });
    const rested = commit(spent, applyPcSheetCommand(spent, {
      kind: "rest", expected: { build: 0, play: spent.revisions.play }, rest: { kind: "long", completed: true },
    }));
    expect(uses(rested)).toBe(2);
    // Resting before any new spend also clears the use kept under the name.
    expect(uses(commit(linked, applyPcSheetCommand(linked, {
      kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "long", completed: true },
    })))).toBe(2);
  });
});

test("dawn recharges stowed Etherealness by copy, including a pre-link spend but no other effect's name key", () => {
  const named = { kind: "spell", name: "Etherealness", cost: { kind: "perRest", uses: 1, rest: "dawn" } } as const;
  const linked = { ...named, spellId: 31 };
  const plate = { name: "Half Plate Armor of Etherealness", quantity: 1, equipped: false, copy: { attuned: true } } as const;
  const inventory: PcInventoryRow[] = [
    { ...plate, rowId: "named", rules: { directMagic: "etherealArmor", effects: [named] } },
    { ...plate, rowId: "linked", rules: { directMagic: "etherealArmor", effects: [linked, { ...named, name: "Shield" }] } },
    { ...plate, rowId: "shared", rules: { directMagic: "etherealArmor", effects: [
      linked, { ...named, cost: { ...named.cost, rest: "long" } },
    ] } },
    { ...plate, rowId: "other", rules: { effects: [linked] } },
  ];
  const untouched = { "item:linked:shield": 1, "item:shared:etherealness": 1, "item:other:#31": 1 };
  const spent = { ...untouched, "item:named:etherealness": 1, "item:linked:etherealness": 1, "item:shared:#31": 1 };
  const sheet = projection(["rest"], { inventory, play: { ...initialPcPlayState(), spent } });
  const after = (dawn: boolean) => commit(sheet, applyPcSheetCommand(sheet, {
    kind: "rest", expected: { build: 0, play: 0 }, rest: { kind: "long", completed: true, dawn },
  }));
  expect(sheet.calculated.itemSpells).toEqual([]);
  expect(after(false).play.spent).toEqual(spent);
  const rested = after(true);
  expect(rested.play.spent).toEqual(untouched);
  expect(rested.calculated.itemSpells).toEqual([]);
});

test("splitting a copy out of an equipped stack leaves only the copy equipped", () => {
  const sheet = projection(["attune"], { inventory: [{ rowId: "rings", name: "Ring", quantity: 3, equipped: true }] });
  const attuned = commit(sheet, applyPcSheetCommand(
    sheet, { kind: "attune", expected: { build: 0, inventory: 0 }, rowId: "rings", completedRest: true },
    { itemRules: new Map([["rings", { attunement: { identity: "ring" } }]]), splitRowId: "copy" },
  ));
  expect(attuned.inventory.items).toEqual([
    { rowId: "rings", name: "Ring", quantity: 2 },
    { rowId: "copy", name: "Ring", quantity: 1, equipped: true, copy: { attuned: true } },
  ]);
});

describe("attunement under an accepted limit (15, policy 3)", () => {
  const rings = (count: number): PcInventoryRow[] => Array.from({ length: count }, (_, i) => ({ rowId: `r${i}`, name: `Ring ${i}`, quantity: 1, copy: { attuned: true } }));
  const itemRules = new Map([["new", { attunement: { identity: "new ring" } }]]);
  const attune = { kind: "attune", expected: { build: 0, inventory: 0 }, rowId: "new", completedRest: true } as const;
  const adept: PcBuild = { ...build, features: [{ id: "adept" as PcFeature["id"], name: "Magic Item Adept", category: "class", choices: [], paragraphs: [],
    source: { name: "Magic Item Adept", catalogId: 10, applied: ["attunement.4"] } }] };
  const sheet = (from: PcBuild, attuned: number) => projection(["attune"], { build: from, inventory: [...rings(attuned), { rowId: "new", name: "New ring", quantity: 1 }] });

  test("a retained limit of four takes a fourth item and refuses a fifth", () => {
    expect(applyPcSheetCommand(sheet(adept, 3), attune, { itemRules }).ok).toBe(true);
    expect(applyPcSheetCommand(sheet(adept, 4), attune, { itemRules })).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
  });

  test("after the feature goes, four attuned items stay attuned and show the overage, and no new one is allowed", () => {
    const over = sheet({ ...adept, features: [] }, 4);
    expect(over.calculated.attunement).toEqual({ limit: 3, used: 4, available: 0 });
    expect(over.inventory.items.filter(item => item.copy?.attuned)).toHaveLength(4);
    expect(applyPcSheetCommand(over, attune, { itemRules })).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    // A manual limit still wins.
    expect(applyPcSheetCommand(sheet({ ...adept, features: [], attunementLimit: 5 }, 4), attune, { itemRules }).ok).toBe(true);
  });
});

test("Drow unlocks and per-spell uses debit independently while members of a daily list share one use", () => {
  const grant = { groupId: "drow", levelBasis: "characterLevel", daily: { uses: 1, per: "group", recovery: "long" }, withSlot: false } as const;
  const drow: PcCatalogOptionDetail = {
    id: 87, name: "Drow", kind: "lineage", source: "XPHB", revision: 1, origin: "homebrew", sections: [], references: [],
    metadata: {
      spellGroups: [{ id: "drow", label: "Drow Magic", ability: "cha" }],
      spellSuggestions: [
        { name: "Faerie Fire", source: "XPHB", mode: "innate", level: 3, spellGrant: grant },
        { name: "Darkness", source: "XPHB", mode: "innate", level: 5, spellGrant: grant },
        { name: "Shield", source: "XPHB", mode: "innate", level: 3, spellGrant: { ...grant, daily: { ...grant.daily, per: "spell" } } },
      ],
    },
    choices: [{ kind: "spell", key: "pick", label: "Pick", count: 1, mode: "innate", level: 3, filter: {}, spellGrant: grant }],
  };
  const context = { build: { ...build, classes: [{ ...wizard, level: 3 }, warlock] }, entity, characterLevel: 5, selections: [{ key: "pick", selections: [{ key: "one", label: "Fog Cloud", spellId: 43 }] }] };
  const { lines } = resolveAcquirePlan(drow, context);
  let id = 0;
  const applied = applyAcquireLines(drow, context, lines, {
    options: new Map([[drow.id, drow]]), newId: prefix => `${prefix}-${++id}`,
    spells: new Map(lines.map(line => [line.key, { name: line.label, level: line.label === "Darkness" ? 2 : 1, ...(line.label === "Fog Cloud" ? { spellId: 43 } : {}) }])),
  });
  let sheet = projection(["cast", "rest"], { build: applied.build });
  const byName = (name: string) => sheet.calculated.spells.find(spell => spell.name === name)!;
  const use = (name: string, payer = name) => {
    const { id: spellId, sourceId } = byName(name);
    return applyPcSheetCommand(sheet, { kind: "cast", sourceId, spellId, payment: { kind: "freeUse", poolId: byName(payer).freeUsePoolId! },
      expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
  };
  const balances = () => ["Faerie Fire", "Fog Cloud", "Darkness", "Shield"].map(name =>
    sheet.calculated.pools.find(pool => pool.id === byName(name).freeUsePoolId)?.current);
  expect(use("Shield", "Faerie Fire").ok).toBe(false);
  expect(use("Faerie Fire", "Shield").ok).toBe(false);
  sheet = commit(sheet, use("Faerie Fire"));
  expect(balances()).toEqual([0, 0, 1, 1]);
  expect(use("Fog Cloud").ok).toBe(false);
  sheet = commit(sheet, use("Shield"));
  expect(balances()).toEqual([0, 0, 1, 0]);
  sheet = commit(sheet, use("Darkness"));
  expect(balances()).toEqual([0, 0, 0, 0]);
  expect(use("Darkness").ok).toBe(false);
  sheet = commit(sheet, applyPcSheetCommand(sheet, { kind: "rest", rest: { kind: "long", completed: true }, expected: { build: 0, play: 3 } }));
  expect(balances()).toEqual([1, 1, 1, 1]);
});

describe("casting a granted spell", () => {
  function cast(sheet: PcSheet, payment: PcCastingPayment, index = 0) {
    const { sourceId, id: spellId } = sheet.calculated.spells[index];
    return applyPcSheetCommand(sheet, { kind: "cast", sourceId, spellId, payment, expected: sheet.revisions });
  }
  const rest = (sheet: PcSheet, kind: "short" | "long") => commit(sheet, applyPcSheetCommand(sheet, {
    kind: "rest", rest: { kind, completed: true }, expected: sheet.revisions,
  }));

  test("only the preview can use projected rights without the granting marks", () => {
    const sheet = pcCastingFixture("monk");
    sheet.build.features[0].source = { name: "Shadow Arts" };
    sheet.build.spellSources[0].origin = { name: "Shadow Arts" };
    const [spell] = sheet.calculated.spells;
    const poolId = spell.rights!.poolId!;
    const command = {
      kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "resource", poolId }, expected: sheet.revisions,
    } as const;
    const preview = () => previewPcSheetCommand(sheet, command);
    expect(preview()).toMatchObject({ ok: true, change: { play: { spent: { [poolId]: 1 } } } });
    expect(applyPcSheetCommand(sheet, command)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    expect(sheet.play.spent).toEqual({});
    sheet.play.spent[poolId] = 3;
    expect(preview()).toMatchObject({ ok: false, issue: { reason: "resource" } });
    sheet.play.spent = {};
    expect(previewPcSheetCommand(sheet, { ...command, expected: { build: 1, play: 0 } }))
      .toMatchObject({ ok: false, issue: { reason: "stale" } });
    sheet.context.capabilities.commands = [];
    expect(preview()).toMatchObject({ ok: false, issue: { reason: "capability" } });
  });

  test("preview cannot infer a denied grant or borrow another row's permission", () => {
    const sheet = pcCastingFixture("monk");
    const [spell] = sheet.calculated.spells;
    const command = {
      kind: "cast", sourceId: spell.sourceId, spellId: spell.id,
      payment: { kind: "resource", poolId: spell.rights!.poolId! }, expected: sheet.revisions,
    } as const;
    for (const row of [
      { ...spell, eligible: false }, { ...spell, rights: undefined },
      { ...spell, sourceId: wizardSource }, { ...spell, id: bookSpell },
    ]) {
      sheet.calculated.spells = [row];
      expect(previewPcSheetCommand(sheet, command)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    }
  });

  test("Summon Beast spends three points together or none, even with a stale displayed balance", () => {
    const sheet = pcCastingFixture("shadow");
    const poolId = sheet.build.pools[0].id;
    const payment = { kind: "resource", poolId } as const;
    const first = commit(sheet, cast(sheet, payment));
    expect(first.play.spent).toEqual({ [poolId]: 3 });
    expect(first.revisions).toEqual({ build: 0, play: 1, inventory: 0 });
    const short = { ...first, play: { ...first.play, spent: { [poolId]: 4 } } };
    expect(cast(short, payment)).toMatchObject({ ok: false, issue: { reason: "resource" } });
    expect(short.play.spent).toEqual({ [poolId]: 4 });
    expect(commit(first, cast(first, payment)).play.spent).toEqual({ [poolId]: 6 });
    const row = sheet.build.spellSources[0].spells[0];
    if (row.binding?.kind !== "resource") throw new Error("Missing resource binding");
    for (const amount of [0, -1, 1.5]) {
      row.binding.amount = amount;
      expect(cast(sheet, payment).ok).toBe(false);
    }
  });

  test("generic flags, another class and a detached tracker cannot pay for a resource spell", () => {
    const sheet = pcCastingFixture("shadow");
    const [pool] = sheet.build.pools;
    const other = { ...sheet.build.classes[0], id: wizard.id };
    sheet.build.classes.push(other);
    sheet.build.pools.push({ ...pool, id: ward, scaling: { kind: "fixed", amount: 6, classId: other.id } });
    Object.assign(sheet.build.spellSources[0].spells[0], { atWill: true, ritual: true, withSlot: true, freeUsePoolId: pool.id });
    for (const payment of [
      { kind: "atWill" }, { kind: "ritual" }, { kind: "slot", poolId: "slot:2" },
      { kind: "freeUse", poolId: pool.id }, { kind: "resource", poolId: ward },
    ] as const) expect(cast(sheet, payment)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    const own = { kind: "resource", poolId: pool.id } as const;
    expect(cast(sheet, own).ok).toBe(true);
    sheet.build.features[0].classId = other.id;
    expect(cast(sheet, own).ok).toBe(false);
    sheet.build.features[0].classId = sheet.build.classes[0].id;
    delete pool.scaling;
    expect(cast(sheet, own).ok).toBe(false);
    expect(sheet.play.spent).toEqual({});
  });

  test("the last Focus Point pays for Darkness once and returns on a short rest", () => {
    const sheet = pcCastingFixture("monk");
    // A noncaster acquires its own feature list instead of sharing a class spell list.
    const [source] = sheet.build.spellSources;
    delete source.classId;
    source.featureId = sheet.build.features[0].id;
    const poolId = sheet.build.pools[0].id;
    sheet.play.spent[poolId] = 2;
    const payment = { kind: "resource", poolId } as const;
    const empty = commit(sheet, cast(sheet, payment));
    expect(empty.play.spent).toEqual({ [poolId]: 3 });
    expect(cast(empty, payment).ok).toBe(false);
    expect(rest(empty, "short").play.spent).toEqual({});
  });

  test("Guardian siblings share one use on either rest and Augury has no ritual shortcut", () => {
    const sheet = pcCastingFixture("guardian");
    const payment = { kind: "freeUse", poolId: sheet.build.pools[0].id } as const;
    const empty = commit(sheet, cast(sheet, payment, 1));
    expect(cast(empty, payment).ok).toBe(false);
    expect(cast(empty, { kind: "ritual" }).ok).toBe(false);
    for (const kind of ["short", "long"] as const) expect(cast(rest(empty, kind), payment).ok).toBe(true);
  });

  test("slot permission still requires sufficient rank and a missing allowance cannot use a substitute pool", () => {
    const sheet = pcCastingFixture("archfey");
    sheet.build.classes.push(wizard);
    const [allowance] = sheet.build.pools;
    sheet.build.pools = [{ ...allowance, id: ward }];
    sheet.build.spellSources[0].spells[0].freeUsePoolId = ward;
    expect(cast(sheet, { kind: "freeUse", poolId: ward }).ok).toBe(false);
    expect(cast(sheet, { kind: "slot", poolId: "slot:1" }).ok).toBe(false);
    expect(commit(sheet, cast(sheet, { kind: "slot", poolId: "slot:2" })).play.spent).toEqual({ "slot:2": 1 });
  });

  test("Wild Heart grants only rituals and Chain also grants a repeatable Magic action", () => {
    for (const key of ["wild", "chain"] as const) {
      const sheet = pcCastingFixture(key);
      sheet.build.classes.push(wizard);
      const unchanged = { ok: true, change: {}, revisions: sheet.revisions };
      expect(cast(sheet, { kind: "ritual" })).toMatchObject(unchanged);
      expect(cast(sheet, { kind: "atWill" })).toMatchObject(key === "chain" ? unchanged : { ok: false });
      expect(cast(sheet, { kind: "slot", poolId: "slot:2" }).ok).toBe(false);
    }
  });

  test("a Chain grant without the ritual is the Magic action alone", () => {
    const sheet = pcCastingFixture("chain");
    sheet.build.spellSources[0].spells[0].binding = { kind: "chain", noRitual: true };
    expect(cast(sheet, { kind: "atWill" }).ok).toBe(true);
    expect(cast(sheet, { kind: "ritual" }).ok).toBe(false);
  });

  test("an at will grant is cast again and again, and takes a slot only where its record prints one", () => {
    const shadows = pcCastingFixture("shadows");
    const rote = pcCastingFixture("rote");
    for (const sheet of [shadows, rote]) {
      const unchanged = { ok: true, change: {}, revisions: sheet.revisions };
      for (let casts = 0; casts < 3; casts += 1) expect(cast(sheet, { kind: "atWill" })).toMatchObject(unchanged);
    }
    shadows.build.classes.push(wizard);
    expect(cast(shadows, { kind: "slot", poolId: "slot:1" })).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    expect(commit(rote, cast(rote, { kind: "slot", poolId: "slot:2" })).play.spent).toEqual({ "slot:2": 1 });
    // The binding alone is no right: the owner's mark must still name the spell.
    shadows.build.features[0].source.applied = [];
    expect(cast(shadows, { kind: "atWill" })).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
  });

  // PHB p. 112: "you can cast those spells at their lowest level without expending a spell slot when you have them prepared."
  test("2014 Spell Mastery is cast at will only while the spell itself is prepared, and never counts as prepared", () => {
    const sheet = pcCastingFixture("mastery");
    const [source] = sheet.build.spellSources;
    source.spells[0].spellId = 41;
    source.spells.push({ id: bookSpell, name: "Shield", level: 1, spellId: 41, availability: "preparable", inSpellbook: true });
    const project = (prepared: PcSpellId[], from = sheet) => {
      const play = { ...from.play, preparedSpellIds: prepared };
      return { ...from, play, calculated: calculatePcSheet(from.entity, from.build, play) };
    };
    const refusal = { ok: false, issue: { reason: "eligibility", message: expect.stringContaining("Prepare this spell first") } };
    expect(cast(project([]), { kind: "atWill" })).toMatchObject(refusal);
    const ready = project([bookSpell]);
    expect(ready.calculated.spells.map(spell => spell.prepared)).toEqual([true, true]);
    expect(ready.calculated.spellPreparation[0].count).toBe(1);
    for (let casts = 0; casts < 3; casts += 1) expect(cast(ready, { kind: "atWill" })).toMatchObject({ ok: true, change: {}, cast: { castLevel: 1 } });
    // A player's read leaves out the ID of a spell hidden since, on the granted copy: the server's answer stays, whichever it is.
    for (const from of [ready, project([])]) {
      const redacted = structuredClone(from);
      delete redacted.build.spellSources[0].spells[0].spellId;
      expect(calculatePcSheetPreview(redacted).spells.map(spell => spell.prepared)).toEqual(from.calculated.spells.map(spell => spell.prepared));
    }
    // The same class's second source is its own too; a feature's list is not.
    const grimoire = structuredClone(sheet);
    const [first] = grimoire.build.spellSources;
    grimoire.build.spellSources.push({ ...structuredClone(first), id: wizardSource, spells: first.spells.splice(1) });
    expect(cast(project([bookSpell], grimoire), { kind: "atWill" })).toMatchObject({ ok: true, change: {} });
    grimoire.build.spellSources[1].featureId = "scroll" as PcFeature["id"];
    expect(cast(project([bookSpell], grimoire), { kind: "atWill" })).toMatchObject(refusal);
    // Its slots are the book entry's to spend.
    expect(cast(ready, { kind: "slot", poolId: "slot:2" }).ok).toBe(false);
    // Another class's prepared copy is not this one.
    const other = structuredClone(sheet);
    other.build.classes.push(wizard);
    other.build.spellSources.push({ ...structuredClone(source), id: wizardSource, classId: wizard.id, spells: other.build.spellSources[0].spells.splice(1) });
    expect(cast(project([bookSpell], other), { kind: "atWill" })).toMatchObject(refusal);
  });

  test("a Pact Magic slot and the use are spent together, at the slot's level, or neither is", () => {
    const sheet = pcCastingFixture("fates");
    sheet.build.classes.push(wizard);
    const use = sheet.build.pools[0].id;
    const slot = "pact:caster" as PcPoolId;
    const refused = (from: PcSheet, payment: PcCastingPayment, reason: string, message = "") => {
      expect(cast(from, payment)).toMatchObject({ ok: false, issue: { reason, message: expect.stringContaining(message) } });
    };
    const pact = { kind: "slot", poolId: slot } as const;

    const result = cast(sheet, pact);
    expect(result).toMatchObject({ ok: true, cast: { castLevel: 2 } });
    const once = commit(sheet, result);
    expect(once.play.spent).toEqual({ [use]: 1, [slot]: 1 });
    refused(once, pact, "resource", "use is spent");
    const short = rest(once, "short");
    expect(short.play.spent).toEqual({ [use]: 1 });
    refused(short, pact, "resource", "use is spent");
    expect(cast(rest(once, "long"), pact).ok).toBe(true);

    const noSlot = commit(sheet, { ok: true, change: { play: { ...sheet.play, spent: { [slot]: 2 } } }, revisions: sheet.revisions });
    refused(noSlot, pact, "resource", "No Pact Magic slot");
    // Neither half pays alone, and a multiclass character's ordinary slots do not count.
    refused(sheet, { kind: "freeUse", poolId: use }, "eligibility");
    refused(sheet, { kind: "slot", poolId: "slot:2" }, "eligibility", "Pact Magic");
    refused(sheet, { kind: "atWill" }, "eligibility");
    // Without the owner's mark, or on another pool, the binding is no right.
    const [spell] = sheet.build.spellSources[0].spells;
    const other = "spell-use-other" as PcManualPoolId;
    sheet.build.pools.push({ ...sheet.build.pools[0], id: other });
    spell.binding = { kind: "pactSlot", poolId: other };
    refused(sheet, pact, "eligibility");
    spell.binding = { kind: "pactSlot", poolId: use };
    sheet.build.features[0].source.applied = [];
    refused(sheet, pact, "eligibility");
    expect(sheet.play.spent).toEqual({});
  });

  test("the Ki an older option costs is the Focus Points of a 2024 Monk, never the reverse or a manual counter", () => {
    const sheet = pcCastingFixture("monk");
    const [pool] = sheet.build.pools;
    const [spell] = sheet.build.spellSources[0].spells;
    const binding = { kind: "resource", resourceKey: "ki-points", amount: 2, classId: sheet.build.classes[0].id } as const;
    const pay = () => cast(sheet, { kind: "resource", poolId: pool.id });
    spell.binding = binding;
    for (const resourceKey of ["focus-points", "ki-points"]) {
      pool.resourceKey = resourceKey;
      expect(commit(sheet, pay()).play.spent).toEqual({ [pool.id]: 2 });
    }
    spell.binding = { ...binding, resourceKey: "focus-points" };
    expect(pay().ok).toBe(false);
    spell.binding = binding;
    delete pool.scaling;
    expect(pay()).toMatchObject({ ok: false, issue: { reason: "eligibility", message: expect.stringMatching(/made manual/) } });
  });

  test("a grant's own cast is made at its printed level, a slot at the slot's and a ritual at the spell's", () => {
    const sheet = pcCastingFixture("gnome");
    const [spell] = sheet.build.spellSources[0].spells;
    const free = { kind: "freeUse", poolId: sheet.build.pools[0].id } as const;
    const level = (payment: PcCastingPayment) => {
      const result = cast(sheet, payment);
      return result.ok && result.cast?.castLevel;
    };
    spell.castLevel = 2;
    expect([free, { kind: "ritual" } as const, { kind: "slot", poolId: "slot:1" } as const].map(level)).toEqual([2, 1, 1]);
    // Never below the spell itself, and without a printed level its own.
    for (const printed of [1, undefined]) {
      spell.castLevel = printed;
      spell.level = 2;
      expect(level(free)).toBe(2);
    }
    const shadows = pcCastingFixture("shadows");
    shadows.build.spellSources[0].spells[0].castLevel = 3;
    expect(cast(shadows, { kind: "atWill" })).toMatchObject({ ok: true, cast: { castLevel: 3 } });
  });

  test("a ritual-only binding closes the ordinary cantrip fallback", () => {
    const sheet = pcCastingFixture("wild");
    sheet.build.spellSources[0].spells[0].level = 0;
    expect(cast(sheet, { kind: "atWill" }).ok).toBe(false);
  });

  test("Forest Gnome uses grow at five and shrink again independently of the slot and ritual alternatives", () => {
    const sheet = pcCastingFixture("gnome");
    const poolId = sheet.build.pools[0].id;
    const payment = { kind: "freeUse", poolId } as const;
    const once = commit(sheet, cast(sheet, payment));
    const twice = commit(once, cast(once, payment));
    expect(cast(twice, payment).ok).toBe(false);
    expect(cast(twice, { kind: "ritual" })).toMatchObject({ ok: true, revisions: twice.revisions });
    const paid = commit(twice, cast(twice, { kind: "slot", poolId: "slot:1" }));
    expect(paid.play.spent).toEqual({ [poolId]: 2, "slot:1": 1 });
    paid.build.classes[0].level = 5;
    expect(commit(paid, cast(paid, payment)).play.spent[poolId]).toBe(3);
    paid.build.classes[0].level = 4;
    expect(cast(paid, payment).ok).toBe(false);
  });

  test("Archfey carries spent uses across Charisma changes until a long rest clears even hidden spending", () => {
    const sheet = pcCastingFixture("archfey");
    const poolId = sheet.build.pools[0].id;
    const payment = { kind: "freeUse", poolId } as const;
    const once = commit(sheet, cast(sheet, payment));
    const twice = commit(once, cast(once, payment));
    const at = (cha: number, from = twice) => projection(["cast", "rest"], {
      build: from.build, play: from.play, entity: { ...from.entity, abilityScores: { ...from.entity.abilityScores, cha } },
    });
    const balance = (from: PcSheet) => from.calculated.pools.find(pool => pool.id === poolId)!;
    expect(balance(twice)).toMatchObject({ capacity: 3, current: 1 });
    expect(balance(at(14)).current).toBe(0);
    expect(balance(at(18)).current).toBe(2);
    expect(cast(at(14), payment).ok).toBe(false);
    const pact = `pact:${sheet.build.classes[0].id}` as const;
    expect(commit(at(14), cast(at(14), { kind: "slot", poolId: pact })).play.spent).toEqual({ [poolId]: 2, [pact]: 1 });
    const low = at(8);
    expect(balance(low)).toMatchObject({ capacity: 1, current: 0, spent: 1 });
    expect(rest(low, "short").play.spent[poolId]).toBe(2);
    expect(balance(at(18, rest(low, "long"))).current).toBe(4);
  });
});

describe("settling the owed catalog HP bonus (catalog-vitals 04)", () => {
  // Fighter 3 Dwarf (level:1) with Tough (level:2): bonus 9. The stored maximum 31 already holds the Dwarf's 3.
  const fighter: PcClass = { id: "f" as PcClass["id"], origin: { name: "Fighter" }, level: 3, hitDie: 10 };
  const tough: PcFeature = {
    id: "tough" as PcFeature["id"], name: "Tough", category: "feat", choices: [], paragraphs: [],
    source: { name: "Tough", catalogId: 41, applied: ["effect.hp=level:2"] },
  };
  const dwarf: PcBuild = {
    ...initialPcBuild(entity), classes: [fighter], species: { name: "Dwarf", catalogId: 40, choices: [], applied: ["effect.hp=level:1"] }, hpCredit: 3,
  };
  const settle = (sheet: PcSheet) => applyPcSheetCommand(sheet, { kind: "settleMaxHp", expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
  const sheetOf = (input: Partial<PcSheetInput>) => projection(["settleMaxHp"], { entity: { ...entity, hp: 31 }, build: { ...dwarf, features: [tough] }, ...input });

  test("H12: the owed +6 moves the maximum and the credit becomes the bonus; current HP stays; then nothing is owed", () => {
    const sheet = sheetOf({ currentHp: 20 });
    expect(sheet.calculated.hp).toEqual({ bonus: 9, owed: 6 });
    const settled = settle(sheet);
    expect(settled).toMatchObject({ ok: true, change: { maxHp: 37, build: { hpCredit: 9 } }, revisions: { build: 1, play: 1 } });
    expect(settled.ok && settled.change.currentHp).toBeUndefined();
    const after = sheetOf({ entity: { ...entity, hp: 37 }, build: { ...dwarf, features: [tough], hpCredit: 9 }, currentHp: 20 });
    expect(settle(after)).toMatchObject({ ok: true, change: {}, revisions: { build: 0, play: 0 } });
  });

  test("D2: a full character stays full when the maximum rises", () => {
    expect(settle(sheetOf({ currentHp: 31 }))).toMatchObject({ ok: true, change: { maxHp: 37, currentHp: 37 } });
    expect(settle(sheetOf({ currentHp: null }))).toMatchObject({ ok: true, change: { maxHp: 37, currentHp: 37 } });
  });

  test("a lower maximum lowers current HP to it; a clamp at 1 still moves the whole credit without a maximum change", () => {
    const lowered = sheetOf({ entity: { ...entity, hp: 37 }, build: { ...dwarf, hpCredit: 9 }, currentHp: 35 });
    expect(settle(lowered)).toMatchObject({ ok: true, change: { maxHp: 31, currentHp: 31, build: { hpCredit: 3 } } });
    const floor = sheetOf({ entity: { ...entity, hp: 1 }, build: { ...initialPcBuild(entity), classes: [fighter], hpCredit: 6 } });
    const clamped = settle(floor);
    expect(clamped).toMatchObject({ ok: true, revisions: { build: 1, play: 0 } });
    expect(clamped.ok && clamped.change).toEqual({ build: { ...floor.build, hpCredit: undefined } });
    expect(clamped.ok && "hpCredit" in clamped.change.build!).toBe(false);
  });

  test("refused while an encounter holds the vitals and on a stale build or play revision", () => {
    const live = sheetOf({ context: {
      campaignId: 3, authority: { kind: "other-scope" }, capabilities: { editBuild: true, commands: ["settleMaxHp"], liveActions: false },
    } });
    expect(settle(live)).toMatchObject({ ok: false, issue: { kind: "conflict", reason: "liveAuthority" } });
    const sheet = sheetOf({});
    for (const expected of [{ build: 1, play: 0 }, { build: 0, play: 1 }]) {
      expect(applyPcSheetCommand(sheet, { kind: "settleMaxHp", expected })).toMatchObject({ ok: false, issue: { reason: "stale" } });
    }
  });
});

// catalog-effects-gaps 04 (D3, expectations Brakka, Garona and Ember): the three Fighter pools a Fighter 13 acquires with its
// features, spent and recovered by rests; the Monk control keeps its own counters. Option IDs stand for the imported rows.
describe("Fighter pools on rests (catalog-effects-gaps 04)", () => {
  const shortOrLong = [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] as const;
  const counter = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, level: number, key: string, table: number[], short: boolean): PcCatalogOptionDetail => ({
    id, kind, name, source: "XPHB", origin: "imported", revision: 1, level, sections: [{ text: `${name}.` }], choices: [], references: [],
    metadata: { resources: [{ key, label: key === "superiority-dice" ? "Superiority Dice" : name, capacity: { kind: "table", by: "classLevel", table },
      recovery: short ? [...shortOrLong] : [{ on: "long", kind: "all" }] }] },
  });
  const surge = counter(901, "classFeature", "Action Surge", 2, "action-surge", [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2], true);
  const indomitable = counter(902, "classFeature", "Indomitable", 9, "indomitable", [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3], false);
  const superiority = counter(903, "subclassFeature", "Combat Superiority", 3, "superiority-dice", [0, 0, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 6], true);
  const focus = counter(904, "class", "Monk", 1, "focus-points", [0, 2, 3, 4], false);
  const metabolism: PcCatalogOptionDetail = { ...counter(905, "classFeature", "Uncanny Metabolism", 2, "uncanny-metabolism", [], false),
    metadata: { resources: [{ key: "uncanny-metabolism", label: "Uncanny Metabolism", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }] }] } };

  function take(name: string, level: number, options: PcCatalogOptionDetail[]): PcSheet {
    const entry: PcClass = { id: "c" as PcClass["id"], origin: { name, catalogId: 900, choices: [] }, level, hitDie: 10 };
    let taken: PcBuild = { ...build, classes: [entry], pools: [], spellSources: [], features: [] };
    let id = 0;
    for (const detail of options) {
      const context = { build: taken, entity, characterLevel: level, classId: entry.id };
      const { lines } = resolveAcquirePlan(detail, context);
      taken = applyAcquireLines(detail, context, lines, { options: new Map([[detail.id, detail]]), spells: new Map(), newId: prefix => `${prefix}-${++id}` }).build;
    }
    return projection(["rest", "spendPool"], { build: taken });
  }
  const pools = (sheet: PcSheet) => sheet.build.pools.map(pool => sheet.calculated.pools.find(entry => entry.id === pool.id)!);
  const current = (sheet: PcSheet) => pools(sheet).map(pool => pool.current);
  const spendAll = (sheet: PcSheet, amounts: number[]) => pools(sheet).reduce((next, pool, index) => commit(next, applyPcSheetCommand(next, {
    kind: "spendPool", poolId: pool.id, amount: amounts[index], expected: { build: next.revisions.build, play: next.revisions.play },
  })), sheet);
  const rest = (sheet: PcSheet, kind: "short" | "long") =>
    commit(sheet, applyPcSheetCommand(sheet, { kind: "rest", rest: { kind, completed: true }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }));

  test.each(["Fighter", "Warrior"])("a %s 13 Battle Master has one Action Surge use, two Indomitable uses and five Superiority Dice; rests restore 1, 1, 5 then 1, 2, 5", name => {
    const sheet = take(name, 13, [surge, indomitable, superiority]);
    expect(pools(sheet).map(pool => [pool.label, pool.capacity])).toEqual([["Action Surge", 1], ["Indomitable", 2], ["Superiority Dice", 5]]);
    expect(sheet.build.features.map(feature => [feature.name, feature.poolIds])).toEqual(sheet.build.pools.map((pool, index) => [[surge, indomitable, superiority][index].name, [pool.id]]));
    const spent = spendAll(sheet, [1, 1, 1]);
    expect(current(spent)).toEqual([0, 1, 4]);
    const short = rest(spent, "short");
    expect(current(short)).toEqual([1, 1, 5]);
    expect(current(rest(short, "long"))).toEqual([1, 2, 5]);
    expect(pools(take(name, 17, [surge, indomitable, superiority])).map(pool => pool.capacity)).toEqual([2, 3, 6]);
  });

  // The importer recovers a class-table column on a long rest only (rules.md "Not imported"), so Focus has no short-rest
  // recovery here: the control checks what this step must leave alone, not that pre-existing gap.
  test("Ember, a Monk 4 control: Focus and Uncanny Metabolism only, both back on a long rest, and no Fighter pool", () => {
    const sheet = take("Monk", 4, [focus, metabolism]);
    expect(pools(sheet).map(pool => [pool.label, pool.capacity])).toEqual([["Monk", 4], ["Uncanny Metabolism", 1]]);
    expect(sheet.build.pools.some(pool => ["action-surge", "indomitable", "superiority-dice"].includes(pool.resourceKey ?? ""))).toBe(false);
    const spent = spendAll(sheet, [4, 1]);
    expect(current(spent)).toEqual([0, 0]);
    expect(current(rest(spent, "long"))).toEqual([4, 1]);
  });
});

// catalog-resource-costs 04 (design §4.1, §4.5): a maneuver's press is `spendPool` on the shared Superiority Dice pool's ID,
// planned from the stored spends and revisions alone.
test("Regain Psionic Die requires a single linked grant in both the preview and the committed command", () => {
  const classId = "rogue" as PcClass["id"];
  const regain = "regain" as PcManualPoolId;
  const dice = "dice" as PcManualPoolId;
  const copy = "copy" as PcManualPoolId;
  const source = { name: "Psionic Power", catalogId: 41, applied: ["effect.fighterUse=soulknifeDiceTce"] };
  const pool = { label: "Psionic Energy Dice", resourceKey: "psionic-energy-dice", source, capacity: 0, recovery: [],
    scaling: { kind: "fixed" as const, amount: 4, classId } };
  const press = (linked: PcManualPoolId[]) => {
    const sheet = projection(["spendPool"], {
      build: { ...initialPcBuild(entity),
        classes: [{ id: classId, level: 3, hitDie: 8, origin: { name: "Rogue" },
          subclass: { name: "Soulknife", applied: ["effect.fighterUse=soulknifeTce"] } }],
        features: [{ id: "power" as PcFeature["id"], name: source.name, source, classId, category: "subclass",
          poolIds: [regain, ...linked], paragraphs: [], choices: [] }],
        pools: [{ ...pool, id: dice }, { ...pool, id: copy },
          { ...pool, id: regain, label: "Regain Psionic Die", resourceKey: "regain-psionic-die", scaling: { ...pool.scaling, amount: 1 } }],
      },
      play: { ...initialPcPlayState(), spent: { [dice]: 1, [copy]: 1 } },
    });
    const command = { kind: "spendPool", poolId: regain, amount: 1, expected: sheet.revisions } as const;
    const result = applyPcSheetCommand(sheet, command);
    expect(previewPcSheetCommand(sheet, command)).toEqual(result);
    return result;
  };
  expect(press([])).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
  expect(press([dice, copy])).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
  const paid = press([dice]);
  expect(paid.ok && paid.change.play?.spent).toEqual({ [copy]: 1, [regain]: 1 });
});

describe("paying one Rage for a restored use", () => {
  const shaman = "shaman" as PcClass["id"];
  const barbarian = "barbarian" as PcClass["id"];
  const totem = "totem" as PcManualPoolId;
  const presence = "presence" as PcManualPoolId;
  const rages = "rages" as PcManualPoolId;
  const others = "others" as PcManualPoolId;
  const mark = (...rules: string[]) => rules.map(rule => "effect.fighterUse=" + rule);
  const pool = (id: PcManualPoolId, resourceKey: string, amount: number, classId: PcClass["id"], catalogId: number) => ({
    id, label: resourceKey, resourceKey, capacity: 0, source: { name: resourceKey, catalogId }, recovery: [], scaling: { kind: "fixed" as const, amount, classId },
  });
  const feature = (id: PcManualPoolId, catalogId: number, rule: string): PcFeature => ({
    id: `${id}-feature` as PcFeature["id"], name: id, category: "class", classId: shaman, poolIds: [id], choices: [], paragraphs: [],
    source: { name: id, catalogId, applied: mark(rule) },
  });
  /** An older Shaman 14 with the Berserker's path who also holds a separate Barbarian, each with its own Rages. */
  const pair: PcBuild = {
    ...initialPcBuild(entity),
    classes: [
      { id: barbarian, level: 6, hitDie: 12, origin: { name: "Barbarian", catalogId: 50, choices: [] } },
      { id: shaman, level: 14, hitDie: 12, origin: { name: "Shaman", catalogId: 60, choices: [], applied: mark("shaman") },
        subclass: { name: "Path of the Berserker", catalogId: 61, choices: [], applied: mark("berserker") } },
    ],
    features: [feature(totem, 62, "totem"), feature(presence, 63, "intimidating")],
    pools: [pool(others, "rages", 4, barbarian, 50), pool(rages, "rages", 5, shaman, 60),
      pool(totem, "primal-knowledge-totem", 1, shaman, 62), pool(presence, "intimidating-presence", 1, shaman, 63)],
  };
  const pay = (from: PcBuild, poolId = totem, payerId = rages, spent: Record<string, number> = { [totem]: 1, [presence]: 1, [others]: 1 }) => {
    const sheet = projection(["exchangePool"], { build: from, play: { ...initialPcPlayState(), spent } });
    const command = { kind: "exchangePool", poolId, payerId, expected: sheet.revisions } as const;
    const result = applyPcSheetCommand(sheet, command);
    expect(previewPcSheetCommand(sheet, command)).toEqual(result);
    return result;
  };
  const withPool = (id: PcManualPoolId, change: Partial<PcBuild["pools"][number]>): PcBuild =>
    ({ ...pair, pools: pair.pools.map(row => row.id === id ? { ...row, ...change } : row) });
  const shamanWith = (change: Partial<PcClass>): PcBuild =>
    ({ ...pair, classes: pair.classes.map(row => row.id === shaman ? { ...row, ...change } : row) });

  test("one Rage of the granting class restores the pressed use and changes nothing else in Play", () => {
    const restored = pay(pair);
    expect(restored.ok && restored.change).toEqual({ play: { ...initialPcPlayState(), spent: { [presence]: 1, [others]: 1, [rages]: 1 } } });
    const last = pay(pair, presence, rages, { [presence]: 1, [rages]: 4 });
    expect(last.ok && last.change.play?.spent).toEqual({ [rages]: 5 });
  });

  test.each<[string, PcBuild, PcManualPoolId?]>([
    ["a Totem below Shaman 3", shamanWith({ level: 2 })],
    ["Intimidating Presence below 14", shamanWith({ level: 13 }), presence],
    ["a class that isn't the printed Shaman", shamanWith({ origin: { name: "Shaman", catalogId: 60, choices: [] } })],
    ["another printing of the subclass", shamanWith({ subclass: { name: "Path of the Berserker", catalogId: 61, choices: [] } }), presence],
    ["the Zealot's path", shamanWith({ subclass: { name: "Path of the Zealot", catalogId: 61, choices: [], applied: mark("zealot") } }), presence],
    ["a feature of the same name from another book", { ...pair, features: [feature(totem, 62, "zealous")] }],
    ["a feature that no longer owns the counter", { ...pair, features: [{ ...feature(totem, 62, "totem"), poolIds: [] }] }],
    ["a feature moved to the other class", { ...pair, features: [{ ...feature(totem, 62, "totem"), classId: barbarian }] }],
    ["a second copy of the target", { ...pair, features: [{ ...feature(totem, 62, "totem"), poolIds: [totem, "copy" as PcManualPoolId] }],
      pools: [...pair.pools, pool("copy" as PcManualPoolId, "primal-knowledge-totem", 1, shaman, 62)] }],
    ["two Rages counters on the class", { ...pair, pools: [...pair.pools, pool("copy" as PcManualPoolId, "rages", 5, shaman, 60)] }],
    ["a manual Rages counter", withPool(rages, { scaling: undefined, capacity: 5 })],
    ["a manual Totem counter", withPool(totem, { scaling: undefined, capacity: 1 })],
    ["Rages of another source", withPool(rages, { source: { name: "Custom", catalogId: 99 } })],
  ])("%s is not offered a payment", (_, from, poolId = totem) => {
    expect(pay(from, poolId)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
  });

  test("the other class's Rages, a full use and empty Rages are refused", () => {
    expect(pay(pair, totem, others)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    expect(pay(pair, totem, presence)).toMatchObject({ ok: false, issue: { reason: "eligibility" } });
    expect(pay(pair, totem, rages, { [presence]: 1 })).toMatchObject({ ok: false, issue: { reason: "resource" } });
    expect(pay(pair, totem, rages, { [totem]: 1, [rages]: 5 })).toMatchObject({ ok: false });
  });
});

describe("spending a shared one-die pool", () => {
  const fighter: PcClass = { id: "f" as PcClass["id"], origin: { name: "Fighter", catalogId: 40, choices: [] }, level: 3, hitDie: 10 };
  const dice = "dice" as PcManualPoolId;
  const linked = (id: string, name: string, patch: Partial<PcFeature> = {}): PcFeature => ({
    id: id as PcFeature["id"], name, category: "class", classId: fighter.id, poolIds: [dice], choices: [], paragraphs: [],
    source: { name, catalogId: id === "combat" ? 41 : 42, applied: ["consumes.superiority-dice"] }, ...patch,
  });
  const maneuvers = projection(["spendPool", "restorePool", "rest"], { build: {
    ...build, classes: [fighter], spellSources: [],
    features: [linked("combat", "Combat Superiority", { source: { name: "Combat Superiority", catalogId: 41 } }), linked("ambush", "Ambush"), linked("trip", "Trip Attack")],
    pools: [{ id: dice, label: "Superiority Dice", resourceKey: "superiority-dice", capacity: 0, source: { name: "Combat Superiority", catalogId: 41 },
      scaling: { kind: "fixed", amount: 4, classId: fighter.id }, recovery: [{ on: "short", kind: "all" }] }],
  } });
  const spend = (sheet: PcSheet, expected = sheet.revisions): PcSheetCommand =>
    ({ kind: "spendPool", poolId: dice, amount: 1, expected: { build: expected.build, play: expected.play } });
  const left = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.id === dice)?.current;

  test("each press spends one die once; a replay, a press from before a build change and a press at zero change nothing", () => {
    const once = commit(maneuvers, applyPcSheetCommand(maneuvers, spend(maneuvers)));
    expect(once.play.spent).toEqual({ [dice]: 1 });
    expect(once.revisions).toEqual({ ...maneuvers.revisions, play: maneuvers.revisions.play + 1 });
    expect(left(once)).toBe(3);
    // The same request again carries the old play revision.
    expect(applyPcSheetCommand(once, spend(maneuvers))).toMatchObject({ ok: false, issue: { reason: "stale" } });
    // Stop tracking on Ambush advanced the build: a press prepared before it is stale, even with the current play revision.
    const unlinked = projectPcSheet({ entity, build: once.build, play: once.play, context: once.context, revisions: { ...once.revisions, build: once.revisions.build + 1 } });
    expect(applyPcSheetCommand(unlinked, spend(once))).toMatchObject({ ok: false, issue: { reason: "stale" } });

    let sheet = unlinked;
    for (let press = 0; press < 3; press += 1) sheet = commit(sheet, applyPcSheetCommand(sheet, spend(sheet)));
    expect(left(sheet)).toBe(0);
    expect(applyPcSheetCommand(sheet, spend(sheet))).toMatchObject({ ok: false, issue: { reason: "resource" } });
    // A copied balance cannot refill the pool: the planner counts from the stored spends.
    const copied = { ...sheet, calculated: { ...sheet.calculated, pools: maneuvers.calculated.pools } };
    expect(applyPcSheetCommand(copied, spend(sheet))).toMatchObject({ ok: false, issue: { reason: "resource" } });

    const restored = commit(sheet, applyPcSheetCommand(sheet, { kind: "restorePool", poolId: dice, amount: 1, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }));
    expect(left(restored)).toBe(1);
    const rested = commit(restored, applyPcSheetCommand(restored, { kind: "rest", expected: { build: restored.revisions.build, play: restored.revisions.play }, rest: { kind: "short", completed: true } }));
    expect(left(rested)).toBe(4);
  });
});

describe("optional combat recovery", () => {
  const allowanceId = "use" as PcManualPoolId;
  function start(used: number, hp = 20, paid = false, rage = false) {
    const owner: PcClass = { ...wizard, level: 15, origin: { name: rage ? "Barbarian" : "Monk" }, spellcasting: "none" };
    const source = { name: rage ? "Persistent Rage" : "Uncanny Metabolism", applied: rage ? [] : ["effect.dice=1d6,1d10"] };
    const key = rage ? "persistent-rage" : "uncanny-metabolism";
    const character: PcBuild = {
      ...initialPcBuild(entity), classes: [owner],
      features: [{ id: "feature" as PcFeature["id"], name: source.name, source, classId: owner.id,
        category: "class", choices: [], paragraphs: [], poolIds: [allowanceId] }],
      pools: [
        { id: focus, label: rage ? "Rages" : "Focus Points", source: owner.origin, capacity: 0,
          scaling: { classId: owner.id, kind: "fixed", amount: rage ? 5 : 15 },
          recovery: rage ? [{ on: "initiative", kind: "optional", allowance: key, fromLevel: 15 }] : [
            { on: "initiative", kind: "floor", amount: 4, fromLevel: 15 },
            { on: "initiative", kind: "optional", allowance: key, fromLevel: 2, healsLevelPlusDie: true },
          ] },
        { id: allowanceId, resourceKey: key, source, label: source.name, capacity: 0,
          scaling: { classId: owner.id, kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }] },
      ],
    };
    const spent = { ...(used && { [focus]: used }), ...(paid && { [allowanceId]: 1 }) };
    const play = recoverPcInitiative(character, { ...initialPcPlayState(), spent }, entity.abilityScores);
    const offers = recoveryOffers(character, play, entity.abilityScores, { currentHp: hp, fullHp: 20 });
    return projection(["answerRecovery", "spendPool", "rest"], { build: character, play: { ...play, offers }, currentHp: hp });
  }
  const answer = (sheet: PcSheet, accept: boolean, expected = sheet.revisions) =>
    applyPcSheetCommand(sheet, { kind: "answerRecovery", allowanceId, accept, expected });

  test("Perfect Focus applies first and accepting later leaves new spending intact", () => {
    const sheet = start(13);
    expect(sheet.play.spent).toEqual({ [focus]: 11 });
    expect(sheet.play.offers).toEqual([{ poolId: focus, allowanceId, restores: 11 }]);
    expect(sheet.calculated.offers).toEqual([{
      poolId: focus, allowanceId, restores: 11, poolLabel: "Focus Points", allowanceLabel: "Uncanny Metabolism",
      healing: { level: 15, die: { count: 1, faces: 10 } },
    }]);
    const declined = commit(sheet, answer(sheet, false));
    expect(declined.play.spent).toEqual({ [focus]: 11 });
    expect(declined.calculated.offers).toEqual([]);
    expect(answer(declined, true)).toMatchObject({ ok: false, issue: { reason: "resource" } });
    const accepted = commit(sheet, answer(sheet, true));
    expect(accepted.play.spent).toEqual({ [allowanceId]: 1 });
    expect(accepted.play.offers).toEqual([]);
    expect(answer(accepted, true, sheet.revisions)).toMatchObject({ ok: false, issue: { reason: "stale" } });
    const later = commit(sheet, applyPcSheetCommand(sheet, {
      kind: "spendPool", expected: sheet.revisions, poolId: focus, amount: 1,
    }));
    expect(commit(later, answer(later, true)).play.spent).toEqual({ [focus]: 1, [allowanceId]: 1 });
    expect(sheet.play.spent).toEqual({ [focus]: 11 });
  });

  test("healing alone can justify an offer but spending the allowance never writes HP", () => {
    expect(start(0).play.offers).toEqual([]);
    expect(start(10, 3, true).play.offers).toEqual([]);
    const wounded = start(0, 3);
    expect(wounded.calculated.offers).toMatchObject([{ restores: 0, healing: { level: 15, die: { count: 1, faces: 10 } } }]);
    const result = answer(wounded, true);
    const accepted = commit(wounded, result);
    expect(accepted.play.spent).toEqual({ [allowanceId]: 1 });
    expect(accepted.vitals).toEqual(wounded.vitals);
    expect(result.ok && result.change.currentHp).toBeUndefined();
    const rested = commit(accepted, applyPcSheetCommand(accepted, {
      kind: "rest", expected: accepted.revisions, rest: { kind: "long", completed: true },
    }));
    expect(rested.play.spent).toEqual({});
  });

  test("Persistent Rage is optional and a previously spent allowance or missing offer refuses the answer", () => {
    const sheet = start(4, 20, false, true);
    expect(sheet.calculated.offers).toEqual([{
      poolId: focus, allowanceId, restores: 4, poolLabel: "Rages", allowanceLabel: "Persistent Rage",
    }]);
    expect(commit(sheet, answer(sheet, false)).play.spent).toEqual({ [focus]: 4 });
    expect(commit(sheet, answer(sheet, true)).play.spent).toEqual({ [allowanceId]: 1 });
    const paid = commit(sheet, applyPcSheetCommand(sheet, { kind: "spendPool", expected: sheet.revisions, poolId: allowanceId, amount: 1 }));
    expect(paid.calculated.offers).toEqual([]);
    expect(answer(paid, true)).toMatchObject({ ok: false, issue: { reason: "resource" } });
    expect(paid.play.spent).toEqual({ [focus]: 4, [allowanceId]: 1 });
    expect(answer({ ...sheet, play: initialPcPlayState() }, true)).toMatchObject({ ok: false, issue: { reason: "resource" } });
  });
});

describe("optional short-rest recovery", () => {
  const points = "points" as PcManualPoolId, use = "restoration" as PcManualPoolId;
  function sorcerer(level: number, used: number, extra: PcRecoveryRule[] = []) {
    const owner = { ...wizard, rulesClass: "sorcerer" as const, origin: { name: "Sorcerer" }, level };
    return projection(["rest"], {
      currentHp: 10, play: { ...initialPcPlayState(), spent: { [points]: used } },
      build: { ...initialPcBuild(entity), classes: [owner, warlock], pools: [
        { id: points, source: owner.origin, label: "Sorcery Points", capacity: 0,
          scaling: { kind: "formula", by: "classLevel", classId: owner.id, factor: 1 },
          recovery: [...extra, { on: "short", kind: "optional", allowance: "restore", fromLevel: 5, levelFactor: 0.5 }] },
        { id: use, source: owner.origin, label: "Sorcerous Restoration", capacity: 0, resourceKey: "restore",
          scaling: { kind: "fixed", amount: 1, classId: owner.id }, recovery: [{ on: "long", kind: "all" }] },
      ] },
    });
  }
  const rest = (sheet: PcSheet, optional?: PcManualPoolId[]): PcSheetCommand => ({
    kind: "rest", expected: sheet.revisions, rest: { kind: "short", completed: true, optional },
  });

  test("Sorcerous Restoration is opt-in, uses only Sorcerer levels, and returns after a long rest", () => {
    const sheet = sorcerer(5, 5);
    expect(sheet.calculated.optionalRecoveries).toEqual([{
      poolId: points, allowanceId: use, poolLabel: "Sorcery Points", allowanceLabel: "Sorcerous Restoration", restores: 2,
    }]);
    expect(commit(sheet, applyPcSheetCommand(sheet, rest(sheet))).play.spent).toEqual({ [points]: 5 });
    const accepted = applyPcSheetCommand(sheet, rest(sheet, [use]));
    expect(previewPcSheetCommand(sheet, rest(sheet, [use]))).toEqual(accepted);
    const after = commit(sheet, accepted);
    expect(after.play.spent).toEqual({ [points]: 3, [use]: 1 });
    expect(after.play.offers).toBeUndefined();
    expect(after.calculated.optionalRecoveries[0].unavailable).toBeTruthy();
    expect(applyPcSheetCommand(after, rest(after, [use]))).toMatchObject({ ok: false, issue: { reason: "resource" } });
    const rested = commit(after, applyPcSheetCommand(after, {
      kind: "rest", expected: after.revisions, rest: { kind: "long", completed: true },
    }));
    expect(rested.play.spent).toEqual({ [points]: 3 });
    expect(rested.calculated.optionalRecoveries[0].unavailable).toBeUndefined();
  });

  test("an interrupted long rest can complete a short rest and restore just the one expended point", () => {
    const sheet = sorcerer(11, 1);
    expect(sheet.calculated.optionalRecoveries[0].restores).toBe(1);
    const result = applyPcSheetCommand(sheet, {
      kind: "rest", expected: sheet.revisions, rest: { kind: "long", completed: false, completedShortRest: { optional: [use] } },
    });
    expect(result).toMatchObject({ ok: true, rest: { completed: "short", healed: 0 } });
    expect(commit(sheet, result).play.spent).toEqual({ [use]: 1 });
  });

  test("normal recovery comes first and a rejected selection also cancels healing and other debits", () => {
    const fixed: PcRecoveryRule = { kind: "fixed", on: "short", amount: 1 };
    const sheet = sorcerer(5, 2, [fixed]);
    expect(sheet.calculated.optionalRecoveries[0].restores).toBe(1);
    expect(commit(sheet, applyPcSheetCommand(sheet, rest(sheet, [use]))).play.spent).toEqual({ [use]: 1 });
    const below = sorcerer(4, 4);
    expect(below.calculated.optionalRecoveries).toEqual([]);
    const full = sorcerer(5, 1, [fixed]);
    expect(full.calculated.optionalRecoveries[0].unavailable).toBeTruthy();
    for (const [before, optional] of [[below, [use]], [full, [use]], [sheet, [use, use]], [sheet, [use, ward]]] as const) {
      const copy = structuredClone(before);
      const result = applyPcSheetCommand(before, { kind: "rest", expected: before.revisions, rest: {
        kind: "short", completed: true, optional: [...optional], hitDice: [{ poolId: `hd:${wizard.id}`, roll: 5 }],
      } });
      expect(result.ok).toBe(false);
      expect(before).toEqual(copy);
    }
    const chosen = sorcerer(5, 2, [{ on: "short", kind: "choice", amount: 2 }]);
    expect(applyPcSheetCommand(chosen, { kind: "rest", expected: chosen.revisions, rest: {
      kind: "short", completed: true, optional: [use], recoveries: [{ poolId: points, amount: 2 }],
    } })).toMatchObject({ ok: false, issue: { reason: "resource" } });
  });
});

describe("uses without a limit (2014 Rage at 20, character-rules C4-3)", () => {
  const rages = "rages" as PcManualPoolId;
  const at = (level: number, spent: number) => {
    const barbarian: PcClass = { id: "b" as PcClass["id"], origin: { name: "Barbarian" }, level, hitDie: 12 };
    const source = "rage" as PcSpellSourceId;
    return projection(["spendPool", "restorePool", "correctPool", "rest", "cast"], {
      build: { ...initialPcBuild(entity), classes: [barbarian], pools: [{ id: rages, label: "Rages", capacity: 0, source: { name: "Barbarian" },
        scaling: { kind: "table", by: "classLevel", table: [2, 2, 3, 3, 3, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 6], unlimitedFrom: 20, classId: barbarian.id }, recovery: [{ on: "long", kind: "all" }] }],
        spellSources: [{ id: source, origin: { name: "Rage" }, spells: [{ id: pactSpell, name: "Roar", level: 1, availability: "alwaysPrepared", freeUsePoolId: rages }] }] },
      play: { ...initialPcPlayState(), spent: spent ? { [rages]: spent } : {} },
    });
  };
  const expected = { build: 0, play: 0 };
  const view = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.id === rages)!;

  test("level 19 counts six; level 20 counts nothing and keeps the stored count for a return to 19", () => {
    expect(view(at(19, 2))).toMatchObject({ current: 4, capacity: 6, spent: 2 });
    expect(view(at(19, 2))).not.toHaveProperty("unlimited");
    const twenty = at(20, 6);
    expect(view(twenty)).toMatchObject({ unlimited: true, current: 6, spent: 0 });
    for (const [kind, amount] of [["spendPool", 1], ["spendPool", 30], ["restorePool", 2], ["correctPool", 0]] as const) {
      expect(previewPcSheetCommand(twenty, { kind, poolId: rages, amount, expected })).toMatchObject({ ok: true, change: {} });
    }
    expect(previewPcSheetCommand(twenty, { kind: "spendPool", poolId: rages, amount: 0, expected })).toMatchObject({ ok: false });
    expect(twenty.play.spent).toEqual({ [rages]: 6 });
  });

  test("at 20 it still pays for a spell, and a Long Rest gives back what was stored", () => {
    expect(previewPcSheetCommand(at(19, 6), { kind: "cast", sourceId: "rage" as PcSpellSourceId, spellId: pactSpell, payment: { kind: "freeUse", poolId: rages }, expected }).ok).toBe(false);
    expect(previewPcSheetCommand(at(20, 6), { kind: "cast", sourceId: "rage" as PcSpellSourceId, spellId: pactSpell, payment: { kind: "freeUse", poolId: rages }, expected }))
      .toMatchObject({ ok: true, change: {} });
    const rest = (kind: "short" | "long") => previewPcSheetCommand(at(20, 6), { kind: "rest", rest: { kind, completed: true }, expected } as PcSheetCommand);
    expect(rest("long")).toMatchObject({ ok: true, change: { play: { spent: {} } } });
    const short = rest("short");
    expect(short.ok && (short.change.play ?? { spent: { [rages]: 6 } }).spent).toEqual({ [rages]: 6 });
  });
});

test("a feat's one use casts each of its spells at the level that follows the character's", () => {
  const origin = { name: "Genie Magic", catalogId: 7, applied: [pcSpellUseMark({ resourceKey: "wish-magic", castLevelAt: [1, 11, 17] }),
    pcSpellMark("grease" as PcSpellId, "grease-line", 0)] };
  const use = pcHeldSpellUse(origin.applied[0], origin)!;
  const build = { pools: [{ id: "wish", resourceKey: "wish-magic", source: { name: "Genie Magic", catalogId: 7 } }] } as unknown as PcBuild;
  expect([1, 10, 11, 16, 17, 20].map(level => pcSpellUsePayments(build, [use], level).get("grease" as PcSpellId)?.castLevel)).toEqual([1, 1, 2, 2, 3, 3]);
  expect(pcSpellUsePayments({ pools: [] } as unknown as PcBuild, [use], 5).size).toBe(0);
});
