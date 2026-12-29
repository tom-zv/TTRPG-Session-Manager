import type { ActionProposal } from "shared/DTO/actionProposals.js";
import { SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";

export const proposalAction = ({ intent }: Pick<ActionProposal, "intent">) =>
  SPELL_DEFINITIONS.find(definition => definition.key === intent.definition.key)?.name ?? "Action";

/** "3 targets · 29 rolled · Level 3 slot on Apply": what was sent, in one line. */
export function proposalLine({ intent, castLevel }: ActionProposal) {
  const { targets, rolls, payment } = intent;
  return [
    `${targets.length} ${targets.length === 1 ? "target" : "targets"}`,
    rolls.kind === "save" && rolls.damage !== undefined && `${rolls.damage} rolled`,
    payment.kind === "slot" && `Level ${castLevel} slot ${payment.marked ? "already marked" : "on Apply"}`,
  ].filter(Boolean).join(" · ");
}
