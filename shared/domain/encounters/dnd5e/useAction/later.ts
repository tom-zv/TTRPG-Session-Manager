import type { LaterMoment, UseStep } from "../../../dnd5e/useRules.js";
import { useOf, type EffectApplication, type EffectsState, type FollowUp } from "../combat/effectsState.js";
import { keptGoing } from "../combat/followUps.js";
import { isConditional } from "./resolve.js";

const onEffect = ({ recipients }: EffectApplication) => recipients.filter(row => !row.dormant).map(row => row.instanceId);

const TURN: readonly LaterMoment[] = ["targetTurnStart", "targetTurnEnd"];

/** A step of one part, or one that ends its own effect, is for those on that effect alone. */
const onItAlone = ({ part, results }: UseStep) => part !== undefined || results.some(result => result.kind === "end" && result.own);

/**
 * Whether a later step can be used on somebody now. From a notice, "affected" are those still on it. Else the table can name whoever the board does not know of, unless the step is for those on this effect alone.
 */
export const reachesNow = (app: EffectApplication | FollowUp, step: UseStep, id: number): boolean => step.targets.who !== "affected"
  || ("instanceIds" in app ? app.instanceIds.includes(id) : !onItAlone(step) || onEffect(app).includes(id));

/**
 * Those under the effect of a use: on the effect itself, on any other part of it, and on whatever its steps left since. Whoever
 * only keeps it going is not one of them.
 */
function affectedBy(app: EffectApplication, { applications }: EffectsState, step: UseStep): number[] {
  const { active, source } = app;
  if (onItAlone(step)) return onEffect(app);
  const parts = applications.filter(other => useOf(other) === useOf(app) && other.source === source);
  return [...new Set(parts.flatMap(onEffect))].filter(id => !(active && keptGoing(active)) || id !== source);
}

/** Whom a moment points at before anybody is chosen. `acting`: whose turn it is. */
export function pointedAt(app: EffectApplication, effects: EffectsState, step: UseStep, moment: LaterMoment, acting: readonly number[]): number[] {
  const { targets } = step;
  // Who failed again is on the notice of it. Without that the table names them.
  if (targets.who === "self" || moment === "saveFails") return [];
  if (targets.who === "affected") {
    const affected = affectedBy(app, effects, step);
    const now = TURN.includes(moment) ? affected.filter(id => acting.includes(id)) : [];
    return now.length ? now : affected;
  }
  // Whom a result with a condition is for, the table says.
  if (isConditional(step)) return [];
  // Of a group that acts together, and on the caster's own turn, the moment does not say who.
  return (TURN.includes(moment) || moment === "enters") && acting.length === 1 && acting[0] !== app.source ? [...acting] : [];
}

/**
 * The moments of a use that a turn may bring: its user's own on their turn, and on another's those of its targets.
 * What anything else sets off is found on the effect.
 */
export function turnMoments(app: EffectApplication, effects: EffectsState, moments: readonly LaterMoment[], acting: readonly number[]): LaterMoment[] {
  const own = typeof app.source === "number" && acting.includes(app.source);
  return moments.filter(moment => {
    if (!TURN.includes(moment)) return own && ["casterTurnStart", "casterTurnEnd", "action", "bonusAction"].includes(moment);
    const steps = app.active!.rules.steps.filter(({ when }) => when?.includes(moment));
    return steps.some(step => step.targets.who === "affected" ? affectedBy(app, effects, step).some(id => acting.includes(id))
      : acting.some(id => id !== app.source));
  });
}
