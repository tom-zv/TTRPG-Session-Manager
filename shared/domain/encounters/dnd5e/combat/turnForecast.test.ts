import { expect, test } from "vitest";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { normalizeDnD5eEncounterState as normalize } from "../normalizeEncounterState.js";
import { entity, state } from "../testSupport.js";
import { changeEffects } from "./applications.js";
import { normalizeEffects } from "./legacyConditions.js";
import { placeChange, placeScore } from "./openingOrder.js";
import { applyRosterChange } from "./roster.js";
import type { RosterEdit, ScoreRequest } from "./rosterRequest.js";
import type { RosterState, SlotId } from "./rosterTypes.js";
import { clockForecast, clockMoved, firstTurn, forecastChange, positionForecast } from "./turnForecast.js";
import { currentSlot, replayTurn, turnOccurrence, turnSlots, turnStatus } from "./turnSlots.js";

type Score = number | null;
const NONE = new Map<number, { role: "creature"; dexterity: number | null }>();
const dex = (...scores: (number | null)[]) => new Map(scores.map((dexterity, i) => [100 + i, { role: "creature" as const, dexterity }]));
function start(...scores: Score[]) {
  const board = normalize(state(scores.length, { phase: "setup", currentRound: 0, entityStates: scores.map((score, instanceId) =>
    entity({ instanceId, templateId: 100 + instanceId, initiative: score ?? 0, initiativeEntered: score !== null })) }));
  DnD5eEventProcessor.applyEvent(board, { type: "startCombat", values: { blanksLast: true } });
  return board;
}
const next = (board: RosterState) => replayTurn(board)!.state;
const ids = (board: RosterState) => turnSlots(board).map(slot => slot.id);
const change = (board: RosterState, edit: RosterEdit) => applyRosterChange(board, edit)!;
const correct = (board: RosterState, edit: ScoreRequest, facts = NONE) => change(board, placeScore(board, edit, facts));
/** Turns from now to the end of the round, taken for real. */
function played(board: RosterState) {
  const turns: SlotId[] = [];
  for (let live = board; live.currentRound === board.currentRound; live = next(live)) turns.push(currentSlot(live)!.id);
  return turns;
}
/** What the forecast says of a position must be what then happens. */
function read(board: RosterState, id: SlotId) {
  const { thisRound, nextRound, tied } = positionForecast(board, id)!;
  return [thisRound.status === "after" ? `after ${thisRound.slot.id}` : thisRound.status,
    nextRound.place === "before" ? `before ${nextRound.slot.id}` : nextRound.place, tied];
}

test("at 14 a waiting 8 raised to 19 still acts, a spent 22 lowered to 8 does not, and nobody's turn changes hands", () => {
  // Captain 22, Iris 14, Scouts 8, Rook 5.
  const board = next(start(22, 14, 8, 5));
  const raised = correct(board, { type: "initiative", instanceId: 2, initiative: 19 });
  expect(read(raised, "actor:2")).toEqual(["after actor:1", "before actor:1", false]);
  expect(played(raised)).toEqual(["actor:1", "actor:2", "actor:3"]);
  const lowered = correct(board, { type: "initiative", instanceId: 0, initiative: 8 });
  expect(read(lowered, "actor:0")).toEqual(["spent", "before actor:2", true]);
  expect(played(lowered)).toEqual(["actor:1", "actor:2", "actor:3"]);
  const acting = correct(board, { type: "initiative", instanceId: 1, initiative: 2 });
  expect(read(acting, "actor:1")).toEqual(["current", "last", false]);
  for (const after of [raised, lowered, acting]) {
    expect(turnOccurrence(after)?.id).toBe(turnOccurrence(board)?.id);
    expect([after.turnGeneration, after.currentRound]).toEqual([board.turnGeneration, board.currentRound]);
    expect(after.entityStates.map(row => row.reactionUsed)).toEqual(board.entityStates.map(row => row.reactionUsed));
  }
});

test("a corrected score joins a tie by Dexterity on either side, and a deliberate order there stays", () => {
  const facts = dex(10, 14, 16, 12);
  const board = start(22, 14, 8, 5);
  expect(ids(correct(board, { type: "initiative", instanceId: 2, initiative: 14 }, facts))).toEqual(["actor:0", "actor:2", "actor:1", "actor:3"]);
  const later = correct(board, { type: "initiative", instanceId: 3, initiative: 14 }, facts);
  expect(ids(later)).toEqual(["actor:0", "actor:1", "actor:3", "actor:2"]);
  const reversed = change(later, { type: "order", positions: ["actor:0", "actor:3", "actor:1", "actor:2"] });
  // DEX 16 goes ahead of the first lower score and leaves 12 before 14 as the GM put them.
  expect(ids(correct(reversed, { type: "initiative", instanceId: 2, initiative: 14 }, facts)))
    .toEqual(["actor:0", "actor:2", "actor:3", "actor:1"]);
  // An unknown score keeps the stored order, as every record without a place does.
  expect(placeScore(board, { type: "initiative", instanceId: 2, initiative: 14 }, NONE)).not.toHaveProperty("before");
});

