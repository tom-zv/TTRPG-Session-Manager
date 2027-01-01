import { applyRosterChange, hasExtraTurn } from "./roster.js";
import { placeChange } from "./openingOrder.js";
import { rollNpcInitiative } from "./prep.js";
import { partName, replaceRepresentatives, type RollFacts } from "./rosterSharing.js";
import type { PlacementRequest, ResolvedRosterChange } from "./rosterRequest.js";
import type { RosterMember, RosterState, SlotId, TurnGroup, TurnSlot } from "./rosterTypes.js";
import { currentSlot, extraSlotId, turnSlots } from "./turnSlots.js";

/** One turn waiting in reserve: a shared one, or a combatant with one or both of its turns. */
export interface ReserveEntry {
  /** The position it takes when all of it arrives. Stable while anyone of it waits. */
  id: SlotId;
  group?: TurnGroup;
  members: RosterMember[];
  /** The scores it is staged with, main turn first. Null is a blank. */
  scores: (number | null)[];
}

const score = (turn: { initiative: number; initiativeEntered: boolean }) => turn.initiativeEntered ? turn.initiative : null;

/** Everyone in reserve, once each, in the order they were added. */
export function reserveEntries(state: RosterState): ReserveEntry[] {
  const entries = new Map<SlotId, ReserveEntry>();
  for (const member of state.entityStates) {
    if (member.inGrave || !member.inReserve) continue;
    const { instanceId } = member;
    const group = state.roster.groups.find(item => item.memberIds.includes(instanceId));
    const id: SlotId = group ? `group:${group.id}` : `actor:${instanceId}`;
    const extra = state.roster.extraTurns?.find(turn => turn.instanceId === instanceId);
    const entry = entries.get(id) ?? { id, group, members: [], scores: [score(group ?? member), ...(extra ? [score(extra)] : [])] };
    entry.members.push(member);
    entries.set(id, entry);
  }
  return [...entries.values()];
}

/** The entry a combatant waits in, for whatever wants to lead the GM to it. */
export const reserveEntryOf = (state: RosterState, instanceId: number) =>
  reserveEntries(state).find(entry => entry.members.some(member => member.instanceId === instanceId));

/** The turn that an arrival asked to act next comes after: the last one already queued, else the one being
 * taken. Null while nobody acts, when there is nothing to come after. */
export function insertTarget(state: RosterState): TurnSlot | null {
  const id = state.roster.schedule.actNext.at(-1);
  return turnSlots(state).find(slot => slot.id === id) ?? currentSlot(state) ?? null;
}

export type InsertRefusal = "noTurn" | "player" | "twoTurns" | "blank";

/** Why these arriving members cannot act next, or null when they can. A roll still to come counts as a score. */
export function insertRefusal(state: RosterState, memberIds: readonly number[], roles: RollFacts, entered: boolean): InsertRefusal | null {
  if (!insertTarget(state)) return "noTurn";
  if (hasPlayer(state, memberIds, roles)) return "player";
  if (hasExtraTurn(state, memberIds)) return "twoTurns";
  return entered ? null : "blank";
}

const hasPlayer = (state: RosterState, memberIds: readonly number[], roles: RollFacts) =>
  state.entityStates.some(member => memberIds.includes(member.instanceId) && roles.get(member.templateId)?.role === "pc");

export type PlacementRefusal = "unavailable" | "withdrawal" | "playerRoll" | "unknownRoll" | "twoScores" | InsertRefusal;

/** The refusal as the GM reads it, from the server and beside a control that is off. */
export function placementRefusalText(refusal: PlacementRefusal, names: string): string {
  switch (refusal) {
    case "unavailable": return "These combatants can no longer be moved together. Check the current roster and try again.";
    case "withdrawal": return `Nobody returns to reserve during combat: ${names}. Undo the deployment, or hide them instead.`;
    case "playerRoll": return `A player character’s turn is never rolled: ${names}. Enter the player’s total or leave it blank.`;
    case "unknownRoll": return `Nobody here has a known Dexterity: ${names}. Enter a total or leave it blank.`;
    case "twoScores": return `${names} arrives with both scores. Edit them on the board.`;
    case "noTurn": return `No turn is running, so ${names} cannot act next. Deploy in the normal order.`;
    case "player": return `Act next is unavailable for player characters: ${names}. Deploy in the normal order.`;
    case "twoTurns": return `Act next is unavailable for two turns: ${names}. Deploy in the normal order.`;
    case "blank": return `Act next needs a score: ${names}. Enter or roll one first.`;
  }
}

