import type { PcBuild, PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { KirinService, WarcraftFaction } from "shared/DTO/pcSheets/warcraft.js";
import { hasCenarionClass, hasEarthenClass, hasKirinClass, warcraftSetting } from "./identity.js";

export const factions = { kirin: "Kirin Tor", cenarion: "Cenarion Circle", earthen: "Earthen Ring" };
const classGrants = { kirin: hasKirinClass, cenarion: hasCenarionClass, earthen: hasEarthenClass };
export const tiers = ["Neutral", "Friendly", "Honored", "Revered", "Exalted"];
export const lifestyles = ["", "Modest", "Comfortable", "Wealthy", "Aristocratic"];
export const services: { service: KirinService; tier: number; title: string }[] = [
  { service: "research", tier: 2, title: "Research · Library order on a Bastion turn" },
  { service: "scriptorium", tier: 3, title: "Craft · Scriptorium order on a Bastion turn" },
  { service: "apprentices", tier: 4, title: "Two apprentices · help crafting a magic item" },
];

/** The class contributes once while held, independently of other awards and the Dalaran Bastion.
 * Persist the adjustment and lifetime favors so a class Undo, rest or tier change cannot refill them. */
export function renown(build: PcBuild, play: PcPlayState, faction: WarcraftFaction) {
  const state = play.warcraftRenown ?? {};
  const kirin = faction === "kirin";
  const held = classGrants[faction](build);
  const benefits = kirin ? state.favors || state.dalaran : faction === "cenarion" ? state.mount || state.charm : state.earthenCharm;
  const enabled = warcraftSetting(build, play) && (held || state[faction] !== undefined
    || state.courses?.some(course => course.faction === faction)
    || !!benefits);
  const base = (held ? 3 : 0) + (kirin && state.dalaran ? 1 : 0);
  const score = enabled ? Math.max(0, base + (state[faction] ?? 0)) : 0;
  const tier = [3, 10, 25, 50].filter(minimum => score >= minimum).length;
  const used = kirin ? state.favors ?? 0 : 0;
  return {
    enabled, held, base, score, tier, title: tiers[tier], discount: [0, 0, 10, 15, 25][tier],
    used, remaining: kirin && tier ? Math.max(0, score - used) : 0,
    spellLevel: [0, 3, 4, 6, 8][tier], lifestyle: lifestyles[tier],
    services: services.filter(service => service.tier <= tier),
  };
}

export const canReceiveCharm = (build: PcBuild, play: PcPlayState, faction: "cenarion" | "earthen") => renown(build, play, faction).tier >= 2;

/** A removed Shaman can keep the Charm only if the earned points alone still qualify (WoW p. 126). */
export function afterShamanRemoval(build: PcBuild, play: PcPlayState): PcPlayState {
  const state = play.warcraftRenown;
  if (!state?.earthenCharm || hasEarthenClass(build) || (state.earthen ?? 0) >= 10) return play;
  return { ...play, warcraftRenown: { ...state, earthenCharm: undefined } };
}

export const wildguard = (build: PcBuild, play: PcPlayState) => renown(build, play, "cenarion").tier >= 3;

export const endsWithCharm = {
  lesser: ["Blinded", "Deafened", "Paralyzed", "Poisoned"],
  greater: ["Charmed", "Petrified"],
};