test("an arriving second turn at the acting count has passed ahead of it and is still to come behind it", () => {
  const board = next(start(22, 14, 8));
  const arrive = (own: number) => forecastChange(board, { type: "addTurn", instanceId: 0, initiative: 14 }, dex(own, 14, 10))!;
  expect([ids(arrive(16)), turnStatus(arrive(16), "extra:0")]).toEqual([["actor:0", "extra:0", "actor:1", "actor:2"], "spent"]);
  expect([ids(arrive(10)), turnStatus(arrive(10), "extra:0")]).toEqual([["actor:0", "actor:1", "extra:0", "actor:2"], "waiting"]);
});

test("during an inserted turn an arrival is compared with the interrupted position, and the queue stays first", () => {
  let board = change(start(22, 14, 8, 5), { type: "park", memberIds: [3] });
  board = next(board);
  board = change(board, { type: "deploy", memberIds: [3], timing: "actNext", hidden: false });
  expect(read(correct(board, { type: "initiative", instanceId: 2, initiative: 19 }), "actor:2"))
    .toEqual(["after actor:3", "before actor:1", false]);
  expect(positionForecast(board, "actor:3")!.thisRound).toEqual({ status: "next" });
  const inserted = next(board);
  expect(currentSlot(inserted)!.id).toBe("actor:3");
  const arrive = (own: number) => forecastChange(inserted, { type: "addTurn", instanceId: 0, initiative: 14 }, dex(own, 14, 10, 10))!;
  expect(turnStatus(arrive(16), "extra:0")).toBe("spent");
  expect(turnStatus(arrive(10), "extra:0")).toBe("waiting");
});

test("adding 12 at 17 brings a next-turn effect forward to it, adding it at 8 does not, and a round count never moves", () => {
  function marked(board: RosterState) {
    let effects = normalizeEffects(board);
    for (const [name, duration] of [["Frost Mark", { kind: "nextTurn", anchor: "source", boundary: "end" }],
      ["Venom", { kind: "rounds", count: 2, anchor: "source", boundary: "end" }]] as const) {
      effects = changeEffects(effects, board, { type: "apply", source: 0, targets: [{ instanceId: 1 }], preset: { name, duration } })!;
    }
    return { ...board, effects };
  }
  const second = { type: "addTurn", instanceId: 0, initiative: 12 } as const;
  const early = marked(next(start(22, 17, 8)));
  const added = forecastChange(early, second, NONE)!;
  expect(firstTurn(early, added, ["extra:0"])).toMatchObject({ slot: { id: "extra:0" }, when: "thisRound" });
  const [mark, ...others] = clockForecast(early, added, 0);
  expect(others).toEqual([]);
  expect(mark).toMatchObject({ name: "Frost Mark", before: { slot: { id: "actor:0" }, round: 2 }, after: { slot: { id: "extra:0" }, round: 1, boundary: "end" } });
  // The boundary named is the one that then ends it.
  const through = next(next(added));
  expect(currentSlot(through)!.id).toBe("actor:2");
  const late = marked(next(next(start(22, 17, 8))));
  const waits = forecastChange(late, second, NONE)!;
  expect(firstTurn(late, waits, ["extra:0"])).toMatchObject({ when: "nextRound" });
  expect(clockForecast(late, waits, 0).map(clockMoved)).toEqual([false]);
  // Removing the waiting turn puts the end back.
  const removed = change(added, { type: "removeTurn", instanceId: 0 });
  expect(clockForecast(added, removed, 0)[0]).toMatchObject({ before: { slot: { id: "extra:0" }, round: 1 }, after: { slot: { id: "actor:0" }, round: 2 } });
});

