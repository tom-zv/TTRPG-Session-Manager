import type { ActionProposal } from "shared/DTO/actionProposals.js";
import { choiceName, drainsTarget, grantsTempHp } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { actionName, conditionList } from "./actionKinds.js";

export const proposalAction = ({ intent }: Pick<ActionProposal, "intent">) => actionName(intent.definition.key);

const GRADES = { hit: "Hit", miss: "Miss", critical: "Critical hit" } as const;

/** "3 targets · 29 rolled · Level 3 slot on Apply": what was sent, in one line. */
export function proposalLine({ intent, castLevel }: ActionProposal) {
  const { targets, rolls, payment, replaces } = intent;
  const divided = rolls.kind === "heal" ? rolls.amounts?.reduce((sum, row) => sum + row.amount, 0) : undefined;
  const rolled = rolls.kind === "heal" ? rolls.total : rolls.kind === "save" ? rolls.damage === undefined ? undefined
    : (rolls.others ?? []).reduce<number>((sum, total) => sum + (total ?? 0), rolls.damage) : rolls.kind === "attack" && rolls.damage?.by === "rolled"
    ? rolls.damage.totals.reduce<number>((sum, total) => sum + (total ?? 0), rolls.hex ?? 0) : undefined;
  return [
    `${targets.length} ${targets.length === 1 ? "target" : "targets"}`,
    (intent.impairment || intent.damageType) && conditionList([intent.impairment ?? intent.damageType!]),
    intent.choice && choiceName(intent.definition.key, intent.choice),
    rolls.kind === "restore" && rolls.cause && `End ${conditionList([rolls.cause.condition])}`,
    rolls.kind === "attacks" && `${rolls.attacks.length} attack${rolls.attacks.length === 1 ? "" : "s"}`,
    rolls.kind === "attack" && rolls.grade && GRADES[rolls.grade],
    rolls.kind === "attackSave" && rolls.strike.grade && [GRADES[rolls.strike.grade], rolls.strike.damage].filter(part => part !== undefined).join(" "),
    rolls.kind === "attackSave" && rolls.damage !== undefined && `${rolls.damage} on a failed save`,
    rolled !== undefined && `${rolled} rolled`,
    rolls.kind === "attack" && rolls.grade !== "miss" && drainsTarget(intent.definition.key) && "Heals half the damage dealt",
    rolls.kind === "heal" && rolls.dice && `${rolls.dice.reduce((sum, row) => sum + row.count, 0)} Hit Dice`,
    divided !== undefined && `${divided} ${grantsTempHp(intent.definition.key) ? "temporary " : ""}HP divided`,
    payment.kind === "slot" && `Level ${castLevel} slot ${payment.marked ? "already marked" : "on Apply"}`,
    replaces && "Ends concentration",
  ].filter(Boolean).join(" · ");
}
