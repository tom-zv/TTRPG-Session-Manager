import type { PcBuild, PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { pcAvailableLevel, pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";

/** One stop on the Build track (design §4). Finished stops with their answers are a later step. */
export type BuildStop =
  /** Background, species, languages and ability scores; first on the track. */
  | { kind: "origin"; label: string }
  /** Levels below the first record: built before level tracking (D2). */
  | { kind: "untracked"; from: 1; to: number; label: string }
  /** A level taken with a record. */
  | { kind: "recorded"; level: number; classId: PcClassId; label: string }
  /** The next level, when one is available. */
  | { kind: "next"; level: number; label: string };

export type BuildStatus = {
  /** The Origin stop, which the track shows before `stops`. */
  origin: Extract<BuildStop, { kind: "origin" }>;
  /** The level stops, in order. */
  stops: BuildStop[];
  /** The character's total level now. */
  total: number;
  /** A level above the total may be taken now (a grant, XP, or level 1). */
  available: boolean;
  nextLevel?: number;
  /** Open decisions; filled by a later step. */
  open: number;
  /** Off-path marks; filled by a later step. */
  offPath: number;
};

const levelsLabel = (to: number) => `${to === 1 ? "Level 1" : `Levels 1–${to}`} (built before level tracking)`;

/** The stops of a build and what is available, from the stored build and play state alone. */
export function buildStatus(build: PcBuild, play: PcPlayState): BuildStatus {
  const total = pcTotalLevel(build);
  const records = (build.levels ?? []).filter(record => record.level >= 1 && record.level <= total);
  const firstRecorded = records[0]?.level ?? total + 1;
  const names = new Map(build.classes.map(entry => [entry.id, entry.origin.name]));
  const stops: BuildStop[] = [];
  if (firstRecorded > 1) stops.push({ kind: "untracked", from: 1, to: firstRecorded - 1, label: levelsLabel(firstRecorded - 1) });
  for (const record of records) {
    const name = names.get(record.classId);
    stops.push({ kind: "recorded", level: record.level, classId: record.classId, label: `Level ${record.level}${name ? ` · ${name}` : ""}` });
  }
  const available = pcAvailableLevel(build, play) > total;
  const nextLevel = available ? total + 1 : undefined;
  if (nextLevel !== undefined) stops.push({ kind: "next", level: nextLevel, label: `Level ${nextLevel}` });
  const chosen = [build.background?.name, build.species?.name].filter(Boolean).join(" · ");
  const origin = { kind: "origin" as const, label: chosen ? `Origin · ${chosen}` : "Origin" };
  return { origin, stops, total, available, ...(nextLevel !== undefined ? { nextLevel } : {}), open: 0, offPath: 0 };
}
