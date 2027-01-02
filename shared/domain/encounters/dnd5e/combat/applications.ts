import type { EffectContext, EffectEnding, EffectOverrides, EffectPreset, EffectRules, EffectSnapshot } from "shared/DTO/effects/types.js";
import { conditionEndings, type StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { grants, resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import type { DnD5eCombatCondition } from "../entity.js";
import type { ApplicationSource, EffectApplication, EffectRecipient, EffectsState, SpellRider } from "./effectsState.js";
import { outlastsHolder, settleFollowUp } from "./followUps.js";
import { linkedDamage, settleDamage } from "./linkedDamage.js";
import type { RosterState } from "./rosterTypes.js";
import { isExtraTurn } from "./turnSlots.js";
import {
  burialTurn, buriedKey, buriedTurn, countedBoundary, countsEveryTurn, countsOn, effectClock, outlastsReserve, spendBuried, tickClock, turnsOf,
  type BuriedTurn, type TurnBoundary,
} from "./timing.js";

interface Tracking {
  implied?: boolean;
  concentrationLoss?: boolean;
}

interface ApplicationEdit {
  applicationId: number;
  revision: number;
}

type ConcentrationChoice = "replace" | "without" | "cancel";

/** What ends with a source's concentration. A "replace" choice names it as `replaces`, and the request
 * executor refuses to end anything else. IDs are never reused, unlike revisions after a correction. */
export interface HeldConcentration {
  source: ApplicationSource;
  manual: boolean;
  applications: { id: number; recipients: number[] }[];
}

export type EffectChange =
  | { type: "apply"; source: ApplicationSource; preset: EffectPreset; origin?: EffectApplication["preset"]; cast?: EffectApplication["cast"]; active?: EffectApplication["active"]; heightened?: number[];
      /** The part of a spell that `preset` is. Its name already says so. */
      part?: EffectSnapshot["variant"]; variantKey?: string; overrides?: EffectOverrides; concentration?: ConcentrationChoice;
      replaces?: HeldConcentration; endsWith?: number; useId?: number; single?: string;
      targets: { instanceId: number; overrides?: EffectOverrides; attack?: string; item?: number }[] }
  | (ApplicationEdit & { type: "edit"; source?: ApplicationSource; overrides?: EffectOverrides;
      concentration?: ConcentrationChoice; replaces?: HeldConcentration; refresh?: boolean })
  | (ApplicationEdit & { type: "recipient"; recipientId: number; overrides: EffectOverrides; refresh?: boolean })
  | (ApplicationEdit & { type: "suppress"; recipientId: number; condition: StandardCondition })
  | (ApplicationEdit & { type: "remove"; recipientId?: number })
  /** Closes a missed turn for these recipient rows without a hit. */
  | { type: "noDamage"; dueId: number; recipientIds: number[] }
  | { type: "endConcentration"; instanceId: number }
  | { type: "stand"; instanceId: number }
  /** `cured`: by a use, which also ends one kept on a character's sheet. The sheet takes over what is left when the fight releases it. */
  | { type: "removeLegacy"; id: number; cured?: true }
  /** What followed the end of a spell is done, or the table waves it off. Without `instanceIds` for everybody on the notice. */
  | { type: "followed"; followUpId: number; instanceIds?: number[] };

function fixedSaves(saves: EffectSnapshot["saves"]): EffectPreset["saves"] {
  return saves.map(({ dc, ...save }) => ({
    ...save, dc: dc === null ? { kind: "manual" } : { kind: "fixed", value: dc },
  }));
}

/** As in preset resolution, undefined inherits while false, null and empty lists replace. */
function definedOverrides<T extends EffectOverrides>(overrides: T) {
  const copy = { ...overrides };
  for (const key in copy) {
    if (copy[key] === undefined) delete copy[key];
  }
  return copy;
}

/** Reapply edits to the frozen variant without consulting today's library or source stats. */
function resolveEdit({ implications: _implications, variant, suppress, ...preset }: EffectSnapshot,
  overrides: EffectOverrides, context?: EffectContext) {
  const result = resolveEffectSnapshot({ ...preset, saves: fixedSaves(preset.saves) },
    { overrides: { suppress, ...definedOverrides(overrides) }, context });
  return result.ok ? { ...result.value, ...(variant && { variant }) } : null;
}

export function recipientEffect(app: EffectApplication, recipient: EffectRecipient) {
  const effect = resolveEdit(app.snapshot, recipient.overrides);
  if (!effect) throw new Error("Invalid stored recipient overrides");
  return app.impliedConditions === false ? { ...effect, implications: [] } : effect;
}

export function activeConditions(snapshot: Pick<EffectSnapshot, "conditions" | "suppress" | "implications">, implied = true) {
  const active = new Set<StandardCondition>();
  // A dependency need not precede its child in an authored list.
  let previous = -1;
  while (previous !== active.size) {
    previous = active.size;
    for (const { name, dependsOn } of snapshot.conditions) {
      if (!snapshot.suppress.includes(name) && (!dependsOn || active.has(dependsOn))) active.add(name);
    }
    if (implied) {
      for (const { parent, child } of snapshot.implications) {
        if (active.has(parent)) active.add(child);
      }
    }
  }
  return active;
}

/** What an immunity keeps off a creature, and whether nothing is left, neither a condition nor what the effect gives. One that depends on a circumstance is the table's to judge. */
export function keptOff(conditions: EffectSnapshot["conditions"], immunities: readonly { name: string; note?: string }[], rules: EffectRules = {}) {
  const suppress = conditions.map(row => row.name).filter(name => immunities.some(rule => !rule.note?.trim() && rule.name.toLowerCase() === name));
  return { suppress, immune: suppress.length > 0 && !grants(rules) && !activeConditions({ conditions, suppress, implications: [] }, false).size };
}

/** Whether ending these conditions on a creature ends the whole effect there. What it says, asks for or does later stays without them. */
export function endsWhole(app: EffectApplication, recipient: EffectRecipient, conditions: readonly StandardCondition[]) {
  const { reminders, damageTiming, description, ...effect } = recipientEffect(app, recipient);
  return !reminders?.length && !grants(effect) && !damageTiming && !description && !app.active && !activeConditions({ ...effect, suppress: [...effect.suppress, ...conditions] }).size;
}

type Cause = { applicationId: number; recipientId: number } | { legacyId: number } | "fall";

/** Preserve individual causes for inspection while collapsing the visible condition badges. */
export function projectEffects(state: EffectsState, instanceId: number, tracking: Tracking = {}) {
  const badges = new Map<string, Cause[]>();
  const conditions: DnD5eCombatCondition[] = [];
  const effects: { applicationId: number; recipientId: number; snapshot: EffectSnapshot; remaining: number | null }[] = [];
  let isConcentrating = state.manualConcentration.includes(instanceId);
  function add(name: string, cause: Cause) {
    const key = name.toLowerCase();
    const causes = badges.get(key) ?? [];
    causes.push(cause);
    badges.set(key, causes);
  }
  for (const fact of state.legacy) {
    if (fact.instanceId !== instanceId) continue;
    conditions.push(structuredClone(fact.condition));
    add(fact.condition.name, { legacyId: fact.id });
  }
  if (state.fallenProne.includes(instanceId)) add("prone", "fall");
  for (const app of state.applications) {
    if (holds(app, instanceId)) isConcentrating = true;
    for (const recipient of app.recipients) {
      if (recipient.dormant || recipient.instanceId !== instanceId) continue;
      const snapshot = recipientEffect(app, recipient);
      const clock = recipient.clock === undefined ? app.clock : recipient.clock;
      const cause = { applicationId: app.id, recipientId: recipient.id };
      effects.push({ ...cause, snapshot, remaining: clock?.remaining ?? null });
      for (const name of activeConditions(snapshot, tracking.implied !== false)) add(name, cause);
    }
  }
  // Keep a separate temporary entry even when a sheet tag has the same name.
  for (const [name, causes] of badges) {
    if (causes.some(c => c === "fall" || "applicationId" in c)) {
      conditions.push({ name, duration: null, startedOnRound: null });
    }
  }
  return { badges, conditions, effects, isConcentrating };
}

/** Only the spell itself grants these riders, by a Use or by hand. A library effect of the same name does not. */
export function spellRiders(effects: EffectsState | undefined, instanceId: number, name: SpellRider) {
  return effects?.applications.filter(app => app.cast?.name === name &&
    app.recipients.some(row => row.instanceId === instanceId && !row.dormant)) ?? [];
}

/** A temporary restriction is independent of whether the reaction was already spent. */
export function reactionsBlocked(effects: EffectsState | undefined, instanceId: number) {
  return spellRiders(effects, instanceId, "armsOfHadar").length > 0;
}

export function linked(app: EffectApplication, recipient: EffectRecipient) {
  return recipient.overrides.concentration ?? app.snapshot.concentration;
}

/** The source concentrates on this application now. One that only waits for dormant targets does not count. */
function holds(app: EffectApplication, source: ApplicationSource) {
  return app.source === source && app.recipients.some(r => !r.dormant && linked(app, r));
}

function concentrates(app: EffectApplication) {
  return app.recipients.some(recipient => linked(app, recipient));
}

/** Everything that replacing this source's concentration would end: the linked targets, staged ones
 * included, and those of effects bound to it. An edited application is not replaced by its own edit. */
export function heldConcentration(state: EffectsState, source: ApplicationSource, except?: number): HeldConcentration {
  if (typeof source !== "number") return { source, manual: false, applications: [] };
  const manual = state.manualConcentration.includes(source);
  const own = state.applications.filter(app => app.source === source);
  const ended = new Set(own.filter(app => app.id !== except && concentrates(app)).map(app => app.id));
  const applications = own.map(app => {
    const bound = app.boundTo === 0 ? manual : app.boundTo !== undefined && ended.has(app.boundTo);
    return { id: app.id, recipients: app.recipients.filter(r => (ended.has(app.id) && linked(app, r)) ||
      (bound && endings(app, r).includes("sourceConcentrationEnds"))).map(r => r.id) };
  });
  return { source, manual, applications: applications.filter(app => app.recipients.length) };
}

export function sameConcentration(a: HeldConcentration, b: HeldConcentration) {
  const key = ({ source, manual, applications }: HeldConcentration) => JSON.stringify([source, manual, applications
    .map(app => [app.id, [...app.recipients].sort((x, y) => x - y)] as const).sort((x, y) => x[0] - y[0])]);
  return key(a) === key(b);
}

export function endConcentration(state: EffectsState, instanceId: number, except?: number) {
  state.manualConcentration = state.manualConcentration.filter(id => id !== instanceId);
  for (const app of state.applications) {
    if (app.id === except || app.source !== instanceId || !concentrates(app)) continue;
    app.recipients = app.recipients.filter(r => !linked(app, r));
    app.revision++;
  }
}

export function endings(app: EffectApplication, recipient: EffectRecipient) {
  return recipient.overrides.endsWhen ?? app.snapshot.endsWhen ?? [];
}

function release(app: EffectApplication, ending: EffectEnding) {
  const kept = app.recipients.filter(r => !endings(app, r).includes(ending));
  if (kept.length === app.recipients.length) return false;
  app.recipients = kept;
  app.revision++;
  return true;
}

/** End what opted in to ending with its source. The caller prunes afterwards. */
export function releaseFrom(state: EffectsState, source: number, ending: "sourceDead" | "sourceIncapacitated") {
  return state.applications.filter(app => app.source === source && release(app, ending)).length > 0;
}

/** Remember which concentration the source holds now. A later one is unrelated. */
function bindConcentration(state: EffectsState, app: EffectApplication) {
  delete app.boundTo;
  const { source } = app;
  if (typeof source !== "number" || !app.recipients.some(r => endings(app, r).includes("sourceConcentrationEnds"))) return;
  const held = state.applications.find(other => other.id !== app.id && holds(other, source));
  if (held) app.boundTo = held.id;
  else if (state.manualConcentration.includes(source)) app.boundTo = 0;
}

/** A concentration staged before Start may still wait for its targets. It is lost once held and
 * then left with none in play. */
function stillBound(state: EffectsState, { boundTo, source }: EffectApplication, before: EffectsState) {
  if (boundTo === 0) return typeof source === "number" && state.manualConcentration.includes(source);
  const held = state.applications.find(other => other.id === boundTo);
  if (!held || held.source !== source) return false;
  return holds(held, source) || (concentrates(held) &&
    !before.applications.some(other => other.id === boundTo && holds(other, source)));
}

/** Every way to lose concentration ends here, so no caller has to report the loss. */
function releaseBound(state: EffectsState, before: EffectsState) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const app of state.applications) {
      if (app.boundTo === undefined || stillBound(state, app, before)) continue;
      delete app.boundTo;
      changed = release(app, "sourceConcentrationEnds") || changed;
    }
  }
}

