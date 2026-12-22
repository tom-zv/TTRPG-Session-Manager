import { expect, test } from "vitest";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { normalizeDnD5eEncounterState as normalize } from "../normalizeEncounterState.js";
import { entity, orderTurns, state, withExtraTurn, withoutExtraTurn } from "../testSupport.js";
import { openingTurns } from "./openingOrder.js";
import { restoreCombat } from "./restore.js";
import { applyRosterChange } from "./roster.js";
import type { RosterEdit } from "./rosterRequest.js";
import type { RosterState } from "./rosterTypes.js";
import { scheduledBoundaries } from "./timing.js";
import { advanceTurn, currentSlot, turnOccurrence, turnSlots, turnStatus, turnToken } from "./turnSlots.js";

type Score = number | null;
const setup = (...scores: Score[]) => normalize(state(scores.length, {
  phase: "setup", currentRound: 0,
  entityStates: scores.map((score, instanceId) => entity({
    instanceId, templateId: 100 + instanceId, initiative: score ?? 0, initiativeEntered: score !== null })),
}));
const reload = (board: RosterState) => normalize(JSON.parse(JSON.stringify(board)));
const ids = (board: RosterState) => turnSlots(board).map(slot => slot.id);
const acting = (board: RosterState) => [board.currentRound, currentSlot(board)?.id];
function start(board: RosterState, blanksLast = true) {
  const next = structuredClone(board);
  DnD5eEventProcessor.applyEvent(next, { type: "startCombat", values: blanksLast ? { blanksLast: true } : {} });
  return reload(next);
}
/** Every step goes through the grant, the replayed event and a reload, which must agree. */
function next(board: RosterState) {
  const token = turnToken(board, "run")!;
  const accepted = advanceTurn(board, "run", token)!;
  const replayed = structuredClone(board);
  DnD5eEventProcessor.applyEvent(replayed, { type: "nextTurn", values: {} });
  expect(replayed).toEqual(accepted.state);
  expect(reload(accepted.state)).toEqual(accepted.state);
  expect(advanceTurn(accepted.state, "run", token)).toBeNull();
  return accepted.state;
}

test("one combatant takes both of its turns each round while the roster lists it once", () => {
  let board = start(withExtraTurn(setup(22, 17, 8), 0, 12));
  expect(board.initiativeOrder).toEqual([0, 1, 2]);
  expect(board.entityStates).toHaveLength(3);
  expect(ids(board)).toEqual(["actor:0", "actor:1", "extra:0", "actor:2"]);
  const seen = new Set<number>();
  for (const turn of [[1, "actor:0"], [1, "actor:1"], [1, "extra:0"], [1, "actor:2"], [2, "actor:0"], [2, "actor:1"], [2, "extra:0"]]) {
    expect(acting(board)).toEqual(turn);
    const { id, reached, slot } = turnOccurrence(board)!;
    expect(reached).toBe(slot.initiative);
    expect(seen.has(id!)).toBe(false);
    seen.add(id!);
    board = next(board);
  }
});

test("positions report what is pending and what is spent, apart for the two turns of one actor", () => {
  let board = next(start(withExtraTurn(setup(22, 17, 8), 0, 12)));
  const status = () => ids(board).map(id => turnStatus(board, id));
  expect(status()).toEqual(["spent", "current", "waiting", "waiting"]);
  board = applyRosterChange(next(board), { type: "initiative", instanceId: 0, initiative: 3 })!;
  expect(ids(board)).toEqual(["actor:1", "extra:0", "actor:2", "actor:0"]);
  expect(status()).toEqual(["spent", "current", "waiting", "spent"]);
});

test("back-to-back turns of one actor each need their own grant", () => {
  const board = start(withExtraTurn(setup(22, 8), 0, 22));
  const main = turnToken(board, "run")!;
  const second = next(board);
  expect(acting(second)).toEqual([1, "extra:0"]);
  const fresh = turnToken(second, "run")!;
  expect(advanceTurn(second, "run", { ...main, turnGeneration: fresh.turnGeneration })).toBeNull();
  expect(scheduledBoundaries(board, { type: "advance" }).map(event => event.slot.id)).toEqual(["actor:0", "extra:0"]);
  expect(acting(next(second))).toEqual([1, "actor:1"]);
});

