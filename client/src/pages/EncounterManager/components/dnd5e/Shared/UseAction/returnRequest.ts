import type { ActionProposal, ProposalCommand, ProposalReview, SaveAnswers } from "shared/DTO/actionProposals.js";
import type { UseMember } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { ActionDraft } from "../../../../hooks/combatDraft.js";
import { parseAmount } from "../amount.js";

/** The GM's targets, damage and marks as a draft holds them, to be kept privately until the request comes back. */
export function privateReview(targets: readonly UseMember[], use: ActionDraft, input: string): ProposalReview {
  const damage = parseAmount(input, true);
  const marks: SaveAnswers["marks"] = targets.flatMap(({ instanceId }) => {
    const mark = use.marks?.[instanceId];
    return mark ? [{ instanceId, mark }] : [];
  });
  return {
    targets: targets.map(({ instanceId, templateId }) => ({ instanceId, templateId })),
    rolls: { kind: "save", ...(damage !== null && { damage }), marks },
  };
}

export const returnCommand = (proposal: ActionProposal, note: string, review: ProposalReview): ProposalCommand =>
  ({ kind: "return", useId: proposal.useId, revision: proposal.revision, note: note.trim() || "Check the action and send it again.", review });
