import type { DamageSettlement, DueDamage, EffectApplication, EffectRecipient, EffectsState } from "./effectsState.js";

interface Board {
  entityStates: readonly { instanceId: number; inGrave?: boolean; inReserve?: boolean }[];
}

/** What a hit answers: one missed turn of an effect, or null for a hit of an effect that has no timing. */
export interface DamageLink {
  applicationId: number;
  dueId: number | null;
}

export type DamageOutcome = DamageSettlement["outcome"];

export interface LinkedDamage {
  app: EffectApplication;
  due: DueDamage | null;
  /** Still owed, still part of the effect and in play. */
  open: EffectRecipient[];
  settled: DamageSettlement[];
}

/** What the board says of a link now. Null when its effect or turn is gone, or when an effect with timing
 * is hit without naming a turn. The server decides by this, and the GM's client shows it. */
export function linkedDamage(effects: EffectsState | undefined, board: Board,
  { applicationId, dueId }: DamageLink): LinkedDamage | null {
  const app = effects?.applications.find(item => item.id === applicationId);
  if (!app) return null;
  const due = dueId === null ? null : effects!.dueDamage?.find(item => item.id === dueId && item.applicationId === applicationId);
  if (due === undefined || (due === null && app.snapshot.damageTiming)) return null;
  const settled = due ? (effects!.settlements ?? []).filter(item => item.dueId === due.id) : [];
  const done = new Set(settled.map(item => item.recipientId));
  const active = new Set(board.entityStates.filter(row => !row.inGrave && !row.inReserve).map(row => row.instanceId));
  const open = app.recipients.filter(recipient => !recipient.dormant && active.has(recipient.instanceId) &&
    !done.has(recipient.id) && (!due || due.recipients.includes(recipient.id)));
  return { app, due, open, settled };
}

/** The recipient rows of a hit on these combatants, or null when any of them cannot take it any more. */
export function linkedRecipients(effects: EffectsState | undefined, board: Board,
  link: DamageLink, instanceIds: readonly number[]): EffectRecipient[] | null {
  const found = linkedDamage(effects, board, link);
  const rows = instanceIds.map(id => found?.open.find(recipient => recipient.instanceId === id));
  return found && rows.length && rows.every(row => row !== undefined) ? rows : null;
}

/** Record one answer for each recipient. The caller has checked the link under the same lock. */
export function settleDamage(state: EffectsState, link: DamageLink, round: number,
  results: readonly { recipient: Pick<EffectRecipient, "id" | "instanceId">; outcome: DamageOutcome }[]): EffectsState {
  const hitId = state.nextId;
  const rows = results.map(({ recipient, outcome }, index): DamageSettlement => ({
    id: hitId + index, applicationId: link.applicationId, dueId: link.dueId, recipientId: recipient.id,
    instanceId: recipient.instanceId, hitId, round, outcome,
  }));
  return { ...state, nextId: hitId + rows.length, settlements: [...state.settlements ?? [], ...rows] };
}
