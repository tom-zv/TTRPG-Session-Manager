import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { nerisVoss } from "../testSupport/fixtures.js";
import {
  arrayChoices, assignScore, backgroundIncreases, finalScores, heldIncreases, NO_INCREASES, pointBuyLeft, readScores, scoresIssue, switchMethod, editScores, mergeScores, type ScoresDraft,
} from "./scores.js";

const six = (str: number, dex: number, con: number, int: number, wis: number, cha: number) => ({ str, dex, con, int, wis, cha });
const empty: ScoresDraft = { method: "array", base: {} };
/** Neris without origins, so each case names the origins it holds. */
const build = (patch: Partial<PcBuild> = {}): PcBuild => ({ ...nerisVoss.build, species: undefined, background: undefined, ...patch });

const background = (patch: Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail => ({
  id: 12, kind: "background", name: "Acolyte", source: "XPHB", origin: "imported", sections: [], metadata: {}, choices: [], references: [], ...patch,
});

describe("standard array", () => {
  test("each array value can be placed once; a used value is offered again once freed", () => {
    let draft = assignScore(empty, "str", 15);
    expect(draft.base.str).toBe(15);
    expect(arrayChoices(draft, "dex")).toEqual([14, 13, 12, 10, 8]);
    // 15 is taken: Dexterity cannot have it too.
    expect(assignScore(draft, "dex", 15)).toBe(draft);
    // A value outside the array is refused.
    expect(assignScore(draft, "dex", 16)).toBe(draft);
    draft = assignScore(draft, "str", undefined);
    expect(arrayChoices(draft, "dex")).toEqual([15, 14, 13, 12, 10, 8]);
  });

  test("Confirm waits until all six are placed", () => {
    const placed = (["str", "dex", "con", "int", "wis"] as const).reduce((draft, ability, index) => assignScore(draft, ability, [15, 14, 13, 12, 10][index]), empty);
    expect(scoresIssue(placed)).toMatch(/all six/i);
    expect(scoresIssue(assignScore(placed, "cha", 8))).toBeUndefined();
  });
});

describe("point buy", () => {
  test("starts at 8 everywhere with the full budget, refuses a 16, and refuses going over 27 points", () => {
    let draft = switchMethod(empty, "pointBuy");
    expect(draft.base).toEqual(six(8, 8, 8, 8, 8, 8));
    expect(pointBuyLeft(draft)).toBe(27);
    expect(assignScore(draft, "str", 16)).toBe(draft);
    draft = assignScore(assignScore(assignScore(draft, "str", 15), "dex", 15), "con", 15);
    expect(pointBuyLeft(draft)).toBe(0);
    expect(assignScore(draft, "int", 9)).toBe(draft);
    expect(scoresIssue(draft)).toBeUndefined();
  });
});

describe("rolled or given", () => {
  test("accepts scores from 3 to 20, and says so for anything else", () => {
    const typed = { method: "manual" as const, base: six(3, 20, 12, 12, 12, 12) };
    expect(scoresIssue(typed)).toBeUndefined();
    expect(scoresIssue(assignScore(typed, "str", 21))).toMatch(/3 to 20/);
    expect(scoresIssue(assignScore(typed, "str", 2))).toMatch(/3 to 20/);
    expect(scoresIssue(assignScore(typed, "str", undefined))).toMatch(/3 to 20/);
  });
});

test("changing the method keeps what still fits", () => {
  const typed = { method: "manual" as const, base: six(15, 15, 17, 8, 10, 12) };
  // The array places each value once, in ability order: the second 15 and the 17 do not fit.
  expect(switchMethod(typed, "array").base).toEqual({ str: 15, dex: undefined, con: undefined, int: 8, wis: 10, cha: 12 });
  // Point buy keeps 8–15 within the budget and starts the rest at 8.
  expect(switchMethod(typed, "pointBuy").base).toEqual(six(15, 15, 8, 8, 10, 12));
  // Rolled keeps every placed score.
  const array = assignScore(empty, "con", 14);
  expect(switchMethod(array, "manual").base).toEqual({ con: 14 });
});

test("final scores are the base plus the increases", () => {
  expect(finalScores(six(15, 14, 13, 12, 10, 8), { ...NO_INCREASES, int: 2, con: 1 })).toEqual(six(15, 14, 14, 14, 10, 8));
});

describe("reading a character", () => {
  test("stored origin scores are read back with their method", () => {
    const originScores = { method: "pointBuy" as const, base: six(8, 12, 13, 15, 10, 10) };
    expect(readScores(build({ originScores }), six(8, 12, 14, 17, 10, 10), NO_INCREASES)).toEqual(originScores);
  });

  test("without origin scores the method is rolled or given and the base is the scores less what the build applied", () => {
    const scores = six(8, 13, 15, 17, 12, 10);
    expect(readScores(build(), scores, { ...NO_INCREASES, int: 2, con: 1 })).toEqual({ method: "manual", base: six(8, 13, 14, 15, 12, 10) });
  });

  test("a failed read blocks score edits only if there may be an increase besides the walk mark", () => {
    const species = { name: "Elf", catalogId: 15, applied: ["speed.walk.30"], choices: [] };
    expect(heldIncreases(build({ species }), new Map())).toEqual({ increases: NO_INCREASES, needed: [] });
    const raised = { ...species, applied: [...species.applied, "fixed.dex"] };
    expect(heldIncreases(build({ species: raised }), new Map())).toEqual({ increases: NO_INCREASES, needed: [15] });
  });

  test("a cost alone needs no catalog read for scores, while a cost alongside an increase still does", () => {
    const feature = nerisVoss.build.features[0];
    const held = (applied: string[]) => build({ features: [{ ...feature, source: { name: "Quick Step", catalogId: 16, applied } }] });
    expect(heldIncreases(held(["consumes.focus"]), new Map()).needed).toEqual([]);
    expect(heldIncreases(held(["consumes.focus", "fixed.dex"]), new Map()).needed).toEqual([16]);
  });

  test("the increases a build applied come from its origins' marks: fixed amounts, and a split in the order it was chosen", () => {
    const acolyte = background({
      metadata: { abilityIncreases: [{ ability: "Wisdom", amount: 1 }] },
      choices: [{ kind: "weightedAbility", key: "abilities", label: "Ability Scores", values: [], distributions: [[2, 1], [1, 1, 1]] }],
    });
    const held = build({ background: { name: "Acolyte", catalogId: 12, applied: ["fixed.wis", "choice.abilities.int", "choice.abilities.con"], choices: [] } });
    expect(heldIncreases(held, new Map([[12, acolyte]]))).toEqual({ increases: { ...NO_INCREASES, wis: 1, int: 2, con: 1 }, needed: [12] });
    // A fixed increase its maximum cut short counts the points it gave.
    const wise = { ...acolyte, metadata: { abilityIncreases: [{ ability: "wis", amount: 4, ceiling: 25 }] } };
    const cut = build({ background: { name: "Acolyte", catalogId: 12, applied: ["fixed.wis", "capped.wis=2"], choices: [] } });
    expect(heldIncreases(cut, new Map([[12, wise]])).increases).toEqual({ ...NO_INCREASES, wis: 2 });
    // Three marks of the same split: one each.
    const even = build({ background: { name: "Acolyte", catalogId: 12, applied: ["choice.abilities.int", "choice.abilities.wis", "choice.abilities.cha"], choices: [] } });
    expect(heldIncreases(even, new Map([[12, acolyte]])).increases).toEqual({ ...NO_INCREASES, int: 1, wis: 1, cha: 1 });
    // An option not read yet adds nothing until it is.
    expect(heldIncreases(held, new Map()).increases).toEqual(NO_INCREASES);
  });

  // Update keeps the +2 of a +2/+1 answer whose other pick no longer fits: one mark, its stored weight.
  test("a partly kept split counts the weight its answer stored", () => {
    const acolyte = background({ choices: [{ kind: "weightedAbility", key: "abilities", label: "Ability Scores", values: [], distributions: [[2, 1], [1, 1, 1]] }] });
    const choices = [{ key: "abilities", distribution: [2], selections: [{ key: "int", label: "Intelligence", weight: 2 }] }];
    const held = build({ background: { name: "Acolyte", catalogId: 12, applied: ["choice.abilities.int"], choices } });
    const options = new Map([[12, acolyte]]);
    expect(heldIncreases(held, options).increases).toEqual({ ...NO_INCREASES, int: 2 });
    expect(backgroundIncreases(held, options)).toEqual({ ...NO_INCREASES, int: 2 });
  });
});

describe("scores edited at the stop, as the saved ones move under them", () => {
  const manual = (...values: Parameters<typeof six>): ScoresDraft => ({ method: "manual", base: six(...values) });
  const array = (base: ScoresDraft["base"]): ScoresDraft => ({ method: "array", base });
  const saved = manual(10, 10, 10, 10, 10, 10);
  const typed = (from: ScoresDraft, ability: "str" | "wis" | "cha", value: number) => editScores(undefined, from, assignScore(from, ability, value), from);

  test("an untouched score follows the saved one, and a typed one stays", () => {
    expect(mergeScores(typed(saved, "wis", 13), manual(10, 10, 10, 10, 10, 14)))
      .toEqual({ draft: manual(10, 10, 10, 10, 13, 14), moved: [] });
  });

  test("a typed score that moved too stands, and is named", () => {
    expect(mergeScores(typed(saved, "cha", 15), manual(10, 10, 10, 10, 10, 14)))
      .toEqual({ draft: manual(10, 10, 10, 10, 10, 15), moved: ["cha"] });
  });

  test("a score typed back to what it was is still this view's", () => {
    const edit = typed(saved, "cha", 12);
    const back = editScores(edit, { method: edit.method, base: edit.base }, assignScore(edit, "cha", 10), saved);
    expect(mergeScores(back, manual(10, 10, 10, 10, 10, 14)).draft).toEqual(saved);
  });

  test("an edit after a move keeps following the saved scores", () => {
    const edit = typed(saved, "wis", 13);
    const next = manual(10, 10, 10, 10, 10, 14);
    const shown = mergeScores(edit, next).draft;
    const again = editScores(edit, shown, assignScore(shown, "str", 12), next);
    expect(mergeScores(again, manual(10, 8, 10, 10, 10, 14)).draft).toEqual(manual(12, 8, 10, 10, 13, 14));
  });

  test("a score that was only followed goes back with the saved one", () => {
    const edit = typed(saved, "wis", 13);
    const next = manual(10, 10, 10, 10, 10, 14);
    const shown = mergeScores(edit, next).draft;
    const again = editScores(edit, shown, assignScore(shown, "str", 12), next);
    expect(mergeScores(again, saved)).toEqual({ draft: manual(12, 10, 10, 10, 13, 10), moved: [] });
  });

  test("an array placement that still fits is merged, and one that repeats a value stays as drafted and says what moved", () => {
    const edit = typed(array({}), "str", 15);
    expect(mergeScores(edit, array({ dex: 14 }))).toEqual({ draft: array({ str: 15, dex: 14 }), moved: [] });
    expect(mergeScores(edit, array({ dex: 15 }))).toEqual({ draft: array({ str: 15 }), moved: ["dex"] });
  });

  test("a point buy over budget once merged stays as drafted", () => {
    const start: ScoresDraft = { method: "pointBuy", base: six(8, 8, 8, 8, 8, 8) };
    const edit = editScores(undefined, start, { method: "pointBuy", base: six(15, 15, 8, 8, 8, 8) }, start);
    const next: ScoresDraft = { method: "pointBuy", base: six(8, 8, 15, 15, 8, 8) };
    expect(mergeScores(edit, next)).toEqual({ draft: { method: "pointBuy", base: edit.base }, moved: ["con", "int"] });
  });

  test("another method on either side is not merged", () => {
    const next = array(six(15, 14, 13, 12, 10, 8));
    expect(mergeScores(typed(saved, "wis", 13), next)).toMatchObject({ draft: manual(10, 10, 10, 10, 13, 10), method: "array" });
    const switched = editScores(undefined, next, switchMethod(next, "manual"), next);
    expect(mergeScores(switched, saved)).toMatchObject({ draft: { method: "manual", base: next.base }, moved: ["str", "dex", "con", "int", "cha"] });
  });
});
