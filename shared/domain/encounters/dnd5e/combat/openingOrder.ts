import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { expandedOrder, slotEntered, turnSlots } from "./turnSlots.js";
import type { RosterState, TurnSlot } from "./rosterTypes.js";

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

type Dexterity = Pick<EncounterPrepTemplate, "dexterity">;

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
 * are. An unknown score for the turn itself holds it in place. Returns the expanded stored order.
 * The stored order stays sorted by the numeric total, so the server accepts it only as a swap
 * among turns that share a total. */
export function placeByDexterity(
  state: RosterState, slotId: TurnSlot["id"], templates: ReadonlyMap<number, Dexterity>,
): number[] {
  const slots = turnSlots(state);
  const moving = slots.find(slot => slot.id === slotId);
  const dex = moving && slotEntered(state, moving) ? slotDexterity(state, moving, templates) : null;
  if (!moving || dex === null) return expandedOrder(slots);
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
  return expandedOrder(next);
}

/** Move one turn within its tie of entered totals, past `delta` neighbours. Null when it has none there. */
export function moveInTie(state: RosterState, slotId: TurnSlot["id"], delta: number): number[] | null {
  const run = tieRuns(openingTurns(state)).find(entries => entries.some(turn => turn.slot.id === slotId));
  const at = run?.findIndex(turn => turn.slot.id === slotId) ?? -1;
  const neighbour = at + delta >= 0 ? run?.[at + delta]?.slot : undefined;
  if (!run || !neighbour || delta === 0) return null;
  const slots = turnSlots(state);
  const moving = slots.find(slot => slot.id === slotId)!;
  const rest = slots.filter(slot => slot !== moving);
  rest.splice(rest.findIndex(slot => slot.id === neighbour.id) + (delta > 0 ? 1 : 0), 0, moving);
  return expandedOrder(rest);
}

/** Sort one tie by full Dexterity again. Turns with an unknown score keep their positions. */
export function resetTie(
  state: RosterState, slotId: TurnSlot["id"], templates: ReadonlyMap<number, Dexterity>,
): number[] | null {
  const run = tieRuns(openingTurns(state)).find(entries => entries.some(turn => turn.slot.id === slotId));
  if (!run) return null;
  const slots = turnSlots(state);
  const known = run.map(turn => turn.slot).filter(slot => slotDexterity(state, slot, templates) !== null);
  const places = known.map(slot => slots.findIndex(entry => entry.id === slot.id)).sort((a, b) => a - b);
  const sorted = [...known].sort((a, b) =>
    slotDexterity(state, b, templates)! - slotDexterity(state, a, templates)!);
  const next = [...slots];
  places.forEach((place, index) => { next[place] = sorted[index]; });
  return expandedOrder(next);
}
