import type { RowDataPacket } from "mysql2/promise";
import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import { winterClass, winterWalker, type WinterPrintings } from "shared/domain/encounters/dnd5e/pcWinterWalker.js";
import type { SqlExecutor } from "src/db.js";
import { huntersMarks } from "./pcRangerMarkModel.js";

const printings: Record<string, keyof WinterPrintings> = {
  "subclass:winter walker|ranger|xphb|frhof": "subclass",
  "subclassFeature:hunter's rime|ranger|xphb|winter walker|frhof|3|frhof": "rime",
  "subclassFeature:frozen haunt|ranger|xphb|winter walker|frhof|15|frhof": "haunt",
};

/** Pass the stored build, before links this viewer cannot read are removed. `marks`: its Hunter's Marks, when already read. */
export async function readWinterWalker(db: SqlExecutor, build: PcBuild | null, marks?: PcSheet["huntersMarks"]) {
  if (!build?.classes.some(entry => entry.level >= 3 && entry.subclass?.catalogId !== undefined)) return undefined;
  const keys = Object.keys(printings);
  const [rows] = await db.execute<(RowDataPacket & { id: number; import_key: string })[]>(
    `SELECT id, import_key FROM dnd5e.pc_catalog_options WHERE import_key IN (${keys.map(() => "?").join(", ")})`, keys);
  const printed: WinterPrintings = {};
  for (const row of rows) printed[printings[row.import_key]] = row.id;
  if (!winterClass(build, printed)) return undefined;
  return winterWalker(build, printed, marks ?? await huntersMarks(db, build) ?? []);
}
