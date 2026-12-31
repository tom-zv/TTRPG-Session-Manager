import type { LaterMoment, UseStep } from "../../../dnd5e/useRules.js";
import type { EffectApplication, EffectsState } from "../combat/effectsState.js";

const sameOwner = (a: EffectApplication["preset"], b: NonNullable<EffectApplication["preset"]>) =>
  a?.kind === b.kind && a.id === b.id && (a.kind !== "feature" || b.kind !== "feature" || a.key === b.key);

const TURN: readonly LaterMoment[] = ["targetTurnStart", "targetTurnEnd"];

/**
 * Those under the effect of a use: on the effect itself, and on whatever its steps left since. Whoever only keeps it going
 * is not one of them.
 */
function affectedBy(app: EffectApplication, { applications }: EffectsState): number[] {
  const { active, preset, source } = app;
  const held = active?.rules.steps.some(({ targets, results }) => targets.who === "self" && results.some(({ kind }) => kind === "effect"));
  const left = applications.filter(other => other.id !== app.id && !other.active && other.source === source &&
    preset !== undefined && sameOwner(other.preset, preset));
  return [...new Set([app, ...left].flatMap(({ recipients }) => recipients.filter(row => !row.dormant).map(row => row.instanceId)))]
    .filter(id => !held || id !== source);
}

/** Whom a moment points at before anybody is chosen. `acting`: whose turn it is. */
export function pointedAt(app: EffectApplication, effects: EffectsState, { targets }: UseStep, moment: LaterMoment, acting: readonly number[]): number[] {
  if (targets.who === "self") return [];
  if (targets.who === "affected") {
    const affected = affectedBy(app, effects);
    const now = TURN.includes(moment) ? affected.filter(id => acting.includes(id)) : [];
    return now.length ? now : affected;
  }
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
    return steps.some(({ targets }) => targets.who === "affected" ? affectedBy(app, effects).some(id => acting.includes(id))
      : acting.some(id => id !== app.source));
  });
}
