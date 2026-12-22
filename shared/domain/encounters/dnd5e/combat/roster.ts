import type { DnD5eEncounterState } from "../encounter.js";
import type { DnD5eEntityState } from "../entity.js";
import type { RosterEdit } from "./rosterRequest.js";
import type { Roster, RosterChange, RosterMember, RosterState, SlotId, TurnGroup } from "./rosterTypes.js";
import {
  currentSlot, expandedOrder, extraSlotId, normalizeTurns, placeTurns, reconcileTurns, slotRank, sortByRank, turnSlots, turnStatus,
} from "./turnSlots.js";

interface StoredState extends DnD5eEncounterState {
  entityStates: (DnD5eEntityState & Partial<RosterMember>)[];
  roster?: Roster;
  turnGeneration?: number;
}

function groupOf(state: RosterState, id: number) {
  return state.roster.groups.find(group => group.memberIds.includes(id));
}

function synchronizeGroups(state: RosterState) {
  const members = new Map(state.entityStates.map(member => [member.instanceId, member]));
  const claimed = new Set<number>();
  const ids = new Set<number>();
  state.roster.groups = state.roster.groups.filter(group => {
    if (ids.has(group.id)) return false;
    ids.add(group.id);
    state.roster.nextGroupId = Math.max(state.roster.nextGroupId, group.id + 1);
    group.memberIds = group.memberIds.filter(id => {
      const member = members.get(id);
      if (!member || claimed.has(id)) return false;
      claimed.add(id);
      member.initiative = group.initiative;
      member.initiativeEntered = group.initiativeEntered;
      return true;
    });
    if (!group.memberIds.length) return false;
    if (!group.memberIds.includes(group.rollerId)) group.rollerId = group.memberIds[0];
    return true;
  });
  if (!state.roster.extraTurns) return;
  const extras = new Set<number>();
  state.roster.extraTurns = state.roster.extraTurns.filter(({ instanceId }) => {
    if (!members.has(instanceId) || claimed.has(instanceId) || extras.has(instanceId)) return false;
    extras.add(instanceId);
    return true;
  });
  if (!extras.size) delete state.roster.extraTurns;
}

/** A combatant with two turns is always on its own, so neither turn can be shared. */
export function hasExtraTurn(state: RosterState, memberIds: readonly number[]) {
  return !!state.roster.extraTurns?.some(turn => memberIds.includes(turn.instanceId));
}

/** Call after legacy phase and grave normalization. Never infer groups from equal rolls or
 * the obsolete group field. Old zeroes were entered values. */
export function normalizeRoster(snapshot: StoredState, party: ReadonlySet<number> = new Set()): RosterState {
  const state = structuredClone(snapshot);
  const saved = state.roster?.version === 1 ? state.roster : undefined;
  const roster: Roster = saved ?? {
    version: 1, groups: [], nextGroupId: 1, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
  };
  const entityStates = state.entityStates.map(member => {
    const { templateId, instanceId } = member;
    state.nextInstanceId = Math.max(state.nextInstanceId, instanceId + 1);
    const highest = roster.lastCopyNumber[templateId] ?? 0;
    const suffix = Number(member.displayName?.match(/ (\d+)$/)?.[1]);
    const copyNumber = member.copyNumber ?? (Number.isSafeInteger(suffix) && suffix > 0 ? suffix : highest + 1);
    roster.lastCopyNumber[templateId] = Math.max(highest, copyNumber);
    return {
      ...member, copyNumber, inReserve: !member.inGrave && (member.inReserve ?? false),
      affiliation: member.affiliation ?? (party.has(templateId) ? "party" : "enemy"),
      initiativeEntered: member.initiativeEntered ?? true,
    } satisfies RosterMember;
  });
  const result = { ...state, entityStates, roster, turnGeneration: state.turnGeneration ?? 0 };
  synchronizeGroups(result);
  return normalizeTurns(result, saved?.schedule);
}

/** After replaying a correction, restore membership and scheduling but never reuse allocated IDs.
 * restoreCombat owns turnGeneration, including its single guard increment. */
