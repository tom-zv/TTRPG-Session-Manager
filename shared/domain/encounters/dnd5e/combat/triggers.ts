import type { CampaignAutomation } from "shared/DTO/campaigns/types.js";
import type { SaveChoice, SaveResolution, SaveResult } from "./applicationEvents.js";
import {
  endConcentration, expireEffects, linked, prune, recipientEffect, releaseFrom, spendTurns, withBuried,
} from "./applications.js";
import type { DueDamage, EffectsState, PendingEffect, SaveTurn } from "./effectsState.js";
import { noteFailure } from "./followUps.js";
import type { RosterState } from "./rosterTypes.js";
import { countedBoundary, passedTurns, type TurnBoundary } from "./timing.js";
import { currentSlot } from "./turnSlots.js";
import { concentrationDc } from "../spellcasting.js";

/** A hit absorbed by temporary HP still counts. Dropping to zero ends concentration
 * outright, so excess damage never creates a check for a dead or unconscious caster. */
export function afterDamage(state: EffectsState, instanceId: number, damage: number, down: boolean,
  automation: Partial<CampaignAutomation> = {}) {
  // Grapples and similar holds follow incapacity whatever the concentration setting.
  if (down) {
    const draft = structuredClone(state);
    if (releaseFrom(draft, instanceId, "sourceIncapacitated")) {
      prune(draft, state);
      state = draft;
    }
  }
  const app = state.applications.find(a => a.source === instanceId && a.recipients.some(r => !r.dormant && linked(a, r)));
  // Legacy manual concentration has no application. Allocated graph IDs start at one.
  if (!app && !state.manualConcentration.includes(instanceId)) return state;
  if (down && automation.concentrationLoss !== false) {
    const draft = structuredClone(state);
    endConcentration(draft, instanceId);
    prune(draft, state);
    return draft;
  }
  if (damage <= 0 || automation.concentrationChecks === false) return state;
  const prompt: PendingEffect = {
    occurrenceId: state.nextId, id: state.nextId + 1, revision: 1, instanceId,
    applicationId: app?.id ?? 0, recipientId: null, reason: "concentration", status: "due",
    save: { ability: "con", dc: concentrationDc(damage),
      anchor: "source", boundary: "end", onSuccess: "manual", onFailure: "manual" },
  };
  return { ...state, nextId: state.nextId + 2, pending: [...state.pending, prompt] };
}

const inPlay = (board: RosterState) => new Set(board.entityStates.filter(m => !m.inReserve && !m.inGrave).map(m => m.instanceId));

const turnOf = ({ board, slot, buried }: TurnBoundary): SaveTurn =>
  ({ occurrence: buried ? null : board.roster.schedule.occurrence?.id ?? null, slotId: slot.id, round: board.currentRound });

/** The damage this boundary asks the GM for: one row for a source's turn, one for each target whose own turn it is.
 * Call it last. The IDs of the checks before it were already shown to whoever ends the turn. */
function raiseDamage(state: EffectsState, event: TurnBoundary, board: RosterState): EffectsState {
  const active = inPlay(board);
  const rows: DueDamage[] = [];
  for (const app of state.applications) {
    const timing = app.snapshot.damageTiming;
    if (timing?.boundary !== event.boundary) continue;
    const { slot } = countedBoundary(event, app.buried);
    const recipients = app.recipients.filter(r => !r.dormant && active.has(r.instanceId));
    const anchors = timing.anchor === "source" ? [app.source] : recipients.map(r => r.instanceId);
    for (const instanceId of anchors) {
      if (typeof instanceId !== "number" || !slot.memberIds.includes(instanceId) || event.parkedOnExit?.includes(instanceId)) continue;
      const struck = timing.anchor === "source" ? recipients : recipients.filter(r => r.instanceId === instanceId);
      if (!struck.length) continue;
      const former = event.board.entityStates.some(m => m.instanceId === instanceId && m.inGrave);
      rows.push({ id: state.nextId + rows.length, applicationId: app.id, instanceId, turn: turnOf(event), boundary: event.boundary,
        ...(former && { former }), recipients: struck.map(r => r.id) });
    }
  }
  return rows.length ? { ...state, nextId: state.nextId + rows.length, dueDamage: [...state.dueDamage ?? [], ...rows] } : state;
}

/** The end-turn preview and the queued writer use identical allocation order.
 * Nothing is persisted until the grant and all choices have been checked. */
function recurring(state: EffectsState, event: TurnBoundary, board: RosterState) {
  if (board.settings.automation.recurringSaves === false) return state;
  const active = inPlay(board);
  const prompts: PendingEffect[] = [];
  const turn = turnOf(event);
  for (const app of state.applications) {
    const { slot } = countedBoundary(event, app.buried);
    for (const recipient of app.recipients) {
      if (recipient.dormant || !active.has(recipient.instanceId)) continue;
      for (const [saveIndex, save] of recipientEffect(app, recipient).saves.entries()) {
        const anchor = save.anchor === "target" ? recipient.instanceId :
          save.anchor === "source" ? app.source : save.anchor.instanceId;
        if (save.boundary !== event.boundary || typeof anchor !== "number" ||
          !slot.memberIds.includes(anchor) || event.parkedOnExit?.includes(anchor)) continue;
        prompts.push({
          occurrenceId: state.nextId, id: state.nextId + 1 + prompts.length, revision: 1,
          applicationId: app.id, recipientId: recipient.id, instanceId: recipient.instanceId,
          reason: "repeat", status: "due", save, saveIndex, turn,
        });
      }
    }
  }
  return prompts.length ? { ...state, nextId: state.nextId + 1 + prompts.length,
    pending: [...state.pending, ...prompts] } : state;
}

