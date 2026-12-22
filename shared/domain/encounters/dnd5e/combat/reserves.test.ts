import { expect, test } from "vitest";
import { withExtraTurn } from "../testSupport.js";
import { applyRosterChange } from "./roster.js";
import type { PlacementRequest } from "./rosterRequest.js";
import type { RosterState } from "./rosterTypes.js";
import { insertRefusal, insertTarget, placementRefusalText, positionsOf, reserveEntries, reserveEntryOf, resolvePlacement } from "./reserves.js";
import { advance, east1, east2, east3, east4, elara, hawk, hound1, hound2, orin, reserveFacts as facts, reserveFight, reservePrep, rider1, rider2, rook, settle } from "./testing/reserveBoard.js";
import { currentSlot, turnSlots, turnStatus } from "./turnSlots.js";

type Deploy = Extract<PlacementRequest, { type: "deploy" }>;
const deploy = (memberIds: number[], extra: Partial<Deploy> = {}): Deploy => ({ type: "deploy", memberIds, timing: "normal", ...extra });
function resolve(from: RosterState, request: PlacementRequest, die?: () => number) {
  const result = resolvePlacement(from, request, facts, die);
  if ("refusal" in result) throw new Error(result.refusal);
  return result;
}
const refusal = (from: RosterState, request: PlacementRequest) => {
  const result = resolvePlacement(from, request, facts);
  return "refusal" in result ? result.refusal : undefined;
};
const at = (board: RosterState, id: number) => board.entityStates.find(row => row.instanceId === id)!;
const sequence = (board: RosterState) => [currentSlot(board)!.id, ...board.roster.schedule.actNext, ...board.roster.schedule.remaining];

test("every waiting turn is one entry with its members and scores, and a combatant leads to its own", () => {
  const board = withExtraTurn(reservePrep(), hawk, -3);
  expect(reserveEntries(board).map(({ id, members, scores }) => [id, members.map(row => row.instanceId), scores])).toEqual([
    ["group:1", [east1, east2, east3, east4], [18]], ["group:2", [rider1, rider2], [15]], ["group:3", [hound1, hound2], [null]],
    [`actor:${rook}`, [rook], [null]], [`actor:${hawk}`, [hawk], [8, -3]],
  ]);
  expect(reserveEntryOf(board, east3)?.id).toBe("group:1");
  expect(reserveEntryOf(board, elara)).toBeUndefined();
});

test("scouts 1 and 3 arrive once behind the riders, each as prepared, and 2 and 4 keep waiting as they were", () => {
  const before = reserveFight({ riders: true });
  const { changes, board } = resolve(before, deploy([east1, east3], { timing: "actNext" }));
  expect(changes.at(-1)).toMatchObject({ type: "deploy", memberIds: [east1, east3], timing: "actNext" });
  expect(changes.at(-1)).not.toHaveProperty("hidden");
  const [moved] = positionsOf(board, [east1]);
  expect(sequence(board)).toEqual([`actor:${elara}`, "group:2", moved, `actor:${orin}`]);
  expect([east1, east2, east3, east4].map(id => [at(board, id).inReserve, at(board, id).hidden])).toEqual([[false, false], [true, false], [false, true], [true, false]]);
  expect(board.roster.groups.map(({ name, memberIds, initiative }) => [name, memberIds, initiative])).toEqual(expect.arrayContaining([
    ["East gate scouts", [east2, east4], 18], ["East gate scouts B", [east1, east3], 18]]));
  expect([east2, east4].map(id => at(board, id))).toEqual([east2, east4].map(id => at(before, id)));
  // The riders act, then the scouts once. In round 4 they lead at 18.
  let later = advance(advance(board));
  expect(currentSlot(later)?.id).toBe(moved);
  later = advance(later);
  expect([currentSlot(later)?.id, turnStatus(later, moved)]).toEqual([`actor:${orin}`, "spent"]);
  expect(currentSlot(advance(later))?.id).toBe(moved);
});

test("visibility is each member's own unless the GM shows or hides everyone who arrives", () => {
  const hidden = (choice?: boolean) => {
    const { board } = resolve(reserveFight(), deploy([east1, east3], choice === undefined ? {} : { hidden: choice }));
    return [east1, east3, east2].map(id => at(board, id).hidden);
  };
  expect([hidden(), hidden(true), hidden(false)]).toEqual([[false, true, false], [true, true, false], [false, false, false]]);
});