/** An extra ends with the effect it goes with. Whoever has the extra alone loses it once nobody is left on that one. */
function releaseExtras(state: EffectsState, before: EffectsState) {
  const on = (effects: EffectsState, id: number) => effects.applications.find(app => app.id === id)?.recipients.map(row => row.instanceId) ?? [];
  for (const app of state.applications) {
    if (app.endsWith === undefined) continue;
    const now = on(state, app.endsWith), was = on(before, app.endsWith);
    const kept = app.recipients.filter(({ instanceId }) => now.length > 0 && (now.includes(instanceId) || !was.includes(instanceId)));
    if (kept.length === app.recipients.length) continue;
    app.recipients = kept;
    app.revision++;
  }
}

/** Pass the state before this transition. It shows which concentration was held until now. */
export function prune(state: EffectsState, before: EffectsState) {
  releaseBound(state, before);
  releaseExtras(state, before);
  state.applications = state.applications.filter(app => app.recipients.length);
  if (state.dueDamage) state.dueDamage = state.dueDamage.filter(due => state.applications.some(app => app.id === due.applicationId));
  if (state.markDrops) {
    state.markDrops = state.markDrops.filter(drop => state.applications.some(app => app.id === drop.id));
    if (!state.markDrops.length) delete state.markDrops;
  }
  state.pending = state.pending.filter(prompt => {
    const app = state.applications.find(a => a.id === prompt.applicationId);
    if (prompt.reason === "concentration" && prompt.applicationId === 0) {
      return state.manualConcentration.includes(prompt.instanceId);
    }
    if (!app) return false;
    return prompt.reason === "concentration" ? holds(app, prompt.instanceId)
      : app.recipients.some(r => r.id === prompt.recipientId && r.instanceId === prompt.instanceId);
  });
}

