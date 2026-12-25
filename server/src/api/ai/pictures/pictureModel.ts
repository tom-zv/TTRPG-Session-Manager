import type { RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";

type Row<T> = T & RowDataPacket;
const marks = (ids: readonly string[]) => ids.map(() => "?").join(", ");

export interface AgentImageDB {
  id: string;
  mime: string;
  name: string;
  data: Buffer;
}

async function insertPicture(db: SqlExecutor, picture: AgentImageDB & { chat_id: string; created_at: Date }): Promise<void> {
  await db.execute("INSERT INTO core.agent_images (id, chat_id, mime, name, data, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [picture.id, picture.chat_id, picture.mime, picture.name, picture.data, picture.created_at]);
}

/** Only one of this chat. */
async function findPicture(db: SqlExecutor, chatId: string, id: string): Promise<AgentImageDB | null> {
  const [rows] = await db.execute<Row<AgentImageDB>[]>(
    "SELECT id, mime, name, data FROM core.agent_images WHERE chat_id = ? AND id = ?", [chatId, id]);
  return rows[0] ?? null;
}

/** Those of the ids that are pictures of this chat, without their bytes. */
async function listNames(db: SqlExecutor, chatId: string, ids: readonly string[]): Promise<Pick<AgentImageDB, "id" | "name">[]> {
  const [rows] = await db.execute<Row<Pick<AgentImageDB, "id" | "name">>[]>(
    `SELECT id, name FROM core.agent_images WHERE chat_id = ? AND id IN (${marks(ids)})`, [chatId, ...ids]);
  return rows;
}

async function markSent(db: SqlExecutor, chatId: string, ids: readonly string[]): Promise<void> {
  await db.execute(`UPDATE core.agent_images SET is_sent = TRUE WHERE chat_id = ? AND id IN (${marks(ids)})`, [chatId, ...ids]);
}

async function deleteUnsent(db: SqlExecutor, before: Date): Promise<void> {
  await db.execute("DELETE FROM core.agent_images WHERE is_sent = FALSE AND created_at < ?", [before]);
}

export default { insertPicture, findPicture, listNames, markSent, deleteUnsent };
