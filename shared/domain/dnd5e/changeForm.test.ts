import { describe, expect, test } from "vitest";
import { amountKind, amountOptions, asDraft, CHANGE_HOSTS, CHANGE_TARGETS, edited, howOf, howOptions, offersReach, readAmount, remember, startChange, targetOf, withAmountKind, withTarget, writeAmount, type AmountKind, type ChangeDraft, type ChangeHost, type ChangeTarget } from "./changeForm.js";
import { CATALOG_ROWS, OTHER_ROWS } from "./changeRows.testSupport.js";
import { statChangeIssues, type StatChange } from "./statChange.js";

const { effect, carried, spell, board } = CHANGE_HOSTS;
const draft = (row: StatChange) => asDraft(row);
/** A stored row that is opened and made about something else. */
const turn = (row: ChangeDraft, target: ChangeTarget, host: ChangeHost, how?: string, made?: true) => withTarget(row, target, host, remember(row, made), how).row;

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
    expect(turn(row, "save", effect)).toEqual({ kind: "add", to: "save", amount: 2, when: "near the altar", reach: 20, group: "cover" });
    expect(turn(row, "hpMax", effect)).toEqual({ kind: "add", to: "hpMax", amount: 5 });
  });

  test("keeps the limits that the other number has too, and no special rule of the first", () => {
    const row = draft({ kind: "add", to: "check", amount: { of: "proficiency" }, rank: "full", only: { abilities: ["dex"], skills: ["stealth"] } });
    expect(turn(row, "save", effect)).toEqual({ kind: "add", to: "save", amount: { of: "proficiency" }, only: { abilities: ["dex"] } });
  });

  test("is about the same weapons for its damage, but never brings feet or dice where they mean nothing", () => {
    const hit = draft({ kind: "add", to: "damage", amount: { count: 1, sides: 6 }, type: "cold", only: { with: ["unarmed"] }, when: "against Fiends" });
    expect(turn(hit, "attack", carried)).toEqual({ kind: "add", to: "attack", amount: { count: 1, sides: 6 }, only: { with: ["unarmed"] }, when: "against Fiends" });
    expect(turn(hit, "dc", carried)).toEqual({ kind: "add", to: "dc", amount: 1, when: "against Fiends" });
    expect(turn(hit, "dc", carried, undefined, true)).toEqual({ kind: "add", to: "dc", amount: 1, only: { purpose: "spell" }, when: "against Fiends" });
    expect(turn(draft({ kind: "add", to: "speed", amount: 10 }), "ac", board)).toEqual({ kind: "add", to: "ac", amount: 1 });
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
  const faults = (from: ChangeDraft, to: ChangeDraft, step: string, host: ChangeHost, own: readonly string[] = []) => {
    const now = flat(to), name = `${step} ${JSON.stringify(to)}`;
    const stuck = wrong(to).filter(path => path !== "amount").map(path => `${name}: ${path} is wrong`);
    const lost = [...flat(from)].filter(([key]) => !now.has(key) && !own.includes(key) && (key !== "reach" || offersReach(to, host)))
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
  /** Each change of target, and for some a second one. Then the way back. */
  const lostOnReturn = (row: ChangeDraft, host: ChangeHost) => {
    const all = Object.keys(CHANGE_TARGETS) as ChangeTarget[], ways = all.flatMap(target => Object.keys(howOptions(startChange(target, host)) ?? { add: "" }).map(how => [target, how] as const));
    const go = (from: ReturnType<typeof withTarget>, target: ChangeTarget, how?: string) => withTarget(from.row, target, host, from.memory, how);
    const opened = { row, memory: remember(row) }, home = targetOf(row);
    // From one defense against damage to another only the mode is edited.
    const edits = (target: ChangeTarget, how: string) => target === home && (how === howOf(row) || target === "defense" && ![how, howOf(row)].includes("conditionImmune"));
    return ways.filter(([target, how]) => !edits(target, how)).flatMap(([target, how]) => {
      const away = go(opened, target, howOptions(startChange(target, host)) && how);
      const paths = [away, ...all.filter(next => next !== home && next !== target).map(next => go(away, next))];
      return paths.filter(path => JSON.stringify(Object.entries(go(path, home, howOptions(row) && howOf(row)).row).sort()) !== JSON.stringify(Object.entries(row).sort()))
        .map(path => `by way of ${JSON.stringify(path.row)}: ${JSON.stringify(go(path, home, howOptions(row) && howOf(row)).row)}`);
    });
  };
  const everywhere = { ...CHANGE_HOSTS.feature, characterLevel: true as const };
  const amounts = (row: ChangeDraft, host: ChangeHost) => Object.keys(amountOptions(row, host)) as AmountKind[];

  test.each([...CATALOG_ROWS, ...OTHER_ROWS].map(row => [JSON.stringify(row), asDraft(row)] as const))("%s", (_, row) => {
    const found = unfinished(row, "the row itself");
    for (const host of [everywhere, CHANGE_HOSTS.carried, CHANGE_HOSTS.ownFeature, CHANGE_HOSTS.spell] as ChangeHost[]) {
      for (const target of Object.keys(CHANGE_TARGETS) as ChangeTarget[]) for (const how of Object.keys(howOptions(startChange(target, host)) ?? { add: "" })) {
        const next = turn(row, target, host, howOptions(startChange(target, host)) && how), step = `to ${target} ${how}`;
        found.push(...faults(row, next, step, host, ["amount"]), ...unfinished(next, step), ...amounts(next, host).flatMap(kind => faults(next, withAmountKind(next, kind, host), `${step}, then by ${kind}`, host)));
      }
      for (const kind of amounts(row, host)) {
        const next = withAmountKind(row, kind, host);
        found.push(...faults(row, next, `by ${kind}`, host), ...kind === "ask" ? [] : unfinished(next, `by ${kind}`), ...otherShare(row, next, kind));
      }
    }
    if (amountKind(row.amount) === "plain" && "amount" in row) for (const amount of [4, undefined, { count: 1, sides: 4 }]) found.push(...faults(row, edited(row, { amount }), "typed", everywhere, ["amount"]));
    for (const key of Object.keys((row.only ?? {}) as object)) found.push(...faults(row, edited(row, { only: { ...row.only as object, [key]: [] } }), `without ${key}`, everywhere, [`only.${key}`]));
    for (const host of Object.values<ChangeHost>(CHANGE_HOSTS)) found.push(...lostOnReturn(row, host));
    expect(found).toEqual([]);
    // Emptied for a moment while another number is typed.
    expect(edited(edited(row, { amount: amountKind(row.amount) === "plain" ? undefined : row.amount }), { amount: row.amount })).toEqual(row);
  });

  test("training stays training on another check, a floor and a share stay with another ability, and a stunned speed stays one", () => {
    expect(turn(draft({ kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" }), "check", effect)).toEqual({ kind: "add", to: "check", amount: { of: "proficiency" }, rank: "full" });
    expect(withAmountKind(draft({ kind: "add", to: "initiative", amount: { of: "wis" }, positive: true, rule: "dread" }), "cha", effect)).toMatchObject({ amount: { of: "cha" }, positive: true, rule: "dread" });
    expect(withAmountKind(draft({ kind: "add", to: "ac", amount: { of: "int", times: 0.5, atLeast: 1 } }), "wis", effect).amount).toEqual({ of: "wis", times: 0.5, atLeast: 1 });
    expect(turn(draft({ kind: "times", to: "speed", by: 2, while: "stunned" }), "speed", effect, "halve")).toEqual({ kind: "times", to: "speed", by: 0.5, while: "stunned" });
    expect(turn(draft({ kind: "add", to: "save", amount: 1, perAttuned: true }), "check", effect)).toEqual({ kind: "add", to: "check", amount: 1, perAttuned: true });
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

describe("back at the target that it was opened with", () => {
  const go = (from: ReturnType<typeof withTarget>, target: ChangeTarget) => withTarget(from.row, target, carried, from.memory);
  const open = (row: StatChange) => ({ row: draft(row), memory: remember(draft(row)) });
  const typed = (from: ReturnType<typeof withTarget>, patch: object) => ({ ...from, row: edited(from.row, { ...patch }) });
  const turnUndead = { kind: "add", to: "dc", amount: 2, when: "Turn Undead" } as const;

  test("takes the amount typed since, also by way of feet, and the condition typed there", () => {
    expect(go(typed(go(open(turnUndead), "ac"), { amount: 3 }), "dc").row).toEqual({ ...turnUndead, amount: 3 });
    expect(go(go(typed(go(open(turnUndead), "ac"), { amount: 3 }), "speed"), "dc").row).toEqual({ ...turnUndead, amount: 3 });
    expect(go(typed(go(open({ kind: "add", to: "dc", amount: 2 }), "ac"), { when: "at night" }), "dc").row).toEqual({ kind: "add", to: "dc", amount: 2, when: "at night" });
  });

  test("leaves an amount that means nothing there, and dice that were not typed come back", () => {
    expect(go(typed(go(open(turnUndead), "speed"), { amount: 20 }), "dc").row).toEqual(turnUndead);
    const die = { kind: "add", to: "save", amount: { count: 1, sides: 4 } } as const;
    expect(go(go(open(die), "dc"), "save").row).toEqual(die);
  });

  test("keeps what was changed at that target before it was left", () => {
    const some = open({ kind: "add", to: "save", amount: 1, only: { abilities: ["dex"] } });
    expect(go(go(typed(some, { only: {} }), "ac"), "save").row).toEqual({ kind: "add", to: "save", amount: 1 });
    expect(go(go(typed(some, { amount: undefined }), "ac"), "save").row).toEqual(some.row);
  });

  test("leaves a cleared number open where the one it was opened with would not go with the distance", () => {
    const near = typed(typed(open({ kind: "add", to: "save", amount: { of: "cha" } }), { amount: undefined }), { reach: 10 });
    const away = withTarget(near.row, "ac", CHANGE_HOSTS.effect, near.memory);
    expect(withTarget(away.row, "save", CHANGE_HOSTS.effect, away.memory).row).toEqual({ kind: "add", to: "save", reach: 10 });
  });
});

describe("a distance and the amount that is told there", () => {
  const save = draft({ kind: "add", to: "save", amount: { of: "cha" } }), near = draft({ kind: "add", to: "save", amount: 2, reach: 10 });
  const kinds = (row: ChangeDraft, host: ChangeHost) => Object.keys(amountOptions(row, host));

  test.each(["effect", "spell", "feature", "item", "creature"] as const)("for what runs (%s) there is no number of its bearer, in either order", name => {
    const host = CHANGE_HOSTS[name];
    expect([offersReach(save, host), offersReach(draft({ kind: "add", to: "save", amount: 2 }), host)]).toEqual([false, true]);
    expect(kinds(near, host)).toEqual(["plain", "ask"]);
    expect(offersReach({ ...save, reach: 10 }, host)).toBe(true);
    expect(kinds({ ...save, reach: 10 }, host)).toEqual(["plain", "cha", "ask"]);
  });

  test("what counts all the time reaches others with its saves and not with its Armor Class", () => {
    const { ownFeature } = CHANGE_HOSTS, ac = draft({ kind: "add", to: "ac", amount: 2 });
    expect([offersReach(save, ownFeature), offersReach(ac, ownFeature), offersReach({ ...ac, reach: 10 }, ownFeature)]).toEqual([true, false, true]);
    expect(kinds(near, ownFeature)).toContain("cha");
    expect(turn(near, "ac", ownFeature)).toEqual({ kind: "add", to: "ac", amount: 2 });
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
