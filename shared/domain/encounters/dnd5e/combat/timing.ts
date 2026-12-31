import type { EffectDuration, EffectTiming } from "shared/DTO/effects/types.js";
import type { RosterState, TurnKey, TurnSlot } from "./rosterTypes.js";
import {
  currentSlot, cursorKeys, extraSlotId, isExtraTurn, rankOfCount, replayTurn, slotEntered, slotRank, storedCursor, turnCursor, turnKeys, turnSlots, turnStatus,
} from "./turnSlots.js";

export interface EffectClock {
  instanceId: number;
  boundary: EffectTiming["boundary"];
  firstRound: number;
  remaining: number;
  /** The end of an already-running turn isn't the end of the next turn. */
  waitingForStart: boolean;
}

export interface TurnBoundary {
  board: RosterState;
  slot: TurnSlot;
  /** Parking is already effective when the last member leaves the acting slot. */
  parkedOnExit?: number[];
  boundary: EffectTiming["boundary"];
  /** A buried member's own turn, passed without a slot. */
  buried?: true;
}

type Transition =
  | { type: "advance"; turn?: NonNullable<ReturnType<typeof replayTurn>> }
  | { type: "start" | "roster" | "restore"; after: RosterState };

/** Call for an accepted transition only. A grant generation is not a count of elapsed turns.
 * "restore" is a correction, which passes no turn. A combatant back from the graveyard is "roster". */
export function scheduledBoundaries(before: RosterState, change: Transition): TurnBoundary[] {
  if (change.type === "restore") return [];
  if (change.type === "advance") {
    const turn = change.turn ?? replayTurn(before);
    return turn ? [
      { board: before, slot: turn.outgoing, boundary: "end" },
      { board: turn.state, slot: turn.incoming, boundary: "start" },
    ] : [];
  }
  const after = change.after;
  const outgoing = currentSlot(before);
  const incoming = currentSlot(after);
  if (change.type === "start" && before.phase !== "setup") return [];
  // By position: losing one turn of an actor hands over to their other one.
  if (outgoing && incoming && (outgoing.id === incoming.id ||
    turnKeys(outgoing).some(key => turnKeys(incoming).includes(key)))) return [];

  const events: TurnBoundary[] = [];
  if (outgoing) {
    const parkedOnExit = after.entityStates.filter(m => m.inReserve).map(m => m.instanceId);
    events.push({ board: before, slot: outgoing, boundary: "end", parkedOnExit });
  }
  if (incoming) events.push({ board: after, slot: incoming, boundary: "start" });
  return events;
}

/** Rounds count future occurrences, even if the chosen actor still has a turn this round.
 * Setup starts at round one. A next-turn clock can include a later slot this round. */
export function effectClock(duration: EffectDuration, board: RosterState,
  sourceId?: number, targetId?: number): EffectClock | null {
  if (duration.kind === "manual") return null;
  const { anchor, boundary } = duration;
  const instanceId = anchor === "source" ? sourceId : anchor === "target" ? targetId : anchor.instanceId;
  if (instanceId === undefined || !board.entityStates.some(row => row.instanceId === instanceId)) return null;
  const round = board.phase === "setup" ? 1 : board.currentRound;
  const next = duration.kind === "nextTurn";
  return {
    instanceId, boundary, firstRound: next ? round : round + 1,
    remaining: next ? 1 : duration.count * (duration.kind === "minutes" ? 10 : 1),
    waitingForStart: next && boundary === "end" && !duration.current,
  };
}

/** Rounds and minutes pass once, at the main turn, even when the extra one comes first.
 * "The next turn" is whichever the combatant takes next. */
export function countsEveryTurn(duration: EffectDuration) {
  return duration.kind === "nextTurn";
}
export function countsOn(duration: EffectDuration, slot: TurnSlot) {
  return !isExtraTurn(slot.id) || countsEveryTurn(duration);
}

