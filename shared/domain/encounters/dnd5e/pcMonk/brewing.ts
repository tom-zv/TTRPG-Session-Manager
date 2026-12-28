import { MONK_BREWS, type PcBrew, type PcBrewChoice, type PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import type { PcBuild, PcPlayState, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcMonk, type PcMonk } from "./grants.js";
import { monkState } from "./state.js";
import { setSpentCount } from "../pcPoolCounts.js";

export const brewFlavors = (monk: PcMonk): readonly PcBrew[] =>
  !monk.has("brew") ? [] : monk.has("wizened") ? MONK_BREWS : MONK_BREWS.slice(0, 3);

export const activeBrew = (state: PcMonkPlay) => state.effects.find(row => row.key === "drink");

export const brewLabel = (flavors: PcBrew[], hours: number, resist: string[] = []) =>
  [flavors.join(" + "), resist.length && "resist " + resist.join(" and "), `${hours} hour${hours === 1 ? "" : "s"} left`].filter(Boolean).join(" · ");

export function ageBrew(state: PcMonkPlay, elapsed: number) {
  const drink = activeBrew(state);
  if (!drink?.flavors) return;
  const hours = (drink.amount ?? 0) - elapsed;
  const label = brewLabel(drink.flavors, hours, drink.resistances);
  state.effects = state.effects.flatMap(row => row !== drink ? [row] : hours > 0 ? [{ ...row, amount: hours, label }] : []);
}

/** A stored pint survives only until the next completed rest. A drink already consumed lasts its own duration. */
export function finishMonkBrew(
  sheet: PcSheet, rested: PcPlayState, spent: PcPlayState["spent"], rest: { kind: "short" | "long"; brew?: PcBrewChoice; brewHours?: number },
): string | undefined {
  const { brew, brewHours } = rest;
  if (!sheet.play.monk && !brew && brewHours === undefined) return;
  const monk = pcMonk(sheet.build);
  if (!monk?.has("brew")) return brew || brewHours !== undefined ? "Mystic Brew is unavailable." : undefined;
  const state = monkState(monk, rested);
  if (brewHours !== undefined && (!activeBrew(state) || !Number.isInteger(brewHours) || brewHours < 1 || brewHours > 8)) {
    return "Check how long the rest took.";
  }
  ageBrew(state, brewHours ?? (rest.kind === "long" ? 8 : 1));
  delete state.bottle;
  // A short rest can end while an enhanced drink is still active. It does not replenish the Dip dice.
  const owned = (key: string) => sheet.build.pools.find(pool => pool.resourceKey === key && pool.scaling?.classId === monk.entry.id);
  const dip = owned("refreshing-dip");
  if (dip && activeBrew(state)?.flavors?.includes("Refreshing Dip")) {
    setSpentCount(spent, dip.id, sheet.play.spent[dip.id] ?? 0);
  }
  const pint = owned("mystic-brew");
  if (pint) delete spent[pint.id];
  if (brew) {
    if (!brew.supplies || !["bottle", "flask"].includes(brew.vessel)) return "Hold Brewer’s Supplies and have a bottle or flask ready.";
    const { flavors } = brew;
    const allowed = brewFlavors(monk);
    if (!flavors.length || flavors.length > (monk.has("masterBrewer") ? 2 : 1)
      || new Set(flavors).size !== flavors.length || flavors.some(name => !allowed.includes(name))) return "Choose an available Mystic Brew.";
    if (brew.enhance) {
      const focus = owned("focus-points");
      const pool = focus && sheet.calculated.pools.find(row => row.id === focus.id);
      if (!monk.has("focus") || !pool || !monk.features.get("brew")
        || monk.features.get("brew")?.source.applied?.includes("unlinked.focus-points")
        || (!pool.unlimited && (spent[pool.id] ?? 0) >= pool.capacity)) return "Enhancing the brew requires 1 Focus.";
      if (!pool.unlimited) spent[pool.id] = (spent[pool.id] ?? 0) + 1;
    }
    const grant = flavors.length === 2 ? "masterBrewer" : MONK_BREWS.indexOf(flavors[0]) >= 3 ? "wizened" : "brew";
    state.bottle = { grant, featureId: monk.features.get(grant)!.id, flavors, vessel: brew.vessel, hours: brew.enhance ? 8 : 1 };
  }
  rested.monk = state;
}

/** An unmade beverage is not a spendable pint, nor is there a dice pool before drinking a Dip. */
export function availableBrewPools(build: PcBuild, play: PcPlayState, pools: PcPoolView[]): PcPoolView[] {
  if (!build.pools.some(row => row.resourceKey === "mystic-brew" || row.resourceKey === "refreshing-dip")) return pools;
  const monk = pcMonk(build);
  if (!monk?.has("brew")) return pools;
  const state = monkState(monk, play);
  const available = !!activeBrew(state)?.flavors?.includes("Refreshing Dip");
  return pools.filter(pool => {
    const own = build.pools.find(row => row.id === pool.id && row.scaling?.classId === monk.entry.id);
    if (own?.resourceKey === "mystic-brew") return !!state.bottle;
    if (own?.resourceKey === "refreshing-dip") return available;
    return true;
  });
}
