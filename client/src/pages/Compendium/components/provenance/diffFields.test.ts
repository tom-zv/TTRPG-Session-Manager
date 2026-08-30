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

  test("manual choices are compared by their fields, not read as text sections", () => {
    const changes = diffFields(
      { choices: [{ kind: "manual", key: "oath", label: "Vow", text: "Swear." }] },
      { choices: [{ kind: "manual", key: "oath", label: "Oath", text: "Swear." }] },
    );
    expect(changes).toHaveLength(1);
    expect(changes[0].current).not.toEqual(changes[0].official);
  });

  test("choices and references are listed as text, only the changed entries", () => {
    const pick = { kind: "catalog", key: "order", label: "Choose features", count: 1 };
    const kept = { kind: "skill", key: "skills", label: "Skills", count: 2, values: [{ value: "arcana", label: "Arcana" }] };
    const changes = diffFields(
      {
        choices: [kept, { ...pick, optionIds: [347] }],
        references: [{ optionId: 347, relation: "feature" }, { optionId: 400, relation: "grant" }],
      },
      {
        choices: [kept, { ...pick, optionIds: [347, 348] }],
        references: [{ optionId: 347, relation: "feature" }, { optionId: 348, relation: "feature" }],
      },
    );
    expect(changes).toEqual([
      { path: "choices", label: "Choices", current: ["Choose features: choose 1 of option 347"], official: ["Choose features: choose 1 of option 347, option 348"] },
      { path: "references", label: "References", current: ["grant: option 400"], official: ["feature: option 348"] },
    ]);
  });

  test("a choice list or link list that one side lacks is still text", () => {
    const [change] = diffFields({ references: [] }, { references: [{ optionId: 5, relation: "feature" }] });
    expect(change).toMatchObject({ current: [], official: ["feature: option 5"] });
    expect(diffFields({ choices: [{ kind: "manual", key: "k", label: "Vow", text: "Swear." }] }, { choices: [] })[0].current).toEqual(["Vow: Swear."]);
  });
});
