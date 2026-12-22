import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { RosterState, SlotId, TurnGroup, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { extraSlotId, isExtraTurn, slotEntered } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { firstTurn, type TurnStart } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { memberLabel } from "./Effects/useEffectPicker.js";

/** A total as text, with a real minus sign and a dash for a turn without one. */
export const shownScore = (score: number | null) => score === null ? "—" : String(score).replace("-", "−");

const sharedBy = (groups: readonly TurnGroup[], slotId: SlotId, memberIds: readonly number[]) =>
  memberIds.length > 1 ? groups.find(entry => `group:${entry.id}` === slotId) : undefined;

/** A turn as a row of the GM’s board: a shared one by its group and how many take it, a turn of one by its
 * combatant. `tag` tells it from another turn of the same name and says what players do not see. */
export function turnParts(groups: readonly TurnGroup[], entities: readonly DnD5eEntity[], slotId: SlotId, memberIds: readonly number[]) {
  const group = sharedBy(groups, slotId, memberIds);
  const member = entities.find(entry => entry.instanceId === memberIds[0]);
  const hidden = entities.filter(entry => entry.hidden && memberIds.includes(entry.instanceId)).length;
  const tags = [isExtraTurn(slotId) && "Extra turn", !group && member && copyTag(member, entities),
    hidden > 0 && (hidden === memberIds.length ? "Hidden" : `${hidden} hidden`)];
  return { name: group ? `${group.name} × ${memberIds.length}` : member ? memberLabel(member, true) : slotId, tag: tags.filter(Boolean).join(" · ") };
}

/** One name for a turn in a control or a message. */
export function turnLabel(groups: readonly TurnGroup[], entities: readonly DnD5eEntity[], slotId: SlotId, memberIds: readonly number[]) {
  const member = entities.find(entry => entry.instanceId === memberIds[0]);
  const copy = memberIds.length === 1 && member ? copyTag(member, entities) : undefined;
  const name = sharedBy(groups, slotId, memberIds)?.name ?? (member ? memberLabel(member, true) : slotId);
  return `${name}${copy ? ` ${copy.toLowerCase()}` : ""}${isExtraTurn(slotId) ? " (extra turn)" : ""}`;
}

/** The copy number, where another copy is on the board and the name does not already end in it. */
export function copyTag(member: DnD5eEntity, entities: readonly DnD5eEntity[]) {
  if (member.copyNumber === undefined || entities.filter(other => other.templateId === member.templateId).length < 2) return undefined;
  return new RegExp(`(^|\\D)${member.copyNumber}$`).test(memberLabel(member, true)) ? undefined : `Copy ${member.copyNumber}`;
}

/** The count of a turn, in words where it has none. */
export const countOf = (board: RosterState, slot: TurnSlot) => slotEntered(board, slot) ? shownScore(slot.initiative) : "no score";

/** The scores of a combatant's turns, main first. */
export function scoresOf(board: RosterState, instanceId: number) {
  const member = board.entityStates.find(row => row.instanceId === instanceId);
  const second = board.roster.extraTurns?.find(turn => turn.instanceId === instanceId);
  return [member, second].flatMap(turn => turn ? [shownScore(turn.initiativeEntered ? turn.initiative : null)] : []);
}

/** When a combatant with two turns first acts after it returns to the fight, from the board that return would
 * leave. Null for anyone else, or when the return is refused. */
export function secondTurnReturn(before: RosterState, after: RosterState | null, instanceId: number) {
  if (!after?.roster.extraTurns?.some(turn => turn.instanceId === instanceId)) return null;
  const ids: SlotId[] = [`actor:${instanceId}`, extraSlotId(instanceId)];
  const first = firstTurn(before, after, ids);
  if (!first) return null;
  const { remaining, actNext } = after.roster.schedule;
  const ahead = ids.filter(id => remaining.includes(id) || actNext.includes(id)).length;
  return {
    first: startText(after, first),
    why: first.when === "now" ? "The other turn keeps its place in the round." : ahead === 2 ? "Both turns are still ahead."
      : ahead === 1 ? `Only ${countOf(after, first.slot)} is still ahead. The other turn is not replayed.`
        : "Both turns have passed. Neither is replayed.",
  };
}

export function startText(board: RosterState, { slot, when }: TurnStart, what = "First turn") {
  const count = slotEntered(board, slot) ? `at ${shownScore(slot.initiative)}` : "after every score";
  return when === "now" ? `${what} ${count} starts now` : `${what} ${count} ${when === "thisRound" ? "this round" : "next round"}`;
}
