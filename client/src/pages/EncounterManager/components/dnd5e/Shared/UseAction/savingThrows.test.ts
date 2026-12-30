import { expect, test } from "vitest";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { mira } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { rollSave, savingThrow } from "./savingThrows.js";

const construct = { ...mira().entity, ...entity(), role: "creature" as const, creatureType: "Construct", saves: { con: "+5" }, exhaustion: 1 };
const resistant = { ...construct, traits: [{ name: "Magic Resistance", description: "" }] };

test("Shatter takes the lower die for a Construct, one with Magic Resistance, and applies Exhaustion once", () => {
  const dice = [18, 4, 11, 6, 16];
  const die = () => dice.shift()!;
  const save = (creature: typeof construct) => savingThrow(creature, "xphb/shatter", { ability: "con" }, false);
  expect(rollSave(save(construct).dice!, die).total).toBe(7);
  expect(rollSave(save(resistant).dice!, die).total).toBe(14);
  expect(rollSave(save({ ...resistant, creatureType: "Fey" }).dice!, die).total).toBe(19);
});

test("Stunned rules out rolling Strength for Arms of Hadar but allows a Constitution save for Shatter", () => {
  const stunned = { ...construct, conditions: [{ name: "Stunned", duration: null, startedOnRound: null }] };
  const strength = savingThrow(stunned, "xphb/arms-of-hadar", { ability: "str" }, false);
  expect(strength.dice).toBeUndefined();
  expect(strength.detail).toMatch(/automatically fails/i);
  const save = (member: typeof construct) => savingThrow(member, "xphb/shatter", { ability: "con" }, false);
  expect(save(stunned).dice).toBeDefined();
  expect(save({ ...construct, creatureType: "" }).dice).toBeUndefined();
  expect(save({ ...construct, saves: { con: "varies" } }).dice).toBeUndefined();
  expect(savingThrow({ ...construct, role: "pc" }, "xphb/shatter", { ability: "con" }, false).dice).toBeUndefined();
});
