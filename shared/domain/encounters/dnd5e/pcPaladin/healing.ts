import { PALADIN_CONDITIONS, type HealingRecipient, type HealingTarget, type PaladinAction, type PaladinCondition, type PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { auraActive, auraRadius } from "./aura.js";
import { paladinConditions, paladinPool, steedMaximum } from "./state.js";
import type { Paladin } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";

export const touchCost = (hp: number, remove: readonly PaladinCondition[]) => hp + 5 * remove.length;

export function removable(paladin: Paladin, sheet?: PcSheet): PaladinCondition[] {
  const available = paladin.traits.restoring ? PALADIN_CONDITIONS : PALADIN_CONDITIONS.slice(0, 1);
  return available.filter(name => !sheet || paladinConditions(sheet).some(row => row.name.trim().toLowerCase() === name.toLowerCase()));
}

/** Live HP belongs to the encounter. Identify exactly the instance and snapshot the player saw when paying the cost. */
export function healingSelf(sheet: PcSheet): HealingTarget {
  const { authority } = sheet.context;
  return authority.kind === "live"
    ? { kind: "board", encounterId: authority.encounterId, instanceId: authority.instanceId, hp: sheet.vitals.currentHp, max: sheet.vitals.maxHp }
    : { kind: "self" };
}

/** Use the actual steed's HP for range, Bloodied, and Beacon, even if another recipient has the same name. */
export function healingRecipient(state: PaladinState, target: HealingRecipient): HealingTarget | undefined {
  if (target.kind !== "steed") return target;
  const { steed } = state;
  if (!steed) return;
  const max = steedMaximum(steed.rank);
  return { kind: "other", name: steed.form, bloodied: steed.hp * 2 <= max, missing: max - steed.hp, feet: target.feet };
}

export function validHealingTarget(sheet: PcSheet, target: HealingTarget) {
  const { authority } = sheet.context;
  if (target.kind === "self" && authority.kind !== "persistent") return refuse("Use the encounter's current vitals.", "liveAuthority");
  if (target.kind === "board" && (authority.kind !== "live" || authority.encounterId !== target.encounterId
    || authority.instanceId !== target.instanceId || sheet.vitals.currentHp !== target.hp || sheet.vitals.maxHp !== target.max)) {
    return refuse("The encounter has changed. Check HP and conditions again.", "liveAuthority");
  }
}

export function receivesLight(sheet: PcSheet, paladin: Paladin, target: HealingTarget) {
  if (!paladin.traits.lightbringer || !auraActive(paladin, sheet)) return false;
  if (target.kind === "other") return target.bloodied && target.feet <= auraRadius(paladin);
  return 2 * sheet.vitals.currentHp <= sheet.vitals.maxHp;
}

export type HealingContext = Pick<PaladinUse, "sheet" | "paladin" | "state">;

export function beaconTarget(context: HealingContext, target: HealingTarget) {
  const ally = context.state.effects?.beacon?.targets?.[0];
  if (!ally || !context.paladin.traits.beacon) return;
  if (target.kind === "other" && target.name.trim().toLowerCase() === ally.toLowerCase()) return;
  return ally;
}

interface Healing {
  target: HealingTarget;
  hp: number;
  remove?: PaladinCondition[];
  light?: number;
}

export function healingOutcome(context: HealingContext, { target, hp, remove = [], light }: Healing, origin: "hands" | "spell" | "pulse" = "hands") {
  const { sheet, paladin } = context;
  const own = target.kind !== "other";
  const issue = validHealingTarget(sheet, target);
  if (issue) return issue;
  const wantsLight = (origin === "spell" || origin === "hands" && hp > 0) && receivesLight(sheet, paladin, target);
  if (wantsLight !== (light !== undefined)) return refuse(wantsLight ? "Roll Lightbringer's extra d6." : "Lightbringer requires a Bloodied recipient in your active aura.");
  const beacon = beaconTarget(context, target);
  const missing = own ? sheet.vitals.maxHp - sheet.vitals.currentHp : target.missing;
  if (hp && beacon && missing === undefined) return refuse("Enter the recipient's missing HP to work out Beacon healing.");
  const restored = Math.min(missing ?? Infinity, hp + (light ?? 0));
  const name = own ? "You" : target.name.trim();
  const lines: string[] = [];
  if (hp || origin !== "hands") lines.push(`${name} · +${restored} HP${light ? ` (includes Lightbringer +${light})` : ""}`);
  if (remove.length) lines.push(`${name} · End ${remove.join(", ")}`);
  if (beacon && restored > 0) lines.push(`Beacon · ${beacon} regains ${Math.floor(restored / 2)} HP`);
  let play = sheet.play;
  if (target.kind === "self" && remove.length) {
    const names = new Set(remove.map(name => name.toLowerCase()));
    play = { ...play, conditions: play.conditions.filter(row => !names.has(row.name.trim().toLowerCase())) };
  }
  return { lines, play, restored, currentHp: target.kind === "self" && restored > 0 ? sheet.vitals.currentHp + restored : undefined };
}

export function layOnHands(context: PaladinUse, action: Extract<PaladinAction, { kind: "hands" }>): PaladinPlan {
  const { sheet, paladin } = context;
  const { remove, hp } = action;
  const target = healingRecipient(context.state, action.target);
  if (!target) return refuse("The summoned steed is no longer here.");
  if (target.kind === "other" && target.feet > 5) return refuse("Lay on Hands requires a creature you can touch.");
  const available = removable(paladin, target.kind === "other" ? undefined : sheet);
  if (new Set(remove).size !== remove.length || remove.some(name => !available.includes(name))) {
    return refuse("Choose each removable condition once. Restoring Touch requires Paladin level 14.");
  }
  const cost = touchCost(hp, remove);
  if (!Number.isInteger(hp) || hp < 0 || cost < 1) return refuse("Choose healing or at least one condition to end.");
  const missing = target.kind === "other" ? target.missing : sheet.vitals.maxHp - sheet.vitals.currentHp;
  if (missing !== undefined && hp > missing) return refuse("The chosen healing exceeds the recipient's missing HP.");
  const result = healingOutcome(context, { ...action, target });
  if ("ok" in result) return result;
  if (action.target.kind === "board") result.lines.push("Apply these changes on the encounter board.");
  if (action.target.kind === "other") result.lines.push("Apply these changes to the recipient at the table.");
  if (action.target.kind === "steed" && context.state.steed) {
    const { steed } = context.state;
    context.state.steed = { ...steed, hp: steed.hp + result.restored };
  }
  result.lines.push(`Spent ${cost} Lay on Hands points`);
  return use(context, { rule: "hands", cost: { pool: "hands", amount: cost }, ...result });
}

export function infusion(context: PaladinUse, radiant: number): PaladinPlan {
  const pool = paladinPool(context.sheet, context.paladin, "hands");
  const amount = Math.min(radiant, pool?.spent ?? 0);
  if (amount < 1) return refuse("No spent Lay on Hands points to restore.", "resource");
  return use(context, {
    rule: "infusion", cost: { pool: "hands", amount, restore: true },
    lines: [`Radiant spell roll ${radiant} · restored ${amount} Lay on Hands points`],
  });
}
