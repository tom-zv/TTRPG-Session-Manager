import fc from "fast-check";
import { expect, test } from "vitest";
import { entity, state } from "../testSupport.js";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { changeEffects, reconcileEffects } from "./applications.js";
import { normalizeEffects } from "./legacyConditions.js";
import { placeChange } from "./openingOrder.js";
import { roundCursor, scheduledBoundaries } from "./timing.js";
import { triggerBoundary } from "./triggers.js";
import { applyRosterChange } from "./roster.js";
import { rosterState } from "./rosterReplay.js";
import { resolveMembership, type MembershipRequest, type SharingFacts } from "./rosterSharing.js";
import type { ResolvedRosterChange, RosterEdit } from "./rosterRequest.js";
import type { RosterState } from "./rosterTypes.js";
import { advance, settle } from "./testing/reserveBoard.js";
import { currentSlot, turnCursor, turnSlots, turnStatus } from "./turnSlots.js";

const facts: SharingFacts = new Map([1, 2, 3].map(id =>
  [id, { name: `T${id}`, source: "MM", role: "creature" as const, dexterity: 14 }]));

interface Row { score: number; reserve?: boolean; group?: string }
function fight(rows: Row[], template = (_id: number) => 1): RosterState {
  let board = rosterState(state(rows.length, { phase: "setup", currentRound: 0, initiativeOrder: rows.flatMap((row, id) => row.reserve ? [] : [id]),
    entityStates: rows.map(({ score, reserve = false }, instanceId) =>
      entity({ instanceId, templateId: template(instanceId), copyNumber: instanceId + 1, initiative: score, initiativeEntered: true, inReserve: reserve })) }));
  for (const name of new Set(rows.flatMap(row => row.group ?? []))) {
    const memberIds = rows.flatMap((row, id) => row.group === name ? [id] : []);
    board = applyRosterChange(board, { type: "group", memberIds, name, rollerId: memberIds[0] })!;
  }
  const draft = structuredClone(board);
  DnD5eEventProcessor.applyEvent(draft, { type: "startCombat", values: { blanksLast: true } });
  return rosterState(draft);
}
/** As the server records it, then read back from storage. */
function regroup(board: RosterState, request: MembershipRequest): { board: RosterState; changes: ResolvedRosterChange[] } | null {
  const result = resolveMembership(board, request, facts);
  if (!("board" in result)) return null;
  const changes = JSON.parse(JSON.stringify(result.changes)) as ResolvedRosterChange[];
  const replayed = JSON.parse(JSON.stringify(changes.reduce((at, change) => applyRosterChange(at, change)!, board))) as RosterState;
  expect(replayed).toEqual(JSON.parse(JSON.stringify(result.board)));
  return { board: rosterState(replayed), changes };
}
/** Everyone who acts from the next turn to the end of the round, in order. */
function rest(board: RosterState, round = board.currentRound): number[] {
  const next = advance(board);
  return next.currentRound === round ? [...currentSlot(next)!.memberIds, ...rest(next, round)] : [];
}
function nextRound(board: RosterState): number[] {
  let at = board;
  while (at.currentRound === board.currentRound) at = advance(at);
  return [...currentSlot(at)!.memberIds, ...rest(at)];
}

// Elara 10, scouts A 8, Hawk 8, Orin 6. Riders and a second Hawk wait in reserve, Wolves went at 12.
const [elara, scout1, scout2, scout3, hawk, orin, rider, fresh, wolf, kite] = Array.from({ length: 10 }, (_, id) => id);
const table = (tied = false) => fight([{ score: 10 }, ...Array.from({ length: 3 }, () => ({ score: 8, group: "A" })), { score: 8 }, { score: 6 },
  { score: 15, reserve: true }, { score: 8, reserve: true }, { score: 12, group: "W" }, { score: tied ? 8 : 4 }]);
