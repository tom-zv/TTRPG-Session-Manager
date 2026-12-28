import type { PcBuild, PcCalculatedSheet, PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { PcGrantedEffects } from "../pcSheet.js";
import { artificerOf, category, wornArcaneArmor } from "./rules.js";
import { modelWeapon } from "./armor.js";
import { trimGear } from "./resources.js";

/** Doffing ends the opening grant even if the live board already spent or replaced it. */
export function afterFieldEnds(play: PcPlayState) {
  const state = play.artificer;
  const source = state?.fieldOnReset === undefined ? state?.field : state.fieldOnReset;
  return source && play.tempHp <= source ? 0 : play.tempHp;
}

/** The board owns live vitals. Only journal the lost source here, leaving the precombat balance for Reset. */
export function settleArtificerField(
  play: PcPlayState, { live, replaced }: { live: boolean; replaced: boolean },
) {
  const old = play.artificer;
  if (!old?.field || (!replaced && (live || play.tempHp > 0))) return play;
  const state = { ...old };
  if (live && state.fieldOnReset === undefined) state.fieldOnReset = old.field;
  delete state.field;
  return { ...play, artificer: state };
}

/** Older characters had no separate designation. Once the player designates a suit, track that individual suit. */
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

/** These changes last for part of a day or a turn. Keep them out of permanent stat-block and HP writes. */
export function withWorkshopEffects(build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[], calculated: PcCalculatedSheet) {
  const state = play.artificer;
  const owner = state && artificerOf(build);
  if (!owner || !state || state.classId !== owner.id) return calculated;
  const { effects = [] } = state;
  let { ac, size, attacks } = calculated;
  const speeds = { ...calculated.speeds };
  if (owner.has("Experimental Elixir")) {
    const tier = owner.level >= 15 ? 2 : owner.level >= 9 ? 1 : 0;
    if (effects.includes("Resilience")) ac = { ...ac, total: ac.total + 1 };
    if (effects.includes("Swiftness") && speeds.walk) speeds.walk += 10 + tier * 5;
    if (effects.includes("Flight")) speeds.fly = Math.max(speeds.fly ?? 0, 10 + tier * 10);
  }
  if (wornArcaneArmor(owner, state, items)) {
    if (state.stature && owner.model === "Dreadnaught") {
      if (state.stature !== "unchanged") size = state.stature.toLowerCase();
      const range = owner.has("Perfected Armor") ? "20 ft." : "15 ft.";
      attacks = attacks.map(row => row.id === modelWeapon.Dreadnaught ? { ...row, range } : row);
    }
    if (state.flight) speeds.fly = Math.max(speeds.fly ?? 0, 2 * (speeds.walk ?? 0));
  }
  return { ...calculated, ac, attacks, size, speeds };
}

/** A different suit ends the designation. Doffing alone ends Defensive Field, even after some temporary HP was spent. */
export function workshopGear(play: PcPlayState, rows: readonly PcInventoryRow[], live = false) {
  if (!play.artificer) return play;
  const state = { ...play.artificer };
  trimGear(state, rows);
  if (state.armor && rows.some(row => row.equipped && row.rowId !== state.armor && category(row)?.endsWith(" armor"))) state.armor = null;
  let tempHp = play.tempHp;
  if (!state.armor || !rows.some(row => row.equipped && row.rowId === state.armor)) {
    if (state.field || state.stature || state.flight) {
      state.last = state.field && live
        ? "Armor removed. Clear any remaining Defensive Field points on the live board."
        : "Armor removed. Its active effects ended.";
    }
    tempHp = afterFieldEnds(play);
    delete state.field;
    delete state.fieldOnReset;
    delete state.stature;
    delete state.flight;
  }
  return { ...play, tempHp, artificer: state };
}
