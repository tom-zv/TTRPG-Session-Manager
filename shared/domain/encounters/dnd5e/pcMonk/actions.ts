import type { PcMonkCommand, PcMonkEffect } from "shared/DTO/pcSheets/monk.js";
import type { PcConflictReason, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyDamage } from "../entity.js";
import type { PcCommandResult } from "../pcResources.js";
import { addBasicActions } from "./basic.js";
import { addAstral } from "./astral.js";
import { addDragon } from "./dragon.js";
import { addBrewActions, addTipsySway } from "./brewActions.js";
import { addMercy } from "./flurry.js";
import { addMonkGear } from "./gearActions.js";
import { addElements, addOpenHand, addShadow } from "./handbook.js";
import { addKensei, addLongDeath, addSunSoul } from "./martialPaths.js";
import { monkAttack, monkKit, monkPrice, option, rollLabel, type MonkKit, type MonkUse } from "./kit.js";
import { advanceMonkTurn } from "./state.js";
import { monkCastWarning, monkConcentrationWarning, monkDamage } from "./concentration.js";
import { addConcentrationSave } from "./checks.js";
import { addFourElements } from "./fourElements.js";
import { addMysticStyle, type MonkCasting } from "./mysticStyle.js";
import { addOptionalActions } from "./optional.js";
import { addWarcraft, comboBonus, offerCocoon, recordMelee } from "./warcraft.js";
import { setSpentCount } from "../pcPoolCounts.js";

export function monkActions(sheet: PcSheet, casting: MonkCasting = {}) {
  const kit = monkKit(sheet);
  if (!kit) return;
  addBasicActions(kit);
  addConcentrationSave(kit);
  addMercy(kit);
  addElements(kit);
  addOpenHand(kit);
  addShadow(kit);
  addBrewActions(kit);
  addTipsySway(kit);
  addKensei(kit);
  addLongDeath(kit);
  addSunSoul(kit);
  addDragon(kit);
  addAstral(kit);
  addMonkGear(kit);
  addOptionalActions(kit);
  addWarcraft(kit);
  addFourElements(kit);
  addMysticStyle(kit, casting);
  const warning = monkConcentrationWarning(sheet);
  if (warning) for (const action of kit.actions) for (const choice of action.options) {
    const cast = choice.cast;
    const spell = cast && sheet.calculated.spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
    const ends = cast && spell ? monkCastWarning(sheet, spell, cast, casting)
      : action.id === "darkness" || (action.id === "shadowArts" && choice.id !== "Darkvision")
        ? warning : undefined;
    if (ends) choice.text += " " + ends + ".";
  }
  const active = kit.state.effects.filter(row => !row.locked);
  if (active.length) {
    kit.add("martialArts", "Effects", "End an effect", "When it ends", active.map(row =>
      option(row.key, row.label, "Remove this effect. Spent uses stay spent.", { use: use => use.end(row.key) })), "end");
  }
  if (kit.persistent && kit.state.effects.some(row => ["turn", "start", "next"].includes(row.duration) || row.rounds || row.key === "mist-self")) {
    const cocoon = kit.effect("mist-self");
    kit.add("martialArts", "Effects", "Advance turn", "Game time", [
      option("next", "Another creature’s turn", "Clear this turn’s uses and effects.", { use: ({ state }) => advanceMonkTurn(state, false) }),
      option("own", "Start my next turn", "Also end effects due now and count down timed effects by one round.",
        { temporaryHp: cocoon?.amount, use: ({ state, temporary, end }) => {
          if (cocoon?.amount) { temporary(cocoon.amount); end(cocoon.key); }
          advanceMonkTurn(state, true);
        } }),
    ], "turn");
  }
  return kit;
}

export const durationLabel = (effect: PcMonkEffect) => effect.rounds !== undefined ? `${effect.rounds} rounds left` : ({
  turn: "This turn", start: "Until your turn", next: "Through your next turn", minute: "1 minute", tenMinutes: "10 minutes",
  targetStart: "Until the target’s next turn", untilRest: "Until rest", untilLong: "Until long rest", special: "Until resolved",
})[effect.duration];