export function pendingForTurn(board: RosterState) {
  const slot = currentSlot(board);
  if (!slot || !board.effects) return [];
  return recurring(withBuried(board.effects, board), { board, slot, boundary: "end" }, board).pending.filter(p => p.status === "due");
}

/** Start, or loss of the entire acting slot without an explicit advance. */
export function triggerBoundary(state: EffectsState, event: TurnBoundary, board: RosterState) {
  const ready = withBuried(state, event.board);
  const turns = ready.applications.flatMap(app => app.buried ?? []);
  const passed = event.boundary === "start" ? passedTurns(turns, event) : [];
  return [...passed, event].reduce((effects, step) => {
    const live = board.settings.automation.expiry === false ? effects : expireEffects(effects, step);
    return spendTurns(raiseDamage(recurring(live, step, board), step, board), step, board);
  }, ready);
}

function deferPrompt(prompt: PendingEffect): PendingEffect {
  return { ...prompt, revision: prompt.revision + 1, status: "deferred" };
}

/** Validate the entire batch against one snapshot. A success may retire several
 * siblings, including a later missed save, without invalidating this same batch. */
export function resolveSaves(state: EffectsState, choices: SaveChoice[], concentrationLoss = true) {
  const byId = new Map(state.pending.map(prompt => [prompt.id, prompt]));
  const results: SaveResult[] = [];
  for (const choice of choices) {
    const { pendingId, revision, outcome } = choice;
    const prompt = byId.get(pendingId);
    if (!prompt || prompt.revision !== revision || (outcome === "defer" && prompt.status === "deferred")) return null;
    byId.delete(pendingId);
    results.push(outcome === "override"
      ? { pendingId, revision, outcome, prompt, ability: choice.ability, dc: choice.dc }
      : { pendingId, revision, outcome, prompt });
  }
  const draft = structuredClone(state);
  draft.pending = draft.pending.filter(prompt => byId.has(prompt.id));
  for (const result of results) {
    const { prompt, outcome } = result;
    if (outcome === "override") {
      draft.pending.push({ ...prompt, revision: prompt.revision + 1,
        save: { ...prompt.save, ability: result.ability, dc: result.dc } });
    } else if (outcome === "defer") {
      draft.pending.push(deferPrompt(prompt));
    } else if (prompt.reason === "concentration") {
      if (concentrationLoss && outcome === "failure") endConcentration(draft, prompt.instanceId);
    } else if (outcome === "success" && prompt.save.onSuccess !== "manual") {
      const app = draft.applications.find(a => a.id === prompt.applicationId)!;
      app.recipients = prompt.save.onSuccess === "endApplication" ? []
        : app.recipients.filter(r => r.id !== prompt.recipientId);
      app.revision++;
    } else if (outcome === "failure") noteFailure(draft, prompt.applicationId, prompt.instanceId);
  }
  draft.pending.sort((a, b) => a.id - b.id);
  prune(draft, state);
  return { state: draft, results };
}

/** The ending slot's own prompts must all be listed. Others are listed only when the user
 * was shown them. A prompt left out stays due for whoever can settle it. */
export function finishBoundary(state: EffectsState, event: TurnBoundary, pendingIds: string[],
  choices: SaveResolution[], defer: boolean) {
  const projected = recurring(withBuried(state, event.board), event, event.board);
  const listed = new Set(pendingIds);
  const due = projected.pending.filter(p => p.status === "due");
  const settled = due.filter(p => listed.has(String(p.id)));
  if (pendingIds.length !== settled.length ||
    due.some(p => event.slot.memberIds.includes(p.instanceId) && !listed.has(String(p.id)))) return null;
  const remaining = new Map(settled.map(p => [p.id, p]));
  if (choices.some(c => !remaining.delete(c.pendingId)) || defer !== (remaining.size > 0)) return null;
  const { concentrationLoss, expiry } = event.board.settings.automation;
  const resolved = resolveSaves(projected, choices, concentrationLoss);
  if (!resolved) return null;
  // Keep the explicit cascade separate for authorization. Only surviving
  // unanswered prompts need automatic deferral before expiry.
  const { state: explicit, results } = resolved;
  const pending = explicit.pending.map(p => remaining.has(p.id) ? deferPrompt(p) : p);
  const deferred = { ...explicit, pending };
  const live = expiry === false ? deferred : expireEffects(deferred, event);
  return { projected, explicit, results, state: spendTurns(raiseDamage(live, event, event.board), event, event.board) };
}