/** Hawk falls while Elara acts, the scouts take their turn at 8 and the rider goes in between. */
function interrupted() {
  let board = table();
  while (!currentSlot(board)!.memberIds.includes(elara)) board = advance(board);
  board = advance(settle(board, { type: "bury", instanceId: hawk }));
  expect(currentSlot(board)!.id).toBe("group:1");
  return advance(settle(board, { type: "deploy", memberIds: [rider], timing: "actNext" }));
}
const everyone = [elara, scout1, scout2, scout3, hawk, orin, rider, wolf, kite];
const changes: [string, MembershipRequest][] = [
  ["a full split", { type: "split", memberIds: [scout1, scout2, scout3] }],
  ["a partial split", { type: "split", memberIds: [scout3] }],
  ["a join that ends the group at a higher count", { type: "join", groupId: 2, memberIds: [scout1, scout2, scout3] }],
  ["a new shared turn at a higher count", { type: "group", memberIds: [wolf, scout1, scout2, scout3], name: "Pack", rollerId: wolf }],
];

test.each(changes)("%s during an inserted turn leaves a buried and a fresh turn at that count their turn", (_, request) => {
  const before = interrupted();
  const { board } = regroup(before, request)!;
  expect(rest(board)).toEqual([orin, kite]);
  const restored = settle(board, { type: "restore", instanceId: hawk });
  expect(rest(restored)).toEqual([hawk, orin, kite]);
  expect(nextRound(restored).sort((a, b) => a - b)).toEqual(everyone);
  const arrived = settle(board, { type: "deploy", memberIds: [fresh], timing: "normal" });
  expect(rest(arrived)).toEqual([fresh, orin, kite]);
  expect(nextRound(arrived).sort((a, b) => a - b)).toEqual([...everyone.filter(id => id !== hawk), fresh].sort((a, b) => a - b));
  // Both, once the inserted turn is over and Orin acts: the count has moved on, so they wait for the next round.
  const later = settle(advance(board), { type: "restore", instanceId: hawk });
  expect(rest(later)).toEqual([kite]);
  // A dead turn at that count is still ahead of the round, also for the effects that count it.
  expect(roundCursor(board)?.keys?.length).toBeGreaterThan(0);
});

test("the last scout of the split may leave, and the turn at that count is still owed", () => {
  const { board } = regroup(interrupted(), changes[0][1])!;
  const gone = settle(board, { type: "bury", instanceId: scout3 });
  expect(rest(settle(gone, { type: "deploy", memberIds: [fresh], timing: "normal" }))).toEqual([fresh, orin, kite]);
});

test("a split recorded before the place was kept replays as it did, and costs the returning turn", () => {
  const { changes: recorded } = regroup(interrupted(), changes[0][1])!;
  const old = recorded.map(change => "reachedBy" in change ? { ...change, reachedBy: undefined } : change);
  expect(old).not.toEqual(recorded);
  const board = old.reduce((at, change) => applyRosterChange(at, change)!, interrupted());
  expect(board.roster.schedule.reachedBy).toBeUndefined();
  expect(rest(settle(board, { type: "restore", instanceId: hawk }))).toEqual([orin, kite]);
});


