import type {
  AwayTurn, ExtraSlotId, ExtraTurn, ReachedPlace, RosterState, SlotId, StoredOccurrence, TurnKey, TurnSchedule, TurnSlot, TurnToken,
} from "./rosterTypes.js";

export function isExtraTurn(id: SlotId): id is ExtraSlotId {
  return id.startsWith("extra:");
}

export function extraSlotId(instanceId: number): ExtraSlotId {
  return `extra:${instanceId}`;
}

export function turnKeys(slot: TurnSlot): TurnKey[] {
  return isExtraTurn(slot.id) ? [slot.id] : slot.memberIds;
}

/** Explicit groups alone confer shared turns. Legacy entity.group values have no authority. */
export function turnSlots(state: RosterState): TurnSlot[] {
  const active = new Map(state.entityStates.filter(m => !m.inGrave && !m.inReserve).map(m => [m.instanceId, m]));
  const byMember = new Map<number, TurnSlot>();
  for (const group of state.roster.groups) {
    const memberIds = group.memberIds.filter(id => active.has(id));
    const slot: TurnSlot = { id: `group:${group.id}`, memberIds, initiative: group.initiative };
    for (const id of memberIds) byMember.set(id, slot);
  }
  const extras = (state.roster.extraTurns ?? []).filter(turn => active.has(turn.instanceId));
  const slots = new Set<TurnSlot>();
  const place = (id: number) => {
    const member = active.get(id);
    if (!member) return;
    slots.add(byMember.get(id) ?? { id: `actor:${id}`, memberIds: [id], initiative: member.initiative });
    active.delete(id);
  };
  const placeExtras = (through: number) => {
    while (extras.length && (extras[0].at ?? Infinity) <= through) {
      const { instanceId, initiative } = extras.shift()!;
      slots.add({ id: extraSlotId(instanceId), memberIds: [instanceId], initiative });
    }
  };
  for (const [index, id] of state.initiativeOrder.entries()) {
    placeExtras(index);
    place(id);
  }
  placeExtras(state.initiativeOrder.length);
  for (const id of [...active.keys()]) place(id);
  placeExtras(Infinity);
  return [...slots];
}

