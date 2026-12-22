import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { applyRosterChange } from "./roster.js";
import { arrivedTurns, extraSlotId, slotEntered, slotRank, sortByRank, turnKeys, turnSlots } from "./turnSlots.js";
import type { RosterEdit, ScoreRequest } from "./rosterRequest.js";
import type { ArrivalPlace, DeparturePlace, RosterChange, RosterState, SlotId, TiePlace, TurnSlot } from "./rosterTypes.js";

export interface OpeningTurn {
  slot: TurnSlot;
  /** A cleared total is stored as zero, so only this tells a blank from an entered 0. */
  entered: boolean;
}

export { slotEntered };

/** The order Start gives round 1: every entered total, highest first, then the blanks.
 * Equal totals and the blanks keep their stored order, so a deliberate tie order survives. */
export function openingTurns(state: RosterState): OpeningTurn[] {
  const turns = turnSlots(state).map(slot => ({ slot, entered: slotEntered(state, slot) }));
  const key = (turn: OpeningTurn) => turn.entered ? turn.slot.initiative : Number.NEGATIVE_INFINITY;
  return turns.sort((a, b) => key(b) - key(a));
}

/** Turns that share one entered total and can swap places. */
export function tieRuns(turns: readonly OpeningTurn[]): OpeningTurn[][] {
  const runs: OpeningTurn[][] = [];
  for (const turn of turns) {
    const run = runs.at(-1);
    if (turn.entered && run?.[0].entered && run[0].slot.initiative === turn.slot.initiative) run.push(turn);
    else runs.push([turn]);
  }
  return runs.filter(run => run.length > 1 && run[0].entered);
}

type Dexterity = Partial<Pick<EncounterPrepTemplate, "dexterity">>;

/** The full Dexterity score of whoever rolls for the turn. Null while it is unknown. */
export function slotDexterity(
  state: RosterState, slot: TurnSlot, templates: ReadonlyMap<number, Dexterity>,
): number | null {
  const group = state.roster.groups.find(entry => slot.id === `group:${entry.id}`);
  const rollerId = group?.rollerId ?? slot.memberIds[0];
  const roller = state.entityStates.find(member => member.instanceId === rollerId);
  return (roller && templates.get(roller.templateId)?.dexterity) ?? null;
}

/** Put one turn into its tie by Dexterity without disturbing the rest.
 * Only turns that tie on its entered total and have a known Dexterity take part: they keep their
 * own order and the new turn joins it before the first one with a lower score, or before an equal
 * one that already stood after it. Those turns then fill the same places in the stored order, so a
 * turn with an unknown score, any other turn and a deliberate order among equals stay where they
 * are. An unknown score for the turn itself holds it in place. Returns every position in stored order.
 * The stored order stays sorted by the numeric total, so the server accepts it only as a swap
 * among turns that share a total. */
export function placeByDexterity(
  state: RosterState, slotId: TurnSlot["id"], templates: ReadonlyMap<number, Dexterity>,
): SlotId[] {
  const slots = turnSlots(state);
  const moving = slots.find(slot => slot.id === slotId);
  const dex = moving && slotEntered(state, moving) ? slotDexterity(state, moving, templates) : null;
  if (!moving || dex === null) return slots.map(slot => slot.id);
  const known = slots.flatMap((slot, position) => {
    if (slot !== moving && !(slot.initiative === moving.initiative && slotEntered(state, slot))) return [];
    const score = slotDexterity(state, slot, templates);
    return score === null ? [] : [{ slot, position, score }];
  });
  const from = slots.indexOf(moving);
  const others = known.filter(entry => entry.slot !== moving);
  const at = others.findIndex(entry => entry.score < dex || (entry.score === dex && entry.position > from));
  const sequence = others.map(entry => entry.slot);
  sequence.splice(at < 0 ? sequence.length : at, 0, moving);
  const next = [...slots];
  known.map(entry => entry.position).sort((left, right) => left - right).forEach((position, index) => { next[position] = sequence[index]; });
  return next.map(slot => slot.id);
}

/** Preparation gives every turn with a new entered total its place in the tie. Null when the stored order
 * already has it. A turn whose total did not change, whoever joined it, and the order the GM gave
 * the others stay as they are. It is recorded as an ordinary order beside the score. */
