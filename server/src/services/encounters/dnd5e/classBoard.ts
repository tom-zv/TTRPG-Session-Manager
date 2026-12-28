import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { EffectSlice } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { currentSlot, isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { linked } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";

export interface ClassTurn {
  memberIds: readonly number[];
  countRound: boolean;
  round: number;
}

/** A roster edit can open the next turn. Losing only a representative of a group cannot. */
export function startsTurn(before: RosterState, after: RosterState, applied: readonly DnD5eEncounterEvent[]) {
  if (after.phase !== "running" || !applied.length || applied.some(event => event.type === "restoreCombat")) return false;
  const type = applied.some(event => event.type === "startCombat") ? "start" : "roster";
  return applied.some(event => event.type === "nextTurn") || scheduledBoundaries(before, { type, after }).length > 0;
}

/** Timed effects present at setup get their first full round. Extra turns do not age them. */
export function classTurn(before: RosterState, after: RosterState, applied: readonly DnD5eEncounterEvent[]): ClassTurn | undefined {
  if (!startsTurn(before, after, applied)) return;
  const slot = currentSlot(after);
  return { memberIds: slot?.memberIds ?? [], round: after.currentRound,
    countRound: !!slot && after.currentRound > 1 && !isExtraTurn(slot.id) };
}

// Linked and manually tracked spells already have public board checks. Distinguish a replacement from an edit.
export function concentrationId(effects: EffectSlice | undefined, instanceId: number) {
  if (effects?.manualConcentration.includes(instanceId)) return 0;
  return effects?.applications.find(app => app.source === instanceId &&
    app.recipients.some(recipient => !recipient.dormant && linked(app, recipient)))?.id;
}

export function boardConcentrationId(board: Pick<RosterState, "phase" | "effects">, instanceId: number) {
  return board.phase === "running" ? concentrationId(board.effects, instanceId) : undefined;
}

export function replacesTempHp(events: readonly DnD5eEncounterEvent[], instanceId: number) {
  return events.some(event => event.type === "setTempHp" && event.values.targetId === instanceId && !event.values.correction);
}