type Plan = Omit<Extract<PcCommandResult, { ok: true }>, "ok" | "revisions"> | Extract<PcCommandResult, { ok: false }>;
const refusal = (message: string, reason: PcConflictReason = "eligibility"): Plan =>
  ({ ok: false, issue: { kind: "conflict", reason, message, domain: "play" } });

/** Re-resolve the exact option, including eligibility, linked counters and any conditional free price. */
export function planMonk(sheet: PcSheet, input: PcMonkCommand, reaction = false, casting?: MonkCasting): Plan {
  const kit = monkActions(sheet, casting);
  const action = kit?.actions.find(row => row.id === input.action);
  const choice = action?.options.find(row => row.id === input.option);
  if (!kit || !action || !choice) return refusal("This Monk option is no longer available.");
  if (!kit.persistent && action.timing.startsWith("Reaction") && !reaction) {
    return refusal("Use this reaction on the live combat board.", "liveAuthority");
  }
  const { costs, blocked } = monkPrice(kit, action, choice);
  if (blocked) return refusal(blocked, choice.blocked ? "eligibility" : "resource");
  const choices = input.choices ?? [];
  const expected = choice.pick ? choice.pick.count ?? 1 : 0;
  if (choices.length !== expected || new Set(choices).size !== expected
    || choices.some(value => !choice.pick?.values.some(pick => pick.key === value))) return refusal("Check the selected options.");
  const target = input.target?.trim();
  if ((choice.target === "required" && !target) || (target && (!choice.target || target.length > 80))) return refusal("Check the target.");
  const problem = target && choice.checkTarget?.(target);
  if (problem) return refusal(problem);
  const rolls = input.rolls ?? [];
  const die = choice.roll;
  if (rolls.length !== (die?.count ?? 0) || rolls.some(n => !Number.isInteger(n) || n < 1 || n > (die?.faces ?? 0))) {
    return refusal("Enter one valid result per die.");
  }
  const minimum = typeof choice.incoming === "number" ? choice.incoming : 0;
  if (choice.incoming ? !Number.isInteger(input.incoming) || input.incoming! < minimum : input.incoming !== undefined) {
    return refusal("Check the incoming damage.");
  }
  if (input.keepOnes && !die?.twos) return refusal("Clean Hits doesn’t apply to this roll.");
  if (input.temporaryHp && (!choice.temporaryHp || !sheet.vitals.tempHp || !kit.persistent)) {
    return refusal("There are no competing temporary HP to choose between.");
  }
  const clean = die?.twos && !input.keepOnes;
  const combo = choice.combo ? comboBonus(kit.state, target) : 0;
  const rolled = die?.advantage ? Math.max(...rolls) : rolls.reduce((sum, n) => sum + (clean ? Math.max(2, n) : n), 0);
  const total = rolled + (die?.plus ?? 0) + combo;
  const roll = die?.faces === 20 ? total : Math.max(die?.minimum ?? 0, total);
  const results = [choice.text];
  if (choices.length) results.push(choices.map(key => choice.pick?.values.find(pick => pick.key === key)?.label).join(", "));
  if (target) results.push(target);
  else if (choice.target === "defaultSelf") results.push("Yourself");
  if (clean && rolls.includes(1)) results.push("Clean Hits · 1s count as 2s");
  if (combo) results.push("Combo Strikes +" + combo);
  if (die) results.push(`${die.label} ${rollLabel(die)} [${rolls.join(", ")}] = ${roll}`);
  const state = kit.state;
  const play: PcPlayState = { ...sheet.play, monk: state, spent: { ...sheet.play.spent } };
  for (const { pool, amount } of costs) {
    if (!pool.unlimited) play.spent[pool.id] = pool.spent + amount;
  }
  let hp = sheet.vitals.currentHp;
  const end = (...keys: string[]) => { state.effects = state.effects.filter(row => !keys.includes(row.key)); };
  const effect: MonkUse["effect"] = (key, label, duration, extra, grant = action.grant) => {
    const feature = kit.features.get(grant);
    if (!feature) return;
    end(key);
    const rounds = duration === "minute" ? 10 : duration === "tenMinutes" ? 100 : undefined;
    state.effects.push({ key, label, duration, grant, featureId: feature.id, ...(rounds ? { rounds } : {}), ...extra });
  };
  const say = (message: string) => { results.push(message); };
  // An encounter owns all HP and conditions while bound, including when it is in another campaign.
  const atTable = (message: string) => say(`Apply ${message} on the combat board.`);
  let healedSelf = false;
  let replacedTempHp = false;
  const use: MonkUse = {
    input, play, state, choices, target, roll, effect, end, say, incoming: input.incoming ?? 0,
    once: (key, label) => effect(key, label, "turn", { locked: true }),
    heal: amount => {
      healedSelf = amount > 0 && (!kit.persistent || hp < sheet.vitals.maxHp);
      if (!kit.persistent) return atTable(`${amount} healing`);
      hp = Math.min(sheet.vitals.maxHp, hp + Math.max(0, amount));
      say(`HP ${sheet.vitals.currentHp} → ${hp}`);
    },
    temporary: amount => {
      if (!kit.persistent) return atTable(`${amount} temporary HP`);
      // Keep the current source on a tie unless the player specifically takes the new grant.
      if (input.temporaryHp === "replace" || (!input.temporaryHp && amount > play.tempHp)) {
        replacedTempHp = play.tempHp > 0;
        play.tempHp = amount;
      }
      say(`Temporary HP ${sheet.vitals.tempHp} → ${play.tempHp}`);
    },
    lose: amount => {
      if (!kit.persistent) return atTable(`${amount} damage`);
      const after = applyDamage({ currentHp: hp, tempHp: play.tempHp }, amount);
      state.effects = monkDamage(play, amount).monk!.effects;
      hp = after.currentHp;
      play.tempHp = after.tempHp;
      say(`HP ${sheet.vitals.currentHp} → ${hp}`);
    },
    setOneHp: () => {
      const temporary = input.incoming && sheet.vitals.tempHp;
      if (!kit.persistent) return atTable(temporary ? "1 HP and 0 temporary HP" : "1 HP");
      if (temporary) play.tempHp = 0;
      hp = 1;
      say(temporary ? `Temporary HP ${temporary} → 0. Remain at 1 HP.` : "Remain at 1 HP.");
    },
    clearCondition: id => {
      if (!kit.persistent) return atTable("condition removal");
      play.conditions = play.conditions.filter(condition => condition.id !== id);
    },
    regain: amount => recoverFocus(kit, play, amount, say),
  };
  choice.use?.(use);
  // PHB p80, XPHB pp105, 377. The benefit is for the first melee attack.
  // Grapple and Shove are attacks too, but ask the target for a save.
  if (["martialArts", "unarmed", "flurryStrike", "shadowAttack"].includes(action.id)) end("advantage", "stepStrike");
  if (monkAttack(action)) end("oldCloak", "tranquility");
  if (choice.combo) recordMelee(use);
  if (kit.has("mist") && die && (healedSelf || choice.otherHealing)) offerCocoon(use, die.faces, healedSelf);
  state.last = { grant: action.grant, featureId: kit.features.get(action.grant)!.id,
    name: action.name === choice.label ? action.name : `${action.name} · ${choice.label}`, result: results.filter(Boolean).join(" · ") };
  const cast = choice.cast;
  return {
    change: {
      play,
      ...(hp !== sheet.vitals.currentHp ? { currentHp: hp } : {}),
      ...(choice.castsSpell && { castsSpell: true }),
      ...(replacedTempHp ? { replacedTempHp: true } : {}),
    },
    ...(cast ? { cast } : {}),
  };
}

function recoverFocus(kit: MonkKit, play: PcPlayState, amount: number, say: MonkUse["say"]) {
  const focus = kit.focus;
  if (!focus || focus.unlimited) return;
  const gained = Math.min(focus.spent, Math.max(0, amount));
  setSpentCount(play.spent, focus.id, focus.spent - gained);
  say(`Regained ${gained} Focus.`);
}