test("an extra turn can open the round, and a reaction refreshes at the start of either turn", () => {
  let board = start(withExtraTurn(setup(12, 15), 0, 18));
  expect(acting(board)).toEqual([1, "extra:0"]);
  const spend = () => {
    board = { ...board, entityStates: board.entityStates.map(row => ({ ...row, reactionUsed: true })) };
  };
  spend();
  board = next(board);
  expect(board.entityStates[0].reactionUsed).toBe(true);
  board = next(board);
  expect(acting(board)).toEqual([1, "actor:0"]);
  expect(board.entityStates[0].reactionUsed).toBe(false);
  spend();
  board = next(board);
  expect(acting(board)).toEqual([2, "extra:0"]);
  expect(board.entityStates[0].reactionUsed).toBe(false);
});

// P05 case 1549, keyed by position so main and extra of one actor can swap.
test("a deliberate tie order holds for whole positions through Start, edits, inserts and a reload", () => {
  const board = withExtraTurn(setup(12, 12, 12), 0, 12);
  expect(ids(board)).toEqual(["actor:0", "actor:1", "actor:2", "extra:0"]);
  const reversed = orderTurns(board, ["extra:0", "actor:2", "actor:0", "actor:1"]);
  expect(ids(reload(reversed))).toEqual(["extra:0", "actor:2", "actor:0", "actor:1"]);
  let live = start(reversed);
  expect(ids(live)).toEqual(["extra:0", "actor:2", "actor:0", "actor:1"]);
  live = applyRosterChange(next(live), { type: "edit", instanceId: 1, displayName: "Elara" })!;
  live = applyRosterChange(live, { type: "initiative", instanceId: 1, initiative: 14 })!;
  expect(ids(live)).toEqual(["actor:1", "extra:0", "actor:2", "actor:0"]);
  expect(acting(live)).toEqual([1, "actor:2"]);
  expect(turnStatus(live, "extra:0")).toBe("spent");
  live = next(live);
  expect(acting(live)).toEqual([1, "actor:1"]);
  expect(acting(next(live))).toEqual([1, "actor:0"]);
});

test("a blank extra turn follows a negative total after Start and sorts as zero in an older run", () => {
  const board = withExtraTurn(setup(5, -1), 0, null);
  expect(openingTurns(board).map(turn => turn.slot.id)).toEqual(["actor:0", "actor:1", "extra:0"]);
  const live = next(next(start(board)));
  expect(acting(live)).toEqual([1, "extra:0"]);
  expect(turnOccurrence(live)?.reached).toBeNull();
  expect(ids(start(board, false))).toEqual(["actor:0", "extra:0", "actor:1"]);
});

test("a blank arrival still acts this round when the interrupted negative turn has left", () => {
  let board = start(setup(10, -1, 30, null));
  for (const id of [2, 3]) board = applyRosterChange(board, { type: "park", memberIds: [id] })!;
  while (currentSlot(board)?.id !== "actor:1") board = next(board);
  board = applyRosterChange(board, { type: "deploy", memberIds: [2], timing: "actNext", hidden: false })!;
  board = next(board);
  expect(turnOccurrence(board)?.reached).toBe(-1);
  board = applyRosterChange(board, { type: "bury", instanceId: 1 })!;
  board = applyRosterChange(board, { type: "deploy", memberIds: [3], timing: "normal", hidden: false })!;
  const round = board.currentRound;
  expect(acting(next(reload(board)))).toEqual([round, "actor:3"]);
});

test("an extra turn added at 17 acts this round at 12, and one added at 8 waits", () => {
  let board = next(start(setup(22, 17, 8)));
  const early = withExtraTurn(board, 0, 12);
  expect(turnToken(early, "run")).toEqual(turnToken(board, "run"));
  expect(turnOccurrence(early)?.id).toBe(turnOccurrence(board)?.id);
  expect(acting(next(early))).toEqual([1, "extra:0"]);
  board = withExtraTurn(next(board), 0, 12);
  expect(turnStatus(board, "extra:0")).toBe("spent");
  board = next(board);
  expect(acting(board)).toEqual([2, "actor:0"]);
  expect(acting(next(next(board)))).toEqual([2, "extra:0"]);
});

