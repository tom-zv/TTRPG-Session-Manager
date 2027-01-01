import { expect, test } from "vitest";
import type { ArmorChange } from "shared/domain/dnd5e/statChange.js";
import { leftPreset } from "shared/domain/dnd5e/leftEffect.js";
import { state } from "../testSupport.js";
import { changeEffects } from "./applications.js";
import { armorChangesNow, creatureArmor } from "./armorNow.js";
import { normalizeEffects } from "./legacyConditions.js";
import { normalizeRoster } from "./roster.js";

const add = (amount: number, more: object = {}): ArmorChange => ({ kind: "add", to: "ac", amount, ...more });
const start = normalizeRoster(state(4));
const give = (effects: ReturnType<typeof normalizeEffects>, source: number, name: string, change: ArmorChange, targets = [1]) =>
  changeEffects(effects, start, { type: "apply", source, preset: { name, changes: [change] }, targets: targets.map(instanceId => ({ instanceId })) })!;
const none = normalizeEffects(start);
const ogre = (ac: number, line: string) => ({
  ac, abilityScores: { str: 19, dex: 8, con: 16, int: 5, wis: 7, cha: 7 }, printedDetails: { ac: line },
});

test("an effect raises the creatures it is on and nobody else", () => {
  const effects = give(none, 0, "Shield of Faith", add(2), [1, 2]);
  const total = (id: number) => creatureArmor(ogre(11, "11 (hide armor)"), armorChangesNow(effects, id)).total;
  expect([1, 2, 3].map(total)).toEqual([13, 13, 11]);
});

test("the same thing from two creatures counts once", () => {
  const effects = give(give(none, 0, "Priest — Shield of Faith", add(2)), 2, "Acolyte — Shield of Faith", add(2));
  expect(creatureArmor(ogre(11, ""), armorChangesNow(effects, 1)).total).toBe(13);
});

test("two parts of one spell count once, and two spells both", () => {
  const guise = (effects: typeof none, source: number, key: string) => changeEffects(effects, start, { type: "apply", source, part: { key, name: key }, targets: [{ instanceId: 1 }], preset: leftPreset({ name: "Guise", category: "Spell", concentration: true },
    { duration: { kind: "manual" }, variants: ["Lower", "Upper"].map(name => ({ key: name, name, rules: { changes: [add(2)] } })) }, key)! })!;
  const total = (effects: typeof none) => creatureArmor(ogre(11, ""), armorChangesNow(effects, 1)).total;
  const both = guise(guise(none, 0, "Lower"), 2, "Upper");
  expect([total(both), total(give(both, 3, "Haste", add(2)))]).toEqual([13, 15]);
});

test("a creature's printed line says whether it wears armor or a shield", () => {
  const changes = armorChangesNow(give(give(none, 0, "Bracers", add(2, { needs: "noArmor" })), 0, "Buckler", add(1, { needs: "noShield" })), 1);
  expect(["", "15 (chain mail)", "14 (natural armor, shield)"].map(line => creatureArmor(ogre(10, line), changes).total)).toEqual([13, 11, 12]);
});

test("a base from the board replaces the printed number only where it is higher", () => {
  const changes = armorChangesNow(give(none, 0, "Mage Armor", { kind: "base", to: "ac", base: 13, abilities: ["dex"], needs: "noArmor" }), 1);
  expect([10, 15].map(ac => creatureArmor(ogre(ac, ""), changes).total)).toEqual([12, 15]);
});
