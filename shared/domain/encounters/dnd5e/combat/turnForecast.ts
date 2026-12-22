import { applyRosterChange } from "./roster.js";
import { countsEveryTurn, scheduledBoundaries, type TurnBoundary } from "./timing.js";
import { normalizeEffects } from "./legacyConditions.js";
import { placeChange } from "./openingOrder.js";
import { triggerBoundary } from "./triggers.js";
import { resolveMembership, type RollFacts } from "./rosterSharing.js";
import type { ScoreRequest, RosterEdit } from "./rosterRequest.js";
import type { RosterState, SlotId, TurnSlot } from "./rosterTypes.js";
import { currentSlot, replayTurn, slotEntered, turnOccurrence, turnSlots } from "./turnSlots.js";

/** The board a change would leave, decided by the transition the server runs and records. Null when it is refused. */
export function forecastChange(state: RosterState, change: RosterEdit | ScoreRequest, templates: RollFacts): RosterState | null {
  if (change.type === "split") {
    const result = resolveMembership(state, change, templates);
    return "board" in result ? result.board : null;
  }
  return applyRosterChange(state, placeChange(state, change, templates));
}

/** Where a position stands in this round and the next. `next` is a queued turn, ahead of the regular ones. */
export interface PositionForecast {
  thisRound: { status: "current" | "spent" | "next" } | { status: "after"; slot: TurnSlot };
  nextRound: { place: "first" | "last" } | { place: "before"; slot: TurnSlot };
  /** Another turn shares its entered total, so Dexterity or the GM's order decides between them. */
  tied: boolean;
}

export function positionForecast(state: RosterState, id: SlotId): PositionForecast | null {
  const slots = turnSlots(state);
  const index = slots.findIndex(slot => slot.id === id);
  const current = currentSlot(state);
  if (index < 0 || !current) return null;
  const { actNext, remaining } = state.roster.schedule;
  const sequence = [current.id, ...actNext, ...remaining];
  const at = sequence.indexOf(id);
  const slot = slots[index];
  const following = slots[index + 1];
  return {
    thisRound: at === 0 ? { status: "current" } : at < 0 ? { status: "spent" } : actNext[0] === id ? { status: "next" }
      : { status: "after", slot: slots.find(item => item.id === sequence[at - 1])! },
    nextRound: index === 0 ? { place: "first" } : following ? { place: "before", slot: following } : { place: "last" },
    tied: slotEntered(state, slot) &&
      slots.some(other => other !== slot && other.initiative === slot.initiative && slotEntered(state, other)),
  };
}

export interface TurnStart {
  slot: TurnSlot;
  /** `now` when the change itself begins the turn, as a return to an empty fight does. */
  when: "now" | "thisRound" | "nextRound";
}

/** The first turn these positions take once the change is made. Null when none of them is in play. */
export function firstTurn(before: RosterState, after: RosterState, ids: readonly SlotId[]): TurnStart | null {
  const slots = turnSlots(after);
  const own = (id: SlotId | undefined) => id !== undefined && ids.includes(id) ? slots.find(slot => slot.id === id) : undefined;
  const started = turnOccurrence(after);
  const begun = own(started?.slot.id);
  if (begun && started!.id !== turnOccurrence(before)?.id) return { slot: begun, when: "now" };
  const { actNext, remaining } = after.roster.schedule;
  const pending = own([...actNext, ...remaining].find(id => ids.includes(id)));
  if (pending) return { slot: pending, when: "thisRound" };
  const next = slots.find(slot => ids.includes(slot.id));
  return next ? { slot: next, when: "nextRound" } : null;
}

/** The turn boundary at which an effect wears off. */
export interface ClockEnd {
  slot: TurnSlot;
  /** Its score then. Null without one, which is not a score of zero. */
  count: number | null;
  round: number;
  boundary: TurnBoundary["boundary"];
  /** How many turns are advanced before it, which a move past someone else changes at the same slot and round. */
  turns: number;
}

export interface ClockForecast {
  applicationId: number;
  name: string;
  before: ClockEnd | null;
  after: ClockEnd | null;
}

/** Advance a copy of the board through the next round, as Next turn would, and note when each clock ends. */
function clockEnds(state: RosterState, instanceId: number) {
  const ends = new Map<string, { applicationId: number; name: string; end: ClockEnd | null }>();
  let effects = normalizeEffects(state);
  for (const app of effects.applications) {
    for (const recipient of app.recipients) {
      const clock = recipient.clock === undefined ? app.clock : recipient.clock;
      if (recipient.dormant || clock?.instanceId !== instanceId || !countsEveryTurn(recipient.overrides.duration ?? app.snapshot.duration)) continue;
      ends.set(`${app.id}:${recipient.id}`, { applicationId: app.id, name: app.snapshot.name, end: null });
    }
  }
  if (!ends.size || !currentSlot(state)) return ends;
  let board = state;
  let turns = 0;
  // Each position is reached at least once more by the end of the next round.
  while (board.currentRound <= state.currentRound + 1 && [...ends.values()].some(entry => !entry.end)) {
    const turn = replayTurn(board);
    if (!turn) break;
    for (const event of scheduledBoundaries(board, { type: "advance", turn })) {
      effects = triggerBoundary(effects, event, event.boundary === "end" ? board : turn.state);
      const left = new Set(effects.applications.flatMap(app => app.recipients.map(recipient => `${app.id}:${recipient.id}`)));
      for (const [key, entry] of ends) {
        if (!entry.end && !left.has(key)) entry.end = { slot: event.slot,
          count: slotEntered(event.board, event.slot) ? event.slot.initiative : null, round: event.board.currentRound, boundary: event.boundary, turns };
      }
    }
    board = turn.state;
    turns++;
  }
  return ends;
}

const sameEnd = (a: ClockEnd | null, b: ClockEnd | null) =>
  a?.slot.id === b?.slot.id && a?.round === b?.round && a?.boundary === b?.boundary &&
  a?.count === b?.count && a?.turns === b?.turns;
/** Whether the effect ends at another turn, count or place in the round than before. */
export const clockMoved = ({ before, after }: ClockForecast) => !sameEnd(before, after);

/** Effects that last until this combatant's next turn, with their end before and after a change. Round
 * durations count at the main turn alone, so a second turn never moves them. */
export function clockForecast(before: RosterState, after: RosterState, instanceId: number): ClockForecast[] {
  const old = clockEnds(before, instanceId);
  const result: ClockForecast[] = [];
  for (const [key, { applicationId, name, end }] of clockEnds(after, instanceId)) {
    const forecast = { applicationId, name, before: old.get(key)?.end ?? null, after: end };
    if (!result.some(item => item.applicationId === applicationId && sameEnd(item.after, end) && sameEnd(item.before, forecast.before))) {
      result.push(forecast);
    }
  }
  return result;
}