/** A fight in which everyone is another creature, with the effects that count its turns, run as the server runs it. */
interface Combatant extends Row { dex: number }
function timed(rows: readonly Combatant[]) {
  const people: SharingFacts = new Map(rows.map(({ dex }, id) => [id + 1, { name: `T${id}`, source: "MM", role: "creature" as const, dexterity: dex }]));
  let board = fight([...rows], id => id + 1);
  let effects = normalizeEffects(board);
  const record = (change: RosterEdit) => {
    const next = applyRosterChange(board, change)!;
    effects = reconcileEffects(effects, board, next);
    for (const event of scheduledBoundaries(board, { type: "roster", after: next })) effects = triggerBoundary(effects, event, next);
    board = rosterState(JSON.parse(JSON.stringify(next)) as RosterState);
  };
  return {
    get board() { return board; },
    change: (change: RosterEdit) => record(placeChange(board, change, people)),
    /** False when the server refuses it. */
    regroup(request: MembershipRequest) {
      const result = resolveMembership(board, request, people);
      if ("board" in result) result.changes.forEach(record);
      return "board" in result;
    },
    advance() {
      const [end, start] = scheduledBoundaries(board, { type: "advance" });
      effects = triggerBoundary(triggerBoundary(effects, end, end.board), start, start.board);
      board = start.board;
    },
    /** On the first combatant, until the next turn of `source` starts. */
    ward(source: number) {
      effects = changeEffects(effects, board, { type: "apply", preset: { name: `Ward ${source}`, conditions: [], duration: { kind: "nextTurn", anchor: "source", boundary: "start" } },
        source, targets: [{ instanceId: 0 }] })!;
    },
    get wards() { return effects.applications.filter(app => app.recipients.length).map(app => app.snapshot.name).sort(); },
  };
}
type Timed = ReturnType<typeof timed>;
const status = ({ board }: Timed, id: number) => turnStatus(board, turnSlots(board).find(slot => slot.memberIds.includes(id))!.id);

/** The dead whose shared turn a living mate still takes. */
const accompanied = ({ board: { entityStates, roster } }: Timed) => entityStates.filter(dead => dead.inGrave && roster.groups.some(group =>
  group.memberIds.includes(dead.instanceId) && entityStates.some(mate => !mate.inGrave && group.memberIds.includes(mate.instanceId)))).map(dead => dead.instanceId);

type Step = (game: Timed) => unknown;
const insert = (id: number): Step => game => { game.change({ type: "deploy", memberIds: [id], timing: "actNext" }); game.advance(); };
const until = (id: number): Step => game => { while (!currentSlot(game.board)!.memberIds.includes(id)) game.advance(); };
const share = (memberIds: number[], rollerId: number): Step => game => expect(game.regroup({ type: "group", memberIds, name: "New", rollerId })).toBe(true);
const split = (...memberIds: number[]): Step => game => expect(game.regroup({ type: "split", memberIds })).toBe(true);
const score = (instanceId: number, initiative: number): Step => game => game.change({ type: "initiative", instanceId, initiative });
const bury = (instanceId: number): Step => game => game.change({ type: "bury", instanceId });
/** What a fresh arrival gets after these steps, taken while a rider is inserted behind the turn at 8. */
function arrival(rows: Combatant[], id: number, ...steps: Step[]) {
  const game = timed(rows);
  steps.forEach(step => step(game));
  game.change({ type: "deploy", memberIds: [id], timing: "normal" });
  return status(game, id);
}

// Orin 6, wolf 12, scouts 8 and 8, then in reserve a rider 15 and a creature at 8 that is faster or slower than the scouts.
const tied = (dex: number): Combatant[] => [{ score: 6, dex: 10 }, { score: 12, dex: 14 }, { score: 8, dex: 14, group: "A" }, { score: 8, dex: 14, group: "A" },
  { score: 15, dex: 12, reserve: true }, { score: 8, dex, reserve: true }];
const during = [until(2), insert(4)];

test("without a regroup the turn's own position decides", () => {
  expect([16, 8].map(dex => arrival(tied(dex), 5, ...during))).toEqual(["spent", "waiting"]);
});

test.each<[string, Step[]]>([
  ["an outsider sharing the turn that reached the count", [share([1, 2, 3], 2)]],
  ["a split", [split(2, 3)]],
  ["a split and an outsider sharing with one of them", [split(2, 3), share([1, 3], 3)]],
  ["the same after the other one fell", [split(2, 3), bury(2), share([1, 3], 3)]],
  ["one joining another count and the other falling", [share([1, 2], 1), bury(3)]],
  ["a join of all to another count", [share([1, 2, 3], 1)]],
])("%s leaves every arrival at that count its turn, a faster one too", (_, steps) => {
  expect([16, 8].map(dex => arrival(tied(dex), 5, ...during, ...steps))).toEqual(["waiting", "waiting"]);
});

