import { projectBoard } from "./combat/applicationEvents.js";
import { normalizeEffects } from "./combat/legacyConditions.js";
import type { DnD5eEncounterState } from "./encounter.js";
import { isEncounterPhase } from "../coreEncounter.js";
import { resolveEncounterSettings } from "./settings.js";
import { normalizeRoster } from "./combat/roster.js";
import type { RosterState } from "./combat/rosterTypes.js";

/** Add new fields to old snapshots without interpreting 0 HP as death. */
export function normalizeDnD5eEncounterState(
  state: DnD5eEncounterState, partyTemplateIds?: ReadonlySet<number>,
): RosterState {
  const highestInstanceId = state.entityStates.reduce((max, entity) => Math.max(max, entity.instanceId), -1);
  const board = normalizeRoster({
    ...state,
    // Snapshots from before phases existed: a round above 0 means combat was under way.
    phase: isEncounterPhase(state.phase) ? state.phase : (state.currentRound > 0 ? "running" : "setup"),
    settings: resolveEncounterSettings(state.settings),
    nextInstanceId: Math.max(Number.isInteger(state.nextInstanceId) ? state.nextInstanceId : 0, highestInstanceId + 1),
    entityStates: state.entityStates.map(entity => ({
      ...entity,
      inGrave: entity.inGrave ?? false,
      hidden: entity.hidden ?? false,
      tempHp: entity.tempHp ?? 0,
      lastStart: entity.lastStart ?? 0,
    })),
  }, partyTemplateIds);
  projectBoard(board, normalizeEffects(board));
  return board;
}