/** Evaluate the transition once before cascading concentration loss. No retrospective legacy triggers. */
function transitions(before: EffectsState, draft: EffectsState, board: RosterState, tracking: Tracking,
  starting = false) {
  if (board.phase === "running") {
    const active = new Set(board.entityStates.filter(row => !row.inReserve && !row.inGrave).map(row => row.instanceId));
    // Setup previews include applications. Only legacy and sheet facts were already in force.
    const prior = starting ? { ...before, applications: [] } : before;
    for (const app of draft.applications) {
      const ready = typeof app.source !== "number" || active.has(app.source);
      for (const recipient of app.recipients) {
        if (!starting && !recipient.dormant) continue;
        if (ready && active.has(recipient.instanceId)) delete recipient.dormant;
        else recipient.dormant = true;
      }
    }
    const lost = [];
    const stopped = [];
    for (const id of active) {
      const old = projectEffects(prior, id, tracking);
      const next = projectEffects(draft, id, tracking);
      const fall = next.badges.get("unconscious")?.some(cause => cause !== "fall" && "applicationId" in cause &&
        draft.applications.find(app => app.id === cause.applicationId)?.impliedConditions !== false);
      if (fall && !old.badges.has("unconscious") && !draft.fallenProne.includes(id)) draft.fallenProne.push(id);
      if (next.badges.has("incapacitated") && !old.badges.has("incapacitated")) stopped.push(id);
      if ((tracking.concentrationLoss ?? board.settings.automation.concentrationLoss) !== false
        && next.isConcentrating && next.badges.has("incapacitated")
        && (!old.badges.has("incapacitated") || !old.isConcentrating)) lost.push(id);
    }
    for (const id of lost) endConcentration(draft, id);
    for (const id of stopped) releaseFrom(draft, id, "sourceIncapacitated");
  }
  // Start itself makes a staged concentration wait, which is no loss.
  prune(draft, starting ? draft : before);
  return draft;
}