test("the whole turn falling closes the count, split or not", () => {
  for (const steps of [[], [split(2, 3)]]) expect(arrival(tied(8), 5, ...during, ...steps, bury(2), bury(3))).toBe("spent");
});

test("a join into the turn that reached the count records nothing", () => {
  const game = timed(tied(16));
  during.forEach(step => step(game));
  const { id } = game.board.roster.groups.find(group => group.memberIds.includes(2))!;
  expect(game.regroup({ type: "join", groupId: id, memberIds: [1] })).toBe(true);
  expect(game.board.roster.schedule.reachedBy).toBeUndefined();
  game.change({ type: "deploy", memberIds: [5], timing: "normal" });
  expect(status(game, 5)).toBe("spent");
});

// The turn at 8 is quicker than the arrival, and whoever leaves it is slower.
test.each<[string, Combatant[], Step[]]>([
  ["an outsider who shared it and left again", [{ score: 12, dex: 8 }, { score: 8, dex: 16 }], [share([0, 1], 1), split(0)]],
  ["a slower mate, in part", [{ score: 8, dex: 16, group: "A" }, { score: 8, dex: 8, group: "A" }], [split(1)]],
  ["a slower mate, in full", [{ score: 8, dex: 16, group: "A" }, { score: 8, dex: 8, group: "A" }], [split(0, 1)]],
])("%s behind an arrival costs it nothing", (_, first, steps) => {
  const rows = [...first, { score: 15, dex: 12, reserve: true }, { score: 8, dex: 10, reserve: true }, { score: 8, dex: 8 }];
  expect(arrival(rows, 3, until(1), insert(2))).toBe("waiting");
  expect(arrival(rows, 3, until(1), insert(2), ...steps)).toBe("waiting");
});

test.each<[string, Step[]]>([
  ["alone", [score(2, 11)]],
  ["before a split", [score(2, 11), split(2, 3)]],
  ["after a split", [split(2, 3), score(2, 11), score(3, 11)]],
  ["before they join another count", [score(2, 11), share([1, 2, 3], 1)]],
])("a corrected score %s closes the count, whoever shares the turn", (_, steps) => {
  expect(arrival(tied(8), 5, ...during, ...steps)).toBe("spent");
});

test("another finished turn of the tie split up in front of the acting one costs an arrival nothing", () => {
  const rows: Combatant[] = [{ score: 8, dex: 16, group: "A" }, { score: 8, dex: 8, group: "A" }, { score: 8, dex: 14 }, { score: 8, dex: 10, reserve: true }];
  for (const steps of [[], [split(0, 1)]]) expect(arrival(rows, 3, until(2), ...steps)).toBe("waiting");
});

test.each<[string, Step]>([
  ["an arrival", game => game.change({ type: "deploy", memberIds: [3], timing: "normal" })],
  ["a corrected score", score(3, 8)],
  ["a second turn", game => game.change({ type: "addTurn", instanceId: 3, initiative: 8 })],
])("%s goes behind the last quicker turn in a tie the GM ordered by hand, and the others stay", (kind, step) => {
  // The slow one goes first by hand, then the quick one acts.
  const game = timed([{ score: 12, dex: 10 }, { score: 8, dex: 8 }, { score: 8, dex: 16 }, { score: kind === "an arrival" ? 8 : 6, dex: 10, reserve: kind === "an arrival" }]);
  until(2)(game);
  step(game);
  const tie = turnSlots(game.board).filter(slot => slot.initiative === 8);
  expect(tie.map(slot => [...slot.memberIds, turnStatus(game.board, slot.id)])).toEqual([[1, "spent"], [2, "current"], [3, "waiting"]]);
});

