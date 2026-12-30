import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { hasRelentlessHunter, holdsOnlyOwnMark, RELENTLESS_LEVEL } from "shared/domain/encounters/dnd5e/pcRangerFocus.js";
import { readPcCombatSheets, readRangerPrintings } from "src/api/pcSheets/pcSheetModel.js";
import type { SqlExecutor } from "src/db.js";

/** The combatants whose Hunter's Mark damage cannot end, by the sheets bound to this board. On a board without a cast mark it
 * reads nothing. For a hit, call it under the encounter's locks. For a preview, in its read snapshot. */
export async function readRelentlessHunters(db: SqlExecutor, board: DnD5eEncounterState): Promise<ReadonlySet<number>> {
  const holders = board.phase !== "running" ? [] : board.entityStates.filter(row => holdsOnlyOwnMark(board.effects, row.instanceId));
  const sheets = await readPcCombatSheets(db, [...new Set(holders.map(row => row.templateId))]);
  const able = holders.flatMap(({ instanceId, templateId }) => {
    const { build, binding } = sheets.get(templateId) ?? {};
    return build?.classes.some(entry => entry.level >= RELENTLESS_LEVEL) && binding?.encounterId === board.id
      && binding.instanceId === instanceId ? [{ instanceId, build }] : [];
  });
  if (!able.length) return new Set();
  const printed = await readRangerPrintings(db);
  return new Set(able.filter(({ build }) => hasRelentlessHunter(build, printed)).map(row => row.instanceId));
}
