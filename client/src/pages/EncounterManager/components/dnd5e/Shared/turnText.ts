import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { RosterState, SlotId, TurnGroup, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { sharedTurn } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { extraSlotId, isExtraTurn, slotEntered, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { firstTurn, type TurnStart } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { reserveEntries, type ReserveEntry } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { memberLabel } from "./Effects/useEffectPicker.js";

/** A total as text, with a real minus sign and a dash for a turn without one. */
export const shownScore = (score: number | null) => score === null ? "—" : String(score).replace("-", "−");

/** A turn as a row of the GM’s board: a shared one by its group and how many take it, a turn of one by its
 * combatant. `tag` tells it from another turn of the same name and says what players do not see. */
export function turnParts(groups: readonly TurnGroup[], entities: readonly DnD5eEntity[], slotId: SlotId, memberIds: readonly number[]) {
  const group = sharedTurn(groups, slotId);
  const member = entities.find(entry => entry.instanceId === memberIds[0]);
  const hidden = entities.filter(entry => entry.hidden && memberIds.includes(entry.instanceId)).length;
  const tags = [isExtraTurn(slotId) && "Extra turn", !group && member && copyTag(member, entities),
    hidden > 0 && (hidden === memberIds.length ? "Hidden" : `${hidden} hidden`)];
  return { name: group ? `${group.name} × ${memberIds.length}` : member ? memberLabel(member, true) : slotId, tag: tags.filter(Boolean).join(" · ") };
}

/** One name for a turn in a control or a message. */
export function turnLabel(groups: readonly TurnGroup[], entities: readonly DnD5eEntity[], slotId: SlotId, memberIds: readonly number[]) {
  const member = entities.find(entry => entry.instanceId === memberIds[0]);
  const group = sharedTurn(groups, slotId);
  const copy = !group && member ? copyTag(member, entities) : undefined;
  const name = group?.name ?? (member ? memberLabel(member, true) : slotId);
  return `${name}${copy ? ` ${copy.toLowerCase()}` : ""}${isExtraTurn(slotId) ? " (extra turn)" : ""}`;
}

/** The copy number, where another copy is on the board and the name does not already end in it. */
export function copyTag(member: DnD5eEntity, entities: readonly DnD5eEntity[]) {
  if (member.copyNumber === undefined || entities.filter(other => other.templateId === member.templateId).length < 2) return undefined;
  return new RegExp(`(^|\\D)${member.copyNumber}$`).test(memberLabel(member, true)) ? undefined : `Copy ${member.copyNumber}`;
}

/** One combatant by the name the GM reads, told from another copy of the same name. */
export function combatantName({ entities }: { entities: readonly DnD5eEntity[] }, instanceId: number) {
  const member = entities.find(entry => entry.instanceId === instanceId);
  if (!member) return "A combatant";
  const copy = copyTag(member, entities);
  return `${memberLabel(member, true)}${copy ? ` ${copy.toLowerCase()}` : ""}`;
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

/** Where a combatant comes back into the order and when it first acts there, from the board that return would leave. */
export function returnText(before: RosterState, after: RosterState | null, instanceId: number) {
  const two = secondTurnReturn(before, after, instanceId);
  if (two) return { ...two, why: `${two.why} Both scores are kept.`, both: true };
  const slot = after && turnSlots(after).find(turn => turn.memberIds.includes(instanceId));
  const start = slot && firstTurn(before, after, [slot.id]);
  if (!start) return null;
  const group = sharedTurn(after.roster.groups, slot.id);
  const count = slotEntered(after, slot) ? `at initiative ${shownScore(slot.initiative)}` : "after every score";
  return { first: `${group ? `Rejoins ${group.name}` : "Returns"} ${count}.`,
    why: start.when === "now" ? "The turn starts now." : start.when === "thisRound" ? "Acts this round." : "Acts next round." };
}

export function startText(board: RosterState, { slot, when }: TurnStart, what = "First turn") {
  const count = slotEntered(board, slot) ? `at ${shownScore(slot.initiative)}` : "after every score";
  return when === "now" ? `${what} ${count} starts now` : `${what} ${count} ${when === "thisRound" ? "this round" : "next round"}`;
}

/** Names for things that must not read alike. Whatever still shares a name takes the next detail that is
 * known of it, and at last a number of its own. */
export function tellApart<T>(items: readonly T[], name: (item: T) => string, ...details: ((item: T) => string | undefined)[]): Map<T, string> {
  const names = new Map(items.map(item => [item, name(item)]));
  const alike = () => {
    const counts = new Map<string, number>();
    for (const text of names.values()) counts.set(text, (counts.get(text) ?? 0) + 1);
    return [...names].filter(([, text]) => counts.get(text)! > 1);
  };
  for (const detail of details) {
    for (const [item, text] of alike()) names.set(item, [text, detail(item)].filter(Boolean).join(" "));
  }
  const seen = new Map<string, number>();
  for (const [item, text] of alike()) {
    const count = (seen.get(text) ?? 0) + 1;
    seen.set(text, count);
    names.set(item, `${text} (${count})`);
  }
  return names;
}

/** What tells two turns of one name apart: the copy numbers in them, the creatures, and the sources. */
export function memberDetails<T>(of: (turn: T) => readonly DnD5eEntity[]) {
  const all = (turn: T, read: (member: DnD5eEntity) => string) => [...new Set(of(turn).map(read))].join(", ");
  return [(turn: T) => of(turn).map(member => `#${member.copyNumber}`).join(", "),
    (turn: T) => `(${all(turn, member => member.name)})`, (turn: T) => `(${all(turn, member => member.source)})`];
}

/** What each waiting turn is called: a shared one by its group, a turn of one by its combatant. Two of one
 * name are told apart by who is in them, then by what those are and where they come from. */
export function reserveNames(state: RosterState, entities: readonly DnD5eEntity[]): Map<SlotId, string> {
  const entries = reserveEntries(state);
  const of = ({ members }: ReserveEntry) => members.flatMap(row => entities.find(member => member.instanceId === row.instanceId) ?? []);
  const names = tellApart(entries, entry => sharedTurn(state.roster.groups, entry.id)?.name ?? memberLabel(of(entry)[0], true), ...memberDetails(of));
  return new Map([...names].map(([entry, name]) => [entry.id, name]));
}
