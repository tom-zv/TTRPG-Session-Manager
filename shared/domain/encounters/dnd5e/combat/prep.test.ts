import { leftPreset } from "shared/domain/dnd5e/leftEffect.js";
import { creatureRolls } from "./rollsNow.js";
import { changesNow } from "./changesNow.js";
import { expect, test } from "vitest";
import { state, withExtraTurn } from "../testSupport.js";
import { changeEffects } from "./applications.js";
import { normalizeEffects } from "./legacyConditions.js";
import { rollPrepHp, rollPrepInitiative } from "./prep.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";

function noRoll(): never {
  throw new Error("Unexpected roll");
}

test("Each copy rolls its own hit dice and applies the signed adjustment once", () => {
  const template = { role: "creature", hpFormula: "2d6 + 3" } as const;
  const dice = [2, 1, 5, 6];
  const roll = (sides: number) => {
    expect(sides).toBe(6);
    return dice.shift()!;
  };
  expect(rollPrepHp(template, roll)).toBe(6);
  expect(rollPrepHp(template, roll)).toBe(14);
  expect(rollPrepHp({ role: "npc", hpFormula: "1d4-2" }, () => 1)).toBe(1);
  expect(rollPrepHp({ role: "npc", hpFormula: "1d4-2" }, () => 4)).toBe(2);
  expect(() => rollPrepHp(template, () => 7)).toThrow(RangeError);
});

test("PC carry and unsupported, unbounded or partial formulae never consume a die", () => {
  expect(rollPrepHp({ role: "pc", hpFormula: "2d8" }, noRoll)).toBeNull();
  for (const hpFormula of [null, "", "0d8", "101d6", "3d7", "2d8 + 99999", "2d8 + 1d4", "1d8/2", "5 + your level", "1d6 + 2 HP"]) {
    expect(rollPrepHp({ role: "creature", hpFormula }, noRoll)).toBeNull();
  }
});

test("A mixed group uses its nominated member once and keeps an entered zero until rerolled", () => {
  const templates = new Map([
    [100, { role: "creature", dexterity: 18 }],
    [101, { role: "npc", dexterity: 7 }],
  ] as const);
  let board = normalizeRoster(state(2));
  board = applyRosterChange(board, { type: "group", name: "Patrol", rollerId: 1, memberIds: [0, 1] })!;
  board = applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: null })!;
  const result = rollPrepInitiative(board, 0, templates, "missing", sides => {
    expect(sides).toBe(20);
    return 2;
  });
  expect(result).toBe(0);
  board = applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: result })!;
  expect(board.entityStates.map(row => row.initiative)).toEqual([0, 0]);
  expect(rollPrepInitiative(board, 1, templates, "missing", noRoll)).toBe(0);
  expect(rollPrepInitiative(board, 0, templates, "reroll", () => 1)).toBe(-1);
});

test("Missing initiative never assumes a default modifier or rolls for a PC", () => {
  const board = normalizeRoster(state(1));
  board.entityStates[0].initiativeEntered = false;
  expect(rollPrepInitiative(board, 0, new Map(), "missing", noRoll)).toBeNull();
  for (const template of [{ role: "npc", dexterity: null }, { role: "pc", dexterity: 18 }] as const) {
    expect(rollPrepInitiative(board, 0, new Map([[100, template]]), "missing", noRoll)).toBeNull();
  }
});

test("Each blank turn of one combatant rolls on its own, and an entered one keeps its total", () => {
  const templates = new Map([[100, { role: "creature", dexterity: 14 }]] as const);
  let board = withExtraTurn(normalizeRoster(state(1, { phase: "setup" })), 0, null);
  expect(rollPrepInitiative(board, 0, templates, "missing", noRoll)).toBe(20);
  expect(rollPrepInitiative(board, 0, templates, "missing", () => 5, true)).toBe(7);
  board = applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: null })!;
  board = applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: 0, extra: true })!;
  expect(rollPrepInitiative(board, 0, templates, "missing", noRoll, true)).toBe(0);
  expect(rollPrepInitiative(board, 0, templates, "missing", () => 5)).toBe(7);
  expect(rollPrepInitiative(normalizeRoster(state(1)), 0, templates, "missing", noRoll, true)).toBeNull();
});

test("A PC sharing an NPC's turn keeps the group out of missing rolls and deliberate rerolls", () => {
  const templates = new Map([
    [100, { role: "npc", dexterity: 12 }],
    [101, { role: "pc", dexterity: 18 }],
  ] as const);
  let board = normalizeRoster(state(2));
  board = applyRosterChange(board, { type: "group", name: "Escort", rollerId: 0, memberIds: [0, 1] })!;
  board = applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: null })!;
  expect(rollPrepInitiative(board, 0, templates, "missing", noRoll)).toBeNull();
  expect(rollPrepInitiative(board, 1, templates, "reroll", noRoll)).toBeNull();
});

test("the printed bonus replaces Dexterity and the nominated member's current penalties still count", () => {
  const board = normalizeRoster(state(1));
  board.entityStates[0].exhaustion = 2;
  const notes: string[] = [];
  const roll = (printedInitiative: string) => rollPrepInitiative(board, 0,
    new Map([[100, { role: "creature", dexterity: 12, printedInitiative }]]), "reroll", () => 8, false, notes);
  expect(roll("+9 (19)")).toBe(13);
  expect(notes[0]).toContain("8 +5 = 13");
  expect(roll("+9 with advantage")).toBe(13);
  expect(roll("Only at night")).toBeNull();
});

test("initiative rolls each signed die once and leaves a conditional amount for the GM", () => {
  const board = normalizeRoster(state(1));
  board.effects = changeEffects(normalizeEffects(board), board, {
    type: "apply", source: 0, targets: [{ instanceId: 0 }], preset: { name: "Vigil", changes: [
      { kind: "add", to: "initiative", rule: "vigil", amount: { count: 1, sides: 8 } },
      { kind: "add", to: "check", rule: "bane", amount: { count: -1, sides: 4 } },
      { kind: "add", to: "initiative", amount: 5, when: "in darkness" },
    ] },
  })!;
  const notes: string[] = [], rolls: number[] = [];
  const result = rollPrepInitiative(board, 0, new Map([[100, { role: "npc", dexterity: 12 }]]), "reroll",
    sides => { rolls.push(sides); return sides; }, false, notes);
  expect(rolls).toEqual([20, 8, 4]);
  expect(result).toBe(25);
  expect(notes[0]).toContain("20 +1 + 8 − 4 = 25");
  expect(notes[0]).toContain("in darkness");
});

test("two equally strong versions of one spell give the later caster's die just once", () => {
  const board = normalizeRoster(state(3));
  const variants = ["day", "night"].map(name => ({ name, key: name, rules: { changes: [
    { kind: "add" as const, to: "save" as const, amount: { count: 1, sides: 4 } },
  ] } }));
  let effects = normalizeEffects(board);
  for (const [source, { name, key }] of variants.entries()) {
    const preset = leftPreset({ name: "Vigil", category: "Spell", concentration: true }, { duration: { kind: "manual" }, variants }, key)!;
    effects = changeEffects(effects, board, { type: "apply", source, preset, part: { key, name }, targets: [{ instanceId: 2 }] })!;
  }
  const rolls = creatureRolls({ abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } }, changesNow(effects, 2));
  expect(rolls.saves.wis).toMatchObject({ counts: [{ source: "Vigil: night" }], dice: [{ count: 1, sides: 4 }],
    lost: [{ source: "Vigil: day", why: "counts once" }] });
});
