import type { PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { BeastTurn } from "shared/DTO/pcSheets/ranger.js";
import { companionCosts, paladinCosts, type TurnCosts } from "shared/domain/encounters/dnd5e/pcOwnerTurn.js";
import { pcAttacksPerAction } from "shared/domain/encounters/dnd5e/pcAttackCount.js";
import { paladinAttackCount } from "shared/domain/encounters/dnd5e/pcPaladin/aura.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay } from "./fieldReplay.js";
import type { ReversalContext } from "./planReversal.js";

type Claims = Pick<PaladinState, "turn" | "attacks">;

const acted = ({ action, attacking }: TurnCosts) => action || attacking;

/** Whether `after` buys something on top of `before` that the other record has already spent. A turn has one
 * action. When it ends, the Paladin's attack count goes and the action's name stays, which buys nothing. */
const overspends = (before: TurnCosts, after: TurnCosts, other: TurnCosts, limit: number) =>
  after.bonus && !before.bonus && other.bonus
  || acted(after) && !acted(before) && (other.action || after.action && other.attacking)
  || after.attacks > before.attacks && (other.action || after.attacks + other.attacks > limit);

/**
 * A Paladin's tracked turn and a companion's turn replay as separate fields, each against its own record. Redo also has to
 * find the cost unspent in the other one: a player can use Lay on Hands on the sheet after undoing a Bonus Action command.
 * One cast that both recorded paid once, so an action is compared with what stood before it.
 */
export function checkOwnerTurn({ beasts, paladins }: Pick<ReversalContext, "beasts" | "paladins">, ordered: readonly ActionRecord[], replay: FieldReplay) {
  const turns = new Map<number, { limit: number; companion?: BeastTurn; paladin?: Claims }>();
  const turnOf = (entityId: number) => {
    let held = turns.get(entityId);
    const row = beasts?.get(entityId)?.owner ?? paladins?.get(entityId);
    if (!held && row?.play && row.build) {
      const { build, play } = row;
      const { attacksPerAction } = paladinAttackCount(pcAttacksPerAction(build, []), build, play, play.conditions);
      held = { limit: attacksPerAction, companion: play.primalBeast?.turn, paladin: play.paladin };
      turns.set(entityId, held);
    }
    return held;
  };
  for (const { operationId, beasts: commands = [], paladin: claims = [] } of ordered) {
    const next: (() => void)[] = [];
    for (const { entityId, before, after } of commands) {
      const held = turnOf(entityId);
      if (!held) continue;
      const turn = after.vanished ? undefined : after.beast.turn;
      if (overspends(companionCosts(before.beast.turn), companionCosts(turn), paladinCosts(held.paladin), held.limit)) {
        replay.payment(entityId, operationId).check(false);
      }
      next.push(() => { held.companion = turn; });
    }
    for (const { entityId, before, after } of claims) {
      const held = turnOf(entityId);
      // Only a change that touched the turn carries it.
      if (!held || !before.turn && !after.turn) continue;
      if (overspends(paladinCosts(before), paladinCosts(after), companionCosts(held.companion), held.limit)) {
        replay.payment(entityId, operationId).check(false);
      }
      next.push(() => { held.paladin = after; });
    }
    for (const step of next) step();
  }
}
