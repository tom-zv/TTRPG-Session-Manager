import type { BuriedTurn } from "shared/domain/encounters/dnd5e/combat/timing.js";
import type { PcMonkGrant } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import type { PcClassId, PcFeatureId, PcInventoryRowId, PcRevisions } from "./types.js";

/** Only on a private review for the bound combatant. Recheck both the sheet and the hit on Apply. */
export interface PcMasteryOfDeath extends PcRevisions {
  threshold: number;
}

export const MONK_BREWS = ["Cinnamon Dragon", "Heavenly Spirit", "Refreshing Dip", "Blue Lightning", "Drunkard's Luck", "Stumbling Monk"] as const;
export type PcBrew = typeof MONK_BREWS[number];
/** At completion of a rest, a beverage can be made even with borrowed supplies. */
export interface PcBrewChoice {
  flavors: PcBrew[];
  supplies: boolean;
  vessel: "bottle" | "flask";
  enhance?: true;
}

/** The player picks a printed option. Its price, die size and effects are always read from the held grants. */
export interface PcMonkCommand {
  kind: "monk";
  action: string;
  option: string;
  choices?: string[];
  target?: string;
  rolls?: number[];
  keepOnes?: true;
  /** When a new grant meets existing temporary HP. Omit to keep the higher amount. */
  temporaryHp?: "keep" | "replace";
  incoming?: number;
}

export type PcMonkDuration = "turn" | "start" | "next" | "targetStart" | "minute" | "tenMinutes" | "untilRest" | "untilLong" | "special";

export interface PcMonkSource {
  grant: PcMonkGrant;
  featureId: PcFeatureId;
}

/** One ongoing choice or per-turn use. Durations follow game turns and rests, never wall time between sessions. */
export interface PcMonkEffect extends PcMonkSource {
  key: string;
  label: string;
  duration: PcMonkDuration;
  rounds?: number;
  /** A minute starts counting at the regular turn of the next round, including off-turn activations. */
  countedRound?: number;
  /** The owner's former positions still count for duration, until ordinary turns resume. */
  buried?: BuriedTurn[];
  /** The play revision that started this casting. A recast has its own clock and saves. */
  castAt?: number;
  /** Matching public application adopted during this casting, or 0 for the manual flag. */
  boardLink?: number;
  /** One DC per unresolved hit, in order. A failed first attempt may be rerolled once. */
  concentrationSaves?: number[];
  failedSave?: number;
  choice?: string;
  amount?: number;
  target?: string;
  rowId?: PcInventoryRowId;
  /** A consumed Mystic Brew. amount holds remaining game hours. */
  flavors?: PcBrew[];
  resistances?: string[];
  locked?: true;
}

export interface PcMonkPlay {
  classId: PcClassId;
  effects: PcMonkEffect[];
  bottle?: PcMonkSource & { flavors: PcBrew[]; hours: 1 | 8; vessel: PcBrewChoice["vessel"] };
  last?: PcMonkSource & { name: string; result: string };
  /** Per-copy daily uses of the Dragonhide Belt and Eldritch Claw Tattoo. */
  untilDawn?: PcInventoryRowId[];
}

export type PcMonkGear =
  | { kind: "wraps" | "belt"; bonus: 1 | 2 | 3 }
  | { kind: "insignia" | "tattoo"; bonus: 1 };
