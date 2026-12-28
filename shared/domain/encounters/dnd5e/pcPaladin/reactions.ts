import type { PaladinReaction, PaladinState, TriggerAction } from "shared/DTO/pcSheets/paladin.js";
import type { PcFeature, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyDamage } from "../entity.js";
import { auraActive, auraRadius } from "./aura.js";
import { paladinMagic } from "./casting.js";
import { sameName } from "./capstone.js";
import { validHealingTarget } from "./healing.js";
import { runicEffect } from "./deathKnight.js";
import { devoutOptions } from "./devout.js";
import { currentPaladinState, incapacitated, paladinConditions, paladinPool } from "./state.js";
import { PALADIN_TRAITS, paladinOf, paladinTrait, type Paladin, type PaladinTrait } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse, type Refusal } from "./use.js";

export const REACTION_RULES = ["runicMastery", "gloriousDefense", "relentless", "soul", "rebuke", "allegiance", "guardian", "violent", "vigilant", "legend", "scion", "intercept", "protect"] as const;
export type ReactionRule = PaladinReaction["rule"];
export const costsUse = (key: PaladinTrait) => key === "runicMastery" || key === "gloriousDefense" || key === "rebuke" || key === "violent";
export const reactionTitle = (rule: ReactionRule) =>
  rule === "runicMastery" ? "Runic Mastery · Blood" : rule === "legend" ? "Saving Throw Reroll" : rule === "scion" ? "Minor Wish" : PALADIN_TRAITS[rule].name;

export function reactionAvailable(paladin: Paladin, state: PaladinState, key: ReactionRule) {
  if (!paladin.traits[key]) return false;
  if (key === "runicMastery") return runicEffect(state, "Blood");
  if (key === "legend" || key === "scion") return !!state.effects?.[key];
  if (key === "soul") return !!state.effects?.vow?.targets?.[0];
  return true;
}

/** The encounter and both Play hosts use this same list. A removed cost never turns into a free board reaction. */
export function paladinActions(sheet: PcSheet, features: PcFeature[]): PcFeature[] {
  const paladin = paladinOf(sheet.build);
  if (!paladin) return features;
  const state = currentPaladinState(sheet.play, paladin);
  const able = !incapacitated(paladinConditions(sheet));
  return features.flatMap(feature => {
    const key = paladinTrait(feature);
    if (!key || paladin.traits[key]?.id !== feature.id) return [feature];
    const timing = key === "runicMastery" ? "reaction" as const : feature.timing ?? PALADIN_TRAITS[key].timing;
    const base = { ...feature, timing };
    const rule = REACTION_RULES.find(rule => rule === key);
    if (!rule) return [base];
    const extra = key === "legend" || key === "scion";
    if (!able || !reactionAvailable(paladin, state, rule)) return extra || timing !== "reaction" ? [base] : [];
    if (extra) {
      const id = `paladin:${rule}:reaction` as PcFeature["id"];
      return [base, { ...feature, timing: "reaction" as const, name: reactionTitle(rule), id, poolIds: [] }];
    }
    const pool = costsUse(rule) && paladinPool(sheet, paladin, rule);
    if (costsUse(rule) && !pool) return [];
    const alternatives = key === "violent" ? devoutOptions(sheet).map(item => item.id) : [];
    if (rule === "runicMastery" && pool) {
      const name = `${reactionTitle(rule)} · Lose ${paladin.entry.level} HP`;
      return [{ ...base, name, poolIds: [pool.id] }];
    }
    return [{ ...base, poolIds: pool ? [pool.id, ...alternatives] : [] }];
  });
}

