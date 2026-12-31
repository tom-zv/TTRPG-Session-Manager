import type { CastStep, LaterMoment } from "../../../dnd5e/spellCast.js";
import type { EffectApplication, EffectsState } from "../combat/effectsState.js";

const TURN: readonly LaterMoment[] = ["targetTurnStart", "targetTurnEnd"];

/**
 * Those under the spell: on the effect itself, and on whatever its steps left since. A caster who only keeps it going
 * is not one of them.
 */
function affectedBy(app: EffectApplication, { applications }: EffectsState): number[] {
  const { active, preset, source } = app;
  const held = active?.spell.cast.steps.some(({ targets, results }) => targets.who === "self" && results.some(({ kind }) => kind === "effect"));
  const left = applications.filter(other => other.id !== app.id && !other.active && other.source === source &&
    preset !== undefined && other.preset?.kind === preset.kind && other.preset.id === preset.id);
  return [...new Set([app, ...left].flatMap(({ recipients }) => recipients.filter(row => !row.dormant).map(row => row.instanceId)))]
    .filter(id => !held || id !== source);
}

/** Whom a moment points at before anybody is chosen. `acting`: whose turn it is. */
export function pointedAt(app: EffectApplication, effects: EffectsState, { targets }: CastStep, moment: LaterMoment, acting: readonly number[]): number[] {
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
 * The moments of a spell that a turn may bring: the caster's own on their turn, and on another's those of its targets.
 * What anything else sets off is found on the effect.
 */
export function turnMoments(app: EffectApplication, effects: EffectsState, moments: readonly LaterMoment[], acting: readonly number[]): LaterMoment[] {
  const own = typeof app.source === "number" && acting.includes(app.source);
  return moments.filter(moment => {
    if (!TURN.includes(moment)) return own && ["casterTurnStart", "casterTurnEnd", "action", "bonusAction"].includes(moment);
    const steps = app.active!.spell.cast.steps.filter(({ when }) => when?.includes(moment));
    return steps.some(({ targets }) => targets.who === "affected" ? affectedBy(app, effects).some(id => acting.includes(id))
      : acting.some(id => id !== app.source));
  });
}