export function retainRosterAllocations(restored: RosterState, live: RosterState): RosterState {
  const lastCopyNumber = { ...restored.roster.lastCopyNumber };
  for (const [id, highest] of Object.entries(live.roster.lastCopyNumber)) {
    lastCopyNumber[Number(id)] = Math.max(lastCopyNumber[Number(id)] ?? 0, highest);
  }
  return {
    ...restored, nextInstanceId: Math.max(restored.nextInstanceId, live.nextInstanceId),
    roster: { ...restored.roster, lastCopyNumber, nextGroupId: Math.max(restored.roster.nextGroupId, live.roster.nextGroupId) },
  };
}

function addMember(state: RosterState, change: Extract<RosterChange, { type: "add" }>) {
  const { member, name } = change;
  const { templateId } = member;
  const copyNumber = (state.roster.lastCopyNumber[templateId] ?? 0) + 1;
  state.roster.lastCopyNumber[templateId] = copyNumber;
  if (copyNumber > 1) {
    for (const existing of state.entityStates) {
      if (existing.templateId !== templateId || existing.displayName !== undefined) continue;
      existing.displayName = `${name} ${existing.copyNumber}`;
      existing.displayNameSource = "automatic";
    }
  }
  state.entityStates.push({
    ...structuredClone(member), instanceId: state.nextInstanceId++, copyNumber,
    displayName: member.displayName ?? (copyNumber === 1 ? undefined : `${name} ${copyNumber}`),
    displayNameSource: member.displayName !== undefined ? "explicit" : copyNumber > 1 ? "automatic" : undefined,
    affiliation: change.partyMember ? "party" : "enemy", initiativeEntered: change.initiativeEntered ?? false,
    inGrave: false, inReserve: change.inReserve ?? false,
  });
}

function detach(state: RosterState, memberIds: number[]) {
  for (const group of state.roster.groups) group.memberIds = group.memberIds.filter(id => !memberIds.includes(id));
}

function newGroup(state: RosterState, memberIds: number[], data: Omit<TurnGroup, "id" | "memberIds">) {
  state.roster.groups.push({ ...data, id: state.roster.nextGroupId++, memberIds: [...memberIds] });
}

function sameMembers(left: number[], right: number[]) {
  return left.length === right.length && new Set(left).size === left.length && right.every(id => left.includes(id));
}

/** Deploy or park one slot (possibly a subset of it). Leave the original identity on the
 * waiting remainder so a second deployment cannot accidentally reuse the first slot. */
function moveMembers(state: RosterState, members: RosterMember[], change: Extract<RosterChange, { type: "park" | "deploy" }>) {
  const deploy = change.type === "deploy";
  const group = groupOf(state, members[0].instanceId);
  if (members.some(member => member.inGrave || member.inReserve !== deploy)) return false;
  if (members.length > 1 && !group) return false;
  if (group) {
    if (!members.every(member => group.memberIds.includes(member.instanceId))) return false;
    if (members.length < group.memberIds.length) {
      const moving = group.memberIds.filter(id => change.memberIds.includes(id));
      detach(state, moving);
      newGroup(state, moving, { ...group, rollerId: moving.includes(group.rollerId) ? group.rollerId : moving[0] });
    }
  }
  for (const member of members) {
    member.inReserve = !deploy;
    if (deploy) member.hidden = change.hidden;
  }
  return true;
}

function changeMembership(state: RosterState, change: Extract<RosterChange, { memberIds: number[] }>) {
  const { memberIds } = change;
  const members = state.entityStates.filter(member => memberIds.includes(member.instanceId));
  if (!members.length || members.length !== memberIds.length) return false;
  if (change.type === "park" || change.type === "deploy") return moveMembers(state, members, change);

  if (change.type === "split") {
    detach(state, memberIds);
    return true;
  }
  if (hasExtraTurn(state, memberIds)) return false;
  const reserve = members[0].inReserve;
  if (members.some(member => member.inGrave || member.inReserve !== reserve)) return false;
  if (change.type === "join") {
    const group = state.roster.groups.find(item => item.id === change.groupId);
    if (!group || memberIds.some(id => group.memberIds.includes(id))) return false;
    const target = state.entityStates.find(member => group.memberIds.includes(member.instanceId) && !member.inGrave);
    if (!target || target.inReserve !== reserve) return false;
    detach(state, memberIds);
    group.memberIds.push(...memberIds);
    return true;
  }
  const roller = members.find(member => member.instanceId === change.rollerId);
  if (!roller || !change.name.trim()) return false;
  detach(state, memberIds);
  newGroup(state, memberIds, { name: change.name.trim(), rollerId: change.rollerId,
    initiative: roller.initiative, initiativeEntered: roller.initiativeEntered });
  return true;
}