interface ReactionResult {
  lines: string[];
  hpLoss?: number;
  damage?: number;
  apply?: boolean;
}
type ReactionContext = Pick<PaladinUse, "sheet" | "paladin" | "state">;
export function reactionResult({ sheet, paladin, state }: ReactionContext, action: PaladinReaction): ReactionResult | Refusal {
  const { rule } = action;
  if (incapacitated(paladinConditions(sheet)) || !reactionAvailable(paladin, state, rule)) return refuse("This reaction is not available now.");
  const { bonus, cha, dc } = paladinMagic(sheet, paladin);
  if (costsUse(rule) && !paladinPool(sheet, paladin, rule)?.current && !(rule === "violent" && devoutOptions(sheet).some(pool => pool.current))) {
    return refuse("No uses remain for this reaction.", "resource");
  }
  switch (rule) {
    case "runicMastery": {
      if (!action.visible || action.target.feet > 10) return refuse("Choose another creature you can see within 10 ft.");
      const hpLoss = paladin.entry.level;
      return { hpLoss, lines: [`${action.target.name} · ${action.damage} → ${Math.max(0, action.damage - hpLoss)} damage`,
        `Lose ${hpLoss} HP. Temporary HP and damage reduction do not apply.`] };
    }
    case "intercept": case "protect": {
      if (!action.visible || action.target.feet > 5) return refuse("See the attacker and choose another target within 5 ft. of you.");
      if (!action.held) return refuse(rule === "intercept" ? "Hold a Shield or a Simple or Martial weapon." : "Hold a Shield.");
      if (action.rule === "protect") return { lines: [
        `${action.target.name} · Disadvantage on this attack and all attacks against this target until your next turn starts while you stay within 5 ft.`,
      ] };
      const amount = action.roll + sheet.calculated.proficiency;
      return { lines: [
        `${action.target.name} · ${Math.max(0, action.damage - amount)} damage after Interception`,
        `Reduce by ${action.roll} + ${sheet.calculated.proficiency} proficiency = ${amount}, up to ${action.damage}.`,
      ] };
    }
    case "gloriousDefense": {
      const { other, attack, critical, inRange } = action;
      if (other && (!other.visible || other.feet > 10)) return refuse("Protect a creature you see within 10 ft.");
      const ac = other?.ac ?? sheet.calculated.ac.total;
      if (!critical && attack < ac) return refuse("The attack must have hit before applying the AC bonus.");
      const miss = !critical && attack < ac + bonus;
      const lines = [`${other?.name ?? "You"} · AC ${ac} + ${bonus} = ${ac + bonus} · ${miss ? "Miss" : "Hit"}`];
      if (miss && inRange) lines.push("Make one weapon attack in this same reaction.");
      return { lines };
    }
    case "legend": return { lines: [`Use the new save · ${action.roll + action.modifier}`] };
    case "scion": {
      const { ally, covered } = action;
      if (ally && (ally.feet > auraRadius(paladin) || covered || !auraActive(paladin, sheet))) return refuse("Choose an ally in your Aura of Protection.");
      return { lines: [`${ally?.name ?? "You"} · D20 Test succeeds`] };
    }
    case "relentless": {
      const max = Math.floor((sheet.calculated.speeds.walk ?? 0) / 2);
      if (action.move > max) return refuse(`Move at most ${max} ft.`);
      return { lines: ["Target Speed 0 through the current turn", `Move ${action.move} ft. without provoking opportunity attacks.`] };
    }
    case "soul": {
      const { target, reach } = action;
      if (!sameName(state.effects?.vow?.targets?.[0] ?? "", target.name) || target.feet > reach) return refuse("The creature under your Vow must be within melee reach.");
      return { lines: [`Make a melee attack against ${target.name} with Advantage from your Vow.`] };
    }
    case "rebuke": {
      const back = Math.max(0, action.roll + cha);
      const damage = Math.floor(action.damage / 2);
      return { damage, apply: action.apply, lines: [`Take ${damage} damage`,
        `Attacker · Dexterity DC ${dc} · ${action.saved ? Math.floor(back / 2) : back} ${action.element}`] };
    }
    case "allegiance": case "guardian": {
      const range = rule === "guardian" ? auraRadius(paladin) : 5;
      if (action.target.feet > range) return refuse(`Choose another creature within ${range} ft.`);
      return { damage: action.damage, apply: action.apply, lines: [
        `Take ${action.damage} damage instead of ${action.target.name}. Don’t reduce it.`, "Other effects remain on the original target.",
      ] };
    }
    case "violent":
      if (action.attacker.feet > 30) return refuse("Choose an attacker within 30 ft.");
      return { lines: [`${action.attacker.name} · Wisdom DC ${dc} · ${action.saved ? Math.floor(action.damage / 2) : action.damage} radiant`] };
    case "vigilant":
      if (action.other && (!action.other.visible || action.other.feet > 30)) return refuse("You must see the successful creature within 30 ft.");
      return { lines: [`${action.other?.name ?? "You"} · ${action.ability.toUpperCase()} save succeeded`,
        `The creature forcing the save takes ${Math.max(0, action.roll + cha)} force damage.`] };
  }
}

