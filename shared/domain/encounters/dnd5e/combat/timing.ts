import type { EffectDuration, EffectTiming } from "shared/DTO/effects/types.js";
import type { RosterState, TurnSlot } from "./rosterTypes.js";
import { currentSlot, replayTurn, turnSlots } from "./turnSlots.js";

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

/** Call for an accepted transition only. A grant generation is not a count of elapsed turns. */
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
  if (outgoing && incoming && (outgoing.id === incoming.id ||
    outgoing.memberIds.some(id => incoming.memberIds.includes(id)))) return [];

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
    waitingForStart: next && boundary === "end",
  };
}

/** Zero means expired. The caller removes the dependency at this boundary. */
export function tickClock(clock: EffectClock, event: TurnBoundary): EffectClock {
  if (!event.slot.memberIds.includes(clock.instanceId) || event.board.currentRound < clock.firstRound ||
    event.parkedOnExit?.includes(clock.instanceId)) return clock;
  if (clock.waitingForStart) return event.boundary === "start" ? { ...clock, waitingForStart: false } : clock;
  return clock.boundary === event.boundary ? { ...clock, remaining: clock.remaining - 1 } : clock;
}

/** A buried combatant has no slot, but effects timed to its turn still count once per round
 * at the position it held. This is the next boundary of that turn still to be counted. It
 * outlives a return from the grave, and any time in reserve, until that turn starts, so no
 * boundary is lost or repeated. */
export interface BuriedTurn {
  instanceId: number;
  initiative: number;
  /** Members with the same initiative who act first, including the dead and earlier group mates. */
  ahead: number[];
  round: number;
  boundary: EffectTiming["boundary"];
}

type Boundary = Pick<BuriedTurn, "round" | "boundary">;

/** A surviving group still takes the turn its buried member shared. */
function slotOf(board: RosterState, id: number) {
  const group = board.roster.groups.find(item => item.memberIds.includes(id));
  return turnSlots(board).find(slot => slot.memberIds.includes(id) || (group && slot.id === `group:${group.id}`));
}

/** An inserted turn does not move the regular order past anyone. */
function passed({ initiative, ahead }: BuriedTurn, board: RosterState) {
  const cursor = board.roster.schedule.interrupted ?? currentSlot(board);
  if (!cursor || cursor.initiative !== initiative) return !!cursor && cursor.initiative < initiative;
  const slot = turnSlots(board).find(item => item.id === cursor.id);
  return !!slot && !slot.memberIds.some(id => ahead.includes(id));
}

/** Everyone ahead in the tie, also through other dead members. */
function allAhead(turn: BuriedTurn, turns: ReadonlyMap<number, BuriedTurn>) {
  const ids = new Set(turn.ahead);
  // A Set also visits the members added while it is being read.
  for (const id of ids) {
    const next = turns.get(id);
    if (next?.initiative === turn.initiative) for (const other of next.ahead) ids.add(other);
  }
  return ids;
}

/** Place a member among the ties as it dies. The living order omits those already dead, but
 * their own records say who was ahead of them. Everyone else in the tie comes after them. */
export function burialTurn(board: RosterState, instanceId: number, buried: BuriedTurn[]): BuriedTurn | null {
  const turn = buriedTurn(board, instanceId);
  if (!turn) return null;
  const dead = new Set(board.entityStates.filter(row => row.inGrave && row.instanceId !== instanceId).map(row => row.instanceId));
  const turns = new Map(buried.filter(item => dead.has(item.instanceId)).map(item => [item.instanceId, item]));
  const earlier = [...turns.values()].filter(item => item.initiative === turn.initiative &&
    !allAhead(item, turns).has(instanceId)).map(item => item.instanceId);
  return { ...turn, ahead: [...turn.ahead, ...earlier] };
}