/**
 * Resolves one move into or out of reserve into the ordinary changes that record it, the move itself last.
 * Members taken from a shared turn leave it first, under a name of their own, so whoever stays keeps the
 * turn as it was. A new score is recorded before they arrive, so their place is decided with it. The server
 * runs it on the locked board and the preview on the board shown. Without a die a turn to be rolled stays
 * blank, as before the dice.
 */
export function resolvePlacement(state: RosterState, request: PlacementRequest, facts: RollFacts, rollDie?: (sides: number) => number, notes?: string[]):
  { changes: ResolvedRosterChange[]; board: RosterState } | { refusal: PlacementRefusal } {
  const { memberIds } = request;
  const deploy = request.type === "deploy";
  if (!deploy && state.phase === "running") return { refusal: "withdrawal" };
  const members = state.entityStates.filter(member => memberIds.includes(member.instanceId));
  const origin = state.roster.groups.find(group => group.memberIds.includes(memberIds[0]));
  if (!members.length || members.length !== memberIds.length || members.some(member => member.inGrave || member.inReserve !== deploy) ||
    members.length > 1 && !memberIds.every(id => origin?.memberIds.includes(id))) return { refusal: "unavailable" };

  const changes: ResolvedRosterChange[] = [];
  let board = state;
  const add = (change: ResolvedRosterChange) => {
    const next = applyRosterChange(board, change);
    if (!next) return false;
    changes.push(change);
    board = next;
    return true;
  };
  if (origin && members.length < origin.memberIds.length) {
    const roller = members.find(member => member.instanceId === origin.rollerId) ??
      members.find(member => member.templateId === state.entityStates.find(row => row.instanceId === origin.rollerId)?.templateId) ??
      members.find(member => rollNpcInitiative(facts.get(member.templateId), () => 1) !== null) ?? members[0];
    const moving = origin.memberIds.filter(id => memberIds.includes(id));
    const groupId = state.roster.nextGroupId;
    if (!add(moving.length === 1 ? { type: "split", memberIds: moving }
      : { type: "group", memberIds: moving, name: partName(state.roster.groups, origin.name), rollerId: roller.instanceId })) return { refusal: "unavailable" };
    if (origin.credit && moving.length > 1) add({ type: "editGroup", groupId, credit: origin.credit });
    for (const change of replaceRepresentatives(state, board, facts)) if (change.groupId === origin.id) add(change);
  }

  const [first] = memberIds;
  const own = () => board.roster.groups.find(group => group.memberIds.includes(first)) ?? board.entityStates.find(member => member.instanceId === first)!;
  const second = () => board.roster.extraTurns?.find(turn => turn.instanceId === first);
  let rolling = false;
  if (deploy && request.initiative === "roll") {
    if (hasPlayer(state, memberIds, facts)) return { refusal: "playerRoll" };
    const group = board.roster.groups.find(entry => entry.memberIds.includes(first));
    const roller = board.entityStates.find(member => member.instanceId === (group?.rollerId ?? first))!;
    for (const [turn, extra] of [[own(), false], [second(), true]] as const) {
      // One of two turns that has its score keeps it. A roll asked for a single turn replaces the old one.
      if (!turn || turn.initiativeEntered && second()) continue;
      const total = rollNpcInitiative(facts.get(roller.templateId), rollDie ?? (() => 1), notes, { state: board, roller, extra });
      if (total === null) return { refusal: "unknownRoll" };
      rolling = true;
      if (rollDie) add({ type: "initiative", instanceId: first, initiative: total, ...(extra && { extra: true }) });
    }
  } else if (deploy && request.initiative !== undefined && request.initiative !== "roll") {
    if (second()) return { refusal: "twoScores" };
    if (score(own()) !== request.initiative) add({ type: "initiative", instanceId: first, initiative: request.initiative });
  }
  if (deploy && request.timing === "actNext") {
    const refusal = insertRefusal(state, memberIds, facts, rolling || own().initiativeEntered);
    if (refusal) return { refusal };
  }
  const move: ResolvedRosterChange = deploy
    ? { type: "deploy", memberIds, timing: request.timing, ...(request.hidden !== undefined && { hidden: request.hidden }) }
    : { type: "park", memberIds };
  return add(placeChange(board, move, new Map([...facts].map(([id, fact]) => [id, { dexterity: fact.dexterity }])))) ? { changes, board } : { refusal: "unavailable" };
}

/** The positions a combatant or shared turn takes on this board, both for one with two turns. */
export function positionsOf(state: RosterState, memberIds: readonly number[]): SlotId[] {
  const slot = turnSlots(state).find(entry => entry.id !== extraSlotId(memberIds[0]) && entry.memberIds.includes(memberIds[0]));
  return [...(slot ? [slot.id] : []), ...(hasExtraTurn(state, memberIds) ? [extraSlotId(memberIds[0])] : [])];
}
