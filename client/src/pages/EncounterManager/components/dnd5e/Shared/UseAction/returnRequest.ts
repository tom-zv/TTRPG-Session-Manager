import type { ActionProposal, ProposalCommand, ProposalReview, SaveAnswers } from "shared/DTO/actionProposals.js";
import type { UseMember } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { ActionDraft } from "../../../../hooks/combatDraft.js";
import { attackNote, hexNote, strikeRolls } from "./strikes.js";
import { parseAmount } from "../amount.js";
import { healAmounts } from "./healAmounts.js";

function reviewRolls(rolls: ProposalReview["rolls"], targets: readonly UseMember[], use: ActionDraft, input: string): ProposalReview["rolls"] {
  const { kind } = rolls;
  if (kind === "tempHp") return rolls; // Direct casts have no GM answers.
  if (kind === "attacks") return { kind, attacks: strikeRolls(use.strikes ?? [], targets) };
  if (kind === "restore") return { kind, ...(use.cure && { cause: use.cure }) };
  if (kind === "buff" || kind === "stabilize") return { kind };
  if (kind === "heal") {
    if (rolls.amounts || use.amounts) return { kind, ...healAmounts(use.amounts, targets) };
    const total = parseAmount(input, true);
    return { kind, ...(total !== null && { total }) };
  }
  if (kind === "attack") {
    const grade = use.attack;
    const totals = [input, ...use.otherTotals ?? []].map(text => parseAmount(text, true));
    return { kind, ...attackNote(use), ...(grade && { grade }), ...((grade === "hit" || grade === "critical") && { damage: { by: "rolled" as const, totals } }),
      ...hexNote({ grade, hex: use.hex }) };
  }
  const damage = parseAmount(input, true);
  const marks: SaveAnswers["marks"] = targets.flatMap(({ instanceId }) => {
    const mark = use.marks?.[instanceId];
    return mark ? [{ instanceId, mark }] : [];
  });
  const others = use.otherTotals?.map(text => parseAmount(text, true));
  return { kind, marks, ...(others && { others }), ...(use.agonizing !== undefined && { agonizing: use.agonizing }),
    ...(damage !== null && { damage, ...(use.wounded !== undefined && { wounded: use.wounded }) }) };
}

/** The GM's targets and answers as a draft holds them, to be kept privately until the request comes back. */
export function privateReview({ intent }: ActionProposal, targets: readonly UseMember[], use: ActionDraft, input: string): ProposalReview {
  return {
    targets: targets.map(({ instanceId, templateId }) => ({ instanceId, templateId })),
    rolls: reviewRolls(intent.rolls, targets, use, input),
  };
}

export const returnCommand = (proposal: ActionProposal, note: string, review: ProposalReview): ProposalCommand =>
  ({ kind: "return", useId: proposal.useId, revision: proposal.revision, note: note.trim() || "Check the action and send it again.", review });
