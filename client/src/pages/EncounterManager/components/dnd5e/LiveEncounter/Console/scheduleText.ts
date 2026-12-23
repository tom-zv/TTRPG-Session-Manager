import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { linkedReserve, reminderPlace, type PlannedReminder, type ReminderTiming, type ReserveLink } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { RosterState, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { shownScore, turnLabel } from "../../Shared/turnText.js";

type Place = Pick<ReminderTiming, "count" | "side">;

export const placeText = ({ count, side }: Place) => {
  const edge = side === "start" ? "Start" : "End";
  return count === null ? `${edge} of round` : `Initiative ${shownScore(count)} · ${edge}`;
};
export const timeText = (round: number, place: Place) => `Round ${round} · ${placeText(place)}`;

/** One reminder as it was read. A choice made for it holds for nothing else. */
export const reminderKey = ({ reminderId, round, revision }: Pick<PlannedReminder, "reminderId" | "round" | "revision">) =>
  `${reminderId}:${round}:${revision}`;

const nameOn = (board: RosterState, entities: readonly DnD5eEntity[]) => (slot: TurnSlot) =>
  turnLabel(board.roster.groups, entities, slot.id, slot.memberIds);

/** Whose turns a reminder falls between, as the board stands. Undefined while the board cannot tell. */
export function neighbours(board: RosterState, entities: readonly DnD5eEntity[], timing: ReminderTiming): string | undefined {
  const place = reminderPlace(board, timing);
  if (!place) return undefined;
  const name = nameOn(board, entities);
  const { at, after, before } = place;
  if (timing.count === null) {
    return timing.side === "start" ? before && `Before ${name(before)}, the first to act` : after && `After ${name(after)}, the last to act`;
  }
  const count = shownScore(timing.count);
  if (at.length) {
    const who = at.length > 2 ? `all ${at.length} turns` : at.map(name).join(" and ");
    return `${timing.side === "start" ? "Before" : "After"} ${who} at ${count}`;
  }
  return `${between(name, after, before)} · Nobody acts at ${count}`;
}

const between = (name: (slot: TurnSlot) => string, after?: TurnSlot, before?: TurnSlot) =>
  [after && `after ${name(after)}`, before && `before ${name(before)}`].filter(Boolean).join(", ").replace(/^./, first => first.toUpperCase());

/** Where a reminder that left this turn's review comes up now. */
export function movedTo(board: RosterState, entities: readonly DnD5eEntity[], item: PlannedReminder): string {
  const place = reminderPlace(board, item);
  return place ? between(nameOn(board, entities), place.after, place.before).replace(/^./, first => first.toLowerCase()) : "later";
}

export function linkStatus(state: RosterState, link: ReserveLink) {
  const { waiting, total, status } = linkedReserve(state, link);
  const text = status === "waiting" ? (waiting.length === total ? `${total} waiting` : `${waiting.length} of ${total} waiting`)
    : status === "active" ? (total === 1 ? "Active" : `All ${total} active`)
      : status === "gone" ? "None waiting" : "Entry missing";
  return { waiting, text };
}