/** Move a newly scored turn to its recorded place in the tie. False when that place is not in the tie. */
function placeInTie(state: RosterState, id: SlotId, before: SlotId | null | undefined): boolean {
  if (before === undefined) return true;
  const slots = sortByRank(state, turnSlots(state));
  const moving = slots.find(slot => slot.id === id);
  if (!moving) return false;
  const rest = slots.filter(slot => slot !== moving);
  const tied = rest.filter(slot => slotRank(state, slot) === slotRank(state, moving));
  if (!tied.length) return before === null;
  const at = before === null ? rest.indexOf(tied[tied.length - 1]) + 1 : rest.findIndex(slot => slot.id === before && tied.includes(slot));
  if (at < 0) return false;
  rest.splice(at, 0, moving);
  Object.assign(state, placeTurns(state, rest));
  return true;
}

function orderPositions(state: RosterState, positions: readonly SlotId[]) {
  const slots = new Map(turnSlots(state).map(slot => [slot.id, slot]));
  const order = positions.flatMap(id => slots.get(id) ?? []);
  if (order.length !== positions.length || order.length !== slots.size || new Set(positions).size !== slots.size) return false;
  if (sortByRank(state, [...order]).some((slot, index) => slot !== order[index])) return false;
  Object.assign(state, placeTurns(state, order));
  return true;
}

