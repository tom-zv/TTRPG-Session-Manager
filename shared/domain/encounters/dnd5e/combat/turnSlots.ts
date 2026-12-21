import type { RosterState, SlotId, TurnSchedule, TurnSlot, TurnToken } from "./rosterTypes.js";

/** Explicit groups alone confer shared turns. Legacy entity.group values have no authority. */
export function turnSlots(state: RosterState): TurnSlot[] {
  const active = new Map(state.entityStates.filter(m => !m.inGrave && !m.inReserve).map(m => [m.instanceId, m]));
  const byMember = new Map<number, TurnSlot>();
  for (const group of state.roster.groups) {
    const memberIds = group.memberIds.filter(id => active.has(id));
    const slot: TurnSlot = { id: `group:${group.id}`, memberIds, initiative: group.initiative };
    for (const id of memberIds) byMember.set(id, slot);
  }
  const slots = new Set<TurnSlot>();
  for (const id of [...state.initiativeOrder, ...active.keys()]) {
    const member = active.get(id);
    if (!member) continue;
    slots.add(byMember.get(id) ?? { id: `actor:${id}`, memberIds: [id], initiative: member.initiative });
    active.delete(id);
  }
  return [...slots];
}

/** Whether a turn's score was entered. A group answers for all its members. */
export function slotEntered(state: RosterState, slot: TurnSlot): boolean {
  const group = state.roster.groups.find(entry => slot.id === `group:${entry.id}`);
  if (group) return group.initiativeEntered;
  return state.entityStates.find(member => member.instanceId === slot.memberIds[0])?.initiativeEntered ?? false;
}

/** What the turn sorts by. After a blank-last Start a turn with no score sorts below every total. */
export function slotRank(state: RosterState, slot: TurnSlot): number {
  return state.roster.blanksLast && !slotEntered(state, slot) ? Number.NEGATIVE_INFINITY : slot.initiative;
}

/** Highest rank first. Equal ranks keep their order. */
export function sortByRank(state: RosterState, slots: TurnSlot[]): TurnSlot[] {
  return slots.sort((a, b) => {
    const left = slotRank(state, a);
    const right = slotRank(state, b);
    return right > left ? 1 : right < left ? -1 : 0;
  });
}

export function expandedOrder(slots: TurnSlot[]): number[] {
  return slots.flatMap(slot => slot.memberIds);
}

export function currentSlot(state: RosterState): TurnSlot | undefined {
  if (state.phase !== "running") return undefined;
  const actor = state.initiativeOrder[state.currentTurn];
  return turnSlots(state).find(slot => slot.memberIds.includes(actor));
}

export function turnToken(state: RosterState, runId: string): TurnToken | null {
  const slot = currentSlot(state);
  return slot ? { runId, turnGeneration: state.turnGeneration, slotId: slot.id } : null;
}

/** Roster edits and corrections must invalidate the same grants, even when the slot ID survives. */
export function turnGrantChanged(before: RosterState, after: RosterState,
  outgoing = currentSlot(before), incoming = currentSlot(after)): boolean {
  if (!outgoing || !incoming) return outgoing !== incoming;
  return incoming.id !== outgoing.id || incoming.memberIds.length !== outgoing.memberIds.length ||
    incoming.memberIds.some((id, index) => id !== outgoing.memberIds[index] ||
      before.entityStates.find(m => m.instanceId === id)?.hidden !== after.entityStates.find(m => m.instanceId === id)?.hidden);
}

function restOfRound(slots: TurnSlot[], current: TurnSlot): TurnSchedule {
  return { actNext: [], remaining: slots.slice(slots.indexOf(current) + 1).map(slot => slot.id) };
}

/** Initialize legacy saves, or retain the exact remaining occurrences of a stored round. */
export function normalizeTurns(state: RosterState, saved?: TurnSchedule): RosterState {
  const slots = turnSlots(state);
  const initiativeOrder = expandedOrder(slots);
  const previous = state.initiativeOrder;
  const start = previous.length ? Math.max(0, state.currentTurn) % previous.length : 0;
  let currentRound = state.currentRound;
  let current = slots[0];
  if (state.phase === "running" && slots.length) {
    for (let offset = 0; offset < previous.length; offset++) {
      const index = (start + offset) % previous.length;
      const survivor = slots.find(slot => slot.memberIds.includes(previous[index]));
      if (!survivor) continue;
      current = survivor;
      if (index < start) currentRound++;
      break;
    }
  }
  let schedule: TurnSchedule = { actNext: [], remaining: [] };
  if (state.phase === "running" && current) {
    if (saved) {
      const valid = new Set(slots.map(slot => slot.id));
      valid.delete(current.id);
      schedule = { ...saved, actNext: saved.actNext.filter(id => valid.delete(id)),
        remaining: saved.remaining.filter(id => valid.delete(id)) };
    } else {
      schedule = restOfRound(slots, current);
    }
  }
  return { ...state, initiativeOrder, currentRound, currentTurn: current ? initiativeOrder.indexOf(current.memberIds[0]) : 0,
    roster: { ...state.roster, schedule } };
}

function successor(slots: TurnSlot[], schedule: TurnSchedule, outgoing: TurnSlot) {
  const [insert, ...actNext] = schedule.actNext;
  const [regular, ...remaining] = schedule.remaining;
  const next = slots.find(slot => slot.id === (insert ?? regular));
  if (!next) return { slot: slots[0], wrap: true, schedule: restOfRound(slots, slots[0]) };
  const interrupted = schedule.interrupted ?? { id: outgoing.id, initiative: outgoing.initiative };
  return { slot: next, wrap: false, schedule: insert ? { ...schedule, actNext, interrupted } : { actNext: [], remaining } };
}