test("losing the acting extra turn hands over to the same actor's main turn, not back into it", () => {
  const board = start(withExtraTurn(setup(12, 5), 0, 18));
  const token = turnToken(board, "run")!;
  const after = withoutExtraTurn(board, 0);
  expect(acting(after)).toEqual([1, "actor:0"]);
  expect(advanceTurn(after, "run", token)).toBeNull();
  expect(turnOccurrence(after)?.id).toBe(after.turnGeneration);
  expect(scheduledBoundaries(board, { type: "roster", after }).map(event => [event.slot.id, event.boundary]))
    .toEqual([["extra:0", "end"], ["actor:0", "start"]]);
  // Dropping one that is not acting ends nothing.
  const waiting = next(board);
  expect(scheduledBoundaries(waiting, { type: "roster", after: withoutExtraTurn(waiting, 0) })).toEqual([]);
});

test("an insert keeps the reached count and the actor's later turn, and the queue tail then wraps once", () => {
  let board = start(withExtraTurn(setup(22, 17, 25), 0, 12));
  board = applyRosterChange(board, { type: "park", memberIds: [2] })!;
  board = next(board);
  board = applyRosterChange(reload(board), { type: "deploy", memberIds: [2], timing: "actNext", hidden: false })!;
  if (acting(board)[1] !== "actor:1") throw new Error("Expected 17 to act");
  board = next(board);
  expect([...acting(board), turnOccurrence(board)?.reached]).toEqual([1, "actor:2", 17]);
  board = next(board);
  expect([...acting(board), turnOccurrence(board)?.reached]).toEqual([1, "extra:0", 12]);
  expect(acting(next(board))).toEqual([2, "actor:2"]);
});

test("someone with two turns cannot share, join or be queued, and keeps both through reserve and the grave", () => {
  const board = start(withExtraTurn(setup(22, 17, 8), 0, 12));
  expect(applyRosterChange(board, { type: "group", name: "Pair", memberIds: [0, 1], rollerId: 0 })).toBeNull();
  const grouped = applyRosterChange(board, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })!;
  expect(applyRosterChange(grouped, { type: "join", groupId: 1, memberIds: [0] })).toBeNull();
  const parked = applyRosterChange(board, { type: "park", memberIds: [0] })!;
  expect(ids(parked)).toEqual(["actor:1", "actor:2"]);
  expect(applyRosterChange(parked, { type: "deploy", memberIds: [0], timing: "actNext", hidden: false })).toBeNull();
  const back = applyRosterChange(reload(parked), { type: "deploy", memberIds: [0], timing: "normal", hidden: false })!;
  expect(ids(back)).toEqual(["actor:0", "actor:1", "extra:0", "actor:2"]);
  expect(ids(back).map(id => turnStatus(back, id))).toEqual(["spent", "current", "waiting", "waiting"]);
  const buried = applyRosterChange(board, { type: "bury", instanceId: 0 })!;
  expect([ids(buried), acting(buried)]).toEqual([["actor:1", "actor:2"], [1, "actor:1"]]);
  expect(applyRosterChange(buried, { type: "remove", instanceId: 0 })!.roster.extraTurns).toBeUndefined();
});

const bury = (board: RosterState, instanceId: number) => reload(applyRosterChange(board, { type: "bury", instanceId })!);
const restore = (board: RosterState, instanceId: number) => reload(applyRosterChange(board, { type: "restore", instanceId })!);
const score = (board: RosterState, instanceId: number, initiative: Score) =>
  reload(applyRosterChange(board, { type: "initiative", instanceId, initiative })!);
/** Every turn from now until the round ends. */
function restOfRound(board: RosterState) {
  const round = board.currentRound;
  const turns = [];
  for (let live = board; live.currentRound === round; live = next(live)) turns.push(currentSlot(live)!.id);
  return turns;
}