function edit(state: RosterState, change: RosterEdit): boolean {
  switch (change.type) {
    case "add": {
      const instanceId = state.nextInstanceId;
      addMember(state, change);
      if (!placeInTie(state, `actor:${instanceId}`, change.before)) return false;
      // The new member has no previous occurrence to merge into the destination.
      return change.groupId === undefined || changeMembership(state, {
        type: "join", groupId: change.groupId, memberIds: [instanceId],
      });
    }
    case "group":
    case "join":
    case "split":
    case "park":
      return changeMembership(state, change);
    case "deploy":
      return changeMembership(state, change) && (!change.positions || orderPositions(state, change.positions));
    case "editGroup": {
      const group = state.roster.groups.find(item => item.id === change.groupId);
      if (!group || change.name?.trim() === "") return false;
      if (change.memberIds && !sameMembers(change.memberIds, group.memberIds)) return false;
      if (change.rollerId !== undefined && !group.memberIds.includes(change.rollerId)) return false;
      group.memberIds = [...(change.memberIds ?? group.memberIds)];
      group.name = change.name?.trim() ?? group.name;
      group.rollerId = change.rollerId ?? group.rollerId;
      if (change.credit === null) delete group.credit;
      else if (change.credit !== undefined) group.credit = change.credit;
      return true;
    }
    case "order": {
      if ("positions" in change) return orderPositions(state, change.positions);
      const order = change.initiativeOrder;
      if (!sameMembers(order, state.initiativeOrder)) return false;
      state.initiativeOrder = [...order];
      const expanded = expandedOrder(sortByRank(state, turnSlots(state)));
      return expanded.every((id, index) => id === order[index]);
    }
  }

  const member = state.entityStates.find(item => item.instanceId === change.instanceId);
  if (!member) return false;
  const group = groupOf(state, member.instanceId);
  switch (change.type) {
    case "remove":
      state.entityStates.splice(state.entityStates.indexOf(member), 1);
      return true;
    case "bury":
      if (member.inReserve || member.inGrave) return false;
      member.inGrave = true;
      return true;
    case "restore":
      if (!member.inGrave) return false;
      member.inGrave = false;
      return !change.positions || orderPositions(state, change.positions);
    case "initiative": {
      const target = change.extra ? state.roster.extraTurns?.find(turn => turn.instanceId === member.instanceId) : group ?? member;
      if (!target) return false;
      target.initiative = change.initiative ?? 0;
      target.initiativeEntered = change.initiative !== null;
      return placeInTie(state, change.extra ? extraSlotId(member.instanceId) : group ? `group:${group.id}` : `actor:${member.instanceId}`,
        change.before);
    }
    case "addTurn": {
      const { instanceId } = member;
      if (group || member.inGrave || hasExtraTurn(state, [instanceId])) return false;
      state.roster.extraTurns = [...state.roster.extraTurns ?? [],
        { instanceId, initiative: change.initiative ?? 0, initiativeEntered: change.initiative !== null }];
      return placeInTie(state, extraSlotId(instanceId), change.before);
    }
    case "removeTurn": {
      const { instanceId } = member;
      // The turn being taken has to finish first, so its end is counted at its own position.
      if (member.inGrave || !hasExtraTurn(state, [instanceId]) || currentSlot(state)?.id === extraSlotId(instanceId)) return false;
      state.roster.extraTurns = state.roster.extraTurns!.filter(turn => turn.instanceId !== instanceId);
      if (!state.roster.extraTurns.length) delete state.roster.extraTurns;
      return true;
    }
    case "identity":
      for (const key of ["displayName", "displayNameSource", "publicIdentity"] as const) delete member[key];
      if (change.displayName !== null) member.displayName = change.displayName;
      if (change.displayNameSource !== null) member.displayNameSource = change.displayNameSource;
      if (change.publicIdentity) member.publicIdentity = structuredClone(change.publicIdentity);
      return true;
    case "edit":
      if (change.displayName?.trim() === "") return false;
      if (change.displayName !== undefined) {
        member.displayName = change.displayName.trim();
        member.displayNameSource = "explicit";
      }
      if (change.privateLabel !== undefined) {
        if (change.privateLabel?.trim()) member.privateLabel = change.privateLabel.trim();
        else delete member.privateLabel;
      }
      // The member form resends the side it shows with every other edit, so only a different one is a choice.
      if (change.affiliation !== undefined && change.affiliation !== member.affiliation) {
        member.affiliation = change.affiliation;
        member.affiliationSource = "explicit";
      }
      if (change.hidden !== undefined) member.hidden = change.hidden;
      return true;
  }
}

/** No effects or authority changes are executed here. Failed edits leave the input untouched. */
export function applyRosterChange(state: RosterState, change: RosterEdit): RosterState | null {
  const insert = change.type === "deploy" && change.timing === "actNext";
  if (insert && (state.phase !== "running" || !state.initiativeOrder.length)) return null;
  // One insert cannot stand for two positions. Both take their normal places instead.
  if (insert && hasExtraTurn(state, change.memberIds)) return null;
  const draft = structuredClone(state);
  if (!edit(draft, change)) return null;
  synchronizeGroups(draft);
  return reconcileTurns(state, draft, insert ? change.memberIds[0] : undefined, "shown" in change && change.shown);
}

/** Members whose turn this round has begun or passed, and whom this join or group would combine
 * with members still waiting. The merged slot would be skipped until the next round, so a live
 * request is refused. Replay must keep accepting merges recorded before this rule. */
export function mergedAfterActing(state: RosterState, change: Extract<RosterChange, { type: "join" | "group" }>): RosterMember[] {
  const after = state.phase === "running" ? applyRosterChange(state, change) : null;
  if (!after) return [];
  const waiting = new Set(turnSlots(state).filter(slot => ["queued", "waiting"].includes(turnStatus(state, slot.id)))
    .flatMap(slot => slot.memberIds));
  const acting = currentSlot(after)?.id;
  // The acting slot takes its turn now, whoever joins it.
  const merged = turnSlots(after).find(slot => slot.id !== acting && slot.memberIds.some(id => waiting.has(id)) &&
    slot.memberIds.some(id => !waiting.has(id)));
  return state.entityStates.filter(member => merged?.memberIds.includes(member.instanceId) && !waiting.has(member.instanceId));
}
