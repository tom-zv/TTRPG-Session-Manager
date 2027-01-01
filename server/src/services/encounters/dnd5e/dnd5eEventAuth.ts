import { EFFECT_GRANTS } from "shared/domain/dnd5e/effects/spec.js";
import type { EffectDuration, EffectRules, EffectTiming } from "shared/DTO/effects/types.js";
import type { ApplicationReplay, GraphReplay } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { linked, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { fullHpNow } from "shared/domain/encounters/dnd5e/combat/hitPointsNow.js";
import type { ApplicationSource } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { type ActingContext, type HpDisplay, hasControlledCombatant, isInPlay, mayAdjustHp, mayRunEntity, maySetHpValues } from "shared/domain/encounters/dnd5e/view.js";
import { canBeQuarry } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { EncounterAuthorizationError } from "../EncounterAuthorizationError.js";

/**
 * The table policy of `shared/domain/encounters/dnd5e/view.ts`, applied to the state the request
 * executes against. Whether this is the campaign's current encounter is checked by the socket
 * request handler and again in the write transaction.
 */
export type DnD5eAuthContext = {
  state: DnD5eEncounterState;
  isGm: boolean;
  /** Evaluated from the locked active slot and profiles for a standalone advance. */
  mayEndTurn?: boolean;
  /** The server wrote this effect for the player's cast, so what it gives is not the player's wording. */
  serverEffect?: boolean;
  /** Includes dependencies removed by the resolved change, not just explicit targets. */
  effect?: ApplicationReplay;
  /** Whether the user controls this entity instance. Always true for a GM. */
  controls: (instanceId: number) => boolean;
  /** How much of this entity instance's HP the user is shown. Always exact for a GM. */
  hpDisplay: (instanceId: number) => HpDisplay;
};

type DnD5eEventAuthRule<K extends DnD5eEncounterEvent["type"]> = (
  context: DnD5eAuthContext,
  event: Extract<DnD5eEncounterEvent, { type: K }>,
) => boolean;

type DnD5eEventAuthRuleMap = {
  [K in DnD5eEncounterEvent["type"]]: DnD5eEventAuthRule<K>;
};

type TargetedEvent = Extract<DnD5eEncounterEvent, { values: { targetId: number } }>;

const actingContext = (context: DnD5eAuthContext): ActingContext<DnD5eEntityState> => ({
  isGm: context.isGm,
  running: context.state.phase === "running",
  controls: (entity) => context.controls(entity.instanceId),
  hpDisplay: (entity) => context.hpDisplay(entity.instanceId),
});

const findTarget = (context: DnD5eAuthContext, event: TargetedEvent): DnD5eEntityState | undefined =>
  context.state.entityStates.find((entity) => entity.instanceId === event.values.targetId);

/** Shaping the encounter: membership, phases, settings, the grave, maximum HP. */
const gmOnly = (context: DnD5eAuthContext): boolean => context.isGm;

/** Damage and healing: any target in play, for a player with a combatant of their own in play. */
const adjustsHp = (context: DnD5eAuthContext, event: TargetedEvent): boolean => {
  if (context.isGm) return true;
  const target = findTarget(context, event);
  return target !== undefined && mayAdjustHp(actingContext(context), context.state.entityStates, target);
};

/** Initiative: their own entities in play. */
const runsTarget = (context: DnD5eAuthContext, event: TargetedEvent): boolean => {
  if (context.isGm) return true;
  const target = findTarget(context, event);
  if (!target) return false;
  const actor = actingContext(context);
  const group = context.state.roster?.groups.find(item => item.memberIds.includes(target.instanceId));
  // One roll edits every member, even when only the nominated roller was targeted.
  return group ? group.memberIds.every(id => {
    const member = context.state.entityStates.find(entity => entity.instanceId === id);
    return member && mayRunEntity(actor, member);
  }) : mayRunEntity(actor, target);
};

/** What a turn gives belongs to one member, never to the whole shared turn. It needs control, not exact HP. */
const marksReaction = (context: DnD5eAuthContext, event: TargetedEvent): boolean => {
  if (context.isGm) return true;
  const target = findTarget(context, event);
  return target !== undefined && mayRunEntity(actingContext(context), target);
};

/** Temporary HP and death saves: their own entities in play, with exact HP. */
const setsHpValues = (context: DnD5eAuthContext, event: TargetedEvent): boolean => {
  if (context.isGm) return true;
  const target = findTarget(context, event);
  return target !== undefined && maySetHpValues(actingContext(context), target);
};

/**
 * Current HP: as `setsHpValues`, and a player stays within the maximum with what runs on it.
 * What is above it asks to raise the own maximum, which is the GM's.
 */
const setsCurrentHp = (
  context: DnD5eAuthContext,
  event: Extract<DnD5eEncounterEvent, { type: "setCurrentHp" }>,
): boolean => {
  if (context.isGm) return true;
  const target = findTarget(context, event);
  return target !== undefined && maySetHpValues(actingContext(context), target) && event.values.hp <= fullHpNow(target, context.state.effects);
};

type Rules = Pick<EffectRules<unknown>, "duration" | "saves">;

/** The creature whose turn a rule follows. "target" is a recipient, checked as one. */
function anchorId(rule: EffectTiming | EffectDuration | undefined, source: ApplicationSource) {
  if (!rule || !("anchor" in rule)) return undefined;
  if (typeof rule.anchor === "object") return rule.anchor.instanceId;
  return rule.anchor === "source" && typeof source === "number" ? source : undefined;
}

/** Creatures that a duration or save follows now and did not before. Each old save accounts for one
 * new save that follows the same creature, in place or moved by removing another, so a second link
 * to that creature counts. */
function introducedAnchors(after: Rules, source: ApplicationSource, before: Rules, oldSource: ApplicationSource) {
  const { saves = [] } = after;
  const old = before.saves ?? [];
  const claims = new Map<number, number>();
  const carries = (index: number, oldIndex: number) => {
    const save = saves[index], previous = old[oldIndex];
    return anchorId(save, source) === anchorId(previous, oldSource) &&
      (index === oldIndex || (save.ability === previous.ability && save.boundary === previous.boundary));
  };
  // A claimed old save is given up when its holder can claim another, so order cannot strand one.
  const claim = (index: number, tried = new Set<number>()): boolean => old.some((_, oldIndex) => {
    if (tried.has(oldIndex) || !carries(index, oldIndex)) return false;
    tried.add(oldIndex);
    const holder = claims.get(oldIndex);
    if (holder !== undefined && !claim(holder, tried)) return false;
    claims.set(oldIndex, index);
    return true;
  });
  const introduced = saves.filter((_, index) => !claim(index));
  const duration = anchorId(after.duration, source);
  return [...introduced.map(save => anchorId(save, source)), duration === anchorId(before.duration, oldSource) ? undefined : duration];
}

/** Creatures this change newly links to an effect as source, turn anchor or concentrating caster.
 * A link the application already had is only carried along, and is not the player's choice. */
function introducedLinks(context: DnD5eAuthContext, { resolved }: GraphReplay) {
  return resolved.applications.flatMap(app => {
    const { source, snapshot, recipients } = app;
    const current = context.state.effects?.applications.find(candidate => candidate.id === app.id);
    const oldSource = current?.source ?? "manual";
    const links = [source === oldSource ? undefined : source,
      ...introducedAnchors(snapshot, source, current?.snapshot ?? {}, oldSource)];
    for (const recipient of recipients) {
      const previous = current?.recipients.find(candidate => candidate.id === recipient.id);
      // An override may restate what the target inherited, as the editor does when one save changes.
      links.push(...introducedAnchors(recipient.overrides, source, { ...current?.snapshot, ...previous?.overrides }, oldSource));
      if (linked(app, recipient) && !(current && previous && linked(current, previous))) links.push(source);
    }
    return links.filter(link => typeof link === "number");
  });
}

/** Ending concentration names the caster, who may appear in the replay only as a source. */
const namesVisibleCaster = (context: DnD5eAuthContext, { values }: Extract<DnD5eEncounterEvent, { type: "effect" }>) =>
  values.type !== "endConcentration" ||
  context.state.entityStates.some(member => member.instanceId === values.instanceId && isInPlay(member));

/** Doing what the end of a spell asks for: for whoever controls the caster, or else every creature the command takes off the notice. */
const settlesFollowUp = (context: DnD5eAuthContext, { followUpId, instanceIds }: Extract<EffectChange, { type: "followed" }>) => {
  const row = context.state.effects?.followUps?.find(({ id }) => id === followUpId);
  if (!row || context.state.phase !== "running") return false;
  return typeof row.source === "number" && context.controls(row.source) ||
    row.instanceIds.filter(id => !instanceIds || instanceIds.includes(id)).every(context.controls);
};

/** When an effect asks for damage is between the GM and the server. A player never settles one, and in an effect of their own
 * making or an override never names one, nor anything that an effect gives by itself. What is saved in a library, theirs too, may bring both. */
const GM_RULES = ["damageTiming", ...EFFECT_GRANTS];
const namesGmRules = ({ values }: Extract<DnD5eEncounterEvent, { type: "effect" }>) => values.type === "noDamage" ||
  [...("preset" in values && typeof values.preset === "object" ? [values.preset] : []), ...("overrides" in values ? [values.overrides] : []),
    ...("targets" in values ? values.targets.map(target => target.overrides) : [])]
    .some(rules => !!rules && GM_RULES.some(key => key in rules));

/** The recipients acted on decide, not a hidden source the replay refers to.
 * Also used by history against the would-be original board with current assignments. */
export function mayChangeEffects(context: DnD5eAuthContext, change: ApplicationReplay) {
  const { entityStates, phase } = context.state;
  if ((change.kind === "resolution" || change.kind === "turn") &&
      change.results.some(result => !context.controls(result.prompt.instanceId))) return false;
  if (change.kind === "exhaustion") return false;
  // Automatic consequences of a turn are not the player's choice. Older journals did not
  // separate them, so they keep the full check.
  const ids = change.kind !== "turn" ? change.affectedIds
    : change.explicitIds ?? [...change.affectedIds, ...change.references];
  return phase === "running" && hasControlledCombatant(actingContext(context), entityStates) &&
    [...ids, ...introducedLinks(context, change)].every(id => entityStates.some(member => member.instanceId === id && isInPlay(member)));
}

const DND5E_EVENT_AUTH_RULES = {
  effect: (context, event) => !!context.effect && (context.isGm ||
    (event.values.type === "followed" ? settlesFollowUp(context, event.values) : (context.serverEffect || !namesGmRules(event)) && namesVisibleCaster(context, event) && mayChangeEffects(context, context.effect))),
  effectChange: () => false,
  roster: gmOnly,
  rosterChange: () => false,
  addEntity: gmOnly,
  addParty: gmOnly,
  removeEntity: gmOnly,
  startCombat: gmOnly,
  endCombat: gmOnly,
  resetEncounter: gmOnly,
  updateEncounterSettings: gmOnly,
  schedule: gmOnly,
  // Changes nothing and comes with an operation that is checked itself. The validator turns it away as a request.
  privateWork: () => true,
  remindersPlanned: () => false,
  remindersDue: () => false,
  moveToGrave: gmOnly,
  restoreFromGrave: gmOnly,
  setHp: gmOnly,
  setMaxHp: context => context.isGm && context.state.phase === "running",
  setHidden: gmOnly,
  setArmorClass: context => context.isGm && context.state.phase === "running",
  setConditions: gmOnly,
  seedPcVitals: () => false,
  stabilize: () => false,
  markSecondaryPc: () => false,
  restoreCombat: () => false,
  // The locked planner also checks the actor and every original action.
  history: (context, event) => context.state.phase === "running" && (context.isGm || event.values.kind !== "rewind"),
  nextTurn: () => false,
  advanceTurn: context => context.isGm || (context.mayEndTurn === true &&
    (!context.effect || mayChangeEffects(context, context.effect))),

  useAction: (context, { values: { intent } }) => {
    const { actor } = intent;
    const member = context.state.entityStates.find(row => row.instanceId === actor.instanceId);
    return context.state.phase === "running" && !!member && member.templateId === actor.templateId &&
      !member.inGrave && !member.inReserve && mayRunEntity(actingContext(context), member);
  },
  reviewDamage: context => context.isGm || (context.state.phase === "running" &&
    hasControlledCombatant(actingContext(context), context.state.entityStates)),
  damage: adjustsHp,
  heal: adjustsHp,

  setCurrentHp: setsCurrentHp,
  // Putting a balance right leaves no grant behind, so it is the GM's.
  setTempHp: (context, event) => context.isGm || (!event.values.correction && setsHpValues(context, event)),
  setInitiative: runsTarget,
  setDeathSaves: setsHpValues,
  setSpend: marksReaction,
  useReaction: marksReaction,
  useDruid: marksReaction,
  useArtificer: marksReaction,
  useWizard: marksReaction,
  useCast: (context, event) => marksReaction(context, event) && (event.values.quarryId === undefined
    || context.state.entityStates.some(member => member.instanceId === event.values.quarryId && canBeQuarry(member, event.values.targetId))),
  useTrade: marksReaction,
  moveMark: (context, event) => marksReaction(context, event) &&
    context.state.entityStates.some(member => member.instanceId === event.values.quarryId && canBeQuarry(member, event.values.targetId)),
  // Neither is ever requested: the validator turns it away. A player's Undo checks what they did against the board before it.
  namedReaction: marksReaction,
  sheetTrade: marksReaction,
} satisfies DnD5eEventAuthRuleMap;

export function authorizeDnD5eEvent(context: DnD5eAuthContext, event: DnD5eEncounterEvent): void {
  const rule = DND5E_EVENT_AUTH_RULES[event.type] as (
    ctx: DnD5eAuthContext,
    ev: DnD5eEncounterEvent,
  ) => boolean;

  if (!rule(context, event)) {
    throw new EncounterAuthorizationError(`Not authorized to perform event: ${event.type}`);
  }
}