test("two finished turns of one count may share a turn, whoever stands for it", () => {
  const rows: Combatant[] = [{ score: 6, dex: 10 }, { score: 8, dex: 18 }, { score: 8, dex: 14 }, { score: 15, dex: 12, reserve: true }, { score: 8, dex: 8, reserve: true }];
  const steps = [until(2), insert(3)];
  const both = [[], [share([1, 2], 2)], [share([1, 2], 1)]];
  expect(both.map(more => arrival(rows, 4, ...steps, ...more))).toEqual(["waiting", "waiting", "waiting"]);
  // One faster than both waits for the next round only while nobody regrouped.
  const faster = rows.map((row, id) => id === 4 ? { ...row, dex: 20 } : row);
  expect(both.map(more => arrival(faster, 4, ...steps, ...more))).toEqual(["spent", "waiting", "waiting"]);
});

test.each<[string, Step[]]>([["no change", []], ["the holder joining it", [share([1, 2], 2)]]])("an arrival between the place and an earlier insert keeps its turn: %s", (_, steps) => {
  // A 8 holds the place, Q 8 went in as an insert behind it, and the arrival goes between the two.
  const rows: Combatant[] = [{ score: 6, dex: 10 }, { score: 8, dex: 14 }, { score: 8, dex: 8, reserve: true }, { score: 15, dex: 12, reserve: true }, { score: 8, dex: 10, reserve: true }];
  expect(arrival(rows, 4, until(1), insert(2), insert(3), ...steps)).toBe("waiting");
});

test.each([[false], [true]])("a buried turn still owed keeps its clock through a second insert, with its finished neighbours moved to another count: %s", moved => {
  // Orin 6 wears the ward, wolves 12, scouts 8, Hawk 8 behind them, and two riders in reserve.
  const game = timed([{ score: 6, dex: 10 }, { score: 12, dex: 14, group: "B" }, { score: 12, dex: 14, group: "B" }, { score: 8, dex: 16, group: "A" }, { score: 8, dex: 16, group: "A" },
    { score: 8, dex: 14 }, { score: 15, dex: 12, reserve: true }, { score: 15, dex: 12, reserve: true }]);
  until(3)(game);
  insert(6)(game);
  const joined = !moved || game.regroup({ type: "join", groupId: game.board.roster.groups.find(group => group.memberIds.includes(1))!.id, memberIds: [3, 4] });
  expect(joined).toBe(true);
  game.ward(5);
  bury(5)(game);
  insert(7)(game);
  expect(game.wards).toEqual(["Ward 5"]);
  game.change({ type: "restore", instanceId: 5 });
  expect([status(game, 5), game.wards]).toEqual(["waiting", ["Ward 5"]]);
  game.advance();
  expect([currentSlot(game.board)!.memberIds, game.wards]).toEqual([[5], []]);
});

function same(what: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
}

