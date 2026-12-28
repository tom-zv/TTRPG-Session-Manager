import type { PcDruidPlay, PcDruidStrikes } from "shared/DTO/pcSheets/druid.js";
import type { PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import type { PcCastOutcome } from "../pcResources.js";
import type { PcDruid } from "./rules.js";

export function druidStrikeKind(spell: PcSpell): keyof PcDruidStrikes | undefined {
  if (spell.source !== "WoW" || !spell.spellId) return;
  if (spell.name === "Wrath" && spell.level === 0) return "wrath";
  if (spell.name === "Moonfire" && spell.level === 1) return "moonfire";
  if (spell.name === "Starfall" && spell.level === 4) return "starfall";
}

/** WoW pp. 25–26. A subsequent slot change or item swap must not change the damage of an earlier cast. */
export function recordDruidStrike(
  state: PcDruidPlay, key: keyof PcDruidStrikes, cast: PcCastOutcome, druid: PcDruid, sheet: PcSheet, potent?: number,
) {
  const { attack, dc, castLevel } = cast;
  if (dc === undefined || attack === undefined) return;
  const strikes = { ...state.strikes };
  if (key === "wrath") {
    const { level } = sheet.calculated;
    strikes.wrath = {
      attack: attack - 2 * sheet.vitals.exhaustion, dice: level >= 17 ? 4 : level >= 11 ? 3 : level >= 5 ? 2 : 1, damage: potent ?? 0,
      range: potent !== undefined && druid.level >= 15 ? 360 : 60, ...((state.tree || state.step) && { advantage: true }),
    };
    delete state.step;
  } else if (key === "moonfire") strikes.moonfire = { dc, rank: castLevel };
  else strikes.starfall = { dc, level: druid.level };
  state.strikes = strikes;
}

export function finishDruidStrike(state: PcDruidPlay, spell: keyof PcDruidStrikes) {
  const strikes = { ...state.strikes };
  delete strikes[spell];
  if (Object.keys(strikes).length) state.strikes = strikes;
  else delete state.strikes;
}

/** Starfall ends at the start of the caster's next turn and Wrath at its end. Moonfire uses the target's own turn. */
export function advanceDruidStrikes(state: PcDruidPlay, own: boolean, rounds: number) {
  if (!state.strikes) return;
  if (rounds > 1) {
    delete state.strikes;
    return;
  }
  if (own && state.strikes.starfall) finishDruidStrike(state, "starfall");
  const wrath = state.strikes?.wrath;
  if (wrath?.lastTurn) finishDruidStrike(state, "wrath");
  else if (own && wrath) state.strikes = { ...state.strikes, wrath: { ...wrath, lastTurn: true } };
}
