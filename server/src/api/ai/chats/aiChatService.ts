import { randomUUID } from "node:crypto";
import type { AiProvidersDTO } from "shared/DTO/ai/chats.js";
import type { AiAreaId, AiChatSnapshot, AiChatStatus, AiChatSummary, AiModelChoice, AiModelRef, AiUserMessage } from "shared/domain/ai/chat.js";
import { getArea } from "src/ai/areas/areas.js";
import { describeFailure, describeProviders, getRuntime, isProviderId, newChatProvider } from "src/ai/providers.js";
import { ConflictError, HttpError, NotFoundError } from "src/api/HttpErrors.js";
import { corePool } from "src/db.js";
import { readCatalog, settled } from "../catalog/catalogStore.js";
import { removeOldPictures } from "../pictures/pictureService.js";
import { readFavorites, readLastChoice, readLastProvider, writeFavorites, writeLastChoice, writeLastProvider } from "../catalog/choiceService.js";
import type { AiCaller } from "../lock/aiLockService.js";
import aiChatModel from "./aiChatModel.js";
import { chatToSummary, rowToStatus } from "./aiChatTransformer.js";
import { applyToChat, findLiveStatus, forgetDeleted, getLiveChat, publishStatus, storeDetails, takeSnapshot, writeInOrder, type LiveChat } from "./liveChats.js";
import { isUnasked, type Wishes } from "./messageSetup.js";
import { startTurn } from "./turns.js";

/** One whose first message failed can still be open in a tab, with its words. */
const EMPTY_CHAT_LIFE_MS = 30 * 24 * 60 * 60_000;
const STOPPED_AGENT_ACTIVE = "The stopped agent can still change notes. Stop its other answers or wait for them, then delete this chat.";

async function listChats(userId: number, area: AiAreaId): Promise<AiChatSummary[]> {
  return (await aiChatModel.listChats(corePool, userId, area)).map(chatToSummary);
}

async function removeEmptyChats(userId: number, before: Date): Promise<void> {
  for (const id of await aiChatModel.listEmptyChats(corePool, userId, before)) {
    const live = await getLiveChat(id, userId).catch((error: unknown) => {
      if (error instanceof NotFoundError) return null;
      throw error;
    });
    if (live && !live.turn && live.comparisons.size === 0 && live.chat.title === null) await removeChat(live);
  }
}

async function createChat(userId: number, area: AiAreaId, wanted?: string): Promise<AiChatSnapshot> {
  const now = new Date();
  const id = randomUUID();
  await removeEmptyChats(userId, new Date(now.getTime() - EMPTY_CHAT_LIFE_MS));
  await removeOldPictures(now);
  const providerId = newChatProvider(wanted ?? await readLastProvider(userId)).id;
  await aiChatModel.insertChat(corePool, { id, user_id: userId, area, provider: providerId, created_at: now });
  const choice = await readLastChoice(userId, providerId);
  if (choice) await aiChatModel.setDetails(corePool, id, JSON.stringify({ choice }));
  const live = await getLiveChat(id, userId);
  publishStatus(live);
  return takeSnapshot(live);
}

async function listStatuses(userId: number, area: AiAreaId): Promise<AiChatStatus[]> {
  const rows = await aiChatModel.listAllChats(corePool, userId, area);
  return rows.map(row => findLiveStatus(row.id) ?? rowToStatus(row));
}

async function renameChat(userId: number, chatId: string, title: string): Promise<void> {
  const live = await getLiveChat(chatId, userId);
  await aiChatModel.renameChat(corePool, chatId, title);
  applyToChat(live, { type: "title", title });
}

/** Refused while it answers or a stopped agent can still change notes. A word of the agent that comes later finds no chat. */
async function deleteChat(userId: number, chatId: string): Promise<void> {
  for (;;) {
    const live = await getLiveChat(chatId, userId);
    if (live.turn) throw new ConflictError("Stop the answer first");
    const comparisons = [...live.comparisons];
    if (comparisons.some(({ isQuiet }) => !isQuiet)) throw new ConflictError(STOPPED_AGENT_ACTIVE);
    if (comparisons.length > 0) {
      await Promise.all(comparisons.map(({ done }) => done));
      continue;
    }
    if (live.isDeleted) throw new NotFoundError("Chat not found");
    await removeChat(live);
    return;
  }
}

