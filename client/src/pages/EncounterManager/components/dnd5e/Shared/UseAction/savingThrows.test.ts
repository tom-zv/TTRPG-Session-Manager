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

test.each(["xphb/cone-of-cold", "xphb/circle-of-death", "xphb/blight", "xphb/blindness-deafness"] as const)(
  "%s gives a Magic Resistant Construct Advantage without Shatter’s penalty", key => {
    const save = savingThrow(resistant, key, { ability: "con" }, false);
    expect(rollSave(save.dice!, () => 12).total).toBe(15);
    expect(save.dice?.keep).toBe("higher");
  });

test("Blight never offers dice for a Plant, even with Magic Resistance, or when the type needs checking", () => {
  const check = (creatureType: string) => savingThrow({ ...resistant, creatureType }, "xphb/blight", { ability: "con" }, false);
  expect(check("plant").detail).toMatch(/automatically fails/i);
  expect(check("Plant").dice).toBeUndefined();
  expect(check("").dice).toBeUndefined();
  expect(check("plant or beast").dice).toBeUndefined();
  expect(check("swarm of Tiny plants").dice).toBeUndefined();
  expect(check("humanoid (plant)").dice).toBeUndefined();
  expect(check("undead").dice).toBeDefined();
});
