import type { PcCondition } from "shared/DTO/pcSheets/types.js";
import type { DnD5eCombatCondition } from "../entity.js";
import type { EffectsState } from "./effectsState.js";
import type { RosterState } from "./rosterTypes.js";
import type { EffectClock } from "./timing.js";

function legacyClock(board: RosterState, instanceId: number, condition: DnD5eCombatCondition): EffectClock | null {
  const { duration, startedOnRound } = condition;
  const round = board.phase === "setup" ? 1 : board.currentRound;
  if (duration === null || startedOnRound === null || !Number.isSafeInteger(duration) || duration <= 0 ||
    !Number.isSafeInteger(startedOnRound) || startedOnRound < 1 || startedOnRound > round) return null;
  const remaining = duration - (round - startedOnRound);
  // No original actor or turn is known. Never manufacture an expiry in the past.
  if (remaining <= 0) return null;
  return { instanceId, boundary: "start", firstRound: round + 1, remaining, waitingForStart: false };
}

/** Upgrade once, before projecting back into entity.conditions. Unknown timing remains inspectable. */
export function normalizeEffects(board: RosterState & { effects?: EffectsState }): EffectsState {
  if (board.effects?.version === 1) return board.effects;
  const effects: EffectsState = {
    version: 1, nextId: 1, applications: [], pending: [], legacy: [], manualConcentration: [], fallenProne: [],
  };
  for (const { instanceId, conditions, isConcentrating } of board.entityStates) {
    if (isConcentrating) effects.manualConcentration.push(instanceId);
    for (const condition of conditions ?? []) {
      effects.legacy.push({ id: effects.nextId++, instanceId, condition: structuredClone(condition),
        clock: legacyClock(board, instanceId, condition) });
    }
  }
  return effects;
}

/** Only the sheet seed replaces these tags. Exhaustion remains on the existing vitals path. */
export function seedEffectCarry(state: EffectsState, instanceId: number, carry: PcCondition[]): EffectsState {
  let nextId = state.nextId;
  const seeded = new Map(state.legacy.flatMap(fact => fact.instanceId === instanceId && fact.condition.carry
    ? [[fact.condition.carry.id, fact.id] as const] : []));
  const legacy = state.legacy.filter(fact => fact.instanceId !== instanceId || !fact.condition.carry);
  for (const entry of carry) {
    legacy.push({ id: seeded.get(entry.id) ?? nextId++, instanceId, clock: null,
      condition: { name: entry.name, duration: null, startedOnRound: null, carry: structuredClone(entry) } });
  }
  return { ...state, nextId, legacy };
}
