import type { DnD5eEntityState } from "../entity.js";
import { damageDefenseKey, defenseText, normalizeDamageDefenses, type RecipientDefenses } from "./damageDefenses.js";
import {
  damageRulingChoices, portionShare, resolveDamage, type DamageInput, type DamageResolution, type DamageRuling,
} from "./damageResolution.js";

type Member = Pick<DnD5eEntityState, "instanceId" | "templateId">;
type Rolled = Pick<Extract<DamageInput, { mode: "rolled" }>, "mode" | "portions" | "share">;

/** One recipient. Null means deliberately uncredited, never a failed lookup. */
export type DamageHit = {
  source: Member | null;
  recipient: Member;
  facts: RecipientDefenses;
} & (Rolled | { mode: "resolved"; amount: number } | { mode: "settled" });

export interface DamageAnswers {
  rulings?: readonly DamageRuling[];
  finalAmount?: number;
  settledAmount?: number;
}

export type DamageReview = { hit: DamageHit } & DamageAnswers;
export type DamageReviewResult = DamageResolution | {
  targetId: number;
  status: "stale" | "invalid" | "unknown" | "settled";
};

function sameMember(a: Member | null, b: Member | null): boolean {
  return a === b || (a !== null && b !== null && a.instanceId === b.instanceId && a.templateId === b.templateId);
}

function sameParticipants(a: DamageHit, b: DamageHit): boolean {
  return sameMember(a.source, b.source) && sameMember(a.recipient, b.recipient)
    && a.facts.targetId === a.recipient.instanceId && b.facts.targetId === b.recipient.instanceId
    && a.facts.status === b.facts.status;
}

// Preserve the split (including repeated amounts) but ignore display order. A missing
// type can still match any defense. Confirmed Other cannot match one.
function basis(hit: DamageHit & Rolled, onlyType?: string) {
  const portions: string[] = [];
  const types = new Set<string>();
  for (const portion of hit.portions) {
    const type = portion.damageType === null ? null : defenseText(portion.damageType);
    if (onlyType !== undefined && type !== onlyType) continue;
    portions.push(JSON.stringify([type, portion.amount]));
    if (type !== null && portionShare(portion.amount, hit.share)) types.add(type);
  }
  const rules = hit.facts.status === "known" ? normalizeDamageDefenses(hit.facts.defenses) : [];
  const keys = rules.filter(rule => types.has("") || types.has(rule.damageType)).map(damageDefenseKey);
  // The roll may already include doubled dice. Ask for a fresh review when its critical-hit basis changed.
  const critical = hit.facts.status === "known" && hit.share !== "zero" ? hit.facts.criticalProtection : undefined;
  return JSON.stringify([hit.share, portions.sort(), keys.sort(), critical]);
}

function sameHit(a: DamageHit, b: DamageHit): boolean {
  if (!sameParticipants(a, b)) return false;
  switch (a.mode) {
    case "rolled": return b.mode === "rolled" && basis(a) === basis(b);
    case "resolved": return b.mode === "resolved" && a.amount === b.amount;
    case "settled": return b.mode === "settled";
  }
}

/** Editor only. Keep the draft's portions and shares separately. Never repair a submission on Apply. */
export function retainDamageAnswers(previous: DamageReview, current: DamageHit): DamageAnswers {
  const { hit, rulings, finalAmount, settledAmount } = previous;
  if (!sameParticipants(hit, current)) return {};
  if (hit.mode === "settled" && current.mode === "settled" && settledAmount !== undefined) return { settledAmount };
  if (hit.mode !== "rolled" || current.mode !== "rolled" || current.facts.status !== "known") return {};
  if (finalAmount !== undefined) return basis(hit) === basis(current) ? { finalAmount } : {};
  const kept = rulings?.filter(ruling => {
    const type = defenseText(ruling.damageType);
    return basis(hit, type) === basis(current, type);
  });
  return kept?.length ? { rulings: kept } : {};
}

/** Whole amounts and wire shapes are validated by the caller. For Apply, independently
 * rebuild current from the command, locked members and freshly authorized defenses.
 * Only damage and zero are complete. A stale hit requires explicit review, even if a
 * replacement defense would ask the same question or produce the same amount.
 */
export function reviewDamage(review: DamageReview, current: DamageHit): DamageReviewResult {
  const { hit, rulings = [], finalAmount, settledAmount } = review;
  const { facts, recipient: { instanceId: targetId } } = current;
  if (!sameHit(hit, current)) return { targetId, status: "stale" };
  const invalid = { targetId, status: "invalid" } as const;
  if (facts.status !== "known") {
    if (rulings.length || finalAmount !== undefined) return invalid;
    if (current.mode === "settled" && settledAmount !== undefined) {
      return resolveDamage({ targetId, mode: "resolved", amount: settledAmount });
    }
    return settledAmount === undefined ? { targetId, status: facts.status } : invalid;
  }
  if (settledAmount !== undefined || current.mode === "settled") return invalid;
  if (current.mode === "resolved") {
    if (rulings.length || finalAmount !== undefined) return invalid;
    return resolveDamage({ targetId, mode: "resolved", amount: current.amount });
  }

  const input = {
    targetId, mode: current.mode, share: current.share, portions: current.portions, defenses: facts.defenses, finalAmount,
  };
  if (!rulings.length) return resolveDamage(input);
  const choices = damageRulingChoices(input);
  for (const { damageType, outcome } of rulings) {
    const type = defenseText(damageType);
    if (!choices.get(type)?.has(outcome)) return invalid;
    choices.delete(type);
  }
  return resolveDamage({ ...input, rulings });
}
