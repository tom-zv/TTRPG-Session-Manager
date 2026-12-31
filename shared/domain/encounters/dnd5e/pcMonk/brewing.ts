import { MONK_BREWS, type PcBrew, type PcBrewChoice } from "shared/DTO/pcSheets/monk.js";
import type { PcBuild, PcPlayState, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcMonk, type PcMonk } from "./grants.js";
import { monkState } from "./state.js";

export const brewFlavors = (monk: PcMonk): readonly PcBrew[] =>
  !monk.has("brew") ? [] : monk.has("wizened") ? MONK_BREWS : MONK_BREWS.slice(0, 3);

/** A stored pint survives only until the next completed rest. */
export function finishMonkBrew(
  sheet: PcSheet, rested: PcPlayState, spent: PcPlayState["spent"], rest: { kind: "short" | "long"; brew?: PcBrewChoice },
): string | undefined {
  const { brew } = rest;
  if (!sheet.play.monk && !brew) return;
  const monk = pcMonk(sheet.build);
  if (!monk?.has("brew")) return brew ? "Mystic Brew is unavailable." : undefined;
  const state = monkState(monk, rested);
  delete state.bottle;
  const owned = (key: string) => sheet.build.pools.find(pool => pool.resourceKey === key && pool.scaling?.classId === monk.entry.id);
  const pint = owned("mystic-brew");
  if (pint) delete spent[pint.id];
  if (brew) {
    if (!brew.supplies) return "Hold Brewer’s Supplies and have a bottle or flask ready.";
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
    state.bottle = { grant, featureId: monk.features.get(grant)!.id, flavors, hours: brew.enhance ? 8 : 1 };
    const dip = owned("refreshing-dip");
    if (dip && flavors.includes("Refreshing Dip")) delete spent[dip.id];
  }
  rested.monk = state;
}

/** An unmade beverage is not a spendable pint. A stored one is named on its counter, which drinking it spends. */
export function availableBrewPools(build: PcBuild, play: PcPlayState, pools: PcPoolView[]): PcPoolView[] {
  if (!build.pools.some(row => row.resourceKey === "mystic-brew")) return pools;
  const monk = pcMonk(build);
  if (!monk?.has("brew")) return pools;
  const { bottle } = monkState(monk, play);
  return pools.flatMap(pool => {
    if (!build.pools.some(row => row.id === pool.id && row.resourceKey === "mystic-brew" && row.scaling?.classId === monk.entry.id)) return [pool];
    return bottle ? [{ ...pool, label: `${pool.label} · ${bottle.flavors.join(" + ")} · ${bottle.hours} h` }] : [];
  });
}
