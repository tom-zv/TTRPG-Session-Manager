import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { isDamageRequest, type DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { portionShare, type DamageResolution } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import { reviewDamage, type DamageHit } from "shared/domain/encounters/dnd5e/combat/damageReview.js";
import type { DamageOutcome } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { SurvivalPayment } from "./monkMastery.js";

type Completed = Exclude<DamageResolution, { status: "pending" }>;

export interface PreparedDamage {
  /** Resolved from the locked character, indexed by the exact combatant. Never broadcast. */
  masteries?: Map<number, SurvivalPayment>;
  /** Private edit input, with the authorized facts used for this decision. */
  history: DamageRequest;
  results: Completed[];
  /** Only these amounts may enter HP processing, once per recipient. */
  hits: Extract<Completed, { status: "damage" }>[];
}

function submittedHit(request: DamageRequest, index: number): DamageHit {
  const entry = request.recipients[index];
  const { recipient, facts, share } = entry;
  const participants = { source: request.source, recipient, facts };
  if (request.mode === "settled" || "settledAmount" in entry) return { ...participants, mode: "settled" };
  if (request.mode === "resolved") {
    return { ...participants, mode: "resolved", amount: portionShare(request.amount, share) };
  }
  return { ...participants, mode: "rolled", portions: request.portions, share };
}

/** Call with independently authorized, locked participants and facts in request order.
 * A single refusal reveals neither the recipient nor the question that blocked Apply. */
export function prepareDamageRequest(value: unknown, current: Omit<DamagePreview, "version">): PreparedDamage | null {
  if (!isDamageRequest(value) || value.encounterId !== current.encounterId || value.runId !== current.runId
    || value.recipients.length !== current.recipients.length) return null;

  const results: Completed[] = [];
  for (const [index, entry] of value.recipients.entries()) {
    const hit = submittedHit(value, index);
    const fresh = current.recipients[index];
    const currentHit = { ...hit, source: current.source, recipient: fresh.recipient, facts: fresh.facts };
    const result = reviewDamage({ ...entry, hit }, currentHit);
    if (result.status !== "damage" && result.status !== "zero") return null;
    // Vulnerability can overflow the combat log even when the roll fits.
    if (result.status === "damage" && result.amount > 2_147_483_647) return null;
    results.push(result);
  }

  // Equivalent or irrelevant preview rules may differ. Retain the authoritative wording.
  const history = structuredClone(value);
  for (const [index, { facts }] of current.recipients.entries()) {
    history.recipients[index].facts = facts.status === "known" ? facts : { status: facts.status, targetId: facts.targetId };
  }
  return { history, results, hits: results.filter(result => result.status === "damage") };
}

/** What a linked hit settles, by recipient. One that typed, chose or rounded to nothing stays owed. One whose own
 * defenses took all of a real amount was hit, for no damage. */
export function settledOutcomes({ history, results }: PreparedDamage): Map<number, DamageOutcome> {
  const { actionSource, guardedDamageTargetId } = history;
  const outcomes = new Map<number, DamageOutcome>();
  for (const [index, result] of results.entries()) {
    const entry = history.recipients[index];
    if (result.status === "damage") {
      outcomes.set(result.targetId, { kind: "hit", amount: result.amount,
        source: result.targetId === guardedDamageTargetId ? { kind: "unknown" } : actionSource });
    } else if (history.mode === "rolled" && !("settledAmount" in entry) && !("finalAmount" in entry) &&
        history.portions.some(portion => portionShare(portion.amount, entry.share) > 0)) {
      outcomes.set(result.targetId, { kind: "prevented" });
    }
  }
  return outcomes;
}
