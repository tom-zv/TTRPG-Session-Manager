import type { AiChat, AiChatStatus, AiChatSummary, AiMessage } from "shared/domain/ai/chat.js";
import { restingState } from "shared/domain/ai/chatUpdates.js";
import { readJsonObjectColumn } from "src/utils/jsonColumn.js";
import type { AgentChatDB, AgentMessageDB } from "./types.js";

/** What the message holds beside its id and role, for the `content` column. The changed notes have a table of their own. */
export function messageContent({ id: _id, role: _role, ...content }: AiMessage): string {
  return JSON.stringify("changes" in content ? { ...content, changes: undefined } : content);
}

export const chatToSummary = (row: AgentChatDB): AiChatSummary =>
  ({ id: row.id, title: row.title, providerId: row.provider, updatedAt: row.updated_at.toISOString() });

/** What `details` holds. */
export interface ChatDetails {
  model?: AiChat["model"];
  usage?: AiChat["usage"];
  choice?: AiChat["choice"];
  profile?: AiChat["profile"];
  wantedModel?: AiChat["wantedModel"];
  next?: AiChat["next"];
  /** A profile or prompt named its agent, and the GM picked none in it since. */
  isAgentNamed?: boolean;
  /** The last answer failed. */
  failed?: boolean;
}

export const readDetails = (row: AgentChatDB): ChatDetails => readJsonObjectColumn(row.details) as ChatDetails;

export const chatDetails = ({ model, usage, choice, profile, wantedModel, next, state }: AiChat, isAgentNamed: boolean): string =>
  JSON.stringify({ model, usage, choice, profile, wantedModel, next, ...(isAgentNamed && { isAgentNamed }), failed: state === "failed" } satisfies ChatDetails);

/** Of a chat that is not in memory: nobody works on it. */
export const rowToStatus = (row: AgentChatDB): AiChatStatus =>
  ({ id: row.id, title: row.title, providerId: row.provider, state: readDetails(row).failed ? "failed" : "idle" });

// Only `messageContent` writes these columns, so what is read back has the shape it had.
export const messageFromRow = (row: AgentMessageDB): AiMessage =>
  ({ ...readJsonObjectColumn(row.content), id: row.id, role: row.role }) as AiMessage;

export function chatFromRows(row: AgentChatDB, messages: AiMessage[]): AiChat {
  const { model = null, usage = null, choice = null, profile, wantedModel, next } = readDetails(row);
  return { ...chatToSummary(row), state: restingState(messages), messages, approvals: [], model, choice, usage, ...(profile && { profile }), ...(wantedModel && { wantedModel }), ...(next && { next }) };
}
