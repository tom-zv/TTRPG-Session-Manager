import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { UseOpening } from "../../../../hooks/useCombatTargets.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { openDice } from "./hitDice.js";
import { openStrike } from "./strikes.js";

/**
 * A player reopens what they sent, with unavailable targets unnamed. Only the GM resumes
 * private target changes, saves and corrections to individual attacks.
 */
export function proposalOpening(proposal: ActionProposal, gm: boolean, actor: DnD5eEntity | undefined): UseOpening {
  const { intent, review } = proposal;
  const kept = gm ? review : undefined;
  const { payment, rolls, replaces } = intent;
  const cure = kept?.rolls.kind === "restore" ? kept.rolls : rolls;
  const attacks = kept?.rolls.kind === "attacks" ? kept.rolls : rolls;
  const thrown = kept?.rolls.kind === "attackSave" ? kept.rolls : rolls.kind === "attackSave" ? rolls : undefined;
  const totals = rolls.kind === "attack" && rolls.damage?.by === "rolled" ? rolls.damage.totals.map(total => String(total ?? "")) : undefined;
  const save = kept?.rolls.kind === "save" ? kept.rolls : rolls.kind === "save" ? rolls : undefined;
  const heal = kept?.rolls.kind === "heal" ? kept.rolls : rolls.kind === "heal" ? rolls : undefined;
  const threshold = kept?.rolls.kind === "threshold" ? kept.rolls : undefined;
  const total = threshold ? threshold.damage : rolls.kind === "heal" ? rolls.total : (save ?? thrown)?.damage;
  return {
    use: {
      proposal,
      ...(cure.kind === "restore" && cure.cause && { cure: cure.cause }),
      ...(intent.impairment && { impairment: intent.impairment }),
      ...(intent.damageType && { damageType: intent.damageType }),
      ...(intent.choice && { choice: intent.choice }),
      actor: { ...intent.actor, controllerRevision: actor?.controllerRevision ?? proposal.controllerRevision },
      ...(payment.kind !== "none" && { poolId: payment.poolId, prior: payment.marked }),
      ...(replaces && { replaces }),
      ...(attacks.kind === "attacks" && { strikes: attacks.attacks.map(openStrike) }),
      ...(thrown && { strikes: [openStrike(thrown.strike)] }),
      ...(heal?.kind === "heal" && heal.amounts && { amounts: Object.fromEntries(heal.amounts.map(({ instanceId, amount }) => [instanceId, String(amount)])) }),
      ...(heal?.kind === "heal" && heal.dice && { hitDice: openDice(heal.dice) }),
      ...(threshold?.branch && { branch: threshold.branch }),
      ...(save && { agonizing: save.agonizing, wounded: save.wounded, ...(save.others && { otherTotals: save.others.map(total => String(total ?? "")) }) }),
      ...(rolls.kind === "attack" && { attack: rolls.grade, agonizing: rolls.agonizing, bladeWard: rolls.bladeWard, hex: String(rolls.hex ?? ""),
        attackTotal: String(rolls.attackTotal ?? ""), ...(totals && { otherTotals: totals.slice(1) }) }),
      ...((kept?.rolls.kind === "save" || kept?.rolls.kind === "attackSave") && { marks: Object.fromEntries(kept.rolls.marks.map(({ instanceId, mark }) => [instanceId, mark])) }),
    },
    ids: (kept?.targets ?? intent.targets).map(target => target.instanceId),
    input: totals?.[0] ?? (total === undefined ? "" : String(total)),
    source: { kind: "combatant", instanceId: intent.actor.instanceId },
  };
}