test.each(["bury", "park"] as const)("losing the acting member to %s refreshes whoever takes over, and nobody else", type => {
  let board = next(start(withExtraTurn(setup(22, 17, 8), 0, 12)));
  board = { ...board, entityStates: board.entityStates.map(row => ({ ...row, reactionUsed: true })) };
  const used = (state: RosterState) => state.entityStates.map(row => row.reactionUsed);
  const leave = (instanceId: number) =>
    applyRosterChange(board, type === "bury" ? { type, instanceId } : { type, memberIds: [instanceId] })!;
  expect(acting(leave(1))).toEqual([1, "extra:0"]);
  expect(used(leave(1))).toEqual([false, true, true]);
  expect(used(leave(2))).toEqual([true, true, true]);
});

test("a shared turn that loses one member, or a passed dead turn, refreshes nobody", () => {
  let board = start(setup(22, 17, 17, 8));
  board = next(applyRosterChange(board, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })!);
  board = { ...board, entityStates: board.entityStates.map(row => ({ ...row, reactionUsed: true })) };
  board = bury(board, 1);
  expect(acting(board)).toEqual([1, "group:1"]);
  board = restore(board, 1);
  expect(board.entityStates.every(row => row.reactionUsed)).toBe(true);
});

test("a turn already taken is not given back by the grave, whatever its score, and an untaken one is", () => {
  let board = next(start(withExtraTurn(setup(22, 17, 8), 0, 12)));
  board = score(board, 0, 10);
  const back = restore(bury(board, 0), 0);
  expect(restOfRound(back)).toEqual(["actor:1", "extra:0", "actor:2"]);
  // Next round it has both again.
  let later = back;
  while (later.currentRound === 1) later = next(later);
  expect(restOfRound(later)).toEqual(["actor:1", "extra:0", "actor:0", "actor:2"]);
  // Once the round has passed 12, a return comes too late for it.
  expect(restOfRound(restore(next(bury(board, 0)), 0))).toEqual(["actor:2"]);
});

test("someone who acted first in a tie and returns behind the acting one waits for the next round", () => {
  for (const extra of [null, 5]) {
    const table = setup(17, 17, 8);
    const board = next(start(extra === null ? table : withExtraTurn(table, 0, extra)));
    const parked = reload(applyRosterChange(board, { type: "park", memberIds: [0] })!);
    const deployed = applyRosterChange(parked, { type: "deploy", memberIds: [0], timing: "normal", hidden: false })!;
    for (const back of [restore(bury(board, 0), 0), deployed]) {
      expect(ids(back).slice(0, 2)).toEqual(["actor:1", "actor:0"]);
      expect(restOfRound(back)).toEqual(["actor:1", "actor:2", ...(extra === null ? [] : ["extra:0"])]);
    }
  }
});

test("a group that acted does not act again for a member who died before its turn", () => {
  let board = start(setup(22, 17, 17, 17, 8));
  board = applyRosterChange(board, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })!;
  board = next(bury(board, 1));
  expect(acting(board)).toEqual([1, "group:1"]);
  board = restore(bury(board, 2), 1);
  expect(ids(board).slice(1, 3)).toEqual(["actor:3", "group:1"]);
  expect(restOfRound(board)).toEqual(["actor:3", "actor:4"]);
});

test("the last combatant returning to an empty fight takes its other turn, not the one it took", () => {
  const board = start(withExtraTurn(setup(22), 0, 12));
  const back = restore(bury(board, 0), 0);
  expect(restOfRound(back)).toEqual(["extra:0"]);
  expect(turnOccurrence(back)).toMatchObject({ reached: 12, round: 1 });
  // Both are taken now, so the next return opens the next round.
  const again = restore(reload(bury(back, 0)), 0);
  expect(turnOccurrence(again)).toMatchObject({ slot: { id: "actor:0" }, reached: 22, round: 2 });
  expect(restOfRound(again)).toEqual(["actor:0", "extra:0"]);
});

test("an emptied fight resumes at a turn it still owes the one who returns, and otherwise opens the next round", () => {
  // The round reached 8, so the second turn at 12 is gone.
  let board = next(start(withExtraTurn(setup(22, 17, 8), 0, 12)));
  for (const id of [0, 1]) board = bury(board, id);
  expect(acting(board)).toEqual([1, "actor:2"]);
  board = bury(board, 2);
  expect(acting(board)).toEqual([1, undefined]);
  expect(turnOccurrence(restore(board, 0))).toMatchObject({ slot: { id: "actor:0" }, reached: 22, round: 2 });
  expect(restOfRound(restore(board, 0))).toEqual(["actor:0", "extra:0"]);
  // Emptied while 17 acted, it still owes 12 and 8.
  board = next(start(withExtraTurn(setup(22, 17, 8), 0, 12)));
  for (const id of [2, 0, 1]) board = bury(board, id);
  expect(restOfRound(restore(board, 0))).toEqual(["extra:0"]);
  expect(restOfRound(restore(restore(board, 2), 0))).toEqual(["actor:2"]);
  expect(acting(restore(board, 1))).toEqual([2, "actor:1"]);
});

