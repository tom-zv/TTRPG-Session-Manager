import { describe, expect, test } from "vitest";
import { amountOptions, asDraft, CHANGE_HOSTS, edited, howOptions, readAmount, startChange, withAmountKind, withTarget, writeAmount, type ChangeHost } from "./changeForm.js";
import { statChangeIssues, type StatChange } from "./statChange.js";

const { effect, carried, spell, board } = CHANGE_HOSTS;
const draft = (row: StatChange) => asDraft(row);

test("whatever is added starts as a finished row, in every place and in every way", () => {
  for (const host of Object.values<ChangeHost>(CHANGE_HOSTS)) for (const target of host.targets) {
    for (const how of Object.keys(howOptions(startChange(target, host)) ?? { add: "" })) {
      expect(statChangeIssues(startChange(target, host, how)), `${target} ${how}`).toEqual([]);
    }
  }
});

describe("a row that becomes about something else", () => {
  test("keeps its number, its condition and its distance where they still fit", () => {
    const row = draft({ kind: "add", to: "ac", amount: 2, when: "near the altar", reach: 20, needs: "armor", group: "cover" });
    expect(withTarget(row, "save", effect)).toEqual({ kind: "add", to: "save", amount: 2, when: "near the altar", reach: 20, group: "cover" });
    expect(withTarget(row, "hpMax", effect)).toEqual({ kind: "add", to: "hpMax", amount: 5 });
  });

  test("keeps the limits that the other number has too, and no special rule of the first", () => {
    const row = draft({ kind: "add", to: "check", amount: { of: "proficiency" }, rank: "full", only: { abilities: ["dex"], skills: ["stealth"] } });
    expect(withTarget(row, "save", effect)).toEqual({ kind: "add", to: "save", amount: { of: "proficiency" }, only: { abilities: ["dex"] } });
  });

  test("is about the same weapons for its damage, but never brings feet or dice where they mean nothing", () => {
    const hit = draft({ kind: "add", to: "damage", amount: { count: 1, sides: 6 }, type: "cold", only: { with: ["unarmed"] }, when: "against Fiends" });
    expect(withTarget(hit, "attack", carried)).toEqual({ kind: "add", to: "attack", amount: { count: 1, sides: 6 }, only: { with: ["unarmed"] }, when: "against Fiends" });
    expect(withTarget(hit, "dc", carried)).toEqual({ kind: "add", to: "dc", amount: 1, only: { purpose: "spell" }, when: "against Fiends" });
    expect(withTarget(draft({ kind: "add", to: "speed", amount: 10 }), "ac", board)).toEqual({ kind: "add", to: "ac", amount: 1 });
  });
});

test("an edit leaves alone what the form does not show, and an emptied limit goes", () => {
  const row = draft({ kind: "add", to: "save", amount: 1, rule: "aura", only: { abilities: ["con"], purpose: "concentration" } });
  expect(edited(row, { amount: 2 })).toEqual({ ...row, amount: 2 });
  expect(edited(row, { only: { abilities: [], purpose: undefined } })).toEqual({ kind: "add", to: "save", amount: 1, rule: "aura" });
});

test.each([["2", 2], ["+2", 2], ["−3", -3], ["1d6", { count: 1, sides: 6 }], [" -1d4 ", { count: -1, sides: 4 }], ["2d", undefined], ["", undefined], ["1.5", undefined]])(
  "reads %j as an amount", (text, amount) => {
    expect(readAmount(text)).toEqual(amount);
    expect(readAmount(writeAmount(amount))).toEqual(amount);
  });

test("the kinds of amount are those of the place, and the one that is there", () => {
  const plain = startChange("damage", spell);
  expect(Object.keys(amountOptions(plain, spell))).toEqual(expect.arrayContaining(["plain", "proficiency", "grows", "ask"]));
  expect(Object.keys(amountOptions(plain, board))).not.toContain("ask");
  expect(Object.keys(amountOptions(draft({ kind: "add", to: "damage", amount: { printed: true } }), board))).toContain("printed");
  expect(withAmountKind(plain, "grows", spell).amount).toEqual({ by: "slot", steps: [[1, 1]] });
  const grant = draft({ kind: "add", to: "check", amount: { of: "proficiency" }, rank: "full" });
  expect(statChangeIssues(withAmountKind(grant, "plain", effect))).toEqual([]);
});

test.each<[string, object, string[]]>([
  ["an empty amount", { kind: "add", to: "ac" }, ["amount"]],
  ["a wrong skill and a wrong distance", { kind: "add", to: "check", amount: 1, reach: 0, only: { skills: ["luck"] } }, ["reach", "only.skills"]],
  ["dice on a DC", { kind: "add", to: "dc", amount: { count: 1, sides: 4 } }, ["amount"]],
  ["hovering on foot", { kind: "gives", to: "speed", mode: "walk", amount: 30, hover: true }, ["hover"]],
  ["nothing to change", { kind: "add", amount: 1 }, ["to"]],
  ["a condition that is a damage type", { kind: "defense", mode: "conditionImmune", value: "fire" }, ["value"]],
])("%s is refused at its field", (_, row, paths) => expect(statChangeIssues(row).map(issue => issue.path)).toEqual(paths));
