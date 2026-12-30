import type { ActionProposal, ProposalCommand, ProposalReview, SaveAnswers } from "shared/DTO/actionProposals.js";
import { damagesOnMiss, spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import type { UseMember } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { ActionDraft } from "../../../../hooks/combatDraft.js";
import { attackNote, attackOn, hexNote, strikeRolls } from "./strikes.js";
import { parseAmount } from "../amount.js";
import { healAmounts } from "./healAmounts.js";
import { pickedDice } from "./hitDice.js";

function reviewRolls({ definition, rolls }: ActionProposal["intent"], targets: readonly UseMember[], use: ActionDraft, input: string): ProposalReview["rolls"] {
  const { kind } = rolls;
  if (kind === "tempHp") return rolls; // Direct casts have no GM answers.
  if (kind === "attacks") {
    const rule = spellDefinition(definition.key)?.resolution;
    // One attack per target goes back in target order, without the rows of creatures taken off.
    const rows = rule?.kind === "attacks" && rule.each
      ? targets.map(({ instanceId }) => use.strikes?.find(row => row.instanceId === instanceId) ?? { instanceId }) : use.strikes ?? [];
    return { kind, attacks: strikeRolls(rows, targets) };
  }
  if (kind === "restore") return { kind, ...(use.cure && { cause: use.cure }) };
  if (kind === "buff" || kind === "stabilize") return { kind };
  if (kind === "heal") {
    if (rolls.amounts || use.amounts) return { kind, ...healAmounts(use.amounts, targets) };
    const total = parseAmount(input, true);
    return { kind, ...(total !== null && { total }), ...pickedDice(use.hitDice) };
  }
  if (kind === "attack") {
    const grade = use.attack;
    const totals = [input, ...use.otherTotals ?? []].map(text => parseAmount(text, true));
    return { kind, ...attackNote(use), ...(grade && { grade }), ...(grade && (grade !== "miss" || damagesOnMiss(definition.key)) && { damage: { by: "rolled" as const, totals } }),
      ...hexNote({ grade, hex: use.hex }) };
  }
  const damage = parseAmount(input, true);
  // The damage belongs to the branch it was rolled for.
  if (kind === "threshold") return { kind, ...(use.branch && { branch: use.branch, ...(damage !== null && { damage }) }) };
  const marks: SaveAnswers["marks"] = targets.flatMap(({ instanceId }) => {
    const mark = use.marks?.[instanceId];
    return mark ? [{ instanceId, mark }] : [];
  });
  const others = use.otherTotals?.map(text => parseAmount(text, true));
  if (kind === "attackSave") {
    // Without its creature among the targets the attack has no answers left to keep.
    const [strike] = attackOn(use.strikes, targets);
    return { kind, strike: strikeRolls([strike], targets)[0], marks, ...(damage !== null && { damage }) };
  }
  return { kind, marks, ...(others && { others }), ...(use.agonizing !== undefined && { agonizing: use.agonizing }),
    ...(damage !== null && { damage, ...(use.wounded !== undefined && { wounded: use.wounded }) }) };
}

/** The GM's targets and answers as a draft holds them, to be kept privately until the request comes back. */
export function privateReview({ intent }: ActionProposal, targets: readonly UseMember[], use: ActionDraft, input: string): ProposalReview {
  return {
    targets: targets.map(({ instanceId, templateId }) => ({ instanceId, templateId })),
    rolls: reviewRolls(intent, targets, use, input),
  };
}

export const returnCommand = (proposal: ActionProposal, note: string, review: ProposalReview): ProposalCommand =>
  ({ kind: "return", useId: proposal.useId, revision: proposal.revision, note: note.trim() || "Check the action and send it again.", review });
