import { expect, test } from "vitest";
import { state } from "../testSupport.js";
import { estimateEncounterBudget } from "./budget.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";

function encounter(levels: (number | null)[], ratings: (string | null)[]) {
  const templates = [
    ...levels.map(pcLevel => ({ role: "pc" as const, pcLevel, cr: null })),
    ...ratings.map(cr => ({ role: "creature" as const, pcLevel: null, cr })),
  ];
  const board = normalizeRoster(state(templates.length));
  const byId = new Map(board.entityStates.map((member, i) => {
    member.affiliation = i < levels.length ? "party" : "enemy";
    return [member.templateId, templates[i]] as const;
  }));
  return { board, byId };
}

function budget(levels: (number | null)[], ratings: (string | null)[]) {
  const { board, byId } = encounter(levels, ratings);
  return estimateEncounterBudget(board.entityStates, byId, board.roster.groups);
}

// Revised 2024 combat encounters, SRD 5.2 pp. 202–203, examples 1–3.
// https://media.dndbeyond.com/compendium-images/srd/5.2/SRD_CC_v5.2.pdf#page=202
test("Published wasps, druids with stirges, and dragons with giants spend unadjusted XP", () => {
  const low = budget([1, 1, 1, 1], ["1/2", "1/2"]);
  expect(low.knownBudget.low).toBe(200);
  expect(low.opening).toMatchObject({ knownXp: 200, difficulty: "low" });
  const moderate = budget([3, 3, 3, 3, 3], ["2", "2", ...Array<string>(9).fill("1/8")]);
  expect(moderate.knownBudget.moderate).toBe(1125);
  expect(moderate.combined).toMatchObject({ knownXp: 1125, difficulty: "moderate" });
  const high = budget([15, 15, 15, 15, 15, 15], ["17", "17", "9", "9"]);
  expect(high.knownBudget.high).toBe(46800);
  expect(high.combined).toMatchObject({ knownXp: 46000, difficulty: "high" });
});

test("Each PC contributes its own level and the smallest sufficient budget includes an exact spend", () => {
  expect(budget([1, 20], []).knownBudget).toEqual({ low: 6450, moderate: 13275, high: 22100 });
  expect(budget([1], [" 1/4 "]).opening.difficulty).toBe("low");
  expect(budget([1], ["1/4", "1/8"]).opening.difficulty).toBe("moderate");
  expect(budget([1], ["1/2"]).opening.difficulty).toBe("high");
  expect(budget([1], ["1/2", "1/8"]).opening.difficulty).toBe("aboveHigh");
});

test("An absent or protected party and unpriced enemies never produce a precise difficulty", () => {
  expect(budget([], ["1"]).opening.difficulty).toBeNull();
  const partial = budget([1, null, 21, 1.5], ["1"]);
  expect(partial.missingLevelIds).toEqual([1, 2, 3]);
  expect(partial.knownBudget.low).toBe(50);
  expect(partial.selected.difficulty).toBeNull();
  expect(budget([1], ["0", "1/3", "1 or 2", null, "31", "0.25"]).combined)
    .toMatchObject({ knownXp: 50, unknownXpIds: [1, 2, 3, 4, 5], difficulty: null });
});

test("Selecting enemies across mixed reserves changes only the projection and leaves initiative intact", () => {
  const { board, byId } = encounter([2], ["1/4", "1/2", "1/8", null, "1", "1"]);
  board.entityStates[5].affiliation = "ally";
  board.entityStates[6].affiliation = "neutral";
  const grouped = applyRosterChange(board, { type: "group", name: "Patrol", rollerId: 2, memberIds: [2, 3, 5] })!;
  const patrol = applyRosterChange(grouped, { type: "park", memberIds: [2, 3, 5] })!;
  const staged = applyRosterChange(patrol, { type: "park", memberIds: [4] })!;
  const before = structuredClone(staged);
  const project = (ids?: Set<number>) => estimateEncounterBudget(staged.entityStates, byId, staged.roster.groups, ids);
  const all = project();
  expect(all.excluded).toMatchObject({ ally: [5], neutral: [6] });
  expect(all.opening).toMatchObject({ knownXp: 50, difficulty: "low" });
  expect(all.waves).toMatchObject([
    { slotId: `group:${staged.roster.groups[0].id}`, knownXp: 125, difficulty: "moderate" },
    { slotId: "actor:4", unknownXpIds: [4], difficulty: null },
  ]);
  expect(all.combined).toMatchObject({ knownXp: 175, unknownXpIds: [4], difficulty: null });
  expect(project(new Set([1, 4]))).toEqual({ ...all, selected: expect.objectContaining({ knownXp: 50, unknownXpIds: [4] }) });
  expect(project(new Set([1, 2, 5, 6])).selected).toMatchObject({ knownXp: 150, difficulty: "moderate" });
  expect(project(new Set()).selected).toMatchObject({ knownXp: 0, difficulty: null });
  expect(staged).toEqual(before);
});
