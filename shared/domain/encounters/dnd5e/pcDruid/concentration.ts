import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { endGuardian } from "./guardian.js";
import { retainDruidClocks } from "./timing.js";
import { concentrationDc } from "../spellcasting.js";

export const druidConcentration = (state: PcDruidPlay) => state.shape?.form === "guardian" ? state.shape : state.call;

function replaceSaves(state: PcDruidPlay, next: number[]) {
  const saves = next.length ? next : undefined;
  if (state.shape?.form === "guardian") state.shape = { ...state.shape, concentrationSaves: saves };
  else if (state.call) state.call = { ...state.call, concentrationSaves: saves };
}

/** One save per hit, including damage absorbed entirely by temporary HP (PHB p. 363). */
export function druidDamage(play: PcPlayState, damage: number) {
  const held = play.druid && druidConcentration(play.druid);
  if (!held || !play.druid || damage <= 0) return play;
  const druid = { ...play.druid };
  const dc = concentrationDc(damage);
  replaceSaves(druid, [...held.concentrationSaves ?? [], dc]);
  return { ...play, druid };
}

export function maintainDruidConcentration(state: PcDruidPlay) {
  const saves = druidConcentration(state)?.concentrationSaves;
  if (!saves?.length) return false;
  replaceSaves(state, saves.slice(1));
  return true;
}

/** A linked concentration ended on the board. Only end the spell, never an underlying Wild Shape. */
export function endDruidConcentration(play: PcPlayState) {
  if (!play.druid || !druidConcentration(play.druid)) return play;
  const druid = { ...play.druid };
  if (druid.shape?.form === "guardian") endGuardian(druid);
  else delete druid.call;
  retainDruidClocks(druid);
  return { ...play, druid };
}