/** The dock and advance use the same decision, including the round-tail insertion. */
export function scheduledSuccessor(state: RosterState): TurnSlot | undefined {
  const outgoing = currentSlot(state);
  return outgoing && successor(turnSlots(state), state.roster.schedule, outgoing).slot;
}

export function advanceTurn(state: RosterState, runId: string, expected: TurnToken | null | undefined) {
  const outgoing = currentSlot(state);
  if (!outgoing || !expected || runId !== expected.runId || state.turnGeneration !== expected.turnGeneration ||
      outgoing.id !== expected.slotId) return null;
  return finishTurn(state, outgoing);
}

/** Replay an already accepted nextTurn, including the original empty event shape. */
export function replayTurn(state: RosterState) {
  const outgoing = currentSlot(state);
  return outgoing ? finishTurn(state, outgoing) : null;
}

/** The members entering a turn refresh their reaction, all of a shared slot together. Nobody else does. */
function refreshReactions(state: RosterState, entering: readonly number[]) {
  return state.entityStates.map(member => entering.includes(member.instanceId) && member.reactionUsed
    ? { ...member, reactionUsed: false } : member);
}

function finishTurn(state: RosterState, outgoing: TurnSlot) {
  const next = successor(turnSlots(state), state.roster.schedule, outgoing);
  const after: RosterState = {
    ...state, entityStates: refreshReactions(state, next.slot.memberIds),
    roster: { ...state.roster, schedule: next.schedule },
    currentTurn: state.initiativeOrder.indexOf(next.slot.memberIds[0]),
    currentRound: state.currentRound + Number(next.wrap), turnGeneration: state.turnGeneration + 1,
  };
  return { state: after, outgoing, incoming: next.slot };
}

function followsCursor(slots: TurnSlot[], slot: TurnSlot, cursor: { id: SlotId; initiative: number }) {
  const index = slots.findIndex(candidate => candidate.id === cursor.id);
  return index < 0 ? slot.initiative < cursor.initiative : slots.indexOf(slot) > index;
}

/** Transfer pending turns by member through splits and merges. A spent or current member
 * must not get another ordinary turn just because its slot moved or changed identity. */
function reschedule(previous: TurnSchedule, previousSlots: TurnSlot[], slots: TurnSlot[],
  current: TurnSlot | undefined, outgoing: TurnSlot, insert?: number): TurnSchedule {
  const old = new Map<number, SlotId>();
  for (const slot of previousSlots) for (const id of slot.memberIds) old.set(id, slot.id);
  const pending = new Set([...previous.actNext, ...previous.remaining]);
  const cursor = previous.interrupted ?? outgoing;
  const priority = new Map<SlotId, number>();
  const remaining: SlotId[] = [];
  for (const slot of slots) {
    if (slot === current) continue;
    if (insert !== undefined && slot.memberIds.includes(insert)) {
      priority.set(slot.id, previous.actNext.length);
      continue;
    }
    const sources = slot.memberIds.map(id => old.get(id)).filter(id => id !== undefined);
    if (sources.some(id => !pending.has(id))) continue;
    const queued = previous.actNext.findIndex(id => sources.includes(id));
    if (queued >= 0) priority.set(slot.id, queued);
    else if (sources.length || followsCursor(slots, slot, cursor)) remaining.push(slot.id);
  }
  const actNext = [...priority].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  return { ...previous, actNext, remaining };
}

/** Reconcile a roster edit without running end/start effects. The only elapsed boundary here
 * is loss of the entire active slot. A changed grant alone advances the guard, not the clock. */
export function reconcileTurns(before: RosterState, draft: RosterState, insert?: number): RosterState {
  const previous = turnSlots(before);
  const rolls = new Map(previous.flatMap(slot => slot.memberIds.map(id => [id, slotRank(before, slot)] as const)));
  const slots = turnSlots(draft);
  // Retain saved order on edits and removals. Only insertions and changed rolls require sorting.
  if (slots.some(slot => slot.memberIds.some(id => slotRank(draft, slot) !== rolls.get(id)))) sortByRank(draft, slots);
  const initiativeOrder = expandedOrder(slots);
  const outgoing = before.phase === "running"
    ? previous.find(slot => slot.memberIds.includes(before.initiativeOrder[before.currentTurn])) : undefined;
  if (!outgoing || !slots.length) {
    return normalizeTurns({ ...draft, initiativeOrder, currentTurn: 0,
      turnGeneration: before.turnGeneration + Number(!!outgoing || (before.phase === "running" && slots.length > 0)) });
  }

  const current = slots.find(slot => slot.id === outgoing.id)
    ?? outgoing.memberIds.map(id => slots.find(slot => slot.memberIds.includes(id))).find(slot => slot !== undefined);
  const schedule = reschedule(before.roster.schedule, previous, slots, current, outgoing, insert);
  const next = current ? { slot: current, wrap: false, schedule } : successor(slots, schedule, outgoing);
  const changed = turnGrantChanged(before, draft, outgoing, next.slot);
  return { ...draft, initiativeOrder, currentTurn: initiativeOrder.indexOf(next.slot.memberIds[0]),
    currentRound: before.currentRound + Number(next.wrap), turnGeneration: before.turnGeneration + Number(changed),
    roster: { ...draft.roster, schedule: next.schedule } };
}