/** Without a combatant as its source an effect has no source turn to ask for damage at. A timing the change itself names
 * is left for `configureRecipient` to refuse. */
function dropSourceTiming({ source, snapshot }: EffectApplication, named?: EffectOverrides) {
  if (typeof source !== "number" && snapshot.damageTiming?.anchor === "source" && !named?.damageTiming) delete snapshot.damageTiming;
}

function configureRecipient(app: EffectApplication, recipient: EffectRecipient, context?: EffectContext) {
  const resolved = resolveEdit(app.snapshot, recipient.overrides, context);
  // A fixed DC can be independent of a caster, but a source turn cannot.
  if (!resolved || (typeof app.source !== "number" && (resolved.damageTiming?.anchor === "source" ||
    resolved.saves.some(save => save.anchor === "source")))) return null;
  if (recipient.overrides.saves) recipient.overrides.saves = fixedSaves(resolved.saves);
  return resolved;
}

function configureClocks(app: EffectApplication, board: RosterState, refresh: boolean, context?: EffectContext) {
  const sourceId = typeof app.source === "number" ? app.source : undefined;
  const duration = app.snapshot.duration;
  const shared = duration.kind !== "manual" && duration.anchor !== "target";
  if (!shared) app.clock = null;
  else if (refresh || !app.clock) {
    app.clock = effectClock(duration, board, sourceId);
    if (!app.clock) return false;
  } else if (duration.anchor === "source") {
    if (sourceId === undefined) return false;
    app.clock.instanceId = sourceId;
  }
  for (const recipient of app.recipients) {
    const resolved = configureRecipient(app, recipient, context);
    if (!resolved) return false;
    const resetClock = recipient.overrides.duration ? recipient.clock === undefined : refresh;
    if (resetClock) {
      if (shared && !recipient.overrides.duration) delete recipient.clock;
      else if (!recipientClock(app, recipient, board)) return false;
    } else if (recipient.clock && resolved.duration.kind !== "manual" && resolved.duration.anchor === "source") {
      if (sourceId === undefined) return false;
      recipient.clock.instanceId = sourceId;
    }
  }
  return true;
}

