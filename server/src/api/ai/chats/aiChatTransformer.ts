import type { AiChat, AiChatSummary, AiMessage } from "shared/domain/ai/chat.js";
import { restingState } from "shared/domain/ai/chatUpdates.js";
import { readJsonObjectColumn } from "src/utils/jsonColumn.js";
import type { AgentChatDB, AgentMessageDB } from "./types.js";

/** What the message holds beside its id and role, for the `content` column. */
export function messageContent({ id: _id, role: _role, ...content }: AiMessage): string {
  return JSON.stringify(content);
}

export const chatToSummary = (row: AgentChatDB): AiChatSummary =>
  ({ id: row.id, title: row.title, providerId: row.provider, updatedAt: row.updated_at.toISOString() });

// Only `messageContent` writes these columns, so what is read back has the shape it had.
export const messageFromRow = (row: AgentMessageDB): AiMessage =>
  ({ ...readJsonObjectColumn(row.content), id: row.id, role: row.role }) as AiMessage;

export function chatFromRows(row: AgentChatDB, messages: AiMessage[]): AiChat {
  const { model = null, usage = null } = readJsonObjectColumn(row.details) as Partial<Pick<AiChat, "model" | "usage">>;
  return { ...chatToSummary(row), state: restingState(messages), messages, approvals: [], model, usage };
}
