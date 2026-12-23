import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { RecordedInput } from "shared/DTO/encounterHistory.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { DamageHit, DamageReview } from "shared/domain/encounters/dnd5e/combat/damageReview.js";
import type { DamageLink } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import { sameValue } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { parseAmount } from "./amount.js";
import { calculateHit, factsKey, type DamageEdits, type Share } from "./damageDraft.js";
import type { VitalsAction } from "./vitalsDraft.js";

/** What a recorded action was entered with, in the words of a draft. */
export type ReopenedInput = {
  action: "damage" | VitalsAction;
  input: string;
  recipients: DamageHit["recipient"][];
  /** Absent for an exact value, which credits nobody. */
  source?: CombatEventSource;
  guard?: number;
  damage?: DamageEdits;
  /** The defenses it was entered on, so that others are asked about. */
  reviewedFacts?: Record<number, string>;
  link?: DamageLink;
};

type Entry = DamageRequest["recipients"][number];
type Table = Extract<Entry, { settledAmount: number }>;
/** A player gives an amount agreed at the table for whoever has defenses they may not read. The GM reads those now. */
const fromTable = (entry: Entry): entry is Table => entry.facts.status === "settled";

/** One amount for a hit without a roll, and the shares of it. Whether it gives everyone what the table settled is checked with the whole draft. */
function tableAmount(entries: readonly Table[]): { amount: number; shares: Record<number, Share> } | undefined {
  const hurt = entries.filter(({ settledAmount }) => settledAmount > 0);
  if (!hurt.length) return undefined;
  const [{ settledAmount: first }] = hurt;
  const equal = hurt.every(({ settledAmount }) => settledAmount === first);
  const amount = equal ? first : hurt.find(({ share }) => share === "full")?.settledAmount;
  if (amount === undefined) return undefined;
  return { amount, shares: Object.fromEntries(entries.map(({ recipient, share, settledAmount }) =>
    [recipient.instanceId, settledAmount === 0 ? "zero" : equal ? "full" : share])) };
}

function reopenHit(request: DamageRequest): ReopenedInput | undefined {
  const { source, actionSource, guardedDamageTargetId: guard, link } = request;
  const entries: readonly Entry[] = request.recipients;
  const answers: Record<number, DamageReview> = {};
  let shares: Record<number, Share> = Object.fromEntries(entries.map(({ recipient, share }) => [recipient.instanceId, share]));
  let input: string;
  const damage: DamageEdits = {};
  if (request.mode === "settled") {
    const common = tableAmount(request.recipients);
    if (!common) return undefined;
    input = String(common.amount);
    shares = common.shares;
    damage.resolved = true;
  } else {
    input = request.expression;
    if (request.mode === "resolved") damage.resolved = true;
    else {
      const last = request.portions.at(-1)!;
      damage.parts = request.portions.slice(0, -1).map(({ amount, ...type }) => ({ input: String(amount), ...type }));
      if (last.damageType !== undefined) damage.remainder = last.damageType;
    }
  }
  for (const entry of entries) {
    const { recipient, facts } = entry;
    const at = { source, recipient, facts };
    if (facts.status !== "known") {
      const { settledAmount } = entry as Table;
      if (facts.status === "unknown") answers[recipient.instanceId] = { hit: { ...at, mode: "settled" }, settledAmount };
      // Beside a roll it is that target's final amount, whatever defenses the GM reads for them.
      else if (request.mode === "rolled" && entry.share !== "zero") answers[recipient.instanceId] = { hit: { ...at, mode: "settled" }, finalAmount: settledAmount };
    } else if (request.mode === "rolled") {
      const { rulings, finalAmount } = entry as { rulings?: DamageReview["rulings"]; finalAmount?: number };
      const hit: DamageHit = { ...at, mode: "rolled", portions: request.portions, share: entry.share };
      if (finalAmount !== undefined) answers[recipient.instanceId] = { hit, finalAmount };
      else if (rulings?.length) answers[recipient.instanceId] = { hit, rulings };
    }
  }
  if (Object.values(shares).some(share => share !== "full")) damage.shares = shares;
  if (Object.keys(answers).length) damage.answers = answers;

  // The form has to send this very hit again. If it would send anything else, the GM is not offered it.
  const again = calculateHit({ encounterId: request.encounterId, runId: request.runId, version: 0, source,
    recipients: entries.map(entry => ({ recipient: entry.recipient,
      facts: fromTable(entry) ? { targetId: entry.recipient.instanceId, status: "known", defenses: [] } : entry.facts })) }, input, damage, actionSource, guard);
  if (!again.request) return undefined;
  const { recipients: sent } = again.request;
  // The link is no part of the form. The draft names it beside the request.
  if (request.mode !== "settled" && !sameValue({ ...again.request, recipients: [] }, { ...request, link: undefined, recipients: [] })) return undefined;
  const same = entries.every((entry, index) => {
    if (!fromTable(entry)) {
      return sameValue(sent[index], { ...entry, expression: undefined });
    }
    const { result } = again.rows[index];
    return (result.status === "damage" ? result.amount : result.status === "zero" ? 0 : undefined) === entry.settledAmount;
  });
  if (!same) return undefined;
  return { action: "damage", input, recipients: entries.map(({ recipient }) => recipient), source: actionSource, guard, damage, link,
    reviewedFacts: Object.fromEntries(entries.flatMap(entry => fromTable(entry) ? [] : [[entry.recipient.instanceId, factsKey(entry)]])) };
}

/**
 * The draft that sends a recorded action again: the same recipients, amounts, answers, source and guard.
 * Undefined when a draft cannot hold all of that. Whoever was left out of a heal is not on record and stays out.
 */
export function reopenInput(recorded: RecordedInput): ReopenedInput | undefined {
  if ("request" in recorded) return reopenHit(recorded.request);
  const { type: action, amount, targets } = recorded;
  const input = String(amount);
  if (parseAmount(input, action !== "damage" && action !== "heal") !== amount || !targets.length) return undefined;
  const base = { action, input, recipients: targets.map(({ recipient }) => recipient) };
  if (targets.every(({ source }) => source === null)) return base;
  // The one who acted is not credited for hitting themselves. Everyone else's hit names them.
  const own = action === "damage" ? targets.find(({ recipient, source }) => source?.kind === "unknown" &&
    targets.some(other => other.source?.kind === "combatant" && other.source.instanceId === recipient.instanceId)) : undefined;
  const [{ source }, ...others] = targets.filter(target => target !== own);
  if (!source || others.some(other => !other.source || !sameValue(other.source, source))) return undefined;
  return { ...base, source, ...(own && { guard: own.recipient.instanceId }), ...(action === "damage" && { damage: { resolved: true } }) };
}