/** Zero means expired. The caller removes the dependency at this boundary. */
export function tickClock(clock: EffectClock, event: TurnBoundary): EffectClock {
  if (!event.slot.memberIds.includes(clock.instanceId) || event.board.currentRound < clock.firstRound ||
    event.parkedOnExit?.includes(clock.instanceId)) return clock;
  if (clock.waitingForStart) return event.boundary === "start" ? { ...clock, waitingForStart: false } : clock;
  return clock.boundary === event.boundary ? { ...clock, remaining: clock.remaining - 1 } : clock;
}

/** A buried combatant has no slot, but effects timed to its turn still count once per round
 * at each position it held. This is the next boundary of that turn still to be counted. It
 * outlives a return from the grave, and any time in reserve, until that turn starts, so no
 * boundary is lost or repeated. */
export interface BuriedTurn {
  instanceId: number;
  /** Its second position. The main one keeps a record of its own. */
  extra?: true;
  initiative: number;
  /** Stored only under the blank-last rule, where a turn without a score follows every total. */
  blank?: boolean;
  /** Turns at the same count that come first, including the dead and earlier group mates. */
  ahead: TurnKey[];
  /** Who had reached this count before a turn still owed there, where `ahead` does not say so. It decides
   * whether the round has passed the turn, never the order it is counted in. */
  behind?: TurnKey[];
  round: number;
  boundary: EffectTiming["boundary"];
}

type Boundary = Pick<BuriedTurn, "round" | "boundary">;

export function buriedKey({ instanceId, extra }: Pick<BuriedTurn, "instanceId" | "extra">): TurnKey {
  return extra ? extraSlotId(instanceId) : instanceId;
}

/** The turns a combatant has each round, by the key of its record. */
export function turnsOf(board: RosterState, instanceId: number): TurnKey[] {
  return board.roster.extraTurns?.some(turn => turn.instanceId === instanceId)
    ? [instanceId, extraSlotId(instanceId)] : [instanceId];
}

/** The stored count of each of those turns. The main one repeats its group's. */
export function countsOf(board: RosterState, instanceId: number): Map<TurnKey, { initiative: number; rank: number }> {
  const member = board.entityStates.find(row => row.instanceId === instanceId);
  const extra = board.roster.extraTurns?.find(turn => turn.instanceId === instanceId);
  return new Map(turnsOf(board, instanceId).flatMap((key, index) => {
    const turn = index ? extra : member;
    return turn ? [[key, { initiative: turn.initiative,
      rank: board.roster.blanksLast && !turn.initiativeEntered ? Number.NEGATIVE_INFINITY : turn.initiative }] as const] : [];
  }));
}

const rankOf = ({ initiative, blank }: BuriedTurn) => blank ? Number.NEGATIVE_INFINITY : initiative;
const sameCount = (a: BuriedTurn, b: BuriedTurn) => rankOf(a) === rankOf(b);

/** A surviving group still takes the turn its buried member shared. */
function slotOf(board: RosterState, key: TurnKey) {
  const group = board.roster.groups.find(item => item.memberIds.includes(Number(key)));
  return turnSlots(board).find(slot => turnKeys(slot).includes(key) || (group && slot.id === `group:${group.id}`));
}

/** The regular position the round has reached. Neither an inserted turn nor a new score moves it past
 * anyone. `initiative` is the same count under the stored numbers, where no score is zero. */
export function roundCursor(board: RosterState) {
  const { interrupted, occurrence } = board.roster.schedule;
  const current = currentSlot(board);
  if (!current) return undefined;
  const { id, reached, place } = turnCursor(board, current);
  const slot = turnSlots(board).find(item => item.id === id);
  // Once that turn changed hands it is known by those who took it, while any of them is in play.
  const held = place?.members.some(key => turnSlots(board).some(item => turnKeys(item).includes(key)));
  const keys = place ? held ? place.members : undefined : slot && turnKeys(slot);
  if (occurrence) return { id, slot, keys, initiative: reached ?? 0, rank: rankOfCount(reached) };
  const { initiative } = interrupted ?? current;
  return { id, slot, keys, initiative, rank: slot && slotRank(board, slot) === Number.NEGATIVE_INFINITY ? Number.NEGATIVE_INFINITY : initiative };
}

