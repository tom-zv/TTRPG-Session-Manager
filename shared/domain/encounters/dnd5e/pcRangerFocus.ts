import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { linked } from "./combat/applications.js";
import type { EffectsState } from "./combat/effectsState.js";
import { PC_AWARD_MARK } from "./pcAcquire/marks.js";

export interface FocusPrintings { classes: ReadonlySet<number>; relentless?: number; foeSlayer?: number }

/** A revised Ranger, or a class of Azeroth on its progression, holds this feature from its own class at that class level.
 * Matched on the build before its links are hidden. A feature typed in by hand has no award of the class. */
function earned(build: PcBuild, classes: ReadonlySet<number>, featureId: number | undefined, level: number) {
  return featureId !== undefined && build.classes.some(entry => entry.level >= level && entry.origin.catalogId !== undefined
    && classes.has(entry.origin.catalogId) && build.features.some(row => row.classId === entry.id && row.source.catalogId === featureId
      && row.source.applied?.includes(PC_AWARD_MARK + "class:" + entry.id)));
}

export const RELENTLESS_LEVEL = 13;
export const FOE_SLAYER_LEVEL = 20;

/** XPHB p. 123: damage cannot break this character's concentration on Hunter's Mark, from any source and in either printing. */
export const hasRelentlessHunter = (build: PcBuild, printed: FocusPrintings) => earned(build, printed.classes, printed.relentless, RELENTLESS_LEVEL);

/** XPHB p. 123: the damage die of their Hunter's Mark is a d10. */
export const hasFoeSlayer = (build: PcBuild, printed: FocusPrintings) => earned(build, printed.classes, printed.foeSlayer, FOE_SLAYER_LEVEL);

/** Whether all that this combatant concentrates on is a mark it cast itself. A GM's effect of that name has no `cast`,
 * and one that the GM handed over still names its first caster. */
export function holdsOnlyOwnMark(effects: EffectsState | undefined, instanceId: number) {
  const held = effects?.applications.filter(app => app.source === instanceId && app.recipients.some(row => linked(app, row))) ?? [];
  return held.length > 0 && !effects?.manualConcentration.includes(instanceId)
    && held.every(app => app.cast?.name === "huntersMark" && (app.formerSources?.[0] ?? instanceId) === instanceId);
}
