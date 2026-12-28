import type { PcBuild, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { MageAction, MageBurn, MageDamage, MageDefenses, MageElement, MagePowers } from "shared/DTO/pcSheets/warcraft.js";
import { portionShare } from "../combat/damageResolution.js";
import { PC_LIMITS } from "../pcSheet.js";
import { unavailable, type WizardPlan } from "../pcWizard/state.js";
import { mageFeats } from "./identity.js";
import { lastMageSpell, mageDamageTypes } from "./mage.js";

const eligible = (feats: ReturnType<typeof mageFeats>, type: MageElement) =>
  type === "force" ? feats.clearcasting : type === "cold" ? feats.frost : feats.streak;

export function mageElements(sheet: PcSheet) {
  const feats = mageFeats(sheet.build);
  const spell = lastMageSpell(sheet);
  const types = spell ? mageDamageTypes(spell, sheet.play.mageCast?.replaced) : [];
  return (["force", "cold", "fire"] as const).filter(type => eligible(feats, type) && types.includes(type));
}

export function burningTarget(burning: MageBurn[] | undefined, target?: string) {
  return burning?.find(row => row.target.toLowerCase() === target?.trim().toLowerCase());
}

function afterDefenses(amount: number, { immune, resistant, vulnerable }: MageDefenses, mastery: boolean) {
  if (immune) return 0;
  const remaining = portionShare(amount, resistant && !mastery ? "half" : "full");
  return vulnerable ? remaining * 2 : remaining;
}

const sum = (dice: number[]) => dice.reduce((value, die) => value + die, 0);

/** WoW PDFs 39–40 and XPHB PDFs 30, 364. The caller reports damage and target
 * facts at the table. No changes to unrelated attacks or to someone else's HP. */
export function mageAction(sheet: PcSheet, action: MageAction, rollDie?: (sides: number) => number): WizardPlan {
  const feats = mageFeats(sheet.build);
  const state = sheet.play.mage ?? {};
  const save = (mage: MagePowers): WizardPlan => ({ change: { play: { ...sheet.play, mage } } });
  const target = action.target?.trim();
  const burning = state.burning ?? [];
  const active = burningTarget(burning, target);
  const others = burning.filter(row => row !== active);
  const dice = (count: number) => rollDie && Array.from({ length: count }, () => rollDie(4));
  const refused = () => unavailable("This Mage effect is unavailable for that spell, damage or target.");
  if (action.kind === "extinguish") {
    if (!feats.streak || !active) return refused();
    return save({ ...state, burning: others, damage: undefined });
  }
  const { immune, resistant, vulnerable } = action;
  const defenses = { immune, resistant, vulnerable };
  if (action.kind === "tick") {
    if (!feats.streak || !active) return refused();
    const rolled = dice(active.dice);
    if (!rolled) return { change: {} };
    const amount = sum(rolled);
    // Burning is a hazard. It doesn't inherit spell resistance bypass or ignite itself.
    return save({ ...state, damage: { element: "fire", target: active.target, amount, burning: rolled, defenses,
      total: afterDefenses(amount, defenses, false) } });
  }

  const { element, amount, ones, restrained, at } = action;
  const spell = at !== undefined && at === sheet.play.mageCast?.at ? lastMageSpell(sheet) : undefined;
  if (!eligible(feats, element) || (at !== undefined && (!spell || !mageElements(sheet).includes(element)))) return refused();
  if (!spell && (element === "force" || (element === "cold" && !restrained) || (element === "fire" && !active && !action.burning))) return refused();
  if ((ones && (element !== "force" || ones > amount)) || (restrained && element !== "cold")
    || (action.burning && (element !== "fire" || active)) || (element === "fire" && !target)) return refused();

  const mastery = !!spell && element !== "force";
  const base = amount + (ones ?? 0);
  const damage: MageDamage = {
    element, target, spell: spell?.name, amount, ones, defenses,
    ...(mastery && resistant && !immune && { ignored: true }), total: afterDefenses(base, defenses, mastery),
  };
  if (!damage.total) return save({ ...state, damage });
  if (restrained) {
    const extra = dice(sheet.calculated.proficiency);
    if (!extra) return { change: {} };
    damage.frostbite = extra;
    damage.total = afterDefenses(base + sum(extra), defenses, mastery);
  }
  if (element === "fire" && target) {
    const count = (active?.dice ?? action.burning ?? 0) + 1;
    if (others.length >= PC_LIMITS.entries || count > PC_LIMITS.entries) return unavailable("The burning tracker is full.");
    const flame = { target: active?.target ?? target, dice: count };
    return save({ ...state, damage, burning: [...others, flame] });
  }
  return save({ ...state, damage });
}

export function reconcileMagePowers(build: PcBuild, play: PcPlayState) {
  const current = play.mage;
  if (!current) return play;
  const feats = mageFeats(build);
  const burning = feats.streak ? current.burning : undefined;
  const damage = current.damage && eligible(feats, current.damage.element) ? current.damage : undefined;
  if (damage === current.damage && burning === current.burning) return play;
  const next = { ...play };
  if (burning?.length || damage) next.mage = { burning, damage };
  else delete next.mage;
  return next;
}
