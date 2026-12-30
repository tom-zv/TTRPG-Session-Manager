import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { isDamageRequest, type DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { damageRulingChoices, portionShare, type DamagePortion, type DamageRuling } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import { retainDamageAnswers, reviewDamage, type DamageHit, type DamageReview } from "shared/domain/encounters/dnd5e/combat/damageReview.js";
import { damageDefenseKey } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { parseAmount } from "./amount.js";

export type Share = "full" | "half" | "zero";
export type DamageEdits = {
  resolved?: boolean;
  parts?: { input: string; damageType?: string | null }[];
  remainder?: string | null;
  shares?: Record<number, Share>;
  answers?: Record<number, DamageReview>;
  /** What the player ruled in a hit that may have applied, kept without the defenses it was ruled on. */
  rulings?: Record<number, readonly DamageRuling[]>;
};

/** The rulings the current defenses still ask for, among those kept without them. */
function stillAsked(rulings: readonly DamageRuling[] | undefined, hit: DamageHit): Omit<DamageReview, "hit"> {
  if (!rulings || hit.mode !== "rolled" || hit.facts.status !== "known") return {};
  const choices = damageRulingChoices({ ...hit, targetId: hit.recipient.instanceId, defenses: hit.facts.defenses });
  const kept = rulings.filter(({ damageType, outcome }) => choices.get(damageType.trim().toLowerCase())?.has(outcome));
  return kept.length ? { rulings: kept } : {};
}

/** Who was hit and what protects them. A draft that was entered on others is asked about again. */
export const factsKey = ({ recipient, facts, masteryOffer }: DamagePreview["recipients"][number]) =>
  JSON.stringify([recipient.templateId, facts.status === "known" ? [facts.defenses.map(damageDefenseKey).sort(), facts.criticalProtection] : facts.status,
    ...(masteryOffer ? [masteryOffer] : [])]);

/** What a target was answered with before, on the hit as it is now. */
function kept(previous: DamageReview, hit: DamageHit): Omit<DamageReview, "hit"> {
  // A player's amount from the table rests on no defenses. Reopened by the GM, it is the final one on those read now.
  if (hit.mode === "rolled" && previous.hit.facts.status === "settled" && previous.finalAmount !== undefined) return { finalAmount: previous.finalAmount };
  // What was agreed at the table does not depend on who hit.
  return retainDamageAnswers(hit.mode === "settled" ? { ...previous, hit: { ...previous.hit, source: hit.source } } : previous, hit);
}

type Calculated = ReturnType<typeof calculateRolledHit>;
export type Hit = Omit<Calculated, "request"> & {
  request: DamageRequest | undefined;
  masteries?: { id: number; regain?: number; selected: boolean; toggle: () => void }[];
};

export function calculateHit(preview: DamagePreview, expression: string, edits: DamageEdits,
  actionSource: CombatEventSource, guardedDamageTargetId?: number): Hit {
  return calculateRolledHit(preview, expression, edits, actionSource, guardedDamageTargetId);
}

function calculateRolledHit(preview: DamagePreview, expression: string, edits: DamageEdits,
  actionSource: CombatEventSource, guardedDamageTargetId?: number) {
  const { encounterId, runId, source } = preview;
  const amount = parseAmount(expression);
  let remaining = amount ?? 0;
  const portions: DamagePortion[] = [];
  let valid = amount !== null;
  if (!edits.resolved) {
    for (const { input, damageType } of edits.parts ?? []) {
      const part = parseAmount(input);
      if (!part || part > remaining) valid = false;
      remaining -= part ?? 0;
      portions.push({ amount: part ?? 0, ...(damageType !== undefined && { damageType }) });
    }
    if (remaining > 0) portions.push({ amount: remaining, ...(edits.remainder !== undefined && { damageType: edits.remainder }) });
  }

  const rows = preview.recipients.map(({ recipient, facts, keepsConcentration }) => {
    const id = recipient.instanceId;
    const share = edits.shares?.[id] ?? "full";
    const participants = { source, recipient, facts };
    const hit: DamageHit = facts.status !== "known" ? { ...participants, mode: "settled" }
      : edits.resolved ? { ...participants, mode: "resolved", amount: portionShare(amount ?? 0, share) }
      : { ...participants, mode: "rolled", portions, share };
    const previous = edits.answers?.[id];
    const answers = hit.mode === "settled" && share === "zero" ? { settledAmount: 0 }
      : previous ? kept(previous, hit) : stillAsked(edits.rulings?.[id], hit);
    const review = { hit, ...answers };
    const result = reviewDamage(review, hit);
    const questions = reviewDamage({ hit }, hit);
    return { id, share, review, result, questions, keepsConcentration, entry: { recipient, facts, share, ...answers } };
  });
  const command = {
    encounterId, runId, source, actionSource, expression,
    ...(guardedDamageTargetId !== undefined && { guardedDamageTargetId }),
    ...(edits.resolved ? { mode: "resolved", amount } : { mode: "rolled", portions }),
    recipients: rows.map(row => row.entry),
  };
  const complete = rows.every(({ result }) => result.status === "zero" ||
    (result.status === "damage" && result.amount <= 2_147_483_647));
  return { rows, remaining, valid, request: valid && complete && isDamageRequest(command) ? command : undefined };
}


/**
 * A player's hit where none of the targets' defenses are theirs to read. There is no roll to
 * calculate: the amount typed is what the table settled, for every target alike, and each target
 * may be given its own amount. Nothing here reveals whether a defense exists.
 */
export function calculateTableHit(preview: DamagePreview, expression: string, edits: DamageEdits,
  actionSource: CombatEventSource, separate = preview.recipients.length > 1): Hit {
  const { encounterId, runId, source } = preview;
  const typed = parseAmount(expression, true);
  // Each target has its own field only while several are chosen. With one, the amount typed is the amount sent,
  // and an answer kept for an earlier set of targets never overrides it.
  const rows = preview.recipients.map(({ recipient, facts }) => {
    const id = recipient.instanceId;
    const share = separate ? edits.shares?.[id] ?? "full" : "full";
    // A target whose own field was cleared stays blank until it is answered. The common amount never refills it.
    const answer = separate ? edits.answers?.[id] : undefined;
    const settled = share === "zero" ? 0 : (answer ? answer.settledAmount : typed === null ? undefined : portionShare(typed, share)) ?? undefined;
    const hit: DamageHit = { source, recipient, facts, mode: "settled" };
    const review = { hit, ...(settled !== undefined && { settledAmount: settled }) };
    return {
      id, share, review, result: reviewDamage(review, hit), questions: reviewDamage({ hit }, hit), keepsConcentration: undefined,
      entry: { recipient, facts, share, ...(settled !== undefined && { settledAmount: settled }) },
    };
  });
  const command = { encounterId, runId, source, actionSource, mode: "settled", recipients: rows.map(row => row.entry) };
  const complete = rows.every(({ entry }) => "settledAmount" in entry) && rows.some(({ entry }) => (entry as { settledAmount?: number }).settledAmount);
  return { rows, remaining: 0, valid: typed !== null || rows.every(({ entry }) => "settledAmount" in entry),
    request: complete && isDamageRequest(command) ? command : undefined };
}
