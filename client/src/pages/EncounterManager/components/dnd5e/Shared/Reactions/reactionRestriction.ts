import { reactionsBlocked } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";

/** The caster and the effect name may be hidden from the viewer. */
export function reactionRestriction(effects: EffectsState | undefined, instanceId: number) {
  return reactionsBlocked(effects, instanceId) ? "Reaction blocked until this combatant’s next turn." : undefined;
}
