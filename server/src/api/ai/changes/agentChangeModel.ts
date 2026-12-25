import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";
import type { AgentChangeDB, AgentChangeRow } from "./types.js";

type Row<T> = T & RowDataPacket;
const COLUMNS = "c.id, c.answer_id, c.path, c.kind, c.state, c.added, c.removed";
const ALL_COLUMNS = `${COLUMNS}, c.vault_id, c.before_text, c.after_text, c.after_hash`;

async function insertChange(db: SqlExecutor, change: Omit<AgentChangeDB, "id">): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO core.agent_changes (answer_id, vault_id, path, kind, state, before_text, after_text, after_hash, added, removed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [change.answer_id, change.vault_id, change.path, change.kind, change.state, change.before_text, change.after_text, change.after_hash, change.added, change.removed]);
  return result.insertId;
}

async function updateChange(db: SqlExecutor, { id, ...change }: Omit<AgentChangeDB, "vault_id" | "path">): Promise<void> {
  await db.execute(
    "UPDATE core.agent_changes SET answer_id = ?, kind = ?, state = ?, before_text = ?, after_text = ?, after_hash = ?, added = ?, removed = ? WHERE id = ?",
    [change.answer_id, change.kind, change.state, change.before_text, change.after_text, change.after_hash, change.added, change.removed, id]);
}

async function setState(db: SqlExecutor, id: number, state: AgentChangeDB["state"]): Promise<void> {
  await db.execute("UPDATE core.agent_changes SET state = ? WHERE id = ?", [state, id]);
}

async function deleteChange(db: SqlExecutor, id: number): Promise<void> {
  await db.execute("DELETE FROM core.agent_changes WHERE id = ?", [id]);
}

/** The changes of all answers of a chat, the oldest first. */
async function listChanges(db: SqlExecutor, chatId: string): Promise<AgentChangeRow[]> {
  const [rows] = await db.execute<Row<AgentChangeRow>[]>(
    `SELECT ${COLUMNS} FROM core.agent_changes c JOIN core.agent_messages m ON m.id = c.answer_id
     WHERE m.chat_id = ? ORDER BY c.id`, [chatId]);
  return rows;
}

/** The notes of a chat that an agent had named and nobody has looked at since. */
async function listDrafts(db: SqlExecutor, chatId: string): Promise<AgentChangeDB[]> {
  const [rows] = await db.execute<Row<AgentChangeDB>[]>(
    `SELECT ${ALL_COLUMNS} FROM core.agent_changes c JOIN core.agent_messages m ON m.id = c.answer_id
     WHERE m.chat_id = ? AND c.state = 'draft' ORDER BY c.id`, [chatId]);
  return rows;
}

/** One change of this chat, with its texts. */
async function findChange(db: SqlExecutor, chatId: string, id: number): Promise<AgentChangeDB | null> {
  const [rows] = await db.execute<Row<AgentChangeDB>[]>(
    `SELECT ${ALL_COLUMNS} FROM core.agent_changes c JOIN core.agent_messages m ON m.id = c.answer_id
     WHERE c.id = ? AND m.chat_id = ?`, [id, chatId]);
  return rows[0] ?? null;
}

export default { insertChange, updateChange, setState, deleteChange, listChanges, listDrafts, findChange };