test.each([[0, ["actor:1", "extra:0"]], [1, ["actor:0", "actor:1", "extra:1"]]] as const)(
  "combatant %i of a 17 tie, buried at 22 and back once the other acts, is owed only what followed", (dead, rest) => {
  const board = start(withExtraTurn(setup(17, 17, 22), dead, 12));
  expect(acting(board)).toEqual([1, "actor:2"]);
  expect(restOfRound(restore(next(bury(board, dead)), dead))).toEqual(rest);
});

test.each([[[1, 2]], [[2, 1]]])("two tied members buried in the order %j before their turn each act once, however they return", order => {
  const buried = order.reduce((board, id) => bury(board, id), start(setup(22, 17, 17, 8)));
  // The second returns only once the first acts.
  const late = restore(next(restore(buried, 1)), 2);
  expect([acting(late), restOfRound(late)]).toEqual([[1, "actor:1"], ["actor:1", "actor:2", "actor:3"]]);
  for (const back of [[1, 2], [2, 1]]) {
    const both = back.reduce((board, id) => restore(board, id), buried);
    expect(restOfRound(both).sort()).toEqual(["actor:0", "actor:1", "actor:2", "actor:3"]);
  }
});

test("a dead group mate does not hold a place ahead of its own group", () => {
  let board = start(setup(22, 17, 17, 8));
  board = applyRosterChange(board, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })!;
  board = next(bury(board, 1));
  for (const id of [3, 0, 2]) board = bury(board, id);
  // The pair took its turn at 17, so neither is owed one.
  for (const id of [1, 2]) expect(acting(restore(board, id))).toEqual([2, "group:1"]);
});

test("a member removed for good leaves no place behind in an emptied fight", () => {
  const board = reload(applyRosterChange(bury(start(setup(22)), 0), { type: "remove", instanceId: 0 })!);
  expect(board.roster.schedule.away).toBeUndefined();
});

test("the count never rises within a round when a waiting or acting turn is rescored", () => {
  let board = next(start(setup(22, 14, 8, 5)));
  board = score(board, 2, 19);
  const reached = [];
  for (; board.currentRound === 1; board = next(board)) reached.push([currentSlot(board)!.id, turnOccurrence(board)!.reached]);
  expect(reached).toEqual([["actor:1", 14], ["actor:2", 14], ["actor:3", 5]]);
  // In the tail nobody has a count, and a late score does not bring one back.
  let tail = start(setup(5, null, null));
  tail = score(next(tail), 2, 9);
  expect([acting(next(tail)), turnOccurrence(next(tail))!.reached]).toEqual([[1, "actor:2"], null]);
});

test("an arrival acts this round only below the count reached, not below the acting turn's new score", () => {
  // 5 never held a place in the 22 tie. 4 did, behind the acting turn, and is still owed it.
  let board = start(applyRosterChange(setup(22, 17, 6, 19, 22, 22), { type: "park", memberIds: [5] })!);
  for (const id of [3, 4]) board = applyRosterChange(board, { type: "park", memberIds: [id] })!;
  board = score(board, 0, 11);
  for (const [id, waits] of [[3, true], [4, true], [5, false]] as const) {
    const after = applyRosterChange(board, { type: "deploy", memberIds: [id], timing: "normal", hidden: false })!;
    expect(turnStatus(after, `actor:${id}`)).toBe(waits ? "waiting" : "spent");
  }
});