async function removeChat(live: LiveChat): Promise<void> {
  live.isDeleted = true;
  try {
    await aiChatModel.deleteChat(corePool, live.chat.id);
  } catch (error) {
    live.isDeleted = false;
    throw error;
  }
  forgetDeleted(live);
}

const readChat = async (userId: number, chatId: string): Promise<AiChatSnapshot> => takeSnapshot(await getLiveChat(chatId, userId));

async function getProviders(userId: number): Promise<AiProvidersDTO> {
  const providers = await Promise.all(describeProviders().map(async state => {
    const { models, commands, takesPictures } = await readCatalog(state.id);
    return { ...state, models, commands, takesPictures, choice: await readLastChoice(userId, state.id) };
  }));
  return { providers, favorites: await readFavorites(userId), newChatProviderId: newChatProvider(await readLastProvider(userId)).id };
}

/** Asks the program what it offers now. It starts for this. */
async function refreshProvider(userId: number, providerId: string, area: AiAreaId): Promise<AiProvidersDTO> {
  if (!isProviderId(providerId)) throw new NotFoundError("Unknown agent");
  try {
    await getRuntime(providerId).discover({ folder: await getArea(area).folder(), instructions: [] });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const { title, message } = describeFailure(providerId, error);
    throw new HttpError(502, `${title}. ${message}`);
  }
  await settled(providerId);
  return getProviders(userId);
}

/**
 * What this chat answers with from the next message on. It is also what a new chat starts with. Another
 * provider only waits with the chat: nothing is started or written into it before that message.
 */
async function chooseModel(userId: number, chatId: string, choice: AiModelChoice, wanted?: string): Promise<void> {
  const live = await getLiveChat(chatId, userId);
  if (live.turn) throw new ConflictError("The model can be changed when the answer is over");
  const providerId = wanted ?? live.chat.providerId;
  if (!isProviderId(providerId)) throw new NotFoundError("Unknown agent");
  if (providerId !== live.chat.providerId) applyToChat(live, { type: "next", next: { providerId, choice } });
  else {
    if (live.chat.next) applyToChat(live, { type: "next", next: null });
    applyToChat(live, { type: "choice", choice });
  }
  live.isAgentNamed = false;
  const isForNewChats = isUnasked(live);
  await storeDetails(live);
  // Of two quick picks the later one counts here too.
  await writeInOrder(live, async () => {
    await writeLastChoice(userId, providerId, choice);
    if (isForNewChats) await writeLastProvider(userId, providerId);
  });
}

async function chooseForNewChats(userId: number, providerId: string, choice: AiModelChoice): Promise<void> {
  if (!isProviderId(providerId)) throw new NotFoundError("Unknown agent");
  await writeLastChoice(userId, providerId, choice);
  await writeLastProvider(userId, providerId);
}

const setFavorites = (userId: number, favorites: AiModelRef[]): Promise<void> => writeFavorites(userId, favorites);

async function sendPrompt(caller: AiCaller, chatId: string, message: AiUserMessage, pictureIds: readonly string[], wishes: Wishes): Promise<void> {
  const used = await startTurn(await getLiveChat(chatId, caller.user.id), message, caller.sessionToken, pictureIds, wishes);
  // The message is on its way: a preference that cannot be written does not fail it.
  if (used) await writeLastProvider(caller.user.id, used).catch(() => { console.error("The AI agent used last could not be stored"); });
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

export default { getProviders, refreshProvider, chooseModel, chooseForNewChats, setFavorites, listChats, listStatuses, renameChat, deleteChat, createChat, readChat, sendPrompt, stopAnswer, answerApproval, watchChat };