test("a removed second turn cannot be added again for a third turn this round, and returns the next", () => {
  let board = change(start(22, 17, 8), { type: "addTurn", instanceId: 0, initiative: 20 });
  board = next(board);
  expect(currentSlot(board)!.id).toBe("extra:0");
  expect(applyRosterChange(board, { type: "removeTurn", instanceId: 0 })).toBeNull();
  const taken = change(next(board), { type: "removeTurn", instanceId: 0 });
  const saved = normalize(JSON.parse(JSON.stringify(taken)));
  expect(saved).toEqual(taken);
  const again = change(saved, { type: "addTurn", instanceId: 0, initiative: 3 });
  expect(turnStatus(again, "extra:0")).toBe("spent");
  expect(played(again)).toEqual(["actor:1", "actor:2"]);
  expect(played(next(next(again)))).toEqual(["actor:0", "actor:1", "actor:2", "extra:0"]);
  // Left out until the round turns over, nothing remembers it.
  expect(next(next(taken)).roster.schedule.away).toBeUndefined();
  // One that never acted is owed again only below the count.
  const waiting = change(next(start(22, 17, 8)), { type: "addTurn", instanceId: 0, initiative: 12 });
  const back = change(change(waiting, { type: "removeTurn", instanceId: 0 }), { type: "addTurn", instanceId: 0, initiative: 12 });
  expect(played(back)).toEqual(["actor:1", "extra:0", "actor:2"]);
});

test("a shared turn, a dead combatant and someone with two turns already cannot take a second", () => {
  const board = start(22, 17, 8);
  const second = { type: "addTurn", instanceId: 0, initiative: 12 } as const;
  expect(applyRosterChange(change(board, { type: "group", name: "Patrol", memberIds: [0, 1], rollerId: 0 }), second)).toBeNull();
  expect(applyRosterChange(change(board, { type: "bury", instanceId: 0 }), second)).toBeNull();
  expect(applyRosterChange(change(board, second), second)).toBeNull();
  expect(applyRosterChange(board, { type: "removeTurn", instanceId: 0 })).toBeNull();
  expect(applyRosterChange(board, { type: "initiative", instanceId: 0, initiative: 3, extra: true })).toBeNull();
});

test("a return is forecast by its own transition: an owed turn, a passed one, or one that begins at once", () => {
  const own: SlotId[] = ["actor:0", "extra:0"];
  const board = next(change(start(22, 17, 8), { type: "addTurn", instanceId: 0, initiative: 12 }));
  const fall = (from: RosterState) => change(from, { type: "bury", instanceId: 0 });
  const rise = (from: RosterState) => [from, change(from, { type: "restore", instanceId: 0 })] as const;
  expect(firstTurn(...rise(fall(board)), own)).toMatchObject({ slot: { id: "extra:0" }, when: "thisRound" });
  expect(firstTurn(...rise(fall(next(next(board)))), own)).toMatchObject({ slot: { id: "actor:0" }, when: "nextRound" });
  let alone = fall(board);
  for (const instanceId of [2, 1]) alone = change(alone, { type: "bury", instanceId });
  expect(currentSlot(alone)).toBeUndefined();
  expect(firstTurn(...rise(alone), own)).toMatchObject({ slot: { id: "extra:0" }, when: "now" });
});

test("a tied arrival that would stand ahead of the acting turn waits for the next round with both of its turns", () => {
  const deploy = { type: "deploy", memberIds: [1], hidden: false, timing: "normal" } as const;
  const waiting = (score: Score) => {
    let board = normalize(state(3, { phase: "setup", currentRound: 0, entityStates: [14, score, 5].map((initiative, instanceId) =>
      entity({ instanceId, templateId: 100 + instanceId, initiative: initiative ?? 0, initiativeEntered: initiative !== null, inReserve: instanceId === 1 })) }));
    board = change(board, { type: "addTurn", instanceId: 1, initiative: score });
    DnD5eEventProcessor.applyEvent(board, { type: "startCombat", values: { blanksLast: true } });
    return board;
  };
  const arrive = (own: number | null) => forecastChange(waiting(14), { ...deploy, memberIds: [1] }, dex(14, own, 10))!;
  expect([ids(arrive(16)), played(arrive(16))]).toEqual([["actor:1", "extra:1", "actor:0", "actor:2"], ["actor:0", "actor:2"]]);
  // Behind the acting turn, by a lower Dexterity or an unknown one, both are still to come.
  for (const own of [12, null]) expect(played(arrive(own))).toEqual(["actor:0", "actor:1", "extra:1", "actor:2"]);
  // Nobody to tie with leaves nothing to record.
  const alone = change(waiting(9), { type: "removeTurn", instanceId: 1 });
  expect(placeChange(alone, { ...deploy, memberIds: [1] }, dex(14, 16, 10))).not.toHaveProperty("positions");
});

