import type { PcConflictReason, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcIncapacitated } from "./pcConditions.js";
import type { PcCommandResult } from "./pcResources.js";

// What every Ranger companion's body shares, summoned or bonded: its own HP, temporary HP and Hit Dice.

export type BeastFailure = Extract<PcCommandResult, { ok: false }>;
export type BeastPlan = { change: { play?: PcPlayState } } | BeastFailure;
interface Body { hp: number; tempHp?: number; hitDiceSpent?: number }

export const refuseBeast = (message: string, reason: PcConflictReason = "eligibility"): BeastFailure =>
  ({ ok: false, issue: { kind: "conflict", reason, message, domain: "play" } });
export const BEAST_GONE = "This beast is no longer the one at your side. Check the current one.";

/** Whether the Ranger can take no action now, by the board's own conditions too. */
export function rangerUnable({ context: { authority }, vitals }: Pick<PcSheet, "context" | "vitals">) {
  return pcIncapacitated(vitals, authority.kind === "live" ? authority.combat.conditions ?? [] : []);
}

/** Temporary HP end with the body they protect. */
export function withBeastTemp<T extends Body>(beast: T, amount: number): T {
  if (amount && beast.hp) return { ...beast, tempHp: amount };
  const next = { ...beast };
  delete next.tempHp;
  return next;
}

/** Damage, healing or new temporary HP on a body whose stored HP is within `max`. */
export function changeBeastHp<T extends Body>(beast: T, type: "damage" | "heal" | "tempHp", amount: number, max: number): T | BeastFailure {
  const { hp, tempHp = 0 } = beast;
  if (type === "tempHp") return withBeastTemp(beast, amount);
  if (type === "damage") return withBeastTemp({ ...beast, hp: Math.max(0, hp - Math.max(0, amount - tempHp)) }, Math.max(0, tempHp - amount));
  return hp >= max ? refuseBeast("The beast already has full HP.") : { ...beast, hp: Math.min(max, hp + amount) };
}

/** Hit Dice spent at a Short Rest, each healing its roll and the Constitution modifier. */
export function spendBeastDice<T extends Body>(beast: T, rolls: readonly number[], { die, dice, con, max }: { die: number; dice: number; con: number; max: number }): T | BeastFailure {
  let { hp, hitDiceSpent = 0 } = beast;
  if (!hp) return refuseBeast("A fallen beast can’t spend Hit Dice.");
  for (const roll of rolls) {
    if (roll > die) return refuseBeast(`Enter a d${die} roll for the beast.`);
    if (hitDiceSpent >= dice || hp >= max) return refuseBeast("The beast has no Hit Die or missing HP left for this roll.", "resource");
    hp = Math.min(max, hp + Math.max(1, roll + con));
    hitDiceSpent += 1;
  }
  return { ...beast, hp, hitDiceSpent };
}

/** A finished Long Rest for a living body. */
export function restBeastFully<T extends Body>(beast: T, max: number): T {
  const next = withBeastTemp({ ...beast, hp: max }, 0);
  delete next.hitDiceSpent;
  return next;
}
