import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { UseOpening } from "../../../../hooks/useCombatTargets.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { openStrike } from "./strikes.js";

/**
 * A player reopens what they sent, with unavailable targets unnamed. Only the GM resumes
 * private target changes, saves and corrections to individual attacks.
 */
export function proposalOpening(proposal: ActionProposal, gm: boolean, actor: DnD5eEntity | undefined): UseOpening {
  const { intent, review } = proposal;
  const kept = gm ? review : undefined;
  const { payment, rolls, replaces } = intent;
  const attacks = kept?.rolls.kind === "attacks" ? kept.rolls : rolls;
  const totals = rolls.kind === "attack" && rolls.damage?.by === "rolled" ? rolls.damage.totals.map(total => String(total ?? "")) : undefined;
  const total = rolls.kind === "save" ? rolls.damage : rolls.kind === "heal" ? rolls.total : undefined;
  return {
    use: {
      proposal,
      actor: { ...intent.actor, controllerRevision: actor?.controllerRevision ?? proposal.controllerRevision },
      ...(payment.kind !== "none" && { poolId: payment.poolId, prior: payment.marked }),
      ...(replaces && { replaces }),
      ...(attacks.kind === "attacks" && { strikes: attacks.attacks.map(openStrike) }),
      ...(rolls.kind === "attack" && { attack: rolls.grade, ...(totals && { otherTotals: totals.slice(1) }) }),
      ...(kept?.rolls.kind === "save" && { marks: Object.fromEntries(kept.rolls.marks.map(({ instanceId, mark }) => [instanceId, mark])) }),
    },
    ids: (kept?.targets ?? intent.targets).map(target => target.instanceId),
    input: totals?.[0] ?? (total === undefined ? "" : String(total)),
    source: { kind: "combatant", instanceId: intent.actor.instanceId },
  };
}