test.each([["bury", "restore"], ["park", "deploy"]] as const)("a turn that leaves by %s comes back to its own place in the tie by %s", (leave, arrive) => {
  const gone = (board: RosterState, id: number) => change(board, leave === "bury" ? { type: leave, instanceId: id } : { type: leave, memberIds: [id] });
  const back = (board: RosterState, id: number, facts = NONE) => forecastChange(board, arrive === "restore" ? { type: arrive, instanceId: id }
    : { type: arrive, memberIds: [id], hidden: false, timing: "normal" }, facts)!;
  let board = change(start(18, 12, 12, 12), { type: "addTurn", instanceId: 1, initiative: 12 });
  const order: SlotId[] = ["actor:0", "extra:1", "actor:2", "actor:1", "actor:3"];
  board = change(board, { type: "order", positions: order });
  // Dexterity would put combatant 1 last. The GM's order is what it had.
  const facts = dex(10, 8, 14, 12);
  expect([ids(back(gone(board, 1), 1, facts)), played(back(gone(board, 1), 1, facts))]).toEqual([order, order]);
  for (const [first, second] of [[1, 2], [2, 1]]) {
    const both = gone(gone(board, first), second);
    for (const [one, two] of [[1, 2], [2, 1]]) expect(ids(back(back(both, one, facts), two, facts))).toEqual(order);
  }
  // A turn taken from a place stays taken there.
  const acted = back(gone(next(next(board)), 1), 1, facts);
  expect([ids(acted), played(acted)]).toEqual([order, ["actor:2", "actor:1", "actor:3"]]);
  // A new score while it was away gives the place up, so Dexterity decides.
  const rescored = change(change(gone(board, 1), { type: "initiative", instanceId: 1, initiative: 5 }), { type: "initiative", instanceId: 1, initiative: 12 });
  expect(ids(back(rescored, 1, dex(10, 13, 14, 12)))).toEqual(["actor:0", "extra:1", "actor:2", "actor:1", "actor:3"]);
});

test.each([["bury", "restore"], ["park", "deploy"]] as const)("a turn placed by hand ahead of the acting one returns there after %s and %s, and acts once", (leave, arrive) => {
  const gone = (board: RosterState, id: number, marked = true) => {
    const edit: RosterEdit = leave === "bury" ? { type: leave, instanceId: id } : { type: leave, memberIds: [id] };
    return change(board, marked ? placeChange(board, edit, NONE) : edit);
  };
  const back = (board: RosterState, id: number) => forecastChange(board, arrive === "restore" ? { type: arrive, instanceId: id }
    : { type: arrive, memberIds: [id], hidden: false, timing: "normal" }, NONE)!;
  const [a, b, c]: SlotId[] = ["actor:0", "actor:1", "actor:2"];
  for (const order of [[b, a, c], [b, c, a]]) {
    const board = change(start(14, 14, 14), { type: "order", positions: order });
    const same = (returned: RosterState) => {
      expect([ids(returned), played(returned), returned.roster.schedule.remaining]).toEqual([order, played(board), board.roster.schedule.remaining]);
      expect(played(next(next(next(returned))))).toEqual(order);
    };
    same(back(gone(board, 1), 1));
    same(back(back(gone(gone(board, 1), 2), 1), 2));
    same(back(back(gone(gone(board, 2), 1), 1), 2));
    // The acting turn leaves after it, and comes back behind it.
    const acting = back(back(gone(gone(board, 1), 0), 0), 1);
    expect(ids(acting)).toEqual(order);
    // A departure recorded before places were kept replays as it did: behind the acting turn.
    expect(ids(back(gone(board, 1, false), 1)).indexOf(b)).toBeGreaterThan(ids(back(gone(board, 1, false), 1)).indexOf(a));
  }
  // Nothing is recorded where the turn still owed already says the same.
  const plain: RosterEdit = { type: "bury", instanceId: 1 };
  expect(placeChange(start(14, 14, 14), plain, NONE)).toEqual(plain);
});

test("a second turn moved past someone still to act moves the end of an effect on it, though slot and round stay", () => {
  let board = change(next(start(22, 17, 8)), { type: "addTurn", instanceId: 0, initiative: 12 });
  board = { ...board, effects: changeEffects(normalizeEffects(board), board, { type: "apply", source: 0, targets: [{ instanceId: 1 }],
    preset: { name: "Frost Mark", duration: { kind: "nextTurn", anchor: "source", boundary: "end" } } })! };
  const moved = (edit: RosterEdit, from = board) => clockForecast(from, change(from, edit), 0).map(clockMoved);
  expect(moved({ type: "initiative", instanceId: 0, initiative: 4, extra: true })).toEqual([true]);
  // Within a tie the count stays, and the place in the round still moves.
  const tied = change(board, { type: "initiative", instanceId: 2, initiative: 12 });
  const [first, second] = ids(tied).slice(2);
  expect(moved({ type: "order", positions: ["actor:0", "actor:1", second, first] }, tied)).toEqual([true]);
  expect(moved({ type: "initiative", instanceId: 1, initiative: 15 })).toEqual([false]);
});
