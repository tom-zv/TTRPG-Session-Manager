import type { PcMonkGrant } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import type { PcClassId, PcFeatureId } from "./types.js";

export const MONK_BREWS = ["Cinnamon Dragon", "Heavenly Spirit", "Refreshing Dip", "Blue Lightning", "Drunkard's Luck", "Stumbling Monk"] as const;
export type PcBrew = typeof MONK_BREWS[number];
/** At completion of a rest, a beverage can be made even with borrowed supplies. */
export interface PcBrewChoice {
  flavors: PcBrew[];
  supplies: boolean;
  enhance?: true;
}

export interface PcMonkPlay {
  classId: PcClassId;
  /** The pint made at the last rest. Its counter says whether it was drunk. */
  bottle?: { grant: PcMonkGrant; featureId: PcFeatureId; flavors: PcBrew[]; hours: 1 | 8 };
}

export type PcMonkGear =
  | { kind: "wraps" | "belt"; bonus: 1 | 2 | 3 }
  | { kind: "insignia" | "tattoo"; bonus: 1 };