test("random rounds give the same turns and clocks with and without a change of finished turns", () => {
  const seen = { split: 0, join: 0, group: 0, repeated: 0, corrected: 0, inserts: 0, moved: 0, fresh: 0, freshTied: 0, returned: 0, owed: 0, wards: 0, turns: 0 };
  // The four accepted differences, too rare to ask for here.
  const accepted = { actsNow: 0, reordered: 0, ownWard: 0, ownTurn: 0 };
  const row = fc.record({ score: fc.constantFrom(12, 8, 8, 8, 8, 6), dex: fc.constantFrom(8, 10, 12, 14, 16, 18), reserve: fc.boolean(), group: fc.constantFrom(undefined, undefined, "A", "B") });
  const kinds = ["advance", "advance", "insert", "insert", "deploy", "deploy", "bury", "restore", "split", "join", "group", "group", "correct"] as const;
  const step = fc.record({ kind: fc.constantFrom(...kinds), pick: fc.nat(50), size: fc.nat(3) });
  fc.assert(fc.property(fc.array(row, { minLength: 6, maxLength: 9 }), fc.array(step, { minLength: 6, maxLength: 30 }), (rows, steps) => {
    // A shared turn starts on one side, and somebody has to fight.
    const party = rows.map((entry, id) => ({ ...entry, reserve: id > 1 && !entry.group && entry.reserve, score: entry.group === "A" ? 8 : entry.group === "B" ? 10 : entry.score }));
    const plain = timed(party), changed = timed(party);
    // Once the two differ by one of the accepted ways, only the rules of a round are left to check.
    let apart = false, regrouped = false;
    // The dead that count alone in one of them and with a living mate in the other, since a mate changed group.
    const alone = new Set<string>(), counted = new Set<string>();
    const others = (id?: number) => rest(changed.board).filter(other => other !== id).sort();
    const games = () => apart ? [changed] : [plain, changed];
    const taken = new Map(currentSlot(changed.board)!.memberIds.map(id => [id, 1]));
    // Whoever was still to act when they fell, and the turn that had reached the count then.
    const owed = new Map<number, string>();
    const reachedAt = () => { const { id, reached } = turnCursor(changed.board, currentSlot(changed.board)!); return `${id}/${reached}`; };
    const round = changed.board.currentRound;
    const members = () => changed.board.entityStates;
    for (const { kind, pick, size } of steps) {
      const choose = <T>(list: readonly T[]) => list.length ? list[pick % list.length] : undefined;
      const acting = currentSlot(changed.board)!.memberIds;
      const due = others();
      let touched: number | undefined;
      const spent = turnSlots(changed.board).filter(slot => turnStatus(changed.board, slot.id) === "spent");
      if (kind === "advance") {
        const next = advance(changed.board);
        if (!apart) same("the round", next.currentRound, advance(plain.board).currentRound);
        if (next.currentRound !== round) break;
        for (const game of games()) game.advance();
        for (const id of currentSlot(changed.board)!.memberIds) taken.set(id, (taken.get(id) ?? 0) + 1);
        seen.turns++;
      } else if (kind === "insert" || kind === "deploy") {
        const id = choose(members().filter(member => member.inReserve).map(member => member.instanceId));
        if (id === undefined) continue;
        touched = id;
        for (const game of games()) game.change({ type: "deploy", memberIds: [id], timing: kind === "insert" ? "actNext" : "normal" });
        seen[kind === "insert" ? "inserts" : "fresh"]++;
        const { reached } = turnCursor(changed.board, currentSlot(changed.board)!);
        const count = members().find(member => member.instanceId === id)!.initiative;
        const tied = kind === "deploy" && !apart && count === reached;
        seen.freshTied += Number(tied);
        if (tied && status(plain, id) !== status(changed, id)) {
          // The accepted limit: after a regroup it acts this round, where it would have waited. Never the reverse.
          same(`the turn of ${id}`, [status(plain, id), status(changed, id), regrouped], ["spent", "waiting", true]);
          same("everyone else still to act", others(id), rest(plain.board).sort());
          apart = true;
          accepted.actsNow++;
        }
      } else if (kind === "bury") {
        const id = choose(members().filter(member => member.instanceId && !member.inReserve && !member.inGrave && !acting.includes(member.instanceId)).map(member => member.instanceId));
        if (id === undefined) continue;
        touched = id;
        // One above the count, inserted or not, gives its turn up when it leaves.
        const { reached } = turnCursor(changed.board, currentSlot(changed.board)!);
        if (status(changed, id) === "waiting" && members().find(member => member.instanceId === id)!.initiative <= reached!) owed.set(id, reachedAt());
        for (const game of games()) {
          if (!game.wards.includes(`Ward ${id}`)) game.ward(id);
          game.change({ type: "bury", instanceId: id });
        }
        seen.wards++;
      } else if (kind === "restore") {
        const id = choose(members().filter(member => member.inGrave).map(member => member.instanceId));
        if (id === undefined) continue;
        touched = id;
        for (const game of games()) game.change({ type: "restore", instanceId: id });
        seen.returned++;
        if (owed.get(id) === reachedAt()) {
          same(`a turn still owed to ${id}`, status(changed, id) !== "spent", true);
          seen.owed++;
        }
        // In the fight without the regroup it returns to a shared turn that a mate already took.
        if (!apart && regrouped && owed.has(id) && status(plain, id) === "spent" && status(changed, id) === "waiting" &&
          turnSlots(plain.board).some(slot => slot.memberIds.includes(id) && slot.memberIds.length > 1)) {
          same("everyone else still to act", others(id), rest(plain.board).sort());
          apart = true;
          accepted.ownTurn++;
        }
        owed.delete(id);
      } else if (kind === "correct") {
        const slot = apart ? choose(spent) : choose(turnSlots(plain.board).filter(entry => turnStatus(plain.board, entry.id) === "spent"));
        if (!slot) continue;
        // The same people go to the same count in both, whoever they share a turn with by now.
        const turns = turnSlots(changed.board).filter(entry => entry.memberIds.some(id => slot.memberIds.includes(id)));
        if (turns.some(entry => entry.memberIds.some(id => !slot.memberIds.includes(id)))) continue;
        const initiative = [12, 11, 8, 5][size];
        if (!apart) plain.change({ type: "initiative", instanceId: slot.memberIds[0], initiative });
        for (const entry of turns) changed.change({ type: "initiative", instanceId: entry.memberIds[0], initiative });
        seen.corrected++;
      } else {
        const from = choose(spent), to = spent[(pick + size) % spent.length];
        if (!from) continue;
        const moving = from.memberIds.slice(0, size ? size : undefined);
        const request: MembershipRequest | undefined = kind === "split" ? { type: "split", memberIds: moving }
          : kind === "group" ? { type: "group", memberIds: [...new Set([...moving, ...to.memberIds])], name: "New", rollerId: pick % 2 ? moving[0] : to.memberIds[0] }
          : to.id.startsWith("group:") && to !== from ? { type: "join", groupId: Number(to.id.slice(6)), memberIds: moving } : undefined;
        const { reachedBy: before } = changed.board.roster.schedule;
        if (!request || !changed.regroup(request)) continue;
        regrouped = true;
        seen[kind]++;
        seen.repeated += Number(!!before);
        seen.moved += Number(!before?.moved && !!changed.board.roster.schedule.reachedBy?.moved);
      }
      if (kind !== "advance") same("nobody else gains or loses a turn", others(touched), due.filter(other => other !== touched));
      if (!apart) {
        same("who acts", currentSlot(changed.board)!.memberIds, currentSlot(plain.board)!.memberIds);
        const [left, still] = [plain, changed].map(({ board }) => rest(board));
        same("who is still to act", [...still].sort(), [...left].sort());
        const [one, other] = [plain, changed].map(accompanied);
        for (const id of [...one, ...other]) if (one.includes(id) !== other.includes(id)) alone.add(`Ward ${id}`);
        for (const name of [...plain.wards, ...changed.wards]) if (plain.wards.includes(name) !== changed.wards.includes(name)) {
          same(`${name} ends at another turn`, regrouped && alone.has(name), true);
          counted.add(name);
        }
        const [first, second] = [plain, changed].map(({ board }) => turnSlots(board).filter(slot => turnStatus(board, slot.id) !== "spent").flatMap(slot => slot.memberIds));
        // Another roller or neighbour can place someone new to the tie otherwise.
        if (JSON.stringify(second) !== JSON.stringify(first)) {
          same(`another order after ${kind}`, regrouped && ["deploy", "insert", "restore"].includes(kind), true);
          apart = true;
          accepted.reordered++;
        }
      }
    }
    accepted.ownWard += counted.size;
    expect([...taken].filter(([, count]) => count > 1)).toEqual([]);
    expect(rest(changed.board).filter(id => taken.has(id))).toEqual([]);
    const living = members().filter(member => !member.inGrave && !member.inReserve).map(member => member.instanceId);
    expect(nextRound(changed.board).sort((a, b) => a - b)).toEqual(living);
  }), { seed: 20261222, numRuns: 400 });
  // A place left at another count is rare too, but has to occur.
  expect(Object.entries(seen).filter(([kind, count]) => count <= (kind === "moved" ? 0 : 20))).toEqual([]);
}, 20_000);
