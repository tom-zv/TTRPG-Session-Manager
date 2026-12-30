import type { PcHitDiceSpend, PcPoolId } from "shared/DTO/pcSheets/types.js";
import type { ActionDraft } from "../../../../hooks/combatDraft.js";

/** The Hit Dice of a draft as an intent carries them. */
export function pickedDice(picks: ActionDraft["hitDice"]): { dice?: PcHitDiceSpend[] } {
  const dice = Object.entries(picks ?? {}).flatMap(([poolId, count]) => count ? [{ poolId: poolId as PcPoolId, count }] : []);
  return dice.length ? { dice } : {};
}

export const openDice = (dice: PcHitDiceSpend[]): ActionDraft["hitDice"] => Object.fromEntries(dice.map(({ poolId, count }) => [poolId, count]));
