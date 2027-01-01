import { describe, expect, test } from "vitest";
import { amountKind, amountOptions, asDraft, CHANGE_HOSTS, CHANGE_TARGETS, edited, howOptions, readAmount, startChange, withAmountKind, withTarget, writeAmount, type AmountKind, type ChangeDraft, type ChangeHost, type ChangeTarget } from "./changeForm.js";
import { CATALOG_ROWS, OTHER_ROWS } from "./changeRows.testSupport.js";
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

describe("no limit is lost that still fits, and none stays that no field could put right", () => {
  const flat = ({ only, ...row }: ChangeDraft) => new Map([...Object.entries(row), ...Object.entries((only ?? {}) as object).map(([key, value]) => [`only.${key}`, value] as const)]);
  const put = (row: ChangeDraft, key: string, value: unknown): ChangeDraft =>
    key.startsWith("only.") ? { ...row, only: { ...row.only as object, [key.slice(5)]: value } } : { ...row, [key]: value };
  const wrong = (row: ChangeDraft) => statChangeIssues(row).map(({ path }) => path);
  /** What a step did wrong, in words. `own`: the fields that it decides itself. */
  const faults = (from: ChangeDraft, to: ChangeDraft, step: string, own: readonly string[] = []) => {
    const now = flat(to), name = `${step} ${JSON.stringify(to)}`;
    const stuck = wrong(to).filter(path => path !== "amount").map(path => `${name}: ${path} is wrong`);
    const lost = [...flat(from)].filter(([key]) => !now.has(key) && !own.includes(key))
      .filter(([key, value]) => wrong(put(to, key, value)).every(path => path === "amount")).map(([key]) => `${name}: ${key} would still fit`);
    return [...stuck, ...lost];
  };
  const unfinished = (row: ChangeDraft, step: string) => wrong(row).map(path => `${step} ${JSON.stringify(row)}: ${path} is wrong`);
  /** Another ability keeps the share of it and the least. */
  const otherShare = (from: ChangeDraft, to: ChangeDraft, kind: AmountKind) => {
    const was = from.amount, now = to.amount;
    const both = [was, now].every(amount => typeof amount === "object" && amount !== null && "of" in amount && amount.of !== "level");
    return both && JSON.stringify(Object.entries({ ...was as object, of: kind }).sort()) !== JSON.stringify(Object.entries(now as object).sort()) ? [`by ${kind}: ${JSON.stringify(now)}`] : [];
  };
  const everywhere = { ...CHANGE_HOSTS.feature, characterLevel: true as const };
  const amounts = (row: ChangeDraft, host: ChangeHost) => Object.keys(amountOptions(row, host)) as AmountKind[];

  test.each([...CATALOG_ROWS, ...OTHER_ROWS].map(row => [JSON.stringify(row), asDraft(row)] as const))("%s", (_, row) => {
    const found = unfinished(row, "the row itself");
    for (const host of [everywhere, CHANGE_HOSTS.carried, CHANGE_HOSTS.ownFeature, CHANGE_HOSTS.spell] as ChangeHost[]) {
      for (const target of Object.keys(CHANGE_TARGETS) as ChangeTarget[]) for (const how of Object.keys(howOptions(startChange(target, host)) ?? { add: "" })) {
        const next = withTarget(row, target, host, howOptions(startChange(target, host)) && how), step = `to ${target} ${how}`;
        found.push(...faults(row, next, step, ["amount"]), ...unfinished(next, step), ...amounts(next, host).flatMap(kind => faults(next, withAmountKind(next, kind, host), `${step}, then by ${kind}`)));
      }
      for (const kind of amounts(row, host)) {
        const next = withAmountKind(row, kind, host);
        found.push(...faults(row, next, `by ${kind}`), ...kind === "ask" ? [] : unfinished(next, `by ${kind}`), ...otherShare(row, next, kind));
      }
    }
    if (amountKind(row.amount) === "plain" && "amount" in row) for (const amount of [4, undefined, { count: 1, sides: 4 }]) found.push(...faults(row, edited(row, { amount }), "typed", ["amount"]));
    for (const key of Object.keys((row.only ?? {}) as object)) found.push(...faults(row, edited(row, { only: { ...row.only as object, [key]: [] } }), `without ${key}`, [`only.${key}`]));
    expect(found).toEqual([]);
    // Emptied for a moment while another number is typed.
    expect(edited(edited(row, { amount: amountKind(row.amount) === "plain" ? undefined : row.amount }), { amount: row.amount })).toEqual(row);
  });

  test("training stays training on another check, a floor and a share stay with another ability, and a stunned speed stays one", () => {
    expect(withTarget(draft({ kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" }), "check", effect)).toEqual({ kind: "add", to: "check", amount: { of: "proficiency" }, rank: "full" });
    expect(withAmountKind(draft({ kind: "add", to: "initiative", amount: { of: "wis" }, positive: true, rule: "dread" }), "cha", effect)).toMatchObject({ amount: { of: "cha" }, positive: true, rule: "dread" });
    expect(withAmountKind(draft({ kind: "add", to: "ac", amount: { of: "int", times: 0.5, atLeast: 1 } }), "wis", effect).amount).toEqual({ of: "wis", times: 0.5, atLeast: 1 });
    expect(withTarget(draft({ kind: "times", to: "speed", by: 2, while: "stunned" }), "speed", effect, "halve")).toEqual({ kind: "times", to: "speed", by: 0.5, while: "stunned" });
    expect(withTarget(draft({ kind: "add", to: "save", amount: 1, perAttuned: true }), "check", effect)).toEqual({ kind: "add", to: "check", amount: 1, perAttuned: true });
  });

  test("a limit that rests on the amount or on a skill goes with it", () => {
    const arcana = draft({ kind: "add", to: "check", amount: { of: "proficiency" }, only: { skills: ["arcana"], proficient: true } });
    expect(withAmountKind(arcana, "cha", effect)).toEqual({ kind: "add", to: "check", amount: { of: "cha" }, only: { skills: ["arcana"] } });
    expect(edited(arcana, { only: { skills: [], proficient: true } })).toEqual({ kind: "add", to: "check", amount: { of: "proficiency" } });
    expect(edited(draft({ kind: "add", to: "save", amount: 1, perAttuned: true }), { amount: { count: 1, sides: 4 } })).toEqual({ kind: "add", to: "save", amount: { count: 1, sides: 4 } });
  });

  test("what is typed wrong stays in its field, and nothing else goes for it", () => {
    const row = draft({ kind: "add", to: "save", amount: 2, reach: 10, rule: "aura", only: { abilities: ["dex"] } });
    const wrongFeet = edited(row, { reach: 0 });
    expect(wrongFeet).toEqual({ ...row, reach: 0 });
    expect(edited(wrongFeet, { amount: 3 })).toEqual({ ...row, reach: 0, amount: 3 });
  });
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