/** The combatants whose turns this application counts, apart from each target's own. */
export function timingAnchors(app: EffectApplication, everyTurn = false) {
  const ids = new Set<number>();
  for (const { duration, saves = [], damageTiming } of [app.snapshot, ...app.recipients.map(r => r.overrides)]) {
    const timed = duration && duration.kind !== "manual" && (!everyTurn || countsEveryTurn(duration));
    for (const { anchor } of [...saves, ...(damageTiming ? [damageTiming] : []), ...(timed ? [duration] : [])]) {
      const id = anchor === "source" ? app.source : anchor === "target" ? undefined : anchor.instanceId;
      if (typeof id === "number") ids.add(id);
    }
  }
  return ids;
}

/** The turns of each anchor that this effect can count. A second one never moves a round clock. */
function countedTurns(app: EffectApplication, board: RosterState) {
  const every = timingAnchors(app, true);
  return new Map([...timingAnchors(app)].map(id => [id, every.has(id) ? turnsOf(board, id) : [id]]));
}

function setBuried(app: EffectApplication, turns: BuriedTurn[]) {
  if (turns.length) app.buried = turns;
  else delete app.buried;
}

function allBuried(state: EffectsState) {
  return state.applications.flatMap(app => app.buried ?? []);
}

/** Keep counting the turns of anchors in the grave. Parking suspends the count but keeps the record.
 * An effect newly timed to a dead member shares the record of its other effects. An older
 * snapshot has none, so start one from the current position. */
function trackBuried(app: EffectApplication, board: RosterState, state: EffectsState) {
  const turns = [];
  for (const [id, keys] of countedTurns(app, board)) {
    const member = board.entityStates.find(row => row.instanceId === id);
    for (const key of keys) {
      const turn = app.buried?.find(item => buriedKey(item) === key) ?? (member?.inGrave
        ? allBuried(state).find(item => buriedKey(item) === key) ?? buriedTurn(board, key) : null);
      if (turn && member) turns.push(turn);
    }
  }
  if (turns.length !== (app.buried?.length ?? 0) || turns.some(turn => !app.buried?.includes(turn))) setBuried(app, turns);
}

