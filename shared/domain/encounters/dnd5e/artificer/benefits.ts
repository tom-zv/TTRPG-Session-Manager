import type { PcBuild, PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { PcGrantedEffects } from "../pcSheet.js";
import { artificerOf, category, wornArcaneArmor } from "./rules.js";
import { trimGear } from "./resources.js";

/** A character may have no separate designation. Once the player designates a suit, track that individual suit. */
export function inactiveArmor(build: PcBuild, play: PcPlayState, rows: readonly PcInventoryRow[], effects: PcGrantedEffects) {
  const state = play.artificer;
  if (state?.armor === undefined) return false;
  const owner = artificerOf(build);
  if (owner?.specialist !== "Armorer" || state.classId !== owner.id || wornArcaneArmor(owner, state, rows)) return false;
  effects.unarmedRules?.delete("forceDemolisher");
  effects.unarmedRules?.delete("thunderPulse");
  effects.unarmedRules?.delete("lightningLauncher");
  if (owner.model === "Infiltrator") effects.speedBonus = effects.speedBonus?.filter(entry => entry.when !== "armor");
  return true;
}

/** A different suit ends the designation. */
export function workshopGear(play: PcPlayState, rows: readonly PcInventoryRow[]) {
  if (!play.artificer) return play;
  const state = { ...play.artificer };
  trimGear(state, rows);
  if (state.armor && rows.some(row => row.equipped && row.rowId !== state.armor && category(row)?.endsWith(" armor"))) state.armor = null;
  return { ...play, artificer: state };
}
