import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { UseOpening } from "../../../../hooks/useCombatTargets.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";

/**
 * A draft of a request as this seat reads it. The GM starts from the targets and saves kept privately, if any. A
 * returned request gives its player what they sent, and whoever is gone from play stays an unnamed place. Rolls are
 * always the player's latest.
 */
export function proposalOpening(proposal: ActionProposal, gm: boolean, actor: DnD5eEntity | undefined): UseOpening {
  const { intent, review } = proposal;
  const kept = gm ? review : undefined;
  const { payment, rolls, replaces } = intent;
  const totals = rolls.kind === "attack" && rolls.damage?.by === "rolled" ? rolls.damage.totals.map(total => String(total ?? "")) : undefined;
  const total = rolls.kind === "save" ? rolls.damage : rolls.kind === "heal" ? rolls.total : undefined;
  return {
    use: {
      proposal,
      actor: { ...intent.actor, controllerRevision: actor?.controllerRevision ?? proposal.controllerRevision },
      ...(payment.kind !== "none" && { poolId: payment.poolId, prior: payment.marked }),
      ...(replaces && { replaces }),
      ...(rolls.kind === "attack" && { attack: rolls.grade, ...(totals && { otherTotals: totals.slice(1) }) }),
      ...(kept?.rolls.kind === "save" && { marks: Object.fromEntries(kept.rolls.marks.map(({ instanceId, mark }) => [instanceId, mark])) }),
    },
    ids: (kept?.targets ?? intent.targets).map(target => target.instanceId),
    input: totals?.[0] ?? (total === undefined ? "" : String(total)),
    source: { kind: "combatant", instanceId: intent.actor.instanceId },
  };
}
