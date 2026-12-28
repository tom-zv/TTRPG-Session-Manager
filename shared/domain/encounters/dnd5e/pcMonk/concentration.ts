import type { PcMonkEffect, PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import type { PcPlayState, PcSheet, PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { PcCastOutcome } from "../pcResources.js";
import { pcMonk, type PcMonk } from "./grants.js";
import { disciplineRounds, monkConcentration, monkIncapacitated, monkState, monkVitals } from "./state.js";

// PHB p81 and XPHB pp260, 303, 316. Darkvision is the only non-concentration Shadow Arts spell.
export function shadowEffect(
  monk: PcMonk, name: string, revised: boolean, source?: string, target?: string,
): PcMonkEffect | undefined {
  const grant = revised ? "darkness" : "shadowArts";
  const feature = monk.features.get(grant);
  if (!feature) return;
  const origin = { grant, featureId: feature.id } as const;
  if (name.toLowerCase() === "darkness") return {
    ...origin, key: revised ? "darkness" : "shadowDark", duration: "tenMinutes", rounds: 100,
    label: revised ? "Darkness · you see inside · Concentration" : "Darkness · 15 ft sphere · Concentration",
  };
  if (revised) return;
  switch (name.toLowerCase()) {
    case "darkvision": return {
      ...origin, key: target ? "shadowVision-" + target.toLowerCase() : "shadowVision", duration: "untilLong", rounds: 4800,
      label: `Darkvision · ${source === "PHB" ? 60 : 150} ft · ${target ?? "yourself"}`, target,
    };
    case "pass without trace": return {
      ...origin, key: "shadowTrace", duration: "untilRest", rounds: 600,
      label: "Pass without Trace · 30 ft · +10 Stealth and no tracks · Concentration",
    };
    case "silence": return {
      ...origin, key: "shadowSilence", duration: "tenMinutes", rounds: 100,
      label: "Silence · 20 ft sphere · no sound or verbal components · Concentration",
    };
  }
}

export function beginMonkSpell(state: PcMonkPlay, effect: PcMonkEffect) {
  state.effects = state.effects.filter(row => row.key !== effect.key && row.key !== "oldCloak"
    && !(monkConcentration(effect) && monkConcentration(row)));
  state.effects.push(effect);
}

/** XPHB p363. Use the resolved damage, including the portion absorbed by temporary HP. */
export function monkDamage(play: PcPlayState, amount: number): PcPlayState {
  const held = play.monk?.effects.find(monkConcentration);
  if (!held || !play.monk || amount <= 0) return play;
  const dc = Math.min(30, Math.max(10, Math.floor(amount / 2)));
  const effects = play.monk.effects.map(row => row === held
    ? { ...row, concentrationSaves: [...row.concentrationSaves ?? [], dc] } : row);
  return { ...play, monk: { ...play.monk, effects } };
}

export function endMonkConcentration(play: PcPlayState): PcPlayState {
  if (!play.monk?.effects.some(monkConcentration)) return play;
  return { ...play, monk: { ...play.monk, effects: play.monk.effects.filter(row => !monkConcentration(row)) } };
}

export function monkInMist(sheet: PcSheet) {
  if (!sheet.play.monk?.effects.some(row => row.key === "mistStance")) return false;
  const monk = pcMonk(sheet.build);
  return !!monk && monkState(monk, sheet.play, monkVitals(sheet)).effects.some(row => row.key === "mistStance");
}

/** A correction is still possible. Using a carried item, including one of its spells, is not. */
export function mistPreventsItem(sheet: PcSheet, command: PcSheetCommand) {
  return (command.kind === "consumeItem" || command.kind === "spendCharge"
    || (command.kind === "spendPool" && sheet.calculated.pools.some(row => row.id === command.poolId && row.kind === "item")))
    && monkInMist(sheet);
}

/** XPHB pp236, 246, 295, 363. Judge the actual payment and rank, including an hour cast
 * hidden behind a shorter first choice. The Chain grant uses a Magic action. */
export function monkCastConcentration(
  spell: PcSpellView, { payment, castLevel }: Pick<PcCastOutcome, "payment" | "castLevel">,
  longCast = false, fastRitual = false,
) {
  if (longCast || (payment.kind === "ritual" && !fastRitual)) return true;
  if (payment.kind === "atWill" && spell.binding?.kind === "chain") return false;
  const first = spell.details?.castingTime.split(/\s+or\s+/i, 1)[0];
  if (first && /^\s*(?:[1-9]\d*\s+)?(?:minutes?|hours?)\b/i.test(first)) return true;
  if (!spell.details?.concentration) return false;
  if (payment.kind === "slot" && spell.spellId && spell.level === 3 && (spell.source === "XPHB" || spell.source === "PHB")) {
    if (spell.name === "Bestow Curse" && castLevel >= 5) return false;
    if (spell.name === "Major Image" && castLevel >= (spell.source === "XPHB" ? 4 : 6)) return false;
  }
  return true;
}

function grantedSpell(sheet: PcSheet, monk: PcMonk, spell: PcSpellView): PcMonkEffect | undefined {
  const { binding } = spell;
  if (binding?.kind !== "resource" || binding.classId !== monk.entry.id) return;
  if (binding.resourceKey === "focus-points" && binding.amount === 1) return shadowEffect(monk, spell.name, true);
  if (binding.resourceKey !== "ki-points") return;
  if (binding.amount === 2 && monk.has("shadowArts")) return shadowEffect(monk, spell.name, false, spell.source);
  const source = sheet.build.spellSources.find(row => row.id === spell.sourceId);
  for (const [grant, rounds] of disciplineRounds) {
    const feature = monk.features.get(grant);
    if (!feature || source?.featureId !== feature.id) continue;
    return {
      key: grant, grant, featureId: feature.id, duration: rounds === 10 ? "minute" : rounds === 100 ? "tenMinutes" : "untilRest",
      rounds, label: spell.name + " · Concentration", ...(grant === "mistStance" && spell.source === "PHB" && { choice: "PHB" }),
    };
  }
}

export function monkCastWarning(
  sheet: PcSheet, spell: PcSpellView, payment: Pick<PcCastOutcome, "payment" | "castLevel">, longCast = false, fastRitual = false,
) {
  const held = sheet.play.monk?.effects.find(monkConcentration);
  if (!held) return;
  const monk = pcMonk(sheet.build);
  const grant = monk && payment.payment.kind === "resource" && grantedSpell(sheet, monk, spell);
  if ((grant && monkConcentration(grant)) || monkCastConcentration(spell, payment, longCast, fastRitual)) {
    return "Ends " + held.label.split(" · ")[0];
  }
}

/** An ordinary spell row and a class command both come here after the payment is checked.
 * A refused spell commits neither the payment nor a new effect. */
export function afterMonkCast(
  sheet: PcSheet, cast: PcCastOutcome, play: PcPlayState, longCast = false, fastRitual = false,
): PcPlayState | string {
  if (!play.monk?.effects.length && cast.payment.kind !== "resource") return play;
  const monk = pcMonk(sheet.build);
  if (!monk) return play;
  const vitals = monkVitals(sheet);
  const state = monkState(monk, play, vitals);
  if (state.effects.some(row => row.key === "mistStance")) return "End Gaseous Form before casting a spell.";
  const spell = sheet.calculated.spells.find(row => row.id === cast.spellId && row.sourceId === cast.sourceId);
  if (!spell) return play;
  const effect = cast.payment.kind === "resource" && grantedSpell(sheet, monk, spell);
  if (effect) {
    if (monkIncapacitated(vitals)) return "Unavailable while Incapacitated.";
    beginMonkSpell(state, effect);
  } else {
    const breaks = monkCastConcentration(spell, cast, longCast, fastRitual);
    state.effects = state.effects.filter(row => row.key !== "oldCloak" && !(breaks && monkConcentration(row)));
    if (state.effects.length === (play.monk?.effects.length ?? 0)) return play;
  }
  return { ...play, monk: state };
}
