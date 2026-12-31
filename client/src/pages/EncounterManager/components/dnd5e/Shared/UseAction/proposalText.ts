import type { ActionProposal } from "shared/DTO/actionProposals.js";
import { momentName } from "shared/domain/dnd5e/useRulesText.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { ownerBehind } from "shared/domain/encounters/dnd5e/combat/followUps.js";
import { unique } from "./useDraft.js";

/** "3 targets · 29 rolled · Slot already marked": what was sent, in one line. */
export function proposalLine({ intent: { source, rows, totals, added, payment, replaces } }: ActionProposal, effects: EffectsState | undefined) {
  const targets = unique([...rows, ...added].map(row => row.target.instanceId)).length;
  const amounts = [...totals.map(row => row.amount), ...rows.flatMap(row => [...row.results ?? [], ...row.extra ?? []].map(part => part.amount ?? 0)),
    ...added.map(row => "amount" in row && row.amount !== "full" ? row.amount : 0)];
  const sum = amounts.reduce((total, amount) => total + amount, 0);
  const count = (outcome: string) => rows.filter(row => row.outcome === outcome).length;
  return [
    targets ? `${targets} ${targets === 1 ? "target" : "targets"}` : "No targets yet",
    ...[["landed", "hit"], ["critical", "critical"], ["resisted", "missed"]].flatMap(([outcome, word]) => count(outcome) ? [`${count(outcome)} ${word}`] : []),
    sum > 0 && `${sum} rolled`,
    "marked" in payment && payment.marked && "Already marked on the sheet",
    source.kind === "laterStep" && momentName(source.moment, ownerBehind(effects, source)?.active?.owner.kind),
    replaces && "Ends concentration",
  ].filter(Boolean).join(" · ");
}
