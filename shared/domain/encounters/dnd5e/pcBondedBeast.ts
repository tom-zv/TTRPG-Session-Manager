import type { BondedBeast, PrimalBeastAction, PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import type { PcPlayState, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { readActionFacts } from "./actionFacts.js";
import type { EntityAction } from "./entity.js";
import {
  BEAST_GONE, changeBeastHp, refuseBeast, restBeastFully, spendBeastDice, type BeastFailure, type BeastPlan,
} from "./pcBeastBody.js";
import { beastOrder, planBeastOrder, type BeastBoard } from "./pcBeastTurn.js";
import { rangerDied } from "./pcRangerBeast.js";

// The 2014 Ranger's Companion (PHB 93–94 with its errata): an existing Beast, kept as it was at the bond. It has no slot
// revival and no Long Rest replacement. Only its death opens an eight-hour bond with another one.

/** The Beasts that the server read under the character's lock. A preview has none and never predicts a bond. */
export interface BondOptions { companionBeasts?: ReadonlyMap<number, BondedBeast["beast"]> }
interface Companion { grant: PrimalBeastGrant; level: number; beast?: BondedBeast }

export const BOND_SIZES = ["tiny", "small", "medium"] as const;
export const BOND_RATINGS: ReadonlyMap<string, number> = new Map([["0", 0], ["1/8", 0.125], ["1/4", 0.25]]);
export const BOND_IN_COMBAT = "You can’t bond with a beast during an encounter.";

/** The creature's own maximum or four times the Ranger level, whichever is higher. */
export const bondedMax = ({ beast }: Pick<BondedBeast, "beast">, level: number) => Math.max(beast.hp, 4 * level);

const modifier = (score: number) => Math.floor((score - 10) / 2);
const signed = (value: number) => value < 0 ? `−${-value}` : `+${value}`;
/** Printed bonuses, each with the Proficiency Bonus added. A stat block lists only what the creature is proficient in. */
const raised = (values: Record<string, string> | undefined, bonus: number) => Object.entries(values ?? {}).map(([key, printed]) => {
  const value = Number(printed.replace(/[−–]/, "-"));
  return { key, bonus: Number.isInteger(value) ? signed(value + bonus) : `${printed} ${signed(bonus)}` };
});

/** Its own printed action. Bestial Fury never adds one. */
export const hasMultiattack = ({ beast }: Pick<BondedBeast, "beast">) => !!beast.actions?.some(({ name }) => /^multiattack\b/i.test(name));

/** The creature with the Ranger's Proficiency Bonus where the feature adds it. */
export function bondedStats({ beast }: Pick<BondedBeast, "beast">, level: number, proficiency: number) {
  const [, dice, die] = /^\s*(\d+)d(\d+)/i.exec(beast.hpFormula ?? "") ?? [];
  const con = modifier(beast.abilityScores.con);
  const perceptive = Object.keys(beast.skills ?? {}).some(skill => skill.toLowerCase() === "perception");
  return {
    ac: beast.ac + proficiency, max: bondedMax({ beast }, level), con,
    dice: Number(dice ?? 0), die: Number(die ?? 0),
    saves: raised(beast.saves, proficiency), skills: raised(beast.skills, proficiency),
    passivePerception: (beast.passivePerception ?? 10 + modifier(beast.abilityScores.wis)) + (perceptive ? proficiency : 0),
    multiattack: hasMultiattack({ beast }),
  };
}

/** An action's attack with the Proficiency Bonus on its roll and once on its damage. Nothing when its text can't be read safely. */
export function bondedAttack({ name, description }: EntityAction, proficiency: number) {
  const { attack, hit } = readActionFacts({ name, text: description });
  if (!attack || !hit || hit.alternatives.length) return undefined;
  const damage = hit.parts.map(({ type, dice, average }, i) => {
    const added = i ? 0 : proficiency;
    if (!dice) return `${(average ?? 0) + added} ${type}`;
    const [, roll, printed = "0"] = /^(\d+d\d+)([+-]\d+)?$/.exec(dice) ?? [undefined, dice];
    const total = Number(printed) + added;
    return `${roll}${total ? ` ${signed(total)}` : ""} ${type}`;
  });
  return { bonus: signed(attack.bonus + proficiency), damage: damage.join(" and ") };
}

export function planBondedBeast(sheet: PcSheet, { grant, level, beast }: Companion, action: PrimalBeastAction, { companionBeasts, beastLive }: BondOptions & { beastLive?: BeastBoard }): BeastPlan {
  const store = (next: BondedBeast): BeastPlan => ({ change: { play: { ...sheet.play, bondedBeast: next } } });
  if (action.type === "bond") {
    if (sheet.context.authority.kind !== "persistent") return refuseBeast(BOND_IN_COMBAT, "liveAuthority");
    if (action.stamp !== beast?.stamp) return refuseBeast(BEAST_GONE, "stale");
    if (sheet.vitals.currentHp < 1 || rangerDied(sheet.vitals)) return refuseBeast("Recover first. You can’t bond with a beast at 0 HP.");
    if (beast?.hp) return refuseBeast("Your companion is alive. You can bond with another beast only after it dies.");
    if (beast && !action.hoursSpent) return refuseBeast("A new companion takes 8 hours of bonding.");
    const chosen = companionBeasts?.get(action.beastId);
    if (!chosen) return refuseBeast("This beast is no longer available. Choose another one.");
    const { classId, featureId } = grant;
    return store({ classId, featureId, beast: chosen, hp: bondedMax({ beast: chosen }, level), stamp: sheet.revisions.play + 1 });
  }
  if (beastOrder(action)) {
    if (sheet.context.authority.kind !== "live" || !beastLive) return refuseBeast("Use My Sheet on the running board.", "liveAuthority");
    if (!beast || beast.stamp !== action.stamp) return refuseBeast(BEAST_GONE, "stale");
    const turn = planBeastOrder(sheet, grant, beast, action, beastLive, hasMultiattack(beast));
    return "ok" in turn ? turn : store({ ...beast, turn });
  }
  if (action.type !== "damage" && action.type !== "heal" && action.type !== "tempHp") {
    return refuseBeast("The Ranger’s Companion is an existing beast. It can’t be summoned or revived with a spell slot.");
  }
  if (!beast || beast.stamp !== action.stamp) return refuseBeast(BEAST_GONE, "stale");
  const max = bondedMax(beast, level);
  if (!beast.hp && action.type !== "heal") return refuseBeast("Your companion is at 0 HP.");
  // The table decides whether 0 HP is death. Healing one that still lives needs no slot of the feature.
  const next = changeBeastHp({ ...beast, hp: Math.min(beast.hp, max) }, action.type, action.amount, max);
  return "ok" in next ? next : store(next);
}

/** The companion's share of a finished rest. One at 0 HP gains nothing. */
export function restBondedBeast({ level, beast }: Companion, rested: PcPlayState, rest: Extract<PcRest, { completed: true }>): BeastFailure | undefined {
  if (rest.beast && beast?.stamp !== rest.beast.stamp) return refuseBeast(BEAST_GONE, "stale");
  if (rest.kind === "long") {
    if (rest.beast) return refuseBeast("A Long Rest doesn’t replace the Ranger’s Companion.");
    if (beast?.hp) rested.bondedBeast = restBeastFully(beast, bondedMax(beast, level));
    return;
  }
  if (!beast || !rest.beast?.hitDice.length) return;
  const { die, dice, con, max } = bondedStats(beast, level, 0);
  const next = spendBeastDice({ ...beast, hp: Math.min(beast.hp, max) }, rest.beast.hitDice, { die, dice, con, max });
  if ("ok" in next) return next;
  rested.bondedBeast = next;
}