/** Call before counting a boundary, in the preview as well as the writer. */
export function withBuried(state: EffectsState, board: RosterState): EffectsState {
  const applications = state.applications.map(app => {
    const draft = { ...app };
    trackBuried(draft, board, state);
    return draft.buried === app.buried ? app : draft;
  });
  return applications.some((app, index) => app !== state.applications[index]) ? { ...state, applications } : state;
}

/** Elapsed turns stay counted even while expiry or recurring saves are switched off. */
export function spendTurns(state: EffectsState, event: TurnBoundary, after: RosterState): EffectsState {
  if (!state.applications.some(app => app.buried)) return state;
  return { ...state, applications: state.applications.map(app => {
    if (!app.buried) return app;
    const draft = { ...app };
    setBuried(draft, spendBuried(app.buried, event, after));
    return draft;
  }) };
}

function recipientClock(app: EffectApplication, recipient: EffectRecipient, board: RosterState) {
  const duration = recipient.overrides.duration ?? app.snapshot.duration;
  const sourceId = typeof app.source === "number" ? app.source : undefined;
  recipient.clock = effectClock(duration, board, sourceId, recipient.instanceId);
  return duration.kind === "manual" || !!recipient.clock;
}

function concentrationChoice(state: EffectsState, app: EffectApplication,
  available: (id: number) => boolean, choice?: ConcentrationChoice) {
  if (choice === "cancel") return false;
  if (choice === "without") {
    app.snapshot.concentration = false;
    for (const r of app.recipients) delete r.overrides.concentration;
  }
  if (!concentrates(app)) return true;
  const source = app.source;
  if (typeof source !== "number" || !available(source)) return false;
  const held = heldConcentration(state, source, app.id);
  if (!held.manual && !held.applications.length) return true;
  if (choice !== "replace") return false;
  endConcentration(state, source, app.id);
  return true;
}

