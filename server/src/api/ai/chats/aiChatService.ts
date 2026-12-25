import { randomUUID } from "node:crypto";
import type { AiAreaId, AiChatSnapshot, AiChatSummary, AiUserMessage } from "shared/domain/ai/chat.js";
import { defaultProvider, getRuntime } from "src/ai/providers.js";
import { ConflictError } from "src/api/HttpErrors.js";
import { corePool } from "src/db.js";
import type { AiCaller } from "../lock/aiLockService.js";
import aiChatModel from "./aiChatModel.js";
import { chatToSummary } from "./aiChatTransformer.js";
import { applyToChat, getLiveChat, takeSnapshot, type LiveChat } from "./liveChats.js";
import { startTurn } from "./turns.js";

const EMPTY_CHAT_LIFE_MS = 24 * 60 * 60_000;

async function listChats(userId: number, area: AiAreaId): Promise<AiChatSummary[]> {
  return (await aiChatModel.listChats(corePool, userId, area)).map(chatToSummary);
}

async function createChat(userId: number, area: AiAreaId): Promise<AiChatSnapshot> {
  const now = new Date();
  const id = randomUUID();
  await aiChatModel.deleteEmptyChats(corePool, userId, new Date(now.getTime() - EMPTY_CHAT_LIFE_MS));
  await aiChatModel.insertChat(corePool, { id, user_id: userId, area, provider: defaultProvider().id, created_at: now });
  return takeSnapshot(await getLiveChat(id, userId));
}

const readChat = async (userId: number, chatId: string): Promise<AiChatSnapshot> => takeSnapshot(await getLiveChat(chatId, userId));

async function sendPrompt(caller: AiCaller, chatId: string, message: AiUserMessage): Promise<void> {
  await startTurn(await getLiveChat(chatId, caller.user.id), message, caller.sessionToken);
}

/** Stops this answer. One that has ended by itself meanwhile is as good as stopped. */
async function stopAnswer(userId: number, chatId: string, answerId: string): Promise<void> {
  const { turn } = await getLiveChat(chatId, userId);
  if (turn?.answerId === answerId) turn.stop();
}

async function answerApproval(userId: number, chatId: string, approvalId: string, choiceId: string): Promise<void> {
  const live: LiveChat = await getLiveChat(chatId, userId);
  const isOpen = live.turn && live.chat.approvals.some(({ id, choices }) => id === approvalId && choices.some(choice => choice.id === choiceId));
  // The session is known from the first thing the agent said, and a question is one.
  if (!isOpen || !live.sessionId || !getRuntime(live.chat.providerId).answer(live.sessionId, approvalId, choiceId)) {
    throw new ConflictError("This was answered already, or the answer has ended");
  }
  applyToChat(live, { type: "answered", approvalId });
}

/** The chat to follow. `join` runs in the same moment as the snapshot is taken, so no update is missed or told twice. */
async function watchChat(userId: number, chatId: string): Promise<(join: () => void) => AiChatSnapshot> {
  const live = await getLiveChat(chatId, userId);
  return join => {
    join();
    return takeSnapshot(live);
  };
}

export default { listChats, createChat, readChat, sendPrompt, stopAnswer, answerApproval, watchChat };
