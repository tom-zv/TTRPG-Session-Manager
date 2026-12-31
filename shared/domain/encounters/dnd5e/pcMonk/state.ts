import type { PcMonkPlay } from "shared/DTO/pcSheets/monk.js";
import type { PcBuild, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { pcMonk, type PcMonk } from "./grants.js";

const kept = (monk: PcMonk, { classId, bottle }: PcMonkPlay) =>
  classId === monk.entry.id && (!bottle || monk.features.get(bottle.grant)?.id === bottle.featureId);

/** Class, subclass and level undo retire a stored pint. A newly taken copy never inherits an old one. */
export function monkState(monk: PcMonk, { monk: state }: PcPlayState): PcMonkPlay {
  return { classId: monk.entry.id, ...(state?.bottle && kept(monk, state) && { bottle: state.bottle }) };
}

export function reconcileMonk(build: PcBuild, play: PcPlayState): PcPlayState {
  if (!play.monk) return play;
  const monk = pcMonk(build);
  if (monk && kept(monk, play.monk)) return play;
  const changed = { ...play };
  if (monk) changed.monk = monkState(monk, play);
  else delete changed.monk;
  return changed;
}