export function openingPlacement(
  before: RosterState, after: RosterState, templates: ReadonlyMap<number, Dexterity>,
): Extract<RosterChange, { positions: SlotId[] }> | null {
  if (before.phase !== "setup" || after.phase !== "setup") return null;
  const old = turnSlots(before);
  const slots = turnSlots(after);
  // Where a turn stood that keeps its total. A new group stands where the first of its members did.
  const kept = new Map<SlotId, number>();
  for (const slot of slots) {
    const same = old.findIndex(entry => entry.id === slot.id);
    const at = same >= 0 ? same : old.findIndex(entry => turnKeys(entry).some(key => turnKeys(slot).includes(key)));
    if (at >= 0 && slotEntered(after, slot) && slotEntered(before, old[at]) && old[at].initiative === slot.initiative) kept.set(slot.id, at);
  }
  // Someone who joins from an earlier turn must not pull the group up with them.
  const stood = slots.filter(slot => kept.has(slot.id)).sort((left, right) => kept.get(left.id)! - kept.get(right.id)!);
  let board = applyRosterChange(after, { type: "order", positions: slots.map(slot => kept.has(slot.id) ? stood.shift()!.id : slot.id) }) ?? after;
  for (const slot of slots) {
    if (kept.has(slot.id) || !slotEntered(after, slot)) continue;
    board = applyRosterChange(board, { type: "order", positions: placeByDexterity(board, slot.id, templates) }) ?? board;
  }
  const positions = turnSlots(board).map(slot => slot.id);
  return slots.some((slot, index) => slot.id !== positions[index]) ? { type: "order", positions } : null;
}

/** Where a turn that takes `initiative` goes among those already at that count: behind the last one at least as
 * quick, else before the first slower one. In a tie sorted by Dexterity that is the same place. Where a split or
 * the GM left it unsorted the turn lands later, never earlier, so a slow one that already went cannot pull it in
 * front of the turn being taken. The others keep their order, and an unknown score leaves the place to the
 * stored order. `id` is left out for a turn that is not there yet. */
export function tiePlace(state: RosterState, turn: { id?: SlotId; initiative: number | null; dexterity: number | null },
  templates: ReadonlyMap<number, Dexterity>, slots = turnSlots(state)): SlotId | null | undefined {
  if (turn.initiative === null || turn.dexterity === null) return undefined;
  const tied = slots.filter(slot => slot.id !== turn.id && slot.initiative === turn.initiative && slotEntered(state, slot));
  const scores = tied.map(slot => slotDexterity(state, slot, templates));
  const quicker = scores.reduce<number>((found, score, index) => score !== null && score >= turn.dexterity! ? index : found, -1);
  const lower = scores.findIndex((score, index) => index > quicker && score !== null && score < turn.dexterity!);
  if (lower >= 0) return tied[lower].id;
  const last = scores.reduce<number>((found, score, index) => score === null ? found : index, -1);
  return last < 0 ? undefined : tied[last + 1]?.id ?? null;
}

/** A score as it is recorded: with its place in the tie it arrives in, once the fight runs. Preparation
 * orders its own ties, and a turn out of play has no place yet. */
export function placeScore<T extends ScoreRequest>(state: RosterState, change: T, templates: ReadonlyMap<number, Dexterity>): T & TiePlace {
  const { instanceId, initiative } = change;
  const member = state.entityStates.find(row => row.instanceId === instanceId);
  if (state.phase !== "running" || !member || member.inGrave || member.inReserve) return change;
  const extra = change.type === "addTurn" || change.extra;
  const group = state.roster.groups.find(entry => entry.memberIds.includes(instanceId));
  const id: SlotId = extra ? extraSlotId(instanceId) : group ? `group:${group.id}` : `actor:${instanceId}`;
  const slot = turnSlots(state).find(entry => entry.id === id) ?? { id, memberIds: [instanceId], initiative: 0 };
  const before = tiePlace(state, { id, initiative, dexterity: slotDexterity(state, slot, templates) }, templates);
  return before === undefined ? change : { ...change, before };
}

/** Where the turns that a deployment or a restoration brings back stand. A place in a tie that a turn kept
 * is taken again, behind whoever came first when it left. Any other goes in by Dexterity, or last while
 * that is unknown. Undefined when nobody it ties with is there, so the scores alone decide. */
