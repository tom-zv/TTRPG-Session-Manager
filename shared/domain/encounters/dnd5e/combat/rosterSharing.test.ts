import { expect, test } from "vitest";
import { entity, state, withExtraTurn } from "../testSupport.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";
import type { ResolvedRosterChange } from "./rosterRequest.js";
import {
  defaultGroupName, modifierOptions, modifiersDiffer, resolveMembership, rollingModifier,
  type MembershipRequest, type SharingFacts,
} from "./rosterSharing.js";
import type { RosterState } from "./rosterTypes.js";

const CAPTAIN = 1, SCOUT = 2, PC = 3, COMPANION = 4;
const fact = (name: string, dexterity: number | null, role: "pc" | "creature" = "creature", source = "MM") => ({ name, dexterity, role, source });
const facts: SharingFacts = new Map([
  [CAPTAIN, fact("Captain", 14)], [SCOUT, fact("Scout", 16)], [PC, fact("Mira", 12, "pc")], [COMPANION, fact("Hound", 15)],
]);

/** A board in preparation. Null is a blank score. */
function board(...rows: [templateId: number, score: number | null][]): RosterState {
  return normalizeRoster(state(rows.length, { phase: "setup", currentRound: 0,
    entityStates: rows.map(([templateId, score], instanceId) =>
      entity({ templateId, instanceId, initiative: score ?? 0, initiativeEntered: score !== null })) }));
}

function resolve(from: RosterState, request: MembershipRequest) {
  const result = resolveMembership(from, request, facts);
  if ("refusal" in result) throw new Error(result.refusal);
  return result;
}
const scores = (at: RosterState) => at.entityStates.map(member => member.initiativeEntered ? member.initiative : null);
const share = (memberIds: number[], extra: Partial<Extract<MembershipRequest, { type: "group" }>> = {}): MembershipRequest =>
  ({ type: "group", memberIds, name: "Patrol", rollerId: memberIds[0], ...extra });

test("a captain and three scouts keep the 0 the GM picks, and roll as the chosen scout even after that scout leaves", () => {
  const start = board([CAPTAIN, 0], [SCOUT, 7], [SCOUT, 11], [SCOUT, null]);
  const options = modifierOptions(start, [0, 1, 2, 3], facts);
  expect(options.map(({ name, modifier, rollerId }) => [name, modifier, rollerId])).toEqual([["Captain", 2, 0], ["Scout", 3, 1]]);
  expect(modifiersDiffer(options)).toBe(true);
  expect(resolveMembership(start, share([0, 1, 2, 3]), facts)).toEqual({ refusal: "chooseScore" });
  expect(resolveMembership(start, share([0, 1, 2, 3], { initiative: 9 }), facts)).toEqual({ refusal: "score" });
  expect(scores(resolve(start, share([0, 1, 2, 3], { initiative: null })).board)).toEqual([null, null, null, null]);

  const shared = resolve(start, share([0, 1, 2, 3], { rollerId: 1, initiative: 0 })).board;
  expect(scores(shared)).toEqual([0, 0, 0, 0]);
  const moved = resolve(shared, { type: "split", memberIds: [1] }).board;
  expect(scores(moved)).toEqual([0, null, 0, 0]);
  expect(moved.roster.groups[0]).toMatchObject({ memberIds: [0, 2, 3], rollerId: 2, name: "Patrol" });
  expect(rollingModifier(moved, moved.roster.groups[0], facts)?.modifier).toBe(3);
});

test("scouts split off together start blank, take the destination's total on a join, and the last one behind keeps its score", () => {
  let at = resolve(board([SCOUT, 14], [SCOUT, 14], [SCOUT, 14], [SCOUT, 7], [SCOUT, 7]), share([0, 1, 2])).board;
  at.entityStates[1].privateLabel = "Lookout";
  at = applyRosterChange(at, { type: "editGroup", groupId: 1, credit: "individual" })!;
  at = resolve(at, share([3, 4], { name: "B" })).board;
  const before = structuredClone(at);

  const split = resolve(at, share([1, 2], { name: "C" })).board;
  expect(scores(split)).toEqual([14, null, null, 7, 7]);
  expect(split.roster.groups.find(group => group.name === "C")).toMatchObject({ initiativeEntered: false, credit: "individual" });
  expect(split.roster.groups[0]).toMatchObject({ id: 1, memberIds: [0], name: "Patrol", initiative: 14 });

  const joined = resolve(split, { type: "join", groupId: 2, memberIds: [1, 2] }).board;
  expect(scores(joined)).toEqual([14, 7, 7, 7, 7]);
  expect(joined.roster.groups.map(group => group.memberIds)).toEqual([[0], [3, 4, 1, 2]]);
  const kept = (from: RosterState) => from.entityStates.map(({ initiative: _i, initiativeEntered: _e, ...rest }) => rest);
  expect(kept(joined)).toEqual(kept(before));
});

test("a player character without a result leaves the turn blank whichever way a companion joins it, and an entered result stands", () => {
  const rows = [[PC, null], [COMPANION, 16], [COMPANION, 16]] as const;
  expect(scores(resolve(board(...rows.map(row => [...row] as [number, number | null])), share([0, 1])).board)).toEqual([null, null, 16]);
  const companions = resolve(board([PC, null], [COMPANION, 16], [COMPANION, 16]), share([1, 2])).board;
  const joined = resolve(companions, { type: "join", groupId: 1, memberIds: [0] }).board;
  expect(scores(joined)).toEqual([null, null, null]);
  expect(modifierOptions(joined, [0, 1, 2], facts)).toEqual([]);

  const zero = resolve(board([PC, 0], [COMPANION, 16], [COMPANION, 16]), share([1, 2])).board;
  const table = resolve(zero, { type: "join", groupId: 1, memberIds: [0] }).board;
  expect(scores(table)).toEqual([0, 0, 0]);
  // The player keeps the result when it leaves again. A companion starts over.
  expect(scores(resolve(table, { type: "split", memberIds: [0, 1] }).board)).toEqual([0, null, 0]);
});

