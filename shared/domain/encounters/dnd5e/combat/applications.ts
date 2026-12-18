import type { EffectContext, EffectOverrides, EffectPreset, EffectSnapshot } from "shared/DTO/effects/types.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import type { DnD5eCombatCondition } from "../entity.js";
import type { ApplicationSource, EffectApplication, EffectRecipient, EffectsState } from "./effectsState.js";
import type { RosterState } from "./rosterTypes.js";
import { effectClock, tickClock, type TurnBoundary } from "./timing.js";

interface Tracking {
  implied?: boolean;
  concentrationLoss?: boolean;
}

interface ApplicationEdit {
  applicationId: number;
  revision: number;
}

type ConcentrationChoice = "replace" | "without" | "cancel";

export type EffectChange =
  | { type: "apply"; source: ApplicationSource; preset: EffectPreset; origin?: EffectApplication["preset"];
      variantKey?: string; overrides?: EffectOverrides; concentration?: ConcentrationChoice;
      targets: { instanceId: number; overrides?: EffectOverrides }[] }
  | (ApplicationEdit & { type: "edit"; source?: ApplicationSource; overrides?: EffectOverrides;
      concentration?: ConcentrationChoice; refresh?: boolean })
  | (ApplicationEdit & { type: "recipient"; recipientId: number; overrides: EffectOverrides; refresh?: boolean })
  | (ApplicationEdit & { type: "suppress"; recipientId: number; condition: StandardCondition })
  | (ApplicationEdit & { type: "remove"; recipientId?: number })
  | { type: "endConcentration"; instanceId: number }
  | { type: "stand"; instanceId: number }
  | { type: "removeLegacy"; id: number };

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

