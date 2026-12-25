import type { RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";
import type { AgentChatDB, AgentMessageDB } from "./types.js";

type Row<T> = T & RowDataPacket;
const CHAT_COLUMNS = "id, user_id, area, title, provider, provider_session_id, details, created_at, updated_at";
/** Shown on an empty chat. */
const RECENT_CHATS = 30;

async function insertChat(db: SqlExecutor, chat: Pick<AgentChatDB, "id" | "user_id" | "area" | "provider" | "created_at">): Promise<void> {
  await db.execute(
    "INSERT INTO core.agent_chats (id, user_id, area, provider, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    [chat.id, chat.user_id, chat.area, chat.provider, chat.created_at, chat.created_at]);
}

async function findChat(db: SqlExecutor, id: string): Promise<AgentChatDB | null> {
  const [rows] = await db.execute<Row<AgentChatDB>[]>(`SELECT ${CHAT_COLUMNS} FROM core.agent_chats WHERE id = ?`, [id]);
  return rows[0] ?? null;
}

/** The chats with a message in them, the last used first. */
async function listChats(db: SqlExecutor, userId: number, area: string): Promise<AgentChatDB[]> {
  const [rows] = await db.execute<Row<AgentChatDB>[]>(
    `SELECT ${CHAT_COLUMNS} FROM core.agent_chats WHERE user_id = ? AND area = ? AND title IS NOT NULL
     ORDER BY updated_at DESC, id LIMIT ${RECENT_CHATS}`, [userId, area]);
  return rows;
}

/** Removes the user's chats that never got a message. */
async function deleteEmptyChats(db: SqlExecutor, userId: number, before: Date): Promise<void> {
  await db.execute("DELETE FROM core.agent_chats WHERE user_id = ? AND title IS NULL AND created_at < ?", [userId, before]);
}

async function setTitle(db: SqlExecutor, id: string, title: string, now: Date): Promise<void> {
  await db.execute("UPDATE core.agent_chats SET title = ?, updated_at = ? WHERE id = ?", [title, now, id]);
}

async function setSession(db: SqlExecutor, id: string, providerSessionId: string | null): Promise<void> {
  await db.execute("UPDATE core.agent_chats SET provider_session_id = ? WHERE id = ?", [providerSessionId, id]);
}

async function setDetails(db: SqlExecutor, id: string, details: string): Promise<void> {
  await db.execute("UPDATE core.agent_chats SET details = ? WHERE id = ?", [details, id]);
}

async function listMessages(db: SqlExecutor, chatId: string): Promise<AgentMessageDB[]> {
  const [rows] = await db.execute<Row<AgentMessageDB>[]>(
    "SELECT position, id, role, content FROM core.agent_messages WHERE chat_id = ? ORDER BY position", [chatId]);
  return rows;
}

async function insertMessage(db: SqlExecutor, chatId: string, message: Omit<AgentMessageDB, "content"> & { content: string }): Promise<void> {
  await db.execute("INSERT INTO core.agent_messages (chat_id, position, id, role, content) VALUES (?, ?, ?, ?, ?)",
    [chatId, message.position, message.id, message.role, message.content]);
}

async function setMessageContent(db: SqlExecutor, id: string, content: string): Promise<void> {
  await db.execute("UPDATE core.agent_messages SET content = ? WHERE id = ?", [content, id]);
}

export default {
  insertChat, findChat, listChats, deleteEmptyChats, setTitle, setSession, setDetails, listMessages, insertMessage, setMessageContent,
};
