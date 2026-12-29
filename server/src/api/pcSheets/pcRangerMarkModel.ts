import type { RowDataPacket } from "mysql2/promise";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { markCopies, type MarkPrinting } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import type { SqlExecutor } from "src/db.js";

const printings: Record<string, MarkPrinting> = { "hunter's mark|xphb": "revised", "hunter's mark|phb": "older" };

/** The official printings by their import identity, also when renamed or hidden. */
async function readMarkPrintings(db: SqlExecutor): Promise<Map<number, MarkPrinting>> {
  const keys = Object.keys(printings);
  const [rows] = await db.execute<(RowDataPacket & { id: number; import_key: string })[]>(
    `SELECT id, import_key FROM dnd5e.spells WHERE import_key IN (${keys.map(() => "?").join(", ")})`, keys);
  return new Map(rows.map(row => [row.id, printings[row.import_key]]));
}

/** Pass the locked build, before links this viewer cannot read are removed. */
export async function huntersMarks(connection: SqlExecutor, build: PcBuild | null) {
  if (!build?.spellSources.some(source => source.spells.some(spell => spell.spellId !== undefined))) return undefined;
  const copies = markCopies(build, await readMarkPrintings(connection));
  return copies.length ? copies : undefined;
}