/** Pure server expansion on a plain, normalized board. Null rejects the entire edit. */
export function changeEffects(state: EffectsState, board: RosterState, change: EffectChange,
  context?: EffectContext, tracking: Tracking = {}): EffectsState | null {
  if (board.phase === "ended") return null;
  const draft = structuredClone(state);
  const available = (id: number) => board.entityStates.some(row => row.instanceId === id
    && !row.inGrave && (board.phase === "setup" || !row.inReserve));
  if (change.type === "apply") {
    const { targets, source, origin, cast, active, part, variantKey, overrides, endsWith, useId, single } = change;
    if (!targets.length || new Set(targets.map(t => t.instanceId)).size !== targets.length
      || targets.some(t => !available(t.instanceId)) || typeof source === "number" && !available(source)) return null;
    const base = resolveEffectSnapshot(change.preset, { variantKey, overrides, context });
    if (!base.ok || base.value.conditions.some(condition => condition.name === "exhaustion")) return null;
    if (origin?.kind !== "library" && typeof source === "number") base.value.endsWhen ??= conditionEndings(base.value.conditions);
    if (!base.value.endsWhen) delete base.value.endsWhen;
    if (part) base.value.variant = { ...part };
    const app: EffectApplication = {
      id: draft.nextId++, revision: 1, source, ...(origin && { preset: { ...origin } }), ...(cast && { cast }), ...(active && { active }), ...(endsWith !== undefined && { endsWith }), ...(useId !== undefined && { useId }), ...(single !== undefined && { single }),
      snapshot: base.value, clock: null,
      ...((tracking.implied ?? board.settings.automation.impliedConditions) === false && { impliedConditions: false }),
      recipients: targets.map(target => ({ id: draft.nextId++, instanceId: target.instanceId,
        ...(change.heightened?.includes(target.instanceId) && { heightened: true as const }), ...(target.attack !== undefined && { attack: target.attack }), ...(target.item !== undefined && { item: target.item }),
        overrides: structuredClone(definedOverrides(target.overrides ?? {})) })),
    };
    dropSourceTiming(app, overrides);
    if (!configureClocks(app, board, true, context)) return null;
    if (!concentrationChoice(draft, app, available, change.concentration)) return null;
    bindConcentration(draft, app);
    draft.applications.push(app);
  } else if (change.type === "noDamage") {
    const due = state.dueDamage?.find(item => item.id === change.dueId);
    const link = due && { applicationId: due.applicationId, dueId: due.id };
    const open = link && linkedDamage(state, board, link)?.open;
    const recipients = change.recipientIds.map(id => open?.find(recipient => recipient.id === id));
    if (!link || board.phase !== "running" || !recipients.length || !recipients.every(recipient => recipient !== undefined) ||
      new Set(change.recipientIds).size !== recipients.length) return null;
    return settleDamage(state, link, board.currentRound, recipients.map(recipient => ({ recipient, outcome: { kind: "none" } })));
  } else if (change.type === "endConcentration") {
    // Replacement can end a staged hold before any recipient enters initiative.
    const held = heldConcentration(state, change.instanceId);
    if (!held.manual && !held.applications.length) return null;
    endConcentration(draft, change.instanceId);
  } else if (change.type === "stand") {
    if (!draft.fallenProne.includes(change.instanceId) || projectEffects(state, change.instanceId).badges.has("unconscious")) return null;
    draft.fallenProne = draft.fallenProne.filter(id => id !== change.instanceId);
  } else if (change.type === "followed") {
    if (!draft.followUps?.some(row => row.id === change.followUpId)) return null;
    settleFollowUp(draft, change.followUpId, change.instanceIds);
  } else if (change.type === "removeLegacy") {
    const fact = draft.legacy.find(item => item.id === change.id);
    if (!fact || fact.condition.carry && !change.cured) return null;
    draft.legacy = draft.legacy.filter(item => item !== fact);
  } else {
    const app = draft.applications.find(a => a.id === change.applicationId);
    if (!app || change.revision !== app.revision) return null;
    app.revision++;
    if (change.type === "edit") {
      const updated = resolveEdit(app.snapshot, change.overrides ?? {}, context);
      if (!updated) return null;
      app.snapshot = updated;
      if (change.source !== undefined) {
        if (typeof change.source === "number" && !available(change.source)) return null;
        const { source, formerSources = [] } = app;
        if (typeof source === "number" && source !== change.source && !formerSources.includes(source)) {
          app.formerSources = [...formerSources, source];
        }
        // The cast belongs to whoever made it. Nobody takes over its later steps by an edit.
        if (source !== change.source) delete app.active;
        app.source = change.source;
      }
      dropSourceTiming(app, change.overrides);
      if (!configureClocks(app, board, !!(change.refresh || change.overrides?.duration))) return null;
      if (!concentrationChoice(draft, app, available, change.concentration)) return null;
      if (change.source !== undefined || change.overrides?.endsWhen) bindConcentration(draft, app);
      if (board.phase === "running") trackBuried(app, board, draft);
    } else if (change.type === "remove" && change.recipientId === undefined) {
      app.recipients = [];
    } else {
      const r = app.recipients.find(target => target.id === change.recipientId);
      if (!r) return null;
      if (change.type === "remove") app.recipients = app.recipients.filter(target => target !== r);
      else {
        if (change.type === "suppress") {
          r.overrides.suppress = [...(r.overrides.suppress ?? app.snapshot.suppress), change.condition];
        } else {
          Object.assign(r.overrides, structuredClone(definedOverrides(change.overrides)));
        }
        if (!configureRecipient(app, r, context)) return null;
        if (change.type === "recipient" && (change.refresh || change.overrides.duration)
          && !recipientClock(app, r, board)) return null;
        if (!concentrationChoice(draft, app, available)) return null;
        if (change.type === "recipient" && change.overrides.endsWhen) bindConcentration(draft, app);
        if (board.phase === "running") trackBuried(app, board, draft);
      }
    }
  }
  return transitions(state, draft, board, tracking);
}

/** Start after seeding, or reconcile a placement change. Resolve missing sources explicitly
 * with an edit (reassign or convert to manual tracking) or remove the application. */
