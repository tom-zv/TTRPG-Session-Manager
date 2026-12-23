import type { EffectSnapshot } from "shared/DTO/effects/types.js";
import { isStandardCondition, type StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { effectAnchors, type ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { activeConditions, linked, projectEffects, recipientEffect, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DamageSettlement, DueDamage, EffectApplication, EffectRecipient, EffectsState, LegacyCondition } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { linkedDamage, type LinkedDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import { isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";
import { durationText, saveText, titleCase, type TurnOwners } from "./effectText.js";
import { memberLabel, shownEffectName, type Board } from "./useEffectPicker.js";

/** Whom one viewer may name. */
export type Reader = { members: DnD5eEntity[]; viewer: EncounterViewer; basis?: Board["basis"] };

/** A combatant this viewer may know of. The GM also knows those in Reserves. */
const known = ({ members, basis, viewer }: Reader, id: number) =>
  members.find(m => m.instanceId === id) ?? (viewer.isGm ? basis?.entities.find(m => m.instanceId === id) : undefined);

/** A combatant as this viewer may name it. One they are not shown is only "unavailable". */
export function describe(board: Reader, id: number) {
  const member = known(board, id);
  return member ? memberLabel(member, board.viewer.isGm) : "Unavailable combatant";
}

/** Who an effect comes from, in this viewer's words. */
export function sourceName(board: Board, { source }: EffectApplication) {
  if (typeof source !== "number") return source === "environment" ? "Environment" : "Manual";
  return describe(board, source) + (board.viewer.isGm && known(board, source)?.inGrave ? " (dead)" : "");
}

/** The combatant behind an effect, as far as this viewer is shown one. */
export const knownSource = (board: Reader, { source }: EffectApplication) =>
  typeof source === "number" && known(board, source) ? describe(board, source) : undefined;

export function references(app: EffectApplication, id: number) {
  return app.source === id || effectAnchors(app.snapshot).includes(id)
    || app.recipients.some(r => effectAnchors(r.overrides).includes(id));
}

/** The recipients this viewer may know of. The others are neither named nor counted. */
export const shownRecipients = (board: Board, app: EffectApplication) =>
  board.viewer.isGm ? app.recipients : app.recipients.filter(r => known(board, r.instanceId));

/** One reason why a combatant has a condition or an effect. */
export type Cause =
  | { kind: "effect"; app: EffectApplication; recipient: EffectRecipient; effect: EffectSnapshot;
      /** It no longer gives this condition to this recipient, and still runs. */
      stopped?: true }
  | { kind: "legacy"; fact: LegacyCondition }
  | { kind: "fall" }
  /** On the combatant itself, with nothing on record that gives it. */
  | { kind: "sheet"; name: string };

export type CauseGroup = { key: string; name: string; condition?: StandardCondition; glyph?: string; tint?: string; causes: Cause[] };

export const isActive = (cause: Cause) => cause.kind !== "effect" || (!cause.stopped && !cause.recipient.dormant);

/** An effect that gives no condition goes by its own name. Two that this viewer tells apart stay two. */
export const effectKey = (stored: string, shown: string) => `effect:${stored}|${shown}`;

/** Everything on one combatant, by condition, with each cause of it. */
export function causeGroups(board: Board, instanceId: number): CauseGroup[] {
  const { effects, viewer, members } = board;
  const groups = new Map<string, CauseGroup>();
  const add = (group: Omit<CauseGroup, "causes">, cause: Cause) => {
    const found = groups.get(group.key) ?? { ...group, causes: [] };
    found.causes.push(cause);
    groups.set(group.key, found);
  };
  const condition = (name: string) => {
    const key = name.toLowerCase();
    return isStandardCondition(key) ? { key, name: titleCase(key), condition: key } : { key, name };
  };
  const { badges } = effects ? projectEffects(effects, instanceId) : { badges: new Map() as ReturnType<typeof projectEffects>["badges"] };
  for (const fact of effects?.legacy ?? []) if (fact.instanceId === instanceId) add(condition(fact.condition.name), { kind: "legacy", fact });
  if (effects?.fallenProne.includes(instanceId)) add(condition("prone"), { kind: "fall" });
  for (const app of effects?.applications ?? []) for (const recipient of app.recipients) {
    if (recipient.instanceId !== instanceId) continue;
    const effect = recipientEffect(app, recipient);
    const cause = { kind: "effect", app, recipient, effect } as const;
    // One that waits for its target has no condition yet, only what it will give.
    const gives = recipient.dormant ? [...activeConditions(effect)] : [...badges].filter(([, causes]) =>
      causes.some(c => c !== "fall" && "recipientId" in c && c.applicationId === app.id && c.recipientId === recipient.id)).map(([name]) => name);
    const stopped = effect.suppress.filter(name => !gives.includes(name) && effect.conditions.some(c => c.name === name));
    gives.forEach(name => add(condition(name), cause));
    stopped.forEach(name => add(condition(name), { ...cause, stopped: true }));
    if (!gives.length && !stopped.length) {
      const name = shownEffectName(viewer, members, app, effect.name);
      add({ key: effectKey(effect.name, name), name, glyph: effect.glyph, tint: effect.tint }, cause);
    }
  }
  for (const { name } of known(board, instanceId)?.conditions ?? []) {
    if (!groups.has(name.toLowerCase())) add(condition(name), { kind: "sheet", name });
  }
  return [...groups.values()];
}

const owners = (board: Board, app: EffectApplication, target?: number): TurnOwners => ({
  source: typeof app.source === "number" && known(board, app.source) ? describe(board, app.source) : undefined,
  target: target === undefined ? undefined : describe(board, target),
  name: id => known(board, id) && describe(board, id),
});

/** What is left of the clock an effect runs on here. */
export function clockOf(app: EffectApplication, recipient?: EffectRecipient) {
  return recipient?.clock === undefined ? app.clock : recipient.clock;
}

export function clockText(board: Board, app: EffectApplication, recipient: EffectRecipient | undefined, effect: EffectSnapshot): string {
  if (!recipient) {
    // Each target can run on a clock and a timing of its own.
    const own = new Set(shownRecipients(board, app).map(r => clockText(board, app, r, recipientEffect(app, r))));
    if (own.size) return own.size > 1 ? "Varies by target" : [...own][0];
  }
  if (recipient?.dormant) return "Waits until it is in play";
  const clock = clockOf(app, recipient);
  if (!clock || effect.duration.kind === "manual") return "Until removed";
  return effect.duration.kind === "nextTurn" ? durationText(effect.duration, owners(board, app, recipient?.instanceId))
    : `${clock.remaining} ${clock.remaining === 1 ? "round" : "rounds"} left`;
}

export const savesText = (board: Board, app: EffectApplication, recipient: EffectRecipient | undefined, effect: EffectSnapshot) =>
  effect.saves.map(save => save.anchor === "target" ? `${save.ability.toUpperCase()} ${save.dc ?? "save"} at turn ${save.boundary}`
    : saveText(save, owners(board, app, recipient?.instanceId)));

/** Who else gives a combatant a condition, each named so that two of one name can be told apart. */
export function remainingCauses(board: Board, instanceId: number, condition: string) {
  const causes = causeGroups(board, instanceId).find(group => group.key === condition)?.causes.filter(isActive) ?? [];
  const names = causes.map(cause => cause.kind === "fall" ? "falling" : cause.kind === "sheet" ? "an entry without a source" : cause.kind === "legacy"
    ? cause.fact.condition.carry ? "the character sheet" : "an older entry" : shownEffectName(board.viewer, board.members, cause.app, cause.effect.name));
  return causes.map((cause, index) => cause.kind === "effect" && names.filter(name => name === names[index]).length > 1
    ? `${names[index]} (${sourceName(board, cause.app)})` : names[index]);
}

export type Ending = {
  /** The effects that end, each with the recipients this viewer may know of. */
  effects: { id: number; name: string; from: string[] }[];
  /** Who stops concentrating. */
  released: string[];
};

/** What the board shown would lose to a command. Undefined when the rules refuse it. */
export function endingOf(board: Board, command: ApplicationIntent): Ending | undefined {
  const next = board.effects && board.dryRun(command as EffectChange);
  return next ? endedBy(board, next) : undefined;
}

/** What the board shown loses once `next` are its effects. */
export function endedBy(board: Board, next: EffectsState): Ending {
  const { viewer, members } = board, effects = board.effects!;
  const gone = effects.applications.flatMap(app => {
    const kept = next.applications.find(({ id }) => id === app.id);
    const from = shownRecipients(board, app).filter(r => !kept?.recipients.some(({ id }) => id === r.id)).map(r => describe(board, r.instanceId));
    return from.length ? [{ id: app.id, name: shownEffectName(viewer, members, app), from }] : [];
  });
  const holding = (state: EffectsState, id: number) => projectEffects(state, id).isConcentrating;
  // A concentration that only hidden targets show is not this viewer's to know.
  const casters = new Set([...effects.manualConcentration, ...effects.applications.flatMap(app => typeof app.source === "number"
    && shownRecipients(board, app).some(r => linked(app, r)) ? [app.source] : [])]);
  return { effects: gone, released: [...casters].filter(id => known(board, id) && holding(effects, id) && !holding(next, id)).map(id => describe(board, id)) };
}

/** An end that reaches further than the one recipient it was pressed on is asked about first. */
export const needsConsent = (ending: Ending | undefined): ending is Ending =>
  !!ending && (ending.released.length > 0 || ending.effects.reduce((count, { from }) => count + from.length, 0) > 1);

/** The combatant the cause view is about, or undefined once this viewer is no longer shown it. */
export const managedMember = (board: Board, id: number): DnD5eEntity | undefined => known(board, id);

/** A plain condition is only that. It deals no damage that could be followed. */
export const isPlainCondition = ({ snapshot: { name, conditions, damageTiming } }: EffectApplication) =>
  !damageTiming && isStandardCondition(name.toLowerCase()) && conditions.every(condition => condition.name === name.toLowerCase());

export type DamageTurn = LinkedDamage & { due: DueDamage };

/** The turns that asked for an effect's damage, newest first. One with nobody to show stays out until somebody returns. */
export function damageTurns({ effects, basis }: Board, app: EffectApplication): DamageTurn[] {
  return (effects?.dueDamage ?? []).filter(due => due.applicationId === app.id).sort((a, b) => b.id - a.id).flatMap(due => {
    const found = linkedDamage(effects, { entityStates: basis?.entities ?? [] }, { applicationId: app.id, dueId: due.id });
    return found && (found.open.length || found.settled.length) ? [{ ...found, due }] : [];
  });
}

/** "Round 2 · Start of Seren’s turn" */
export const turnText = (board: Reader, { boundary, turn, instanceId, former }: DueDamage) =>
  `Round ${turn.round} · ${boundary === "start" ? "Start" : "End"} of ${describe(board, instanceId)}’s ${former ? "former" : isExtraTurn(turn.slotId) ? "extra" : ""} turn`.replace("  ", " ");

/** The last hit of an effect that has no timing. */
export function lastFreeHit({ effects }: Board, app: EffectApplication): DamageSettlement[] {
  const hits = (effects?.settlements ?? []).filter(row => row.applicationId === app.id && row.dueId === null);
  const last = Math.max(...hits.map(row => row.hitId));
  return hits.filter(row => row.hitId === last);
}
