import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { UseOpening } from "../../../../hooks/useCombatTargets.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";

/**
 * A draft of a request as this seat reads it. The GM starts from the targets and saves kept privately, if any. A
 * returned request gives its player what they sent, and whoever is gone from play stays an unnamed place.
 */
export function proposalOpening(proposal: ActionProposal, gm: boolean, actor: DnD5eEntity | undefined): UseOpening {
  const { intent, review } = proposal;
  const kept = gm ? review : undefined;
  const damage = intent.rolls.kind === "save" ? intent.rolls.damage : undefined;
  const { payment } = intent;
  return {
    use: {
      proposal,
      actor: { ...intent.actor, controllerRevision: actor?.controllerRevision ?? proposal.controllerRevision },
      ...(payment.kind !== "none" && { poolId: payment.poolId, prior: payment.marked }),
      ...(kept && { marks: Object.fromEntries(kept.rolls.marks.map(({ instanceId, mark }) => [instanceId, mark])) }),
    },
    ids: (kept?.targets ?? intent.targets).map(target => target.instanceId),
    input: damage === undefined ? "" : String(damage),
    source: { kind: "combatant", instanceId: intent.actor.instanceId },
  };
}
