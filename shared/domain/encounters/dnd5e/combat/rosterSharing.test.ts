import { expect, test } from "vitest";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { entity, state, withExtraTurn } from "../testSupport.js";
import { applyRosterChange, normalizeRoster } from "./roster.js";
import type { ResolvedRosterChange } from "./rosterRequest.js";
import {
  conflictText, defaultGroupName, modifierOptions, modifiersDiffer, resolveMembership, rollingModifier,
  type MembershipRequest, type SharingFacts,
} from "./rosterSharing.js";
import type { RosterState, SlotId } from "./rosterTypes.js";
import { currentSlot, replayTurn, turnSlots, turnStatus } from "./turnSlots.js";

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

/** The same rows in a running fight, on the first turn. */
function fight(...rows: [templateId: number, score: number | null][]): RosterState {
  const at = board(...rows);
  DnD5eEventProcessor.applyEvent(at, { type: "startCombat", values: { blanksLast: true } });
  return at;
}
const advance = (from: RosterState, turns: number): RosterState => turns ? advance(replayTurn(from)!.state, turns - 1) : from;
const apply = (from: RosterState, ...changes: ResolvedRosterChange[]) => changes.reduce((at, change) => applyRosterChange(at, change)!, from);
const places = (at: RosterState) => turnSlots(at).map(slot => slot.id);
/** Everyone who takes any part of a turn from now to the end of the round. */
function acting(at: RosterState) {
  const members = new Set<number>();
  for (let live = at; live.currentRound === at.currentRound; live = advance(live, 1)) for (const id of currentSlot(live)!.memberIds) members.add(id);
  return [...members].sort();
}

test("in play members change turns only while every turn involved waits or all have finished, and nobody gains or loses one", () => {
  const start = apply(fight([SCOUT, 20], [SCOUT, 18], [SCOUT, 14], [SCOUT, 14], [SCOUT, 7], [SCOUT, 7], [SCOUT, 5]),
    { type: "group", memberIds: [2, 3], name: "A", rollerId: 2 }, { type: "group", memberIds: [4, 5], name: "B", rollerId: 4 });
  const boards: RosterState[] = [];
  for (let at = start; at.currentRound === 1; at = advance(at, 1)) {
    boards.push(at);
    // Someone who already went is queued to act next.
    if (currentSlot(at)!.id !== "actor:0") boards.push(apply(at, { type: "park", memberIds: [0] }, { type: "deploy", memberIds: [0], hidden: false, timing: "actNext" }));
  }
  const ids = [0, 1, 2, 3, 4, 5, 6];
  const requests: MembershipRequest[] = [...ids.flatMap(a => ids.filter(b => b > a).map(b => share([a, b]))),
    ...ids.flatMap(id => [1, 2].map(groupId => ({ type: "join" as const, groupId, memberIds: [id] }))),
    ...[2, 3, 4, 5].map(id => ({ type: "split" as const, memberIds: [id] })), { type: "split", memberIds: [2, 3] }];
  const seen = { acting: 0, queued: 0, mixed: 0, moved: 0 };
  for (const at of boards) for (const request of requests) {
    const touched = turnSlots(at).filter(slot => slot.memberIds.some(id => request.memberIds.includes(id)) ||
      request.type === "join" && slot.id === `group:${request.groupId}`).map(slot => turnStatus(at, slot.id));
    const free = touched.every(status => status === "waiting") || touched.every(status => status === "spent");
    const before = structuredClone(at);
    const result = resolveMembership(at, request, facts);
    expect(at).toEqual(before);
    const conflict = "conflict" in result ? result.conflict.kind : undefined;
    const board = "board" in result ? result.board : at;
    expect(!conflict).toBe(free);
    expect(acting(board)).toEqual(acting(at));
    expect("changes" in result ? apply(at, ...result.changes) : at).toEqual(board);
    seen[conflict ?? "moved"]++;
  }
  for (const count of Object.values(seen)) expect(count).toBeGreaterThan(0);
});