/** The count to compare a new turn with. With nobody left to act, it is how far the round had come. */
export function previousCount(board: RosterState) {
  const cursor = roundCursor(board);
  if (cursor) return cursor;
  const { interrupted, occurrence } = board.roster.schedule;
  if (occurrence) {
    const { id, reached } = storedCursor(board.roster.schedule, occurrence);
    return { id, initiative: reached ?? 0, rank: rankOfCount(reached) };
  }
  return interrupted && { ...interrupted, rank: interrupted.initiative };
}

function passed(turn: BuriedTurn, board: RosterState) {
  const cursor = roundCursor(board);
  if (!cursor) return false;
  // A record from before blanks were marked compares the stored numbers, as it did then.
  const reached = turn.blank === undefined ? cursor.initiative : cursor.rank;
  if (reached !== rankOf(turn)) return reached < rankOf(turn);
  return !!cursor.keys && !cursor.keys.some(key => turn.ahead.includes(key) || turn.behind?.includes(key));
}

/** Everyone ahead in the tie, also through other dead members. */
function allAhead(turn: BuriedTurn, turns: ReadonlyMap<TurnKey, BuriedTurn>) {
  const keys = new Set(turn.ahead);
  // A Set also visits the members added while it is being read.
  for (const key of keys) {
    const next = turns.get(key);
    if (next && sameCount(next, turn)) for (const other of next.ahead) keys.add(other);
  }
  return keys;
}

const byKey = (buried: BuriedTurn[]) => new Map(buried.map(turn => [buriedKey(turn), turn]));

/** Place a turn among the ties as its member dies. The living order omits those already dead, but
 * their own records say who was ahead of them. Everyone else in the tie comes after them. */
export function burialTurn(board: RosterState, key: TurnKey, buried: BuriedTurn[]): BuriedTurn | null {
  const turn = buriedTurn(board, key);
  if (!turn) return null;
  const dead = new Set(board.entityStates.filter(row => row.inGrave && row.instanceId !== turn.instanceId).map(row => row.instanceId));
  const turns = byKey(buried.filter(item => dead.has(item.instanceId)));
  const earlier = [...turns.values()].filter(item => sameCount(item, turn) && !allAhead(item, turns).has(key)).map(buriedKey);
  return { ...turn, ahead: [...turn.ahead, ...earlier] };
}

/** The next turn from this board. For a dead member only the stored initiative remains. */
export function buriedTurn(board: RosterState, key: TurnKey): BuriedTurn | null {
  const slots = turnSlots(board);
  const slot = slotOf(board, key);
  const { blanksLast, extraTurns } = board.roster;
  const extra = extraTurns?.find(turn => extraSlotId(turn.instanceId) === key);
  const member = board.entityStates.find(row => row.instanceId === (extra?.instanceId ?? key));
  if (!member) return null;
  const { instanceId } = member;
  const { initiative } = slot ?? extra ?? member;
  const entered = slot ? slotEntered(board, slot) : (extra ?? member).initiativeEntered;
  const ahead = slot ? slots.slice(0, slots.findIndex(item => item.id === slot.id))
    .filter(item => slotRank(board, item) === slotRank(board, slot)).flatMap(turnKeys) : [];
  if (slot && !extra) ahead.push(...slot.memberIds.slice(0, Math.max(0, slot.memberIds.indexOf(instanceId))));
  const turn: BuriedTurn = { instanceId, ...(extra && { extra: true }), initiative, ...(blanksLast && { blank: !entered }),
    ahead, round: board.currentRound, boundary: "start" };
  const status = slot && turnStatus(board, slot.id);
  if (status === "current") return { ...turn, boundary: "end" };
  // As in the schedule, whoever took the turn that reached the count comes before one still owed there.
  const current = status && status !== "spent" ? currentSlot(board) : undefined;
  const cursor = current && turnCursor(board, current);
  if (cursor && rankOfCount(cursor.reached) === slotRank(board, slot!)) {
    const behind = cursorKeys(board, cursor).filter(member => !ahead.includes(member));
    if (behind.length) turn.behind = behind;
  }
  const waiting = status ? status !== "spent" : !board.roster.schedule.away?.some(item => item.key === key && item.spent) && !passed(turn, board);
  return waiting ? turn : { ...turn, round: turn.round + 1 };
}

