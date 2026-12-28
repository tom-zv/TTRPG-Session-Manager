import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import {
  burialTurn, buriedKey, buriedTurn, countedBoundary, outlastsReserve, passedTurns, spendBuried, turnsOf,
  type BuriedTurn, type TurnBoundary,
} from "shared/domain/encounters/dnd5e/combat/timing.js";
import { currentSlot, isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";

interface OwnerStart {
  round: number;
  extra: boolean;
  /** No action or recovery, even if a surviving ally is taking the shared turn. */
  buried: boolean;
  /** Both boundaries passed before the live turn. A surviving group's end is still due. */
  passed: boolean;
}

/** Per-owner clocks outside the public application graph. Call even when a placement change
 * doesn't hand over the turn. An absent result leaves normal live timing to the caller.
 * Synthetic starts advance durations only. They never grant an action, prompt or recovery. */
export function pcBuriedTurns(
  before: RosterState, after: RosterState, instanceId: number, handover: boolean, saved: BuriedTurn[] = [],
) {
  const member = after.entityStates.find(row => row.instanceId === instanceId);
  if (!member || (!member.inGrave && !saved.length)) return;
  const starts: OwnerStart[] = [];
  if (member.inReserve) return { buried: saved, starts };
  const previous = before.entityStates.find(row => row.instanceId === instanceId);
  const board = before.phase === "running" ? before : after;
  const publicTurns = board.effects?.applications.flatMap(app => app.buried ?? []) ?? [];
  let buried = turnsOf(after, instanceId).flatMap((key): BuriedTurn[] => {
    const held = saved.find(row => buriedKey(row) === key);
    if (member.inGrave && previous && !previous.inGrave) {
      const placed = burialTurn(board, key, publicTurns);
      // A brief restoration can change the position without making an elapsed turn due again.
      if (placed) return [held ? { ...placed, round: held.round, boundary: held.boundary } : placed];
    }
    if (held) return previous?.inReserve && !outlastsReserve(held, after) ? [] : [held];
    if (!member.inGrave) return [];
    const fallback = publicTurns.find(row => buriedKey(row) === key) ?? buriedTurn(board, key);
    return fallback ? [fallback] : [];
  });
  if (!handover) return { buried, starts };
  const outgoing = currentSlot(before);
  if (outgoing) buried = spendBuried(buried, { board: before, slot: outgoing, boundary: "end" }, after);
  const slot = currentSlot(after);
  if (slot) {
    const incoming: TurnBoundary = { board: after, slot, boundary: "start" };
    for (const event of [...passedTurns(buried, incoming), incoming]) {
      if (event.boundary === "start" && countedBoundary(event, buried).slot.memberIds.includes(instanceId)) {
        starts.push({ round: event.board.currentRound, extra: isExtraTurn(event.slot.id),
          buried: !!event.buried || !!member.inGrave, passed: !!event.buried });
      }
      buried = spendBuried(buried, event, after);
    }
  }
  return { buried, starts };
}