export function activeConditions(snapshot: EffectSnapshot, implied = true) {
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
    if (app.source === instanceId && app.recipients.some(r => !r.dormant && linked(app, r))) isConcentrating = true;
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

export function linked(app: EffectApplication, recipient: EffectRecipient) {
  return recipient.overrides.concentration ?? app.snapshot.concentration;
}

function concentrates(app: EffectApplication) {
  return app.recipients.some(recipient => linked(app, recipient));
}

export function endConcentration(state: EffectsState, instanceId: number, except?: number) {
  state.manualConcentration = state.manualConcentration.filter(id => id !== instanceId);
  for (const app of state.applications) {
    if (app.id === except || app.source !== instanceId || !concentrates(app)) continue;
    app.recipients = app.recipients.filter(r => !linked(app, r));
    app.revision++;
  }
}

export function prune(state: EffectsState) {
  state.applications = state.applications.filter(app => app.recipients.length);
  state.pending = state.pending.filter(prompt => {
    const app = state.applications.find(a => a.id === prompt.applicationId);
    if (prompt.reason === "concentration" && prompt.applicationId === 0) {
      return state.manualConcentration.includes(prompt.instanceId);
    }
    if (!app) return false;
    return prompt.reason === "concentration" ? app.source === prompt.instanceId && app.recipients.some(r => !r.dormant && linked(app, r))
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
    for (const id of active) {
      const old = projectEffects(prior, id, tracking);
      const next = projectEffects(draft, id, tracking);
      const fall = next.badges.get("unconscious")?.some(cause => cause !== "fall" && "applicationId" in cause &&
        draft.applications.find(app => app.id === cause.applicationId)?.impliedConditions !== false);
      if (fall && !old.badges.has("unconscious") && !draft.fallenProne.includes(id)) draft.fallenProne.push(id);
      if ((tracking.concentrationLoss ?? board.settings.automation.concentrationLoss) !== false
        && next.isConcentrating && next.badges.has("incapacitated")
        && (!old.badges.has("incapacitated") || !old.isConcentrating)) lost.push(id);
    }
    for (const id of lost) endConcentration(draft, id);
  }
  prune(draft);
  return draft;
}

function configureRecipient(app: EffectApplication, recipient: EffectRecipient, context?: EffectContext) {
  const resolved = resolveEdit(app.snapshot, recipient.overrides, context);
  // A fixed DC can be independent of a caster, but a source turn cannot.
  if (!resolved || (typeof app.source !== "number" && resolved.saves.some(save => save.anchor === "source"))) return null;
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
  const conflict = state.manualConcentration.includes(source)
    || state.applications.some(other => other.id !== app.id && other.source === source && concentrates(other));
  if (!conflict) return true;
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
    const { targets, source, origin, variantKey, overrides } = change;
    if (!targets.length || new Set(targets.map(t => t.instanceId)).size !== targets.length
      || targets.some(t => !available(t.instanceId)) || typeof source === "number" && !available(source)) return null;
    const base = resolveEffectSnapshot(change.preset, { variantKey, overrides, context });
    if (!base.ok || base.value.conditions.some(condition => condition.name === "exhaustion")) return null;
    const app: EffectApplication = {
      id: draft.nextId++, revision: 1, source, ...(origin && { preset: { ...origin } }),
      snapshot: base.value, clock: null,
      ...((tracking.implied ?? board.settings.automation.impliedConditions) === false && { impliedConditions: false }),
      recipients: targets.map(target => ({ id: draft.nextId++, instanceId: target.instanceId,
        overrides: structuredClone(definedOverrides(target.overrides ?? {})) })),
    };
    if (!configureClocks(app, board, true, context)) return null;
    if (!concentrationChoice(draft, app, available, change.concentration)) return null;
    draft.applications.push(app);
  } else if (change.type === "endConcentration") {
    if (!projectEffects(state, change.instanceId).isConcentrating) return null;
    endConcentration(draft, change.instanceId);
  } else if (change.type === "stand") {
    if (!draft.fallenProne.includes(change.instanceId) || projectEffects(state, change.instanceId).badges.has("unconscious")) return null;
    draft.fallenProne = draft.fallenProne.filter(id => id !== change.instanceId);
  } else if (change.type === "removeLegacy") {
    const fact = draft.legacy.find(item => item.id === change.id);
    if (!fact || fact.condition.carry) return null;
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
        app.source = change.source;
      }
      if (!configureClocks(app, board, !!(change.refresh || change.overrides?.duration))) return null;
      if (!concentrationChoice(draft, app, available, change.concentration)) return null;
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
  for (const row of after.entityStates) {
    const id = row.instanceId;
    const previous = before.entityStates.find(m => m.instanceId === id);
    if (row.inGrave || row.inReserve) {
      if (before.phase === "running" && previous && !previous.inGrave && !previous.inReserve &&
        (tracking.concentrationLoss ?? after.settings.automation.concentrationLoss) !== false) endConcentration(draft, id);
      continue;
    }
    active.add(id);
  }
  const members = new Set(after.entityStates.map(m => m.instanceId));
  draft.pending = draft.pending.filter(p => {
    const source = draft.applications.find(app => app.id === p.applicationId)?.source;
    return active.has(p.instanceId) && (typeof source !== "number" || active.has(source));
  });
  draft.manualConcentration = draft.manualConcentration.filter(id => members.has(id));
  draft.fallenProne = draft.fallenProne.filter(id => members.has(id));
  draft.legacy = draft.legacy.filter(fact => members.has(fact.instanceId));
  for (const app of draft.applications) {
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
    if (typeof app.source === "number" && parked.has(app.source)) continue;
    const shared = app.clock;
    const running = app.recipients.some(r => !r.dormant && r.clock === undefined && !parked.has(r.instanceId));
    const next = shared && running ? tickClock(shared, event) : shared;
    let changed = false;
    app.recipients = app.recipients.filter(r => {
      if (r.dormant || parked.has(r.instanceId)) {
        if (shared && next !== shared && r.clock === undefined) r.clock = shared;
        return true;
      }
      if (r.clock === null) return true;
      const clock = r.clock ?? shared;
      const updated = r.clock ? tickClock(r.clock, event) : next;
      if (updated === clock || !updated) return true;
      changed = true;
      if (r.clock) r.clock = updated;
      return updated.remaining > 0;
    });
    app.clock = app.recipients.some(r => r.clock === undefined) ? next : null;
    if (changed) app.revision++;
  }
  draft.legacy = draft.legacy.filter(fact => {
    if (!fact.clock) return true;
    fact.clock = tickClock(fact.clock, event);
    return fact.clock.remaining > 0;
  });
  prune(draft);
  return draft;
}
