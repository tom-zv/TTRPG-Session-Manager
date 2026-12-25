import type { RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";
import type { AgentChatDB, AgentMessageDB } from "./types.js";

type Row<T> = T & RowDataPacket;
const CHAT_COLUMNS = "id, user_id, area, title, provider, provider_session_id, details, created_at, updated_at";
const LISTED_CHATS = 500;

async function insertChat(db: SqlExecutor, chat: Pick<AgentChatDB, "id" | "user_id" | "area" | "provider" | "created_at">): Promise<void> {
  await db.execute(
    "INSERT INTO core.agent_chats (id, user_id, area, provider, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    [chat.id, chat.user_id, chat.area, chat.provider, chat.created_at, chat.created_at]);
}

async function findChat(db: SqlExecutor, id: string): Promise<AgentChatDB | null> {
  const [rows] = await db.execute<Row<AgentChatDB>[]>(`SELECT ${CHAT_COLUMNS} FROM core.agent_chats WHERE id = ?`, [id]);
  return rows[0] ?? null;
}

/** The chats with a message or a name, the last used first. */
async function listChats(db: SqlExecutor, userId: number, area: string): Promise<AgentChatDB[]> {
  const [rows] = await db.execute<Row<AgentChatDB>[]>(
    `SELECT ${CHAT_COLUMNS} FROM core.agent_chats WHERE user_id = ? AND area = ? AND title IS NOT NULL
     ORDER BY updated_at DESC, id LIMIT ${LISTED_CHATS}`, [userId, area]);
  return rows;
}

/** Every chat of the area, also the empty ones. */
async function listAllChats(db: SqlExecutor, userId: number, area: string): Promise<AgentChatDB[]> {
  const [rows] = await db.execute<Row<AgentChatDB>[]>(
    `SELECT ${CHAT_COLUMNS} FROM core.agent_chats WHERE user_id = ? AND area = ? ORDER BY updated_at DESC, id LIMIT ${LISTED_CHATS}`, [userId, area]);
  return rows;
}

/** The user's chats that never got a message or a name. */
async function listEmptyChats(db: SqlExecutor, userId: number, before: Date): Promise<string[]> {
  const [rows] = await db.execute<Row<{ id: string }>[]>("SELECT id FROM core.agent_chats WHERE user_id = ? AND title IS NULL AND created_at < ?", [userId, before]);
  return rows.map(({ id }) => id);
}

/** Of a prompt: a chat that has a name keeps it. */
async function touchChat(db: SqlExecutor, id: string, title: string, now: Date): Promise<void> {
  await db.execute("UPDATE core.agent_chats SET title = COALESCE(title, ?), updated_at = ? WHERE id = ?", [title, now, id]);
}

/** Given by hand. It does not count as use. */
async function renameChat(db: SqlExecutor, id: string, title: string): Promise<void> {
  await db.execute("UPDATE core.agent_chats SET title = ? WHERE id = ?", [title, id]);
}

/** Its messages, changes and pictures go with it. */
async function deleteChat(db: SqlExecutor, id: string): Promise<void> {
  await db.execute("DELETE FROM core.agent_chats WHERE id = ?", [id]);
}

async function setSession(db: SqlExecutor, id: string, providerSessionId: string | null): Promise<void> {
  await db.execute("UPDATE core.agent_chats SET provider_session_id = ? WHERE id = ?", [providerSessionId, id]);
}

/** The chat goes to another agent, which has no session of it yet. */
async function setProvider(db: SqlExecutor, id: string, provider: string): Promise<void> {
  await db.execute("UPDATE core.agent_chats SET provider = ?, provider_session_id = NULL WHERE id = ?", [provider, id]);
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
  insertChat, findChat, listChats, listAllChats, listEmptyChats, touchChat, renameChat, deleteChat, setSession, setProvider, setDetails, listMessages, insertMessage, setMessageContent,
};
