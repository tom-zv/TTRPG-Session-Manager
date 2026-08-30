import { describe, expect, test } from "vitest";
import { diffFields } from "./diffFields.js";

describe("diffFields", () => {
  test("lists only the fields that differ", () => {
    const changes = diffFields(
      { name: "Fireball", level: 3, school: "evocation" },
      { name: "Fireball", level: 4, school: "evocation" },
    );
    expect(changes).toEqual([{ path: "level", label: "Level", current: ["3"], official: ["4"] }]);
  });

  test("compares nested objects field by field and names the path", () => {
    const changes = diffFields(
      { details: { damage: { type: "fire", dice: "8d6" }, weight: 1 } },
      { details: { damage: { type: "cold", dice: "8d6" }, weight: 1 } },
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ path: "details.damage.type", label: "Details › Damage › Type", current: ["fire"], official: ["cold"] });
  });

  test("shows a changed list as its entries, one per line", () => {
    const changes = diffFields(
      { aliases: ["Boom", "Blast"], details: { properties: ["Light", "Finesse"] } },
      { aliases: ["Boom", "Blast"], details: { properties: ["Light", "Versatile", "Finesse"] } },
    );
    expect(changes).toEqual([{
      path: "details.properties",
      label: "Details › Properties",
      current: ["Light", "Finesse"],
      official: ["Light", "Versatile", "Finesse"],
    }]);
  });

  test("shows only the changed texts of a section list, as text", () => {
    const kept = { text: "Unchanged." };
    expect(diffFields(
      { sections: [kept, { title: "Rage", text: "Mine." }] },
      { sections: [kept, { title: "Rage", text: "Theirs.", requiresOptionIds: [51] }] },
    )).toEqual([{ path: "sections", label: "Sections", current: ["Rage. Mine."], official: ["Rage. Theirs. (shown only with option 51)"] }]);
    const order = diffFields({ sections: [kept, { text: "B" }] }, { sections: [{ text: "B" }, kept] });
    expect(order).toMatchObject([{ current: ["Unchanged.", "B"], official: ["B", "Unchanged."] }]);
  });

  test("a list differing only in order is a change", () => {
    expect(diffFields({ tags: ["a", "b"] }, { tags: ["b", "a"] })).toHaveLength(1);
  });

  test("missing, null, empty text and empty lists are the same nothing", () => {
    expect(diffFields(
      { page: undefined, note: "", tags: [], extra: null },
      { page: null, note: undefined, tags: undefined, extra: [] },
    )).toEqual([]);
  });

  test("ignores fields only the current record has, such as server-owned ones", () => {
    expect(diffFields({ id: 4, origin: "edited", name: "A" }, { name: "A" })).toEqual([]);
  });

  test("counts an optional field the official version leaves out", () => {
    const changes = diffFields({ name: "A", page: 12 }, { name: "A" }, { optionalKeys: ["page"] });
    expect(changes).toEqual([{ path: "page", label: "Page", current: ["12"], official: [] }]);
  });

  test("an unreadable official body has no differences", () => {
    expect(diffFields({ name: "A" }, null)).toEqual([]);
  });
});
