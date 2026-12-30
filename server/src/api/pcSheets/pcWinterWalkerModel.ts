import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import { winterClass, winterWalker } from "shared/domain/encounters/dnd5e/pcWinterWalker.js";
import type { SqlExecutor } from "src/db.js";
import { huntersMarks } from "./pcRangerMarkModel.js";
import { readRangerPrintings } from "./pcSheetModel.js";

/** Pass the stored build, before links this viewer cannot read are removed. `marks`: its Hunter's Marks, when already read. */
export async function readWinterWalker(db: SqlExecutor, build: PcBuild | null, marks?: PcSheet["huntersMarks"]) {
  if (!build?.classes.some(entry => entry.level >= 3 && entry.subclass?.catalogId !== undefined)) return undefined;
  const printed = await readRangerPrintings(db);
  if (!winterClass(build, printed)) return undefined;
  return winterWalker(build, printed, marks ?? await huntersMarks(db, build) ?? []);
}