test("two entered player totals need a choice whichever turn is joined, and one keeps standing beside a blank player", () => {
  // Mira on 0 is alone. A second player and a companion share 12.
  const apart = board([PC, 0], [PC, 12], [COMPANION, 12]);
  const escort = resolve(apart, share([1, 2], { name: "Escort" })).board;
  const join: MembershipRequest = { type: "join", groupId: 1, memberIds: [0] };
  expect(resolveMembership(escort, join, facts)).toEqual({ refusal: "chooseScore" });
  expect(scores(resolve(escort, { ...join, initiative: 0 }).board)).toEqual([0, 0, 0]);
  expect(scores(resolve(escort, { ...join, initiative: null }).board)).toEqual([null, null, null]);
  const both = resolve(resolve(board([PC, 0], [COMPANION, 0], [PC, 12], [COMPANION, 12]), share([0, 1])).board, share([2, 3], { name: "B" })).board;
  for (const [groupId, memberIds] of [[1, [2, 3]], [2, [0, 1]]] as [number, number[]][]) {
    expect(resolveMembership(both, { type: "join", groupId, memberIds }, facts)).toEqual({ refusal: "chooseScore" });
  }
  const blank = resolve(board([PC, 0], [PC, null], [COMPANION, 16]), share([1, 2])).board;
  expect(scores(resolve(blank, join).board)).toEqual([0, 0, 0]);
});

test("a departed representative gives way to its own copy, then to a creature that can roll, and never to one that cannot", () => {
  const STATUE = 5;
  const known: SharingFacts = new Map([...facts, [STATUE, fact("Statue", null)]]);
  const start = resolveMembership(board([CAPTAIN, null], [STATUE, null], [SCOUT, null]), share([0, 1, 2]), known);
  if ("refusal" in start) throw new Error(start.refusal);
  const split = resolveMembership(start.board, { type: "split", memberIds: [0] }, known);
  if ("refusal" in split) throw new Error(split.refusal);
  expect(split.board.roster.groups[0].rollerId).toBe(2);
  expect(rollingModifier(split.board, split.board.roster.groups[0], known)?.modifier).toBe(3);
  const last = resolveMembership(split.board, { type: "split", memberIds: [2] }, known);
  expect("changes" in last && last.changes.some(change => change.type === "editGroup")).toBe(false);
});

test("the recorded changes replay to the resolved board, and changes recorded before these rules keep their own result", () => {
  const start = board([CAPTAIN, 5], [SCOUT, 9], [SCOUT, 9]);
  const { changes, board: resolved } = resolve(start, share([0, 1, 2], { rollerId: 1, initiative: 5 }));
  const replay = (from: RosterState, list: ResolvedRosterChange[]) => list.reduce((at, change) => applyRosterChange(at, change)!, from);
  expect(replay(start, changes)).toEqual(resolved);
  expect(changes.some(change => change.type === "group" && "initiative" in change)).toBe(false);

  const old = replay(start, [share([0, 1, 2], { rollerId: 1 }) as ResolvedRosterChange, { type: "split", memberIds: [1] }]);
  expect(scores(old)).toEqual([9, 9, 9]);
  expect(old.roster.groups[0].rollerId).toBe(0);
});

test("a combatant in reserve, or with a second turn of its own, cannot share an opening turn", () => {
  const twice = withExtraTurn(board([SCOUT, null], [SCOUT, null]), 0, 5);
  expect(resolveMembership(twice, share([0, 1]), facts)).toEqual({ refusal: "unavailable" });
  const start = applyRosterChange(board([SCOUT, null], [SCOUT, null]), { type: "park", memberIds: [1] })!;
  expect(resolveMembership(start, share([0, 1]), facts)).toEqual({ refusal: "unavailable" });
});

test("namesakes from two sources stay two choices that show where each comes from", () => {
  const namesakes: SharingFacts = new Map([[1, fact("Medusa", 15)], [2, fact("Medusa", 17, "creature", "MOT")], [5, fact("Statue", null)]]);
  const options = modifierOptions(board([5, null], [1, null], [2, null]), [0, 1, 2], namesakes);
  expect(options.map(({ source, modifier }) => [source, modifier])).toEqual([["MM", 2], ["MOT", 3]]);
});

test("a new shared turn takes the creature's name and then the next free letter, and a mixed one the next number", () => {
  const named = (...names: string[]) => names.map(name => ({ name }));
  expect(defaultGroupName([], [2, 2], facts)).toBe("Scout");
  expect(defaultGroupName(named("Scout"), [2, 2], facts)).toBe("Scout B");
  expect(defaultGroupName(named("Scout A", "Scout D", "Scouting party"), [2], facts)).toBe("Scout E");
  expect(defaultGroupName(named("Scout Z"), [2], facts)).toBe("Scout AA");
  expect(defaultGroupName(named("Group 3", "Scout"), [1, 2], facts)).toBe("Group 4");
});
