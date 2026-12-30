import { isStable, type DnD5eEntity } from "../entity.js";
import { usesDeathSaves } from "../settings.js";
import { reconcileEffects } from "./applications.js";
import type { ApplicationSource, EffectsState } from "./effectsState.js";
import { normalizeEffects } from "./legacyConditions.js";
import type { RollFacts } from "./rosterSharing.js";
import type { RosterState, TurnSlot } from "./rosterTypes.js";
import { scheduledBoundaries } from "./timing.js";
import { triggerBoundary } from "./triggers.js";
import { forecastChange } from "./turnForecast.js";
import { currentSlot, turnOccurrence } from "./turnSlots.js";

/** What a placement does to the effects on the board, with any turn it ends or begins. */
export function placementEffects(effects: EffectsState, before: RosterState, after: RosterState, type: "start" | "roster" = "roster"): EffectsState {
  let next = reconcileEffects(effects, before, after);
  for (const boundary of scheduledBoundaries(before, { type, after })) next = triggerBoundary(next, boundary, after);
  return next;
}

/** One effect that stops for these combatants. */
export interface EndedEffect {
  applicationId: number;
  name: string;
  source: ApplicationSource;
  instanceIds: number[];
}

/** Everything a move to the grave changes besides the place itself. */
export interface MoveConsequences {
  /** It ends the turn being played. `next` is null when nobody is left, and `round` is set when a new one begins. */
  turn?: { ended: TurnSlot; next: TurnSlot | null; round?: number };
  effects: EndedEffect[];
  /** It concentrates on something that no recorded effect stands for. */
  concentration?: true;
  /** Checks it still owes, which are dropped without an answer. */
  checks: number;
  deathSaves?: { successes: number; failures: number };
  /** Still above zero. */
  hp?: number;
}

/** What the GM has to know before the move, worked out by the transition the server runs. Null when there is
 * nothing to review. A place in a group is no reason of its own. */
export function moveConsequences(board: RosterState, member: DnD5eEntity, templates: RollFacts): MoveConsequences | null {
  const { instanceId, currentHp, deathSaveSuccesses: successes, deathSaveFailures: failures } = member;
  const after = forecastChange(board, { type: "bury", instanceId }, templates);
  if (!after) return null;
  const effects = normalizeEffects(board);
  const left = placementEffects(effects, board, after);
  const kept = new Map(left.applications.map(app => [app.id, new Set(app.recipients.map(recipient => recipient.id))]));
  const ended = effects.applications.flatMap((app): EndedEffect[] => {
    const lost = app.recipients.filter(recipient => !kept.get(app.id)?.has(recipient.id));
    return lost.length ? [{ applicationId: app.id, name: app.snapshot.name, source: app.source,
      instanceIds: lost.map(recipient => recipient.instanceId) }] : [];
  });
  const acting = currentSlot(board), next = currentSlot(after) ?? null;
  const passes = acting && (acting.id !== next?.id || turnOccurrence(board)?.id !== turnOccurrence(after)?.id);
  const gone = new Set(ended.map(effect => effect.applicationId));
  // Checks of an effect that ends are part of that ending.
  const checks = effects.pending.filter(prompt => prompt.instanceId === instanceId && !gone.has(prompt.applicationId) &&
    !left.pending.some(other => other.id === prompt.id)).length;
  const result: MoveConsequences = {
    effects: ended, checks,
    ...(passes && { turn: { ended: acting, next, ...(after.currentRound !== board.currentRound && { round: after.currentRound }) } }),
    ...(effects.manualConcentration.includes(instanceId) && !left.manualConcentration.includes(instanceId) && { concentration: true as const }),
    ...(currentHp > 0 ? { hp: currentHp }
      : usesDeathSaves(member) && !isStable(member) && failures < 3 && { deathSaves: { successes, failures } }),
  };
  return result.turn || ended.length || result.concentration || checks || result.deathSaves || result.hp ? result : null;
}