function owes(turn: Boundary, { round, boundary }: Boundary) {
  return round > turn.round || (round === turn.round && (boundary === turn.boundary || boundary === "end"));
}

/** After deployment, keep a record only while it is ahead of the member's next ordinary turn.
 * Anything older passed in reserve, where the count is suspended. */
export function outlastsReserve(turn: BuriedTurn, board: RosterState) {
  const next = buriedTurn(board, buriedKey(turn));
  return !!next && !owes(turn, { round: next.round, boundary: "start" });
}

/** The boundary as one application counts it, including a buried member of the acting group. */
export function countedBoundary(event: TurnBoundary, buried: BuriedTurn[] = []): TurnBoundary {
  if (!buried.length && !event.buried) return event;
  const { board, slot, boundary } = event;
  const at = { round: board.currentRound, boundary };
  const turns = byKey(buried);
  const memberIds = slot.memberIds.filter(id => {
    const turn = turns.get(isExtraTurn(slot.id) ? slot.id : id);
    return turn ? owes(turn, at) : !event.buried;
  });
  for (const turn of buried) {
    if (!slot.memberIds.includes(turn.instanceId) && owes(turn, at) && slotOf(board, buriedKey(turn))?.id === slot.id) {
      memberIds.push(turn.instanceId);
    }
  }
  return { ...event, slot: { ...slot, memberIds } };
}

/** Advance the buried turns after a counted boundary. Returning members resume ordinary turns. */
export function spendBuried(buried: BuriedTurn[], event: TurnBoundary, after: RosterState): BuriedTurn[] {
  const { slot } = countedBoundary(event, buried);
  const counted = slot.memberIds.length ? turnKeys(slot) : [];
  const round = event.board.currentRound;
  return buried.flatMap(turn => {
    if (!counted.includes(buriedKey(turn)) || event.parkedOnExit?.includes(turn.instanceId)) return [turn];
    const returned = !event.buried &&
      after.entityStates.some(row => row.instanceId === turn.instanceId && !row.inGrave);
    if (returned) return [];
    return [event.boundary === "start" ? { ...turn, round, boundary: "end" as const }
      : { ...turn, round: round + 1, boundary: "start" as const }];
  });
}

/** Boundaries that fall between the last counted one and the turn now starting, in turn order.
 * A turn that could not pass at its own position, for example after an initiative edit, still
 * passes before the next round begins. */
export function passedTurns(buried: BuriedTurn[], { board, slot }: TurnBoundary): TurnBoundary[] {
  const steps = new Map<string, TurnBoundary & { count: number; rank: number }>();
  const turns = byKey(buried);
  for (const turn of buried) {
    const { instanceId } = turn;
    const key = buriedKey(turn);
    const member = board.entityStates.find(row => row.instanceId === instanceId);
    if (!member || member.inReserve) continue;
    const here = member.inGrave && !slotOf(board, key) && passed(turn, board);
    const last = board.currentRound - Number(!here);
    // Whoever is ahead in a tie always has fewer members ahead of it.
    const rank = allAhead(turn, turns).size;
    for (let round = turn.round; round <= last; round++) {
      for (const boundary of ["start", "end"] as const) {
        if (!owes(turn, { round, boundary })) continue;
        steps.set(`${round}:${key}:${boundary}`, { count: rankOf(turn), rank, boundary, buried: true,
          board: { ...board, currentRound: round },
          slot: { ...slot, id: turn.extra ? extraSlotId(instanceId) : `actor:${instanceId}`, memberIds: [instanceId] } });
      }
    }
  }
  return [...steps.values()].sort((a, b) => a.board.currentRound - b.board.currentRound ||
    (a.count === b.count ? 0 : b.count - a.count) || a.rank - b.rank || a.slot.memberIds[0] - b.slot.memberIds[0] ||
    Number(isExtraTurn(a.slot.id)) - Number(isExtraTurn(b.slot.id)) || Number(a.boundary === "end") - Number(b.boundary === "end"));
}
