import type { PcMonkCommand, PcMonkDuration, PcMonkEffect, PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import type { PcPlayState, PcPoolId, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { PcCastOutcome } from "../pcResources.js";
import { pcDedicatedRow, pcWornArmor } from "../pcItemEffects.js";
import { pcWornRows } from "../pcTypedArmor.js";
import { pcMartialArtsDieAt } from "../pcUnarmedRules.js";
import { fightsAsMonk, heldWeapons, isMonkWeapon } from "../pcWeaponRules.js";
import { monkEquipment } from "./gear.js";
import { monkPool, pcMonk, type PcMonk, type PcMonkGrant } from "./grants.js";
import { extraMonkWeapons, kenseiRows } from "./kensei.js";
import { monkState, monkVitals } from "./state.js";
import { pcIncapacitated } from "../pcConditions.js";

export interface MonkRoll {
  faces: number;
  count: number;
  plus: number;
  label: string;
  /** Fists of Fury. Only the eligible attack's damage dice. */
  twos?: boolean;
  advantage?: boolean;
  minimum?: number;
}

export const dice = (faces: number, count = 1, plus = 0, label = "Damage"): MonkRoll => ({ faces, count, plus, label });
export const signed = (n: number) => n < 0 ? String(n) : `+${n}`;
export const rollLabel = ({ count, faces, plus }: MonkRoll) => `${count}d${faces}${plus ? signed(plus) : ""}`;
export const damageTypes = ["Acid", "Cold", "Fire", "Lightning", "Thunder"];
export const draconicTypes = ["Acid", "Cold", "Fire", "Lightning", "Poison"];
export const halfDamage = (use: MonkUse) => use.say(`On a success, take ${Math.floor(use.roll / 2)}.`);
export const usedThisTurn = "Already used this turn. Advance the turn to use it again.";

export interface MonkPick {
  label: string;
  values: { key: string; label: string }[];
  count?: number;
}
export const pick = (label: string, values: readonly string[], count = 1): MonkPick =>
  ({ label, values: values.map(value => ({ key: value, label: value })), count });

type Extra = Partial<Pick<PcMonkEffect, "choice" | "amount" | "target" | "rowId" | "locked" | "flavors" | "resistances" | "rounds">>;

export interface MonkUse {
  /** All writes are to isolated copies and are committed together by the sheet command. */
  state: PcMonkPlay;
  play: PcPlayState;
  input: PcMonkCommand;
  choices: string[];
  roll: number;
  incoming: number;
  target?: string;
  effect: (key: string, label: string, duration: PcMonkDuration, extra?: Extra, grant?: PcMonkGrant) => void;
  end: (...keys: string[]) => void;
  once: (key: string, label: string) => void;
  say: (result: string) => void;
  heal: (amount: number) => void;
  temporary: (amount: number) => void;
  lose: (amount: number) => void;
  setOneHp: () => void;
  clearCondition: (id: string) => void;
  regain: (amount: number) => void;
}

export interface MonkOption {
  id: string;
  label: string;
  text: string;
  focus?: number;
  /** Second price alongside Focus. A missing or detached allowance never becomes free. */
  counter?: string;
  count?: number;
  slot?: PcPoolId;
  cast?: PcCastOutcome;
  /** A cast priced by a feature (Shadow Arts or Searing Arc), including its higher ranks. */
  castsSpell?: true;
  /** A temporary HP grant to this character. The player chooses when another grant is still active. */
  temporaryHp?: number | "roll";
  roll?: MonkRoll;
  target?: "optional" | "required" | "defaultSelf";
  /** True accepts any damage. A number requires at least that much after reductions. */
  incoming?: true | number;
  pick?: MonkPick;
  blocked?: string;
  checkTarget?: (target: string) => string | undefined;
  /** Fists of Fury counts previous melee hits on the same target this turn. */
  combo?: boolean;
  /** A healing roll that can wrap another creature in Enveloping Mist. */
  otherHealing?: true;
  use?: (use: MonkUse) => void;
}

export const option = (id: string, label: string, text: string, rest: Omit<MonkOption, "id" | "label" | "text"> = {}): MonkOption =>
  ({ id, label, text, ...rest });

export type MonkSection = "Turn" | "Defense" | "Subclass" | "Recovery" | "Equipment" | "Effects";
export interface MonkAction {
  id: string;
  name: string;
  group: MonkSection;
  timing: string;
  grant: PcMonkGrant;
  options: MonkOption[];
}

export function monkKit(sheet: PcSheet) {
  const monk = pcMonk(sheet.build);
  if (!monk) return;
  const { entry, has } = monk;
  const level = entry.level;
  const die = pcMartialArtsDieAt("monk2024", level);
  if (!die) return;
  const vitals = monkVitals(sheet);
  const state = monkState(monk, sheet.play, vitals);
  const effect = (key: string) => state.effects.find(row => row.key === key);
  const { abilities, proficiency } = sheet.calculated;
  const { items } = sheet.inventory;
  const gear = monkEquipment(items);
  const worn = pcWornArmor(pcWornRows(sheet.build, items));
  const armor = sheet.build.armor;
  const unarmored = !worn.armor.size && !worn.shield && !armor.options.find(row => row.id === armor.selectedId)?.shieldBonus;
  const dedicated = has("dedicated") ? pcDedicatedRow(sheet.build, items, new Set(["dedicatedWeapon"])) : undefined;
  const extra = extraMonkWeapons(sheet.build, items, dedicated?.rowId);
  const weapons = heldWeapons(items).filter(row => isMonkWeapon("monk2024", row, extra));
  const kensei = kenseiRows(monk, items);
  const martial = has("martialArts") && fightsAsMonk("monk2024", items, unarmored, extra);
  const dex = abilities.dex.modifier;
  const wis = abilities.wis.modifier;
  const str = abilities.str.modifier;
  const dc = 8 + proficiency + wis + gear.dc;
  const grapple = 8 + proficiency + (martial && has("dexterous") ? Math.max(dex, str) : str);
  const pool = (key: string) => monkPool(monk, sheet, key);
  const actions: MonkAction[] = [];
  const add = (grant: PcMonkGrant, group: MonkSection, name: string, timing: string, options: MonkOption[], id: string = grant) => {
    if (has(grant) && options.length) actions.push({ id, grant, name, group, timing, options });
  };
  const persistent = sheet.context.authority.kind === "persistent";
  const incapacitated = pcIncapacitated(vitals);
  return {
    ...monk, sheet, level, die, dex, wis, str, proficiency, dc, grapple, state, effect, gear, kensei, weapons,
    martial, unarmored, incapacitated, conditions: vitals.conditions, persistent, actions, add, pool, focus: pool("focus-points"),
  };
}
export type MonkKit = NonNullable<ReturnType<typeof monkKit>>;

interface MonkPrice {
  costs: { pool: PcPoolView; amount: number }[];
  blocked?: string;
}

function unlinked(monk: PcMonk, grant: PcMonkGrant, key: string) {
  const marks = monk.features.get(grant)?.source.applied ?? [];
  return marks.includes("unlinked." + key) || (key === "focus-points" && marks.includes("unlinked.ki-points"));
}

/** A reviewed hit and a sheet action must charge the same linked Focus pool. */
export function linkedFocus(kit: MonkKit, grant: PcMonkGrant) {
  return kit.has("focus") && !unlinked(kit, grant, "focus-points") ? kit.focus : undefined;
}

/** Includes attacks made as Bonus Actions, a Reaction and riders that require a hit. */
export const monkAttack = (action: MonkAction) => action.timing.startsWith("Attack")
  || ["unarmed", "flurry", "fueled", "stun", "fangsHit", "opportunist", "aim"].includes(action.id)
  || action.grant === "fists";

/** The same price is shown on Play and checked against the locked, recalculated sheet. */
export function monkPrice(kit: MonkKit, action: MonkAction, choice: MonkOption): MonkPrice {
  const costs: MonkPrice["costs"] = [];
  const add = (pool: PcPoolView | undefined, amount: number) => {
    if (pool) costs.push({ pool, amount });
  };
  if (choice.blocked) return { costs, blocked: choice.blocked };
  if (kit.effect("mistStance") && (choice.cast || choice.castsSpell || monkAttack(action) || action.group === "Equipment")) {
    return { costs, blocked: "End Gaseous Form before attacking, casting or using equipment." };
  }
  if (kit.incapacitated && /^(Reaction|Action|Bonus action|Attack|Magic action)/.test(action.timing)) {
    return { costs, blocked: "Unavailable while Incapacitated." };
  }
  if (choice.focus) {
    const focus = linkedFocus(kit, action.id === "concentration" ? "disciplined" : action.grant);
    if (!focus) return { costs, blocked: "Link Focus Points on this Monk first." };
    add(focus, choice.focus);
  }
  if (choice.counter) {
    const pool = kit.pool(choice.counter);
    if (!pool || unlinked(kit, action.grant, choice.counter)) return { costs, blocked: "This feature’s use counter is unavailable." };
    add(pool, choice.count ?? 1);
  }
  if (choice.slot) {
    const slot = kit.sheet.calculated.pools.find(pool => pool.id === choice.slot && (pool.kind === "slot" || pool.kind === "pact"));
    if (!slot) return { costs, blocked: "The spell slot is unavailable." };
    add(slot, 1);
  }
  const short = costs.find(({ pool, amount }) => !pool.unlimited && pool.current < amount);
  return { costs, ...(short ? { blocked: `Not enough ${short.pool.label} remaining.` } : {}) };
}
