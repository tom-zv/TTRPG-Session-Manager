import type { PcDruidAction, PcDruidActor, PcDruidBeastUse, PcDruidPart, PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { EntityAction } from "../entity.js";
import { readActionFacts } from "../actionFacts.js";
import { guardianSnapshot } from "./guardian.js";
import { fluidSnapshot } from "./shapechanger.js";

/** A familiar can still take other actions, such as Bubble Dash or Ink Cloud (PHB p. 272). */
export function familiarAction(action: EntityAction) {
  return !/\bmultiattack\b/i.test(action.name) && !/\b(?:melee|ranged)(?: weapon| spell)? attack\b/i.test(action.description)
    && !readActionFacts({ name: action.name, text: action.description }).attack;
}

/** Only printed limits with a definite recovery rule (MM p. 9). */
export function beastLimit(name: string) {
  const daily = /\(([1-9]\d?)\/day\)/i.exec(name);
  if (daily) return { max: Number(daily[1]), daily: true as const };
  const recharge = /\(recharge ([1-6])(?:[-–]6)?\)/i.exec(name);
  if (recharge) return { max: 1, recharge: Number(recharge[1]) };
  if (/\(recharges? after a short or long rest\)/i.test(name)) return { max: 1 };
  if (/\(recharges? after a long rest\)/i.test(name)) return { max: 1, daily: true as const };
}

function creature(state: PcDruidPlay, actor: PcDruidActor) {
  if (actor === "familiar") return !state.familiar?.dismissed ? state.familiar?.beast : undefined;
  if (actor === "form") {
    const key = state.shape?.form;
    if (key === "fluid") return fluidSnapshot(state);
    if (key === "guardian") return guardianSnapshot(state);
    return typeof key === "number" ? state.known[key] : undefined;
  }
  const summon = state.summons?.[actor];
  return summon?.hp && !state.summonsExpired ? summon.beast : undefined;
}

export function currentBeastUse(state: PcDruidPlay, { actor, part, index }: PcDruidPart) {
  const beast = creature(state, actor);
  if (!beast) return;
  const action = part === "action" ? beast.actions?.[index] : undefined;
  if (actor === "familiar" && action && !familiarAction(action)) return;
  const entry = part === "trait" ? beast.traits?.[index] : action;
  const limit = entry && beastLimit(entry.name);
  if (!limit) return;
  const form = actor === "form" ? state.shape?.form : undefined;
  if (form === "cat" || form === "bear") return;
  const old = state.beastUses?.find(use => use.actor === actor && use.form === form && use.part === part && use.index === index);
  return { ...limit, old, form, remaining: limit.max - (old?.spent ?? 0), reaction: actor === "form" && action?.actionType === "reaction" };
}

export function setBeastUses(state: PcDruidPlay, uses: PcDruidBeastUse[] | undefined) {
  if (uses?.length) state.beastUses = uses;
  else delete state.beastUses;
}

/** The PC and each summoned ally have separate turns and separate reactions. */
export function startBeastTurn(state: PcDruidPlay, actor: PcDruidActor) {
  if (!state.beastUses?.some(use => use.actor === actor && use.wait)) return false;
  state.beastUses = state.beastUses.map(use => use.actor === actor && use.wait ? { ...use, wait: undefined } : use);
  return true;
}

export function spendBeastUse(state: PcDruidPlay, command: Extract<PcDruidAction, { kind: "beastUse" }>) {
  const held = currentBeastUse(state, command);
  if (!held) return;
  const { old, form, daily, remaining, reaction } = held;
  const { actor, part, index, recharge } = command;
  const others = state.beastUses?.filter(row => row !== old) ?? [];
  if (recharge !== undefined) {
    if (!held.recharge || !old || old.wait || !Number.isInteger(recharge) || recharge < 1 || recharge > 6) return;
    setBeastUses(state, recharge >= held.recharge ? others : [...others, { ...old, wait: true }]);
    return { reaction: false };
  }
  if (remaining <= 0) return;
  setBeastUses(state, [...others, {
    actor, part, index, ...(form !== undefined && { form }), spent: (old?.spent ?? 0) + 1, daily,
    ...(held.recharge && { wait: true as const }),
  }]);
  return { reaction };
}