export function triggerAction(context: PaladinUse, action: TriggerAction): PaladinPlan {
  const { sheet, paladin } = context;
  const { vitals } = sheet;
  const down = incapacitated(paladinConditions(sheet));
  if (action.kind === "reaction") {
    if (!action.triggered) return refuse("Confirm what triggered the reaction.");
    const outcome = reactionResult(context, action.reaction);
    if ("ok" in outcome) return outcome;
    const { rule } = action.reaction;
    const damage = outcome.apply && outcome.damage ? applyDamage(vitals, outcome.damage) : undefined;
    return use(context, { rule, title: reactionTitle(rule), timing: "reaction", lines: outcome.lines,
      ...(action.reaction.rule === "protect" && { effect: { rounds: 1, targets: [action.reaction.target.name], detail: outcome.lines[0] } }),
      ...(costsUse(rule) && { cost: { pool: rule } }),
      ...(outcome.hpLoss && { currentHp: Math.max(0, vitals.currentHp - outcome.hpLoss) }),
      ...(damage && { currentHp: damage.currentHp, damageTaken: outcome.damage, play: { ...sheet.play, tempHp: damage.tempHp } }),
    });
  }
  if (action.kind === "scornful") {
    if (!action.hit || down) return refuse("An attack must hit you while you are able to act.");
    return use(context, { rule: action.kind, lines: [`${action.attacker} · ${paladinMagic(sheet, paladin).bonus} psychic`] });
  }
  const { target } = action;
  const issue = validHealingTarget(sheet, target);
  if (issue) return issue;
  if (target.kind === "other") return refuse("This ability only affects you.");
  const live = target.kind === "board";
  if (action.kind === "sentinel") {
    if (live) return refuse("Choose Undying Sentinel when reviewing the damage on the board.", "liveAuthority");
    const reachesZero = vitals.currentHp > 0 && action.incoming !== undefined && action.incoming >= vitals.currentHp + vitals.tempHp
      && action.incoming < vitals.currentHp + vitals.tempHp + vitals.maxHp;
    if (!action.notKilled || !reachesZero) {
      return refuse("Use this only when you drop to 0 HP without dying outright.");
    }
    const hp = Math.min(1 + 3 * paladin.entry.level, vitals.maxHp);
    return use(context, { rule: action.kind, cost: { pool: action.kind },
      lines: [`Drop to 1 HP, then regain up to ${3 * paladin.entry.level} HP · ${hp} HP`],
      currentHp: hp, damageTaken: action.incoming, play: { ...sheet.play, tempHp: 0 } });
  }
  if (!action.endInCombat || down || vitals.currentHp * 2 >= vitals.maxHp) return refuse("End your turn in combat below half HP and without Incapacitation.");
  const hp = Math.min(vitals.maxHp - vitals.currentHp, action.roll + Math.floor(paladin.entry.level / 2));
  return use(context, { rule: action.kind, oncePerTurn: true, lines: [`Regain ${hp} HP${live ? " on the board" : ""}`],
    ...(!live && { currentHp: vitals.currentHp + hp }) });
}
