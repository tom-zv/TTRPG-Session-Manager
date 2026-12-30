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

test("Fire Storm rolls the higher Dexterity save for Magic Resistance but leaves a PC’s save to the player", () => {
  const target = { ...resistant, saves: { dex: "+4" } };
  const save = (role: "pc" | "creature") => savingThrow({ ...target, role }, "xphb/fire-storm", { ability: "dex" }, false);
  const dice = [3, 16];
  expect(rollSave(save("creature").dice!, () => dice.shift()!).total).toBe(18);
  expect(save("pc").dice).toBeUndefined();
});

const inCondition = (name: string) => [{ name, duration: null, startedOnRound: null }];

test.each(["Paralyzed", "Petrified", "Stunned", "Unconscious"])("%s prevents a Fire Storm roll even with Magic Resistance", name => {
  const save = savingThrow({ ...resistant, conditions: inCondition(name) }, "xphb/fire-storm", { ability: "dex" }, false);
  expect(save.detail).toMatch(/automatically fails DEX/i);
  expect(save.dice).toBeUndefined();
});

test("Restrained gives Disadvantage on Dexterity saves and cancels Magic Resistance", () => {
  const conditions = inCondition("Restrained");
  const ordinary = savingThrow({ ...construct, conditions }, "xphb/fire-storm", { ability: "dex" }, false);
  expect(ordinary.dice?.keep).toBe("lower");
  const both = savingThrow({ ...resistant, conditions }, "xphb/fire-storm", { ability: "dex" }, false);
  expect(both.dice).toBeDefined();
  expect(both.dice?.keep).toBeUndefined();
  expect(both.detail).toMatch(/cancel/);
  expect(savingThrow({ ...construct, conditions }, "xphb/arms-of-hadar", { ability: "str" }, false).dice?.keep).toBeUndefined();
});

test.each([
  ["xphb/mind-spike", "wis", "higher"],
  ["xphb/synaptic-static", "int", "higher"],
  ["xphb/sunburst", "con", "higher"],
  ["xphb/hold-person", "wis", undefined],
] as const)("%s offers a Magic Resistant creature’s %s save with %s die", (key, ability, keep) => {
  const save = savingThrow({ ...resistant, saves: { [ability]: "+2" } }, key, { ability }, false);
  expect(save.dice).toBeDefined();
  expect(save.dice?.keep).toBe(keep);
  expect(/magic resistance/i.test(save.detail ?? "")).toBe(keep !== undefined);
});
