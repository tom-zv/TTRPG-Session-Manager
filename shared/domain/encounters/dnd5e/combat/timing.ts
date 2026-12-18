import type { EffectDuration, EffectTiming } from "shared/DTO/effects/types.js";
import type { RosterState, TurnSlot } from "./rosterTypes.js";
import { currentSlot, replayTurn } from "./turnSlots.js";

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