/** The next turn from this board. For a dead member only the stored initiative remains. */
export function buriedTurn(board: RosterState, instanceId: number): BuriedTurn | null {
  const member = board.entityStates.find(row => row.instanceId === instanceId);
  if (!member) return null;
  const slot = slotOf(board, instanceId);
  const { initiative } = slot ?? member;
  const slots = turnSlots(board);
  const ahead = slots.slice(0, Math.max(0, slots.findIndex(item => item.id === slot?.id)))
    .filter(item => item.initiative === initiative).flatMap(item => item.memberIds);
  if (slot) ahead.push(...slot.memberIds.slice(0, Math.max(0, slot.memberIds.indexOf(instanceId))));
  const turn: BuriedTurn = { instanceId, initiative, ahead, round: board.currentRound, boundary: "start" };
  if (slot && slot.id === currentSlot(board)?.id) return { ...turn, boundary: "end" };
  const { actNext, remaining } = board.roster.schedule;
  const waiting = slot ? actNext.includes(slot.id) || remaining.includes(slot.id) : !passed(turn, board);
  return waiting ? turn : { ...turn, round: turn.round + 1 };
}

function owes(turn: Boundary, { round, boundary }: Boundary) {
  return round > turn.round || (round === turn.round && (boundary === turn.boundary || boundary === "end"));
}

/** After deployment, keep a record only while it is ahead of the member's next ordinary turn.
 * Anything older passed in reserve, where the count is suspended. */
export function outlastsReserve(turn: BuriedTurn, board: RosterState) {
  const next = buriedTurn(board, turn.instanceId);
  return !!next && !owes(turn, { round: next.round, boundary: "start" });
}

/** The boundary as one application counts it, including a buried member of the acting group. */
export function countedBoundary(event: TurnBoundary, buried: BuriedTurn[] = []): TurnBoundary {
  if (!buried.length && !event.buried) return event;
  const { board, slot, boundary } = event;
  const at = { round: board.currentRound, boundary };
  const turns = new Map(buried.map(turn => [turn.instanceId, turn]));
  const memberIds = slot.memberIds.filter(id => {
    const turn = turns.get(id);
    return turn ? owes(turn, at) : !event.buried;
  });
  for (const turn of buried) {
    if (!slot.memberIds.includes(turn.instanceId) && owes(turn, at) && slotOf(board, turn.instanceId)?.id === slot.id) {
      memberIds.push(turn.instanceId);
    }
  }
  return { ...event, slot: { ...slot, memberIds } };
}

/** Advance the buried turns after a counted boundary. Returning members resume ordinary turns. */
export function spendBuried(buried: BuriedTurn[], event: TurnBoundary, after: RosterState): BuriedTurn[] {
  const { memberIds } = countedBoundary(event, buried).slot;
  const round = event.board.currentRound;
  return buried.flatMap(turn => {
    if (!memberIds.includes(turn.instanceId) || event.parkedOnExit?.includes(turn.instanceId)) return [turn];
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
  const steps = new Map<string, TurnBoundary & { initiative: number; rank: number }>();
  const turns = new Map(buried.map(turn => [turn.instanceId, turn]));
  for (const turn of buried) {
    const { instanceId, initiative } = turn;
    const member = board.entityStates.find(row => row.instanceId === instanceId);
    if (!member || member.inReserve) continue;
    const here = member.inGrave && !slotOf(board, instanceId) && passed(turn, board);
    const last = board.currentRound - Number(!here);
    // Whoever is ahead in a tie always has fewer members ahead of it.
    const rank = allAhead(turn, turns).size;
    for (let round = turn.round; round <= last; round++) {
      for (const boundary of ["start", "end"] as const) {
        if (!owes(turn, { round, boundary })) continue;
        steps.set(`${round}:${instanceId}:${boundary}`, { initiative, rank, boundary, buried: true,
          board: { ...board, currentRound: round },
          slot: { ...slot, id: `actor:${instanceId}`, memberIds: [instanceId] } });
      }
    }
  }
  return [...steps.values()].sort((a, b) => a.board.currentRound - b.board.currentRound ||
    b.initiative - a.initiative || a.rank - b.rank || a.slot.memberIds[0] - b.slot.memberIds[0] ||
    Number(a.boundary === "end") - Number(b.boundary === "end"));
}