export function reconcileEffects(state: EffectsState, before: RosterState, after: RosterState,
  tracking: Tracking = {}): EffectsState {
  if (after.phase !== "running") return state;
  const draft = structuredClone(state);
  const active = new Set<number>();
  const deployed = new Set<number>();
  const board = before.phase === "running" ? before : after;
  for (const row of after.entityStates) {
    const id = row.instanceId;
    const previous = before.entityStates.find(m => m.instanceId === id);
    if (row.inGrave || row.inReserve) {
      if (before.phase === "running" && previous && !previous.inGrave && !previous.inReserve &&
        (tracking.concentrationLoss ?? after.settings.automation.concentrationLoss) !== false) endConcentration(draft, id);
      if (row.inGrave && previous && !previous.inGrave) {
        releaseFrom(draft, id, "sourceDead");
        if (row.currentHp === 0) releaseFrom(draft, id, "sourceIncapacitated");
        for (const app of draft.applications) {
          for (const key of countedTurns(app, board).get(id) ?? []) {
            const turn = burialTurn(board, key, allBuried(state));
            if (!turn) continue;
            // After a brief return, keep what was already counted and only move the position.
            const { round, boundary } = app.buried?.find(item => buriedKey(item) === key) ?? turn;
            app.buried = [...(app.buried ?? []).filter(item => buriedKey(item) !== key), { ...turn, round, boundary }];
          }
        }
      }
      continue;
    }
    active.add(id);
    if (previous?.inReserve) deployed.add(id);
  }
  const members = new Set(after.entityStates.map(m => m.instanceId));
  draft.pending = draft.pending.filter(p => active.has(p.instanceId));
  draft.manualConcentration = draft.manualConcentration.filter(id => members.has(id));
  draft.fallenProne = draft.fallenProne.filter(id => members.has(id));
  draft.legacy = draft.legacy.filter(fact => members.has(fact.instanceId));
  const gone = after.entityStates.filter(row => row.inGrave).map(row => row.instanceId);
  for (const { id, active: { rules }, instanceIds } of draft.followUps ?? []) {
    if (outlastsHolder(rules)) continue;
    const over = instanceIds.filter(member => !members.has(member) || gone.includes(member));
    if (over.length) settleFollowUp(draft, id, over);
  }
  for (const app of draft.applications) {
    if (app.buried) setBuried(app, app.buried.filter(turn => members.has(turn.instanceId) &&
      (!deployed.has(turn.instanceId) || outlastsReserve(turn, after))));
    const kept = app.recipients.filter(r => members.has(r.instanceId));
    if (kept.length !== app.recipients.length) {
      app.recipients = kept;
      app.revision++;
    }
  }
  return transitions(state, draft, after, tracking, before.phase === "setup");
}

/** Spend one accepted boundary. Split a shared clock only when a parked recipient would
 * otherwise lose time. Its detached count resumes on deployment, even after every peer expired. */
export function expireEffects(state: EffectsState, event: TurnBoundary): EffectsState {
  const draft = structuredClone(state);
  const parked = new Set(event.parkedOnExit ?? event.board.entityStates.filter(row => row.inReserve).map(row => row.instanceId));
  for (const app of draft.applications) {
    const turn = countedBoundary(event, app.buried);
    const shared = app.clock;
    const running = app.recipients.some(r => !r.dormant && r.clock === undefined && !parked.has(r.instanceId));
    const next = shared && running && countsOn(app.snapshot.duration, turn.slot) ? tickClock(shared, turn) : shared;
    let changed = false;
    app.recipients = app.recipients.filter(r => {
      if (r.dormant || parked.has(r.instanceId)) {
        if (shared && next !== shared && r.clock === undefined) r.clock = shared;
        return true;
      }
      if (r.clock === null) return true;
      const clock = r.clock ?? shared;
      const counts = countsOn(r.overrides.duration ?? app.snapshot.duration, turn.slot);
      const updated = r.clock && counts ? tickClock(r.clock, turn) : r.clock ?? next;
      if (updated === clock || !updated) return true;
      changed = true;
      if (r.clock) r.clock = updated;
      return updated.remaining > 0;
    });
    app.clock = app.recipients.some(r => r.clock === undefined) ? next : null;
    if (changed) app.revision++;
  }
  draft.legacy = draft.legacy.filter(fact => {
    if (!fact.clock || event.buried || isExtraTurn(event.slot.id)) return true;
    fact.clock = tickClock(fact.clock, event);
    return fact.clock.remaining > 0;
  });
  prune(draft, state);
  return draft;
}
