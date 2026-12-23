import { describe, expect, test } from "vitest";
import { emptyMemory, entryKeyFor, movedTo, opened, sectionName, wayBack, type ReturnMemory } from "./returnPlace.js";

const fight = "/encounter-manager/1/1";
const second = "/encounter-manager/1/2";
const spell = "/compendium?spell=5";
const item = "/compendium?item=7";
const note = "/notes?note=Session.md";

/** Opens each address in turn through the box, starting on `from`. */
function chain(from: string, ...targets: string[]): { memory: ReturnMemory; address: string } {
  let memory = emptyMemory;
  let address = from;
  for (const target of targets) {
    memory = movedTo(opened(memory, { address }, target), target);
    address = target;
  }
  return { memory, address };
}

describe("the way back", () => {
  test.each([
    ["a fight, a spell and an item", [fight, spell, item], fight],
    ["a fight, a second encounter and a spell", [fight, second, spell], second],
    ["a fight and a second encounter", [fight, second], fight],
    ["a spell and then an encounter", [fight, spell, second], spell],
    ["a fight, a note and a second note", [fight, note, "/notes?note=Other.md"], fight],
    ["a fight, a spell and a note", [fight, spell, note], fight],
  ])("after %s", (_, [from, ...targets], expected) => {
    const { memory, address } = chain(from, ...targets);
    expect(wayBack(memory, address)?.address).toBe(expected);
  });

  test("a chain ends when the GM leaves the section the box opened", () => {
    let { memory } = chain(fight, spell);
    memory = movedTo(memory, "/sound-manager");
    memory = movedTo(memory, spell);
    memory = opened(memory, { address: spell }, item);
    expect(wayBack(memory, item)?.address).toBe(spell);
  });

  test("a chain holds while the GM browses that section", () => {
    let { memory } = chain(fight, spell);
    memory = movedTo(memory, "/compendium?spell=9");
    memory = opened(memory, { address: "/compendium?spell=9" }, item);
    expect(wayBack(memory, item)?.address).toBe(fight);
  });

  test("is not offered where it leads, and opening the shown page changes nothing", () => {
    const { memory } = chain(fight, spell);
    expect(wayBack(memory, fight)).toBeNull();
    expect(opened(memory, { address: spell }, spell)).toBe(memory);
    expect(wayBack(emptyMemory, spell)).toBeNull();
  });
});

test.each([
  [fight, "encounter:1"],
  ["/encounter-manager/1", null],
  ["/compendium?entity=4&tab=features", "entity:4"],
  [item, "item:7"],
  ["/compendium", null],
  ["/notes?note=Campaign%2FSession+3.md", "note:Campaign/Session 3.md"],
  ["/sound-manager", null],
])("the entry shown at %s", (address, key) => {
  expect(entryKeyFor(address)).toBe(key);
});

test.each([["/", "Home"], ["/sound-manager", "Sound Manager"], [fight, "Encounter Manager"]])(
  "names the section of %s", (address, name) => {
    expect(sectionName(address)).toBe(name);
  });
