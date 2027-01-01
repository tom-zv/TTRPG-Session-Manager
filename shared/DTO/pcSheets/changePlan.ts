import type { DnD5eEntityDetails } from "../../domain/encounters/dnd5e/entity.js";
import type { PcAcquireEntity, PcBuild, PcClassId, PcOrigin, PcPlayState } from "./types.js";

/** One earlier answer of a build, replaced or taken back. */
export type PcChange =
  /** `to` undefined clears the subclass. */
  | { kind: "subclass"; classId: PcClassId; to?: PcOrigin }
  /** A recorded level goes to another class of the build. */
  | { kind: "class"; level: number; toClassId: PcClassId }
  | { kind: "species" | "background"; to?: PcOrigin }
  /** Drops the recorded levels `fromLevel` to the total level. */
  | { kind: "removeLevels"; fromLevel: number };

export interface PcChangeRemoval {
  what: "class" | "subclass" | "mastery" | "feature" | "pool" | "spellSource" | "spell" | "abilityIncrease" | "training" | "level" | "lineage" | "attack" | "sense" | "speed" | "defense";
  id?: string;
  label: string;
  /** Why it stays although its origin goes: the player wrote it, changed its text, or nothing says which answer gave it. */
  kept?: "customText" | "custom" | "unattributed";
}

/**
 * The entity fields a change plan writes: those an acquire writes, and the hit point maximum. `hp` is a base: the maximum
 * less the levels taken, at the Constitution held before. The save moves it for the increases taken or given up.
 */
export type PcChangeEntity = PcAcquireEntity & Pick<DnD5eEntityDetails, "hp">;

export interface PcChangeInput {
  build: PcBuild;
  /** The whole stat block: the uses of a removed class keep their last maximum, which reads it. */
  entity: DnD5eEntityDetails;
  play: PcPlayState;
}

export interface PcChangePlan {
  /** The build and entity fields after the removal, before the new option's acquire plan runs. */
  build: PcBuild;
  entity: PcChangeEntity;
  removes: PcChangeRemoval[];
  /** What stays although its origin goes, and the reason a refused change does nothing. */
  keeps: PcChangeRemoval[];
  /** Character levels whose stop shows "Changed by this". */
  touchedLevels: number[];
  /** Play state the change makes meaningless, for the "the sheet says which" line. Not written. */
  drops: { preparedSpellIds: string[]; spentPoolIds: string[] };
}
