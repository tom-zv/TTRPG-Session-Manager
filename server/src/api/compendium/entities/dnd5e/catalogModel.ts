import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { CreatureCatalog } from "shared/domain/encounters/dnd5e/catalog.js";
import type { SqlExecutor } from "src/db.js";

/** The caller holds the scoped template lock. Undefined keeps the current upload. */
export async function saveCatalog(db: PoolConnection, id: number, catalog: CreatureCatalog, png?: Buffer | null) {
  if (png === undefined) {
    await db.execute("UPDATE dnd5e.entities SET catalog = ? WHERE id = ?", [JSON.stringify(catalog), id]);
  } else {
    await db.execute("UPDATE dnd5e.entities SET catalog = ?, icon_png = ? WHERE id = ?", [JSON.stringify(catalog), png, id]);
  }
}

export async function readUpload(db: SqlExecutor, key: string): Promise<Buffer | undefined> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT icon_png FROM dnd5e.entities WHERE catalog->>'$.icon.value' = ? AND deleted_at IS NULL LIMIT 1", [key]);
  return rows[0]?.icon_png;
}