test("score edits, a new roller and a changed grant keep the occurrence", () => {
  let board = start(withExtraTurn(setup(22, 17, 17), 0, 12));
  board = applyRosterChange(board, { type: "group", name: "Pair", memberIds: [1, 2], rollerId: 1 })!;
  board = next(board);
  const before = turnOccurrence(board)!;
  const changes: RosterEdit[] = [{ type: "initiative", instanceId: 1, initiative: 4 },
    { type: "editGroup", groupId: 1, rollerId: 2 }, { type: "edit", instanceId: 2, hidden: true },
    { type: "split", memberIds: [2] }];
  for (const change of changes) {
    board = applyRosterChange(board, change)!;
    expect(turnOccurrence(board)).toMatchObject({ id: before.id, reached: 17, round: 1 });
  }
  expect(board.turnGeneration).toBeGreaterThan(before.id!);
});

test("Undo returns the earlier occurrence without its grant, and a fresh advance starts another", () => {
  const board = next(start(withExtraTurn(setup(22, 22, 8), 0, 12)));
  const token = turnToken(board, "run")!;
  const advanced = next(board);
  const slice = ({ currentRound, currentTurn, roster }: RosterState) => ({ currentRound, currentTurn, roster });
  const steps = [[{ scope: "board" as const, before: slice(board), after: slice(advanced) }]];
  const undone = restoreCombat(advanced, { direction: "before", steps, advanceTurn: true }) as RosterState;
  expect(turnOccurrence(undone)).toEqual(turnOccurrence(board));
  expect(advanceTurn(undone, "run", token)).toBeNull();
  const again = next(undone);
  expect(turnOccurrence(again)!.id).toBeGreaterThan(turnOccurrence(advanced)!.id!);
  const redone = restoreCombat(undone, { direction: "after", steps, advanceTurn: true }) as RosterState;
  expect(turnOccurrence(redone)).toEqual(turnOccurrence(advanced));
});

test("Reset keeps the second turn, clears its score and forgets the occurrence", () => {
  const board = start(withExtraTurn(setup(12, 15), 0, 18));
  const reset = structuredClone(board);
  DnD5eEventProcessor.applyEvent(reset, { type: "resetEncounter", values: {} });
  expect(reset.roster.extraTurns).toMatchObject([{ instanceId: 0, initiative: 0, initiativeEntered: false }]);
  expect(reset.roster.schedule).toEqual({ actNext: [], remaining: [] });
  expect(currentSlot(reset)).toBeUndefined();
});

test("a fight saved before occurrences loads unchanged and gains one only at its next real turn", () => {
  // As stored by the previous release, during an Act next insert.
  const saved = { ...state(3), currentTurn: 2, turnGeneration: 4, entityStates: state(3).entityStates.map(row => ({
    ...row, copyNumber: 1, affiliation: "enemy" as const, initiativeEntered: true, inReserve: false })),
    roster: { version: 1 as const, groups: [], nextGroupId: 1, lastCopyNumber: { 100: 1, 101: 1, 102: 1 },
      schedule: { actNext: [], remaining: ["actor:1" as const], interrupted: { id: "actor:0" as const, initiative: 20 } } } };
  const board = normalize(structuredClone(saved));
  expect(board).toMatchObject(saved);
  expect(board.roster).toEqual(saved.roster);
  expect(turnOccurrence(board)).toMatchObject({ id: null, reached: 20, slot: { id: "actor:2" } });
  const hidden = applyRosterChange(board, { type: "edit", instanceId: 2, hidden: true })!;
  expect(hidden.roster.schedule.occurrence).toBeUndefined();
  const after = next(board);
  expect(turnOccurrence(after)).toMatchObject({ id: 5, reached: 19, slot: { id: "actor:1" } });
  expect(after).toMatchObject({ currentRound: 1, turnGeneration: 5 });
});

test("a damaged second turn is dropped on load without touching anyone's main turn", () => {
  const board = start(setup(20, 10));
  const extra = { instanceId: 0, initiative: 5, initiativeEntered: true };
  board.roster.extraTurns = [extra, extra, { ...extra, instanceId: 9 }];
  expect(ids(reload(board))).toEqual(["actor:0", "actor:1", "extra:0"]);
  board.roster.groups = [{ id: 1, name: "Pair", memberIds: [0], rollerId: 0, initiative: 20, initiativeEntered: true }];
  expect(reload(board).roster.extraTurns).toBeUndefined();
});
