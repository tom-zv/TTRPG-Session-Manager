import { describe, expect, test } from "vitest";
import { monkReactions } from "./reactions.js";
import { attempt, focusId, held, sheetOf, use } from "./monk.testSupport.js";

describe("Warcraft general feats", () => {
  test("Clean Hits is optional and Combo Strikes follows previous hits on this target this turn", () => {
    const first = sheetOf(held(4, undefined, ["fists"]));
    const hit = use(first, "martialArts", "damage", { target: "Blue", rolls: [1] });
    expect(hit.play.monk?.last?.result).toContain("= 6");
    const second = use(hit, "unarmed", "damage", { target: "Red", rolls: [1], keepOnes: true });
    expect(second.play.monk?.last?.result).toContain("= 5");
    const log = use(second, "fists", "hit", { target: "Blue" });
    const third = use(log, "unarmed", "damage", { target: " blue ", rolls: [1] });
    expect(third.play.monk?.last?.result).toContain("= 8");
    const clear = use(third, "turn", "next");
    expect(use(clear, "unarmed", "damage", { target: "Blue", rolls: [1] }).play.monk?.last?.result).toContain("= 6");
    expect(attempt(sheetOf(held(3, undefined, ["fists"])), "fists", "hit", { target: "Blue" }).ok).toBe(false);
  });

  test("a second Life Cocoon survives a reaction for the first and grants temporary HP on the beneficiary’s turn", () => {
    const first = sheetOf(held(5, "mercy", ["healing", "mist"]), { currentHp: 1 });
    expect([...monkReactions(first).values()]).not.toContain("mist");
    const healed = use(first, "healing", "self", { rolls: [6] });
    expect(attempt(healed, "wrap", "cocoon-self", { rolls: [9] }).ok).toBe(false);
    const self = use(healed, "wrap", "cocoon-self", { rolls: [7] });
    const other = use(self, "healing", "other", { rolls: [2], target: "Bryn" });
    const both = use(other, "wrap", "cocoon-other-bryn", { rolls: [6] });
    expect([...monkReactions(both).values()]).toContain("mist");
    const reduced = use(both, "mist", "mist-other-bryn", { incoming: 10 });
    expect(reduced.play.monk?.last?.result).toContain("4 damage remains");
    expect(attempt(reduced, "mist", "mist-other-bryn", { incoming: 9 }).ok).toBe(false);
    const expired = use(reduced, "turn", "own");
    expect(expired.vitals.tempHp).toBe(7);
    const protectedMonk = sheetOf(reduced.build, { play: { ...reduced.play, tempHp: 4 } });
    expect(attempt(protectedMonk, "turn", "own")).toMatchObject({ ok: true, change: { replacedTempHp: true } });
    expect(attempt(protectedMonk, "mistEnds", "mist-self", { temporaryHp: "keep" })).not.toHaveProperty("change.replacedTempHp");
    expect(use(protectedMonk, "turn", "own", { temporaryHp: "keep" }).vitals.tempHp).toBe(4);
    expect(use(protectedMonk, "mistEnds", "mist-self", { temporaryHp: "replace" }).vitals.tempHp).toBe(7);
    expect([...monkReactions(expired).values()]).not.toContain("mist");
    expect(expired.play.spent[focusId]).toBe(2);
  });

  test("defer subtracts Dexterity once per damage event, purify removes Wisdom dice, resolution clears the rest", () => {
    const first = sheetOf(held(5, undefined, ["sway", "elusive"]));
    const hit = use(first, "sway", "defer", { incoming: 6 });
    const shielded = sheetOf(first.build, { play: { ...first.play, tempHp: 5 } });
    const damage = attempt(shielded, "sway", "defer", { incoming: 6 });
    expect(damage).toMatchObject({ ok: true, change: { play: { tempHp: 3 } } });
    expect(damage).not.toHaveProperty("change.replacedTempHp");
    expect(hit.vitals.currentHp).toBe(first.vitals.currentHp - 2);
    let deferred = use(hit, "elusive", "dodge");
    for (let i = 0; i < 3; i++) deferred = use(deferred, "sway", "defer", { incoming: 4 });
    expect(deferred.vitals.currentHp).toBe(hit.vitals.currentHp);
    expect(attempt(deferred, "delayed", "resolve", { rolls: [6] }).ok).toBe(false);
    const purified = use(deferred, "purify", "purify");
    const end = use(purified, "delayed", "resolve", { rolls: [5] });
    expect(end.vitals.currentHp).toBe(first.vitals.currentHp - 7);
    expect(attempt(end, "delayed", "resolve", { rolls: [5] }).ok).toBe(false);
    expect(use(end, "turn", "own").play.monk?.effects).toEqual([]);
  });
});

test("optional Tasha actions use Monk level and spend Focus only on healing and aim", () => {
  const options = ["quickened", "fueled", "aim"] as const;
  expect(attempt(sheetOf(held(4, undefined, [...options])), "aim", "1").ok).toBe(false);
  const first = sheetOf(held(5, undefined, [...options]), { currentHp: 1 });
  expect(attempt(first, "fueled", "attack", { choices: ["Heavy Crossbow"] }).ok).toBe(false);
  const healed = use(first, "quickened", "heal", { rolls: [6] });
  expect(healed.vitals.currentHp).toBe(10);
  const attack = use(healed, "fueled", "attack", { choices: ["Unarmed Strike"] });
  expect(attack.play.spent[focusId]).toBe(2);
  expect(attempt(attack, "aim", "4").ok).toBe(false);
  const aimed = use(attack, "aim", "3");
  expect(aimed.play.spent[focusId]).toBe(5);
  expect(aimed.play.monk?.last?.result).toContain("6");
  expect(attempt(aimed, "aim", "1").ok).toBe(false);
});