test("a blank creature turn rolls once for everyone in it, a typed 0 and a blank stay as chosen", () => {
  const dice: number[] = [];
  const die = () => { dice.push(12); return 12; };
  const rolled = resolve(reserveFight(), deploy([hound1, hound2], { initiative: "roll" }), die);
  expect(dice).toEqual([12]);
  expect([hound1, hound2].map(id => at(rolled.board, id).initiative)).toEqual([14, 14]);
  // 14 has passed at Elara's 10.
  expect(turnStatus(rolled.board, "group:3")).toBe("spent");
  const zero = resolve(reserveFight(), deploy([hound1, hound2], { initiative: 0 })).board;
  expect([at(zero, hound1).initiative, at(zero, hound1).initiativeEntered, turnStatus(zero, "group:3")]).toEqual([0, true, "waiting"]);
  const blank = resolve(reserveFight(), deploy([hound1, hound2], { initiative: null }));
  expect(blank.changes).toHaveLength(1);
  expect(turnSlots(blank.board).at(-1)?.id).toBe("group:3");
  // A roll asked for a turn that has a score replaces it. Of two turns only the missing one is rolled.
  expect(at(resolve(reserveFight(), deploy([hawk], { initiative: "roll" }), die).board, hawk).initiative).toBe(14);
  const two = resolve(withExtraTurn(reserveFight(), hawk, null), deploy([hawk], { initiative: "roll" }), die).board;
  expect([at(two, hawk).initiative, two.roster.extraTurns?.[0].initiative]).toEqual([8, 14]);
});

test("an insert needs a turn to follow, one entered score and no player character, and says what it follows", () => {
  const fight = reserveFight();
  const insert = (ids: number[], extra: Partial<Deploy> = {}) => refusal(fight, deploy(ids, { timing: "actNext", ...extra }));
  expect(insert([rook], { initiative: 12 })).toBe("player");
  expect(insert([hound1, hound2])).toBe("blank");
  expect(insert([hound1, hound2], { initiative: null })).toBe("blank");
  expect(insert([hound1, hound2], { initiative: "roll" })).toBeUndefined();
  expect(refusal(withExtraTurn(fight, hawk, -3), deploy([hawk], { timing: "actNext" }))).toBe("twoTurns");
  expect(insertRefusal(reservePrep(), [hawk], facts, true)).toBe("noTurn");
  expect(insertTarget(fight)?.id).toBe(`actor:${elara}`);
  expect(insertTarget(reserveFight({ riders: true }))?.id).toBe("group:2");
});

test("a turn inserted during the last turn of the round acts before the round ends, once", () => {
  let board = advance(reserveFight());
  expect(currentSlot(board)?.id).toBe(`actor:${orin}`);
  board = resolve(board, deploy([hawk], { timing: "actNext" })).board;
  board = advance(board);
  expect([board.currentRound, currentSlot(board)?.id]).toEqual([3, `actor:${hawk}`]);
  // The count it interrupted was Orin's, so round 4 starts at the top and reaches the scout at its own 8.
  board = advance(board);
  expect([board.currentRound, currentSlot(board)?.id]).toEqual([4, `actor:${elara}`]);
  expect(currentSlot(advance(board))?.id).toBe(`actor:${hawk}`);
});

test("a player character is never rolled, two scores are not retyped and nobody arrives with another turn's members", () => {
  const fight = reserveFight();
  expect(refusal(fight, deploy([rook], { initiative: "roll" }))).toBe("playerRoll");
  expect(refusal(withExtraTurn(fight, hawk, -3), deploy([hawk], { initiative: 4 }))).toBe("twoScores");
  expect(refusal(fight, deploy([east1, rider1]))).toBe("unavailable");
  expect(refusal(fight, deploy([elara]))).toBe("unavailable");
  expect(refusal(fight, deploy([]))).toBe("unavailable");
  expect(resolvePlacement(fight, deploy([hound1, hound2], { initiative: "roll" }), new Map())).toEqual({ refusal: "unknownRoll" });
});

test("nobody returns to reserve in play, although a return recorded by an older server still replays", () => {
  const fight = resolve(reserveFight(), deploy([hawk])).board;
  expect(refusal(fight, { type: "park", memberIds: [hawk] })).toBe("withdrawal");
  expect(placementRefusalText("withdrawal", "Scout 5")).toContain("Scout 5");
  expect(at(settle(fight, { type: "park", memberIds: [hawk] }), hawk).inReserve).toBe(true);
  // The old command always named one visibility for everyone.
  const old = applyRosterChange(reserveFight(), { type: "deploy", memberIds: [east1, east3], hidden: true, timing: "normal" })!;
  expect([east1, east3].map(id => at(old, id).hidden)).toEqual([true, true]);
});

test("in preparation part of a turn moves off the opening roster with its score, health and flags, and back", () => {
  const opening = resolve(reservePrep(), deploy([east1, east2, east3, east4])).board;
  const { board } = resolve(opening, { type: "park", memberIds: [east1, east3] });
  expect([east1, east2, east3, east4].map(id => at(board, id).inReserve)).toEqual([true, false, true, false]);
  for (const id of [east1, east2, east3, east4]) expect(at(board, id)).toEqual({ ...at(opening, id), inReserve: id === east1 || id === east3 });
  // One who leaves alone keeps no group.
  const alone = resolve(opening, { type: "park", memberIds: [east4] }).board;
  expect(alone.roster.groups.some(group => group.memberIds.includes(east4))).toBe(false);
  expect(at(alone, east4).initiative).toBe(18);
});
