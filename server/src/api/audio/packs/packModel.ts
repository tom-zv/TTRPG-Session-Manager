import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { PackRole } from "shared/audio/packs.js";
import type { SqlExecutor } from "src/db.js";
import type { CollectionDB } from "../types.js";

export interface PackRow extends RowDataPacket {
  id: number;
  name: string;
  role: PackRole;
  saved_name: string;
  collection_id: number | null;
  collection_name: string | null;
  collection_type: PackRole | null;
}

export async function readPacks(db: SqlExecutor, id?: number): Promise<PackRow[]> {
  const [rows] = await db.execute<PackRow[]>(
    `SELECT p.id, p.name, s.role, s.saved_name, s.collection_id,
            c.name AS collection_name, c.type AS collection_type
       FROM audio_packs p
       JOIN audio_pack_slots s ON s.pack_id = p.id
       LEFT JOIN collections c ON c.id = s.collection_id
      WHERE NOT EXISTS (SELECT 1 FROM audio_pack_collections old WHERE old.pack_id = p.id)
        ${id === undefined ? "" : "AND p.id = ?"}
      ORDER BY p.name, p.id`,
    id === undefined ? [] : [id],
  );
  return rows;
}

type Target = Pick<CollectionDB, "id" | "type" | "name">;

export async function lockCollection(db: SqlExecutor, id: number): Promise<Target | null> {
  const [rows] = await db.execute<(RowDataPacket & Target)[]>(
    "SELECT id, type, name FROM collections WHERE id = ? FOR SHARE", [id],
  );
  return rows[0] ?? null;
}

export async function insertPack(db: SqlExecutor, name: string): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>("INSERT INTO audio_packs (name) VALUES (?)", [name]);
  return result.insertId;
}

export async function insertSlots(db: SqlExecutor, packId: number, targets: Target[]): Promise<void> {
  await db.execute(
    `INSERT INTO audio_pack_slots (pack_id, role, collection_id, saved_name)
     VALUES ${targets.map(() => "(?, ?, ?, ?)").join(", ")}`,
    targets.flatMap(target => [packId, target.type, target.id, target.name]),
  );
}

export async function lockPack(db: SqlExecutor, id: number): Promise<boolean> {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT id FROM audio_packs WHERE id = ? FOR UPDATE", [id]);
  return rows.length > 0;
}

export async function deletePack(db: SqlExecutor, id: number): Promise<void> {
  await db.execute("DELETE FROM audio_packs WHERE id = ?", [id]);
}

export default { readPacks, lockCollection, insertPack, insertSlots, lockPack, deletePack };