function arrivalOrder(before: RosterState, change: RosterEdit, templates: ReadonlyMap<number, Dexterity>): SlotId[] | undefined {
  const after = applyRosterChange(before, change);
  if (!after) return undefined;
  const { arrived, ahead } = arrivedTurns(before, after);
  const order = sortByRank(after, turnSlots(after).filter(slot => !arrived.some(entry => entry.id === slot.id)));
  const insert = (slot: TurnSlot, at: number) => {
    const higher = order.findIndex(other => slotRank(after, other) <= slotRank(after, slot));
    order.splice(at < 0 ? higher < 0 ? order.length : higher : at, 0, slot);
  };
  const tiedWith = (slot: TurnSlot) => order.filter(other => slotRank(after, other) === slotRank(after, slot));
  let tied = false;
  for (const slot of arrived.filter(entry => ahead(entry))) {
    const run = tiedWith(slot);
    tied ||= run.length > 0;
    const last = run.filter(other => turnKeys(other).some(key => ahead(slot)!.includes(key))).at(-1);
    insert(slot, last ? order.indexOf(last) + 1 : -1);
  }
  for (const slot of arrived.filter(entry => !ahead(entry))) {
    const run = tiedWith(slot);
    tied ||= run.length > 0;
    const place = tiePlace(after, { id: slot.id, initiative: slotEntered(after, slot) ? slot.initiative : null,
      dexterity: slotDexterity(after, slot, templates) }, templates, order);
    insert(slot, place ? order.findIndex(other => other.id === place) : run.length ? order.indexOf(run[run.length - 1]) + 1 : -1);
  }
  return tied ? order.map(slot => slot.id) : undefined;
}

/** A change to a running fight as it is recorded: with the place in the tie that its turns take. The
 * server and every preview resolve it here, before anything decides whether those turns still act. */
export function placeChange<T extends RosterEdit | ScoreRequest>(
  state: RosterState, change: T, templates: ReadonlyMap<number, Dexterity>): T & TiePlace & ArrivalPlace & DeparturePlace;
export function placeChange(
  state: RosterState, change: RosterEdit | ScoreRequest, templates: ReadonlyMap<number, Dexterity>): RosterEdit | ScoreRequest {
  if (state.phase !== "running" || "before" in change || "positions" in change) return change;
  if (change.type === "initiative" || change.type === "addTurn") return placeScore(state, change, templates);
  if (change.type === "bury" || change.type === "park") {
    const marked = { ...change, shown: true as const };
    return applyRosterChange(state, marked)?.roster.schedule.away?.some(turn => turn.shown && !state.roster.schedule.away?.some(({ key }) => key === turn.key))
      ? marked : change;
  }
  if (change.type !== "deploy" && change.type !== "restore") return change;
  const positions = arrivalOrder(state, change, templates);
  return positions ? { ...change, positions } : change;
}

/** Move one turn within its tie of entered totals, past `delta` neighbours. Null when it has none there. */
export function moveInTie(state: RosterState, slotId: TurnSlot["id"], delta: number): SlotId[] | null {
  const run = tieRuns(openingTurns(state)).find(entries => entries.some(turn => turn.slot.id === slotId));
  const at = run?.findIndex(turn => turn.slot.id === slotId) ?? -1;
  const neighbour = at + delta >= 0 ? run?.[at + delta]?.slot : undefined;
  if (!run || !neighbour || delta === 0) return null;
  const slots = turnSlots(state);
  const moving = slots.find(slot => slot.id === slotId)!;
  const rest = slots.filter(slot => slot !== moving);
  rest.splice(rest.findIndex(slot => slot.id === neighbour.id) + (delta > 0 ? 1 : 0), 0, moving);
  return rest.map(slot => slot.id);
}

/** Sort one tie by full Dexterity again. Turns with an unknown score keep their positions. */
export function resetTie(
  state: RosterState, slotId: TurnSlot["id"], templates: ReadonlyMap<number, Dexterity>,
): SlotId[] | null {
  const run = tieRuns(openingTurns(state)).find(entries => entries.some(turn => turn.slot.id === slotId));
  if (!run) return null;
  const slots = turnSlots(state);
  const known = run.map(turn => turn.slot).filter(slot => slotDexterity(state, slot, templates) !== null);
  const places = known.map(slot => slots.findIndex(entry => entry.id === slot.id)).sort((a, b) => a - b);
  const sorted = [...known].sort((a, b) =>
    slotDexterity(state, b, templates)! - slotDexterity(state, a, templates)!);
  const next = [...slots];
  places.forEach((place, index) => { next[place] = sorted[index]; });
  return next.map(slot => slot.id);
}