/** Whether a turn's score was entered. A group answers for all its members. */
export function slotEntered(state: RosterState, slot: TurnSlot): boolean {
  if (isExtraTurn(slot.id)) {
    return state.roster.extraTurns?.find(turn => turn.instanceId === slot.memberIds[0])?.initiativeEntered ?? false;
  }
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

/** Each member once, at its main position. */
export function expandedOrder(slots: TurnSlot[]): number[] {
  return slots.flatMap(slot => isExtraTurn(slot.id) ? [] : slot.memberIds);
}

/** Store this order of positions. Extra turns are placed among the members, never listed as another one. */
export function placeTurns(state: RosterState, slots: TurnSlot[]): RosterState {
  const initiativeOrder = expandedOrder(slots);
  const { extraTurns } = state.roster;
  if (!extraTurns) return { ...state, initiativeOrder };
  const waiting = new Map(extraTurns.map(({ instanceId, initiative, initiativeEntered }) =>
    [instanceId, { instanceId, initiative, initiativeEntered }]));
  const placed: ExtraTurn[] = [];
  let at = 0;
  for (const slot of slots) {
    const turn = isExtraTurn(slot.id) && waiting.get(slot.memberIds[0]);
    if (!turn) at += slot.memberIds.length;
    else if (waiting.delete(turn.instanceId)) placed.push({ ...turn, at });
  }
  return { ...state, initiativeOrder, roster: { ...state.roster, extraTurns: [...placed, ...waiting.values()] } };
}

function actingSlot(slots: TurnSlot[], actor: number, occurrence?: StoredOccurrence) {
  return slots.find(slot => slot.id === occurrence?.position && slot.memberIds.includes(actor))
    ?? slots.find(slot => !isExtraTurn(slot.id) && slot.memberIds.includes(actor));
}

export function currentSlot(state: RosterState): TurnSlot | undefined {
  if (state.phase !== "running") return undefined;
  return actingSlot(turnSlots(state), state.initiativeOrder[state.currentTurn], state.roster.schedule.occurrence);
}

function countOf(state: RosterState, slot: TurnSlot): number | null {
  const rank = slotRank(state, slot);
  return rank === Number.NEGATIVE_INFINITY ? null : rank;
}

interface TurnCursor {
  id: SlotId;
  reached: number | null;
  place?: ReachedPlace;
}

/** How far the round has come: its furthest count and the position that reached it, which orders a tie.
 * A turn from before occurrences were stored knows only where its position stands now. */
export function turnCursor(state: RosterState, slot: TurnSlot): TurnCursor {
  const { occurrence, interrupted } = state.roster.schedule;
  if (occurrence) return storedCursor(state.roster.schedule, occurrence);
  return { id: (interrupted ?? slot).id, reached: interrupted?.initiative ?? countOf(state, slot) };
}

export function storedCursor({ interrupted, reachedBy }: TurnSchedule, { at, position, reached }: StoredOccurrence): TurnCursor {
  return { id: at ?? interrupted?.id ?? position, reached, ...(reachedBy && { place: reachedBy }) };
}

/** Which of these keys have a turn in play at the count the round has reached. */
const standing = (state: RosterState, keys: readonly TurnKey[], reached: number | null) =>
  turnSlots(state).filter(slot => slotRank(state, slot) === rankOfCount(reached)).flatMap(turnKeys).filter(key => keys.includes(key));

/** Who took the turn that reached the count, once a regroup takes any of them out of it. A join into that
 * turn takes nobody out, so the turn itself still marks the place. */
export function regroupedPlace(before: RosterState, after: RosterState, memberIds: readonly number[]): ReachedPlace | undefined {
  const { schedule } = before.roster;
  if (!schedule.occurrence) return undefined;
  const { id, reached, place } = storedCursor(schedule, schedule.occurrence);
  const members = place?.members ?? positionKeys(before, id);
  if (!place && (id === currentSlot(before)?.id || !members.some(key => memberIds.includes(Number(key))))) return undefined;
  const still = standing(after, members, reached);
  const moved = place?.moved || standing(before, members, reached).some(key => !still.includes(key));
  return { members, ...(moved && { moved }) };
}

export function rankOfCount(reached: number | null) {
  return reached ?? Number.NEGATIVE_INFINITY;
}

/** The turn being taken now, apart from the position it is taken at. Bind anything that belongs to one
 * actual turn to the run and `id`. The generation alone also changes when an edit replaces the grant. */
export interface TurnOccurrence {
  /** Null when the turn began before occurrences were stored. Nothing can be bound to it. */
  id: number | null;
  slot: TurnSlot;
  round: number;
  reached: number | null;
}

/** Compare the occurrence before and after `replayTurn` for the rounds and counts an advance crosses. */
export function turnOccurrence(state: RosterState): TurnOccurrence | null {
  const slot = currentSlot(state);
  if (!slot) return null;
  return { id: state.roster.schedule.occurrence?.id ?? null, slot, round: state.currentRound,
    reached: turnCursor(state, slot).reached };
}

/** Where a position stands in this round. `queued` acts before every `waiting` one. */
export function turnStatus(state: RosterState, id: SlotId): "current" | "queued" | "waiting" | "spent" {
  if (currentSlot(state)?.id === id) return "current";
  const { actNext, remaining } = state.roster.schedule;
  return actNext.includes(id) ? "queued" : remaining.includes(id) ? "waiting" : "spent";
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

/** Store the acting position. The schedule already excludes it. */
function takeTurn(state: RosterState, slots: TurnSlot[], current: TurnSlot, schedule: TurnSchedule): RosterState {
  const placed = placeTurns(state, slots);
  return { ...placed, currentTurn: placed.initiativeOrder.indexOf(current.memberIds[0]),
    roster: { ...placed.roster, schedule } };
}

/** Nobody acts. In a fight, `ended` keeps how far the round came and the places of those who left. */
function noTurn(state: RosterState, slots: TurnSlot[], ended?: TurnSchedule): RosterState {
  const placed = placeTurns(state, slots);
  return { ...placed, currentTurn: 0, roster: { ...placed.roster, schedule: { ...ended, actNext: [], remaining: [] } } };
}

/** The first turn of a round that had none. Expects the new generation. Outside combat only the order is kept. */
export function openTurns(state: RosterState, slots: TurnSlot[]): RosterState {
  if (state.phase !== "running" || !slots.length) return noTurn(state, slots);
  const occurrence = { id: state.turnGeneration, position: slots[0].id, reached: countOf(state, slots[0]) };
  return takeTurn(state, slots, slots[0], { ...restOfRound(slots, slots[0]), occurrence });
}

/** Initialize legacy saves, or retain the exact remaining positions of a stored round. A turn already
 * under way without an occurrence keeps none, so its older journal can still be restored. */
export function normalizeTurns(state: RosterState, saved?: TurnSchedule): RosterState {
  const slots = turnSlots(state);
  const previous = state.initiativeOrder;
  if (state.phase !== "running") return openTurns(state, slots);
  if (!slots.length) return noTurn(state, slots, saved);
  const start = previous.length ? Math.max(0, state.currentTurn) % previous.length : 0;
  let currentRound = state.currentRound;
  let current = slots[0];
  for (let offset = 0; offset < previous.length; offset++) {
    const index = (start + offset) % previous.length;
    const survivor = actingSlot(slots, previous[index], offset ? undefined : saved?.occurrence);
    if (!survivor) continue;
    current = survivor;
    if (index < start) currentRound++;
    break;
  }
  let schedule = restOfRound(slots, current);
  if (saved) {
    const { occurrence, ...rest } = saved;
    const valid = new Set(slots.map(slot => slot.id));
    valid.delete(current.id);
    schedule = { ...rest, actNext: saved.actNext.filter(id => valid.delete(id)),
      remaining: saved.remaining.filter(id => valid.delete(id)),
      ...(occurrence?.position === current.id && { occurrence }) };
  }
  return takeTurn({ ...state, currentRound }, slots, current, schedule);
}

/** Who acts after `outgoing`, with the round and count that turn begins at. The dock, the save preview,
 * the commit and the replay all read this one decision. */
function successor(state: RosterState, slots: TurnSlot[], schedule: TurnSchedule, outgoing: TurnSlot,
  cursor: TurnCursor) {
  const [insert, ...actNext] = schedule.actNext;
  const [regular, ...remaining] = schedule.remaining;
  const next = slots.find(slot => slot.id === (insert ?? regular));
  const slot = next ?? slots[0];
  const count = countOf(state, slot);
  const begun: StoredOccurrence = { id: state.turnGeneration + 1, position: slot.id, reached: count };
  if (!next) return { slot, wrap: true, schedule: settleAway(state, { ...restOfRound(slots, slot),
    ...newRound(state, schedule.away), occurrence: begun }) };
  const { id, initiative } = schedule.interrupted ?? outgoing;
  // An insert crosses no count of its own, nor does a turn still owed from above the reached one.
  const occurrence = !insert && rankOfCount(count) <= rankOfCount(cursor.reached) ? begun
    : { ...begun, reached: cursor.reached, ...(!(insert && cursor.id === id) && { at: cursor.id }) };
  const { away, reachedBy } = schedule;
  return { slot, wrap: false, schedule: settleAway(state,
    insert ? { ...schedule, actNext, interrupted: { id, initiative }, occurrence }
      : { actNext: [], remaining, occurrence, ...(away && { away }), ...(occurrence !== begun && reachedBy && { reachedBy }) }) };
}

/** Everyone out of play is still to be passed again. A removed second turn is forgotten by now. */
function newRound(state: RosterState, away?: AwayTurn[]): Pick<TurnSchedule, "away"> {
  const kept = away?.filter(({ key }) => rankOfKey(state, key) !== undefined).map(({ spent: _spent, ...turn }) => turn);
  return kept && (kept.length || !away?.length) ? { away: kept } : {};
}

/** The members or extra turn a position stands for, the dead of a group included. */
function positionKeys(state: RosterState, id: SlotId): TurnKey[] {
  if (isExtraTurn(id)) return [id];
  const number = Number(id.slice(id.indexOf(":") + 1));
  return id.startsWith("group:") ? state.roster.groups.find(group => group.id === number)?.memberIds ?? [] : [number];
}

/** Who took the turn that reached the count, the dead of a group included. */
export const cursorKeys = (state: RosterState, { id, place }: TurnCursor) => place?.members ?? positionKeys(state, id);

/** What a position out of play would sort by. A group's members repeat its score. */
function rankOfKey(state: RosterState, key: TurnKey): number | undefined {
  const turn = typeof key === "number" ? state.entityStates.find(member => member.instanceId === key)
    : state.roster.extraTurns?.find(({ instanceId }) => extraSlotId(instanceId) === key);
  return turn && (state.roster.blanksLast && !turn.initiativeEntered ? Number.NEGATIVE_INFINITY : turn.initiative);
}

/** A turn that begins passes everyone out of play above its count, and those tied ahead of it. Decided
 * then, so a later score cannot bring a passed turn back. */
function settleAway(state: RosterState, schedule: TurnSchedule): TurnSchedule {
  const { away, occurrence } = schedule;
  if (!away || !occurrence) return schedule;
  const cursor = storedCursor(schedule, occurrence);
  const reached = rankOfCount(cursor.reached);
  const acting = cursorKeys(state, cursor);
  return { ...schedule, away: away.map(turn => {
    const rank = rankOfKey(state, turn.key) ?? reached;
    const { ahead } = turn;
    const passed = rank === reached ? !!ahead && !acting.some(key => ahead.includes(key)) : rank > reached;
    return passed ? { ...turn, spent: true } : turn;
  }) };
}

/** The dock and advance use the same decision, including the round-tail insertion. */
export function scheduledSuccessor(state: RosterState): TurnSlot | undefined {
  const outgoing = currentSlot(state);
  return outgoing && successor(state, turnSlots(state), state.roster.schedule, outgoing, turnCursor(state, outgoing)).slot;
}

export function advanceTurn(state: RosterState, runId: string, expected: TurnToken | null | undefined) {
  const outgoing = currentSlot(state);
  if (!outgoing || !expected || runId !== expected.runId || state.turnGeneration !== expected.turnGeneration ||
      outgoing.id !== expected.slotId) return null;
  return finishTurn(state, outgoing);
}

/** Replay an already accepted nextTurn, including the original empty event shape. It changes nothing
 * itself, so it also forecasts the next boundary. */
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
  const slots = turnSlots(state);
  const next = successor(state, slots, state.roster.schedule, outgoing, turnCursor(state, outgoing));
  const after = takeTurn({
    ...state, entityStates: refreshReactions(state, next.slot.memberIds),
    currentRound: state.currentRound + Number(next.wrap), turnGeneration: state.turnGeneration + 1,
  }, slots, next.slot, next.schedule);
  return { state: after, outgoing, incoming: next.slot };
}

/** Whether the round has yet to come to a position that just arrived. In a tie it keeps the place it left,
 * and one without such a place comes after the position that reached the count, unless that one has
 * left or been rescored. */
function followsCursor(state: RosterState, slots: TurnSlot[], slot: TurnSlot, previous: TurnSchedule, cursor: TurnCursor) {
  const left = previous.away?.filter(turn => turnKeys(slot).includes(turn.key)) ?? [];
  if (left.some(turn => turn.spent)) return false;
  const index = slots.findIndex(candidate => candidate.id === cursor.id);
  if (!previous.occurrence) {
    return index >= 0 ? slots.indexOf(slot) > index : slot.initiative < (previous.interrupted?.initiative ?? cursor.reached ?? 0);
  }
  const rank = slotRank(state, slot);
  const reached = rankOfCount(cursor.reached);
  if (rank !== reached) return rank < reached;
  const ahead = left.find(turn => turn.ahead)?.ahead;
  if (ahead) return cursorKeys(state, cursor).some(key => ahead.includes(key));
  if (cursor.place) {
    // A regroup can change who orders a tie, so it no longer shows where that turn stood. During the same count
    // any arrival there then acts this round, a faster one too, which would have waited without the regroup.
    // Nobody acts twice and nobody loses a turn.
    const { members, moved } = cursor.place;
    return moved || standing(state, members, cursor.reached).length > 0;
  }
  return index >= 0 && slotRank(state, slots[index]) === reached && slots.indexOf(slot) > index;
}

/** The tied turns already out of play that come before this position, by the places they kept. A dead
 * member whose group still acts has the group's place among the living. */
function tiedAway(board: RosterState, slots: TurnSlot[], slot: TurnSlot, asShown = false): TurnKey[] {
  const living = new Set(slots.flatMap(other => positionKeys(board, other.id)));
  const tied = new Map((board.roster.schedule.away ?? []).flatMap(({ key, ahead, shown }) =>
    ahead && !living.has(key) && rankOfKey(board, key) === slotRank(board, slot) ? [[key, asShown && shown || ahead] as const] : []));
  const keys = turnKeys(slot);
  return [...tied].flatMap(([key, ahead]) => {
    // A Set also visits the turns added while it is being read.
    const before = new Set(ahead);
    for (const other of before) for (const next of tied.get(other) ?? []) before.add(next);
    return keys.some(id => before.has(id)) ? [] : [key];
  });
}

/** A second turn that was taken and then removed. Adding one again this round must not grant another. */
function takenBefore(state: RosterState, { key, spent }: AwayTurn) {
  return !!spent && typeof key === "string" && state.entityStates.some(member => extraSlotId(member.instanceId) === key);
}

/** The places of everyone now out of play. One removed for good is forgotten. */
function awayTurns(before: RosterState, after: RosterState, previousSlots: TurnSlot[], slots: TurnSlot[], cursor?: TurnCursor,
  keepShown = false) {
  const { away = [], actNext, remaining } = before.roster.schedule;
  const present = new Set(slots.flatMap(turnKeys));
  const kept = away.map(({ ahead, shown, ...turn }): AwayTurn =>
    ahead && rankOfKey(before, turn.key) === rankOfKey(after, turn.key) ? { ...turn, ahead, ...(shown && { shown }) } : turn);
  const left = previousSlots.flatMap((slot, index) => {
    const spent = !actNext.includes(slot.id) && !remaining.includes(slot.id);
    const ahead = previousSlots.slice(0, index).filter(other => slotRank(before, other) === slotRank(before, slot)).flatMap(turnKeys);
    const leaves = turnKeys(slot).some(key => !present.has(key));
    const shown = leaves && keepShown ? [...ahead, ...tiedAway(before, previousSlots, slot, true)] : [];
    if (leaves) ahead.push(...tiedAway(before, previousSlots, slot));
    // Whoever reached the count comes before a turn still waiting, even after leaving.
    if (!spent && cursor) ahead.push(...cursorKeys(before, cursor).filter(key => !ahead.includes(key)));
    const tied = ahead.filter(key => rankOfKey(before, key) === slotRank(before, slot));
    const differs = keepShown && leaves && (tied.length !== shown.length || tied.some(key => !shown.includes(key)));
    return turnKeys(slot).map((key): AwayTurn => ({ key, ahead, ...(differs && { shown }), ...(spent && { spent }) }));
  });
  return [...kept, ...left].filter(turn => !present.has(turn.key) &&
    (rankOfKey(after, turn.key) !== undefined || takenBefore(after, turn)));
}

/** The positions a change brings into play, main turns first, and for one that kept its place in a tie the
 * turns that came first there. A new score while it was away gives that place up. */
export function arrivedTurns(before: RosterState, after: RosterState) {
  const present = new Set(turnSlots(before).flatMap(turnKeys));
  const places = awayTurns(before, after, [], []);
  // A turn still owed when it left ends its list with the one that had reached the count, even where that
  // one stood behind it. If each lists the other, the one that lists it so gives way.
  const appended = (turn: AwayTurn, other: AwayTurn) => turn.ahead?.at(-1) === other.key && !!other.ahead?.includes(turn.key) &&
    (!turn.spent || other.ahead.at(-1) !== turn.key);
  // A newer departure says what was shown instead.
  const kept = places.map(turn => turn.shown ? { ...turn, ahead: turn.shown }
    : turn.ahead && places.some(other => !other.shown && appended(turn, other)) ? { ...turn, ahead: turn.ahead.slice(0, -1) } : turn);
  return {
    arrived: turnSlots(after).filter(slot => !turnKeys(slot).some(key => present.has(key)))
      .sort((a, b) => Number(isExtraTurn(a.id)) - Number(isExtraTurn(b.id))),
    ahead: (slot: TurnSlot) => kept.find(turn => turn.ahead && turnKeys(slot).includes(turn.key))?.ahead,
  };
}

/** Transfer pending turns by position through splits and merges. A spent or current member
 * must not get another ordinary turn just because its slot moved or changed identity. */
function reschedule(before: RosterState, state: RosterState, previousSlots: TurnSlot[], slots: TurnSlot[],
  current: TurnSlot | undefined, cursor: TurnCursor, insert?: number, keepShown?: boolean): TurnSchedule {
  const away = awayTurns(before, state, previousSlots, slots, cursor, keepShown);
  // A new score while out of play gives up the place in a tie.
  const previous = { ...before.roster.schedule, away: awayTurns(before, state, [], []) };
  const old = new Map<TurnKey, SlotId>();
  for (const slot of previousSlots) for (const key of turnKeys(slot)) old.set(key, slot.id);
  const pending = new Set([...previous.actNext, ...previous.remaining]);
  const priority = new Map<SlotId, number>();
  const remaining: SlotId[] = [];
  for (const slot of slots) {
    if (slot === current) continue;
    if (insert !== undefined && turnKeys(slot).includes(insert)) {
      priority.set(slot.id, previous.actNext.length);
      continue;
    }
    const sources = turnKeys(slot).map(key => old.get(key)).filter(id => id !== undefined);
    if (sources.some(id => !pending.has(id))) continue;
    const queued = previous.actNext.findIndex(id => sources.includes(id));
    if (queued >= 0) priority.set(slot.id, queued);
    else if (sources.length || followsCursor(state, slots, slot, previous, cursor)) remaining.push(slot.id);
  }
  const actNext = [...priority].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  const { occurrence, interrupted, reachedBy } = previous;
  return { actNext, remaining, ...(interrupted && { interrupted }), ...(reachedBy && { reachedBy }), ...(away.length && { away }),
    ...(occurrence && { occurrence: current ? { ...occurrence, position: current.id } : occurrence }) };
}

/** Someone arrives in a fight that nobody was left to act in. The round goes on with a turn it still
 * owes them, or else wraps to the first. */
function resumeTurns(before: RosterState, draft: RosterState, slots: TurnSlot[]): RosterState {
  const { schedule: previous } = before.roster;
  const away = awayTurns(before, draft, [], slots);
  if (!slots.length) {
    const ended = { ...previous };
    delete ended.away;
    return noTurn(draft, slots, { ...ended, ...(away.length && { away }) });
  }
  const turnGeneration = before.turnGeneration + 1;
  const begin = (current: TurnSlot, currentRound: number, schedule: TurnSchedule) => {
    const occurrence = { id: turnGeneration, position: current.id, reached: countOf(draft, current) };
    const { away: left, ...rest } = settleAway(draft, { ...schedule, occurrence });
    return takeTurn({ ...draft, turnGeneration, currentRound, entityStates: refreshReactions(draft, current.memberIds) },
      slots, current, { ...rest, ...(left?.length && { away: left }) });
  };
  // A fight that emptied before occurrences were stored does not say how far its round came.
  if (!previous.occurrence) return begin(slots[0], before.currentRound, { ...restOfRound(slots, slots[0]), away });
  const cursor = storedCursor(previous, previous.occurrence);
  const places = { ...previous, away: awayTurns(before, draft, [], []) };
  const [current, ...remaining] = slots.filter(slot => followsCursor(draft, slots, slot, places, cursor));
  return current ? begin(current, before.currentRound, { actNext: [], remaining: remaining.map(slot => slot.id), away })
    : begin(slots[0], before.currentRound + 1, { ...restOfRound(slots, slots[0]), ...newRound(draft, away) });
}

/** Reconcile a roster edit without running end/start effects. The only elapsed boundary here
 * is loss of the entire active slot. A changed grant alone advances the guard, not the clock. */
export function reconcileTurns(before: RosterState, draft: RosterState, insert?: number, keepShown?: boolean, more?: boolean): RosterState {
  const previous = turnSlots(before);
  const rolls = new Map(previous.flatMap(slot => turnKeys(slot).map(key => [key, slotRank(before, slot)] as const)));
  const slots = turnSlots(draft);
  // Retain saved order on edits and removals. Only insertions and changed rolls require sorting.
  if (slots.some(slot => turnKeys(slot).some(key => slotRank(draft, slot) !== rolls.get(key)))) sortByRank(draft, slots);
  const outgoing = currentSlot(before);
  // Between two arrivals of one addition nobody acts, and the round stays where it was.
  if (!outgoing && more && before.phase === "running") return { ...placeTurns(draft, slots), currentTurn: -1 };
  if (!outgoing) return before.phase === "running" ? resumeTurns(before, draft, slots) : openTurns(draft, slots);
  const cursor = turnCursor(before, outgoing);

  // An extra turn that is gone has ended. Only a shared turn can pass to other members.
  const current = slots.find(slot => slot.id === outgoing.id)
    ?? turnKeys(outgoing).map(key => slots.find(slot => turnKeys(slot).includes(key))).find(slot => slot !== undefined);
  const schedule = reschedule(before, draft, previous, slots, current, cursor, insert, keepShown);
  if (!slots.length) return noTurn({ ...draft, turnGeneration: before.turnGeneration + 1 }, slots, schedule);
  const next = current ? { slot: current, wrap: false, schedule }
    : successor({ ...draft, turnGeneration: before.turnGeneration }, slots, schedule, outgoing, cursor);
  const changed = turnGrantChanged(before, draft, outgoing, next.slot);
  // A handoff begins an actual turn, as an advance does.
  const entityStates = current ? draft.entityStates : refreshReactions(draft, next.slot.memberIds);
  return takeTurn({ ...draft, entityStates, currentRound: before.currentRound + Number(next.wrap),
    turnGeneration: before.turnGeneration + Number(changed) }, slots, next.slot, next.schedule);
}
