import type { LaterMoment, UseStep } from "../../../dnd5e/useRules.js";
import type { ActiveUse, EffectApplication, EffectsState, FollowUp } from "../combat/effectsState.js";
import { isConditional } from "./resolve.js";

type Owner = NonNullable<EffectApplication["preset"]>;
const keyOf = (owner: Owner) => "key" in owner ? owner.key : undefined;
const sameOwner = (a: Owner | undefined, b: Owner) => a?.kind === b.kind && a.id === b.id && keyOf(a) === keyOf(b);

const onEffect = ({ recipients }: EffectApplication) => recipients.filter(row => !row.dormant).map(row => row.instanceId);

const TURN: readonly LaterMoment[] = ["targetTurnStart", "targetTurnEnd"];

/** A step of one part, or one that ends its own effect, is for those on that effect alone. */
const onItAlone = ({ part, results }: UseStep) => part !== undefined || results.some(result => result.kind === "end" && result.own);
/** One effect of a use keeps the later steps of the whole use, and any other at most those of its own part. */
const keepsCommon = ({ rules }: ActiveUse) => rules.steps.some(({ when, part }) => part === undefined && when?.some(moment => moment !== "cast"));

/**
 * Whether a later step can be used on somebody now. After the end of an effect, "affected" are those still on the notice of
 * it. Else the table can name whoever the board does not know of, unless the step is for those on this effect alone.
 */
export const reachesNow = (app: EffectApplication | FollowUp, step: UseStep, id: number): boolean => step.targets.who !== "affected"
  || ("instanceIds" in app ? app.instanceIds.includes(id) : !onItAlone(step) || onEffect(app).includes(id));

/**
 * Those under the effect of a use: on the effect itself, on any other part of it, and on whatever its steps left since. Whoever
 * only keeps it going is not one of them.
 */
function affectedBy(app: EffectApplication, { applications }: EffectsState, step: UseStep): number[] {
  const { active, preset, source } = app;
  if (onItAlone(step)) return onEffect(app);
  const held = active?.rules.steps.some(({ targets, results }) => targets.who === "self" && results.some(({ kind }) => kind === "effect"));
  const left = applications.filter(other => other.id !== app.id && !(other.active && keepsCommon(other.active)) && other.source === source &&
    preset !== undefined && sameOwner(other.preset, preset));
  return [...new Set([app, ...left].flatMap(onEffect))]
    .filter(id => !held || id !== source);
}

/** Whom a moment points at before anybody is chosen. `acting`: whose turn it is. */
export function pointedAt(app: EffectApplication, effects: EffectsState, step: UseStep, moment: LaterMoment, acting: readonly number[]): number[] {
  const { targets } = step;
  if (targets.who === "self") return [];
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