test("scouts sent from 14 to 7 act at 7 this round, and a refusal says who acts, waits or is queued", () => {
  // Watch 18, Scout A 14, Rook 10, Scout B 7, Sable 6.
  const start = apply(fight([CAPTAIN, 18], [SCOUT, 14], [SCOUT, 14], [SCOUT, 14], [CAPTAIN, 10], [SCOUT, 7], [SCOUT, 7], [CAPTAIN, 6]),
    { type: "group", memberIds: [1, 2, 3], name: "Scout A", rollerId: 1 }, { type: "group", memberIds: [5, 6], name: "Scout B", rollerId: 5 },
    { type: "editGroup", groupId: 1, credit: "individual" });
  const move: MembershipRequest = { type: "join", groupId: 2, memberIds: [1, 3] };
  const moved = resolve(start, move);
  expect(scores(moved.board)).toEqual([18, 7, 14, 7, 10, 7, 7, 6]);
  expect(places(moved.board)).toEqual(["actor:0", "group:1", "actor:4", "group:2", "actor:7"]);
  expect(turnStatus(moved.board, "group:2")).toBe("waiting");
  // The one who rolled for A left, so another scout does. A keeps its name and credit.
  expect(moved.board.roster.groups[0]).toMatchObject({ name: "Scout A", memberIds: [2], rollerId: 2, credit: "individual" });
  const say = (at: RosterState, request: MembershipRequest) => {
    const result = resolveMembership(at, request, facts);
    return "conflict" in result ? Object.values(conflictText(at, result.conflict, id => `#${id}`)).join(". ") : undefined;
  };
  expect(say(advance(start, 1), move)).toBe("Scout A is acting now. Finish Scout A’s turn before changing who shares it.");
  expect(say(advance(start, 2), move)).toBe("Scout A has acted and Scout B is waiting. Changing who shares these turns now would cost Scout B a turn. Try again after Scout B acts.");
  expect(say(advance(start, 3), move)).toBe("Scout B is acting now. Finish Scout B’s turn before changing who shares it.");
  expect(say(advance(start, 4), move)).toBeUndefined();
  const queued = apply(advance(start, 2), { type: "park", memberIds: [7] }, { type: "deploy", memberIds: [7], hidden: false, timing: "actNext" });
  expect(say(queued, { type: "group", memberIds: [4, 7], name: "C", rollerId: 4 })).toBe("#4 is acting now. Finish #4’s turn before changing who shares it.");
  expect(say(queued, { type: "join", groupId: 2, memberIds: [7] })).toBe("#7 is queued to act next. Try again after #7 acts.");
  // The total of a running fight is never chosen in a review.
  expect(resolveMembership(start, { ...move, initiative: 7 }, facts)).toEqual({ refusal: "score" });
});

test.each([10, 0, null])("a split keeps the score %s and stands right after its source in the tie, or in its place when nobody stays", score => {
  const start = apply(fight([CAPTAIN, 18], [CAPTAIN, score], [SCOUT, score], [SCOUT, score], [SCOUT, score], [CAPTAIN, score]),
    { type: "group", memberIds: [2, 3, 4], name: "A", rollerId: 2 });
  const order: SlotId[] = ["actor:0", "actor:1", "group:1", "actor:5"];
  expect(places(start)).toEqual(order);
  for (const at of [start, advance(start, 3)]) {
    const status = turnStatus(at, "group:1");
    const first = resolve(at, { type: "split", memberIds: [2] }).board;
    expect(places(first)).toEqual(["actor:0", "actor:1", "group:1", "actor:2", "actor:5"]);
    expect(turnStatus(first, "actor:2")).toBe(status);
    expect(scores(first)).toEqual(scores(at));
    const apart = resolve(at, { type: "split", memberIds: [4, 2, 3] }).board;
    expect(places(apart)).toEqual(["actor:0", "actor:1", "actor:2", "actor:3", "actor:4", "actor:5"]);
    const pair = resolve(at, share([2, 4], { name: "B" })).board;
    expect([places(pair), scores(pair)]).toEqual([["actor:0", "actor:1", "group:1", "group:2", "actor:5"], scores(at)]);
  }
});

test("a turn that others join in play keeps its own place in a tie, wherever they came from", () => {
  const start = apply(fight([CAPTAIN, 18], [SCOUT, 14], [CAPTAIN, 14], [SCOUT, 14], [SCOUT, 14], [SCOUT, 16]), { type: "group", memberIds: [3, 4], name: "A", rollerId: 3 });
  for (const id of [1, 5]) {
    const joined = resolve(start, { type: "join", groupId: 1, memberIds: [id] }).board;
    expect(places(joined).filter(slot => slot === "actor:2" || slot === "group:1")).toEqual(["actor:2", "group:1"]);
    expect(scores(joined)[id]).toBe(14);
  }
  // The place the GM reviewed is the one a player's result decides: whoever represents the new turn.
  const pair = resolve(start, share([1, 5], { rollerId: 1 })).board;
  expect([places(pair), scores(pair)]).toEqual([["actor:0", "group:2", "actor:2", "group:1"], [18, 14, 14, 14, 14, 14]]);
});
