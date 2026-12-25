import { randomUUID } from "node:crypto";
import type { AiAreaId, AiChat, AiChatSnapshot, AiChatStatus, AiChatUpdate, AiMessage, AiNumberedUpdate } from "shared/domain/ai/chat.js";
import { applyAiUpdate, endAnswer, restingState, runningAnswer } from "shared/domain/ai/chatUpdates.js";
import { NotFoundError } from "src/api/HttpErrors.js";
import { corePool } from "src/db.js";
import { readChanges, settleDrafts } from "../changes/changeStore.js";
import aiChatModel from "./aiChatModel.js";
import { chatDetails, chatFromRows, messageContent, messageFromRow, readDetails } from "./aiChatTransformer.js";

/** A turn from its claim to its end. */
export interface Turn {
  /** The user's message, made by the client. */
  promptId: string;
  answerId: string;
  /** Settles once both messages are stored. The same prompt sent again waits for it too. */
  accepted: Promise<void>;
  /** Who started it, and how long the AI was open to them when it was last looked up. */
  sessionToken: string;
  unlockedUntil: Date;
  isStopped: boolean;
  /** Set when it ended by a stop: settles once the agent, which can ignore one, does nothing more for it. */
  quiet: Promise<void> | null;
  /** Resolves on a stop. */
  stopped: Promise<void>;
  stop: () => void;
  /** Settles when all of it is stored. Never rejects. */
  done: Promise<void>;
}

/** An unfinished last comparison of the notes after a stopped turn. */
export interface LastComparison {
  /** Whether the stopped agent can no longer act for that turn. */
  readonly isQuiet: boolean;
  /** Settles after the comparison and its cleanup. Never rejects. */
  readonly done: Promise<void>;
}

/** A chat in memory, the only copy that changes. The database follows it. */
export interface LiveChat {
  chat: AiChat;
  readonly userId: number;
  readonly area: AiAreaId;
  /** The provider's session that has this conversation. */
  sessionId: string | null;
  readonly run: string;
  number: number;
  lastPosition: number;
  turn: Turn | null;
  /** Unfinished last comparisons of stopped turns, until their agents quieten down and the notes are compared. */
  readonly comparisons: Set<LastComparison>;
  /** A profile or prompt named its agent. Messages in it say nothing of which agent the GM uses. */
  isAgentNamed: boolean;
  /** How many writes are under way. Until they are done the database is behind. */
  storing: number;
  /** Settles after the last write that has to keep its order. Never rejects. */
  written: Promise<void>;
  /** It is being deleted: nothing more is told of it. */
  isDeleted: boolean;
}

const MAX_RESTING = 20;
const chats = new Map<string, Promise<LiveChat>>();
const loaded = new Map<string, LiveChat>();

/** Who tells the browsers: of the shown chat every update, of every chat its state and name. */
export interface ChatPublisher {
  update: (update: AiNumberedUpdate) => void;
  status: (userId: number, area: AiAreaId, status: AiChatStatus) => void;
  gone: (userId: number, area: AiAreaId, chatId: string) => void;
}
let publisher: ChatPublisher = { update: () => {}, status: () => {}, gone: () => {} };
export const setChatPublisher = (next: ChatPublisher): void => { publisher = next; };

export const liveStatus = ({ chat: { id, title, providerId, state } }: LiveChat): AiChatStatus => ({ id, title, providerId, state });
export const publishStatus = (live: LiveChat): void => publisher.status(live.userId, live.area, liveStatus(live));
/** The state of a chat that is in memory, or undefined. */
export const findLiveStatus = (chatId: string): AiChatStatus | undefined => {
  const live = loaded.get(chatId);
  return live && liveStatus(live);
};

async function load(id: string): Promise<LiveChat> {
  const row = await aiChatModel.findChat(corePool, id);
  if (!row) throw new NotFoundError("Chat not found");
  const rows = await aiChatModel.listMessages(corePool, id);
  const chat = chatFromRows(row, rows.map(messageFromRow));
  // The server ended in the middle of this answer.
  const answer = runningAnswer(chat.messages);
  if (answer) {
    // What it wrote after the last look at the notes is not known.
    const ended = { ...endAnswer(answer, { outcome: "interrupted" }), isMissingChanges: true };
    chat.messages = [...chat.messages.slice(0, -1), ended];
    chat.state = restingState(chat.messages);
    await aiChatModel.setMessageContent(corePool, ended.id, messageContent(ended));
  }
  await settleDrafts(id);
  const changes = await readChanges(id);
  chat.messages = chat.messages.map(message => (changes.has(message.id) ? { ...message, changes: changes.get(message.id) } as AiMessage : message));
  return {
    chat, userId: row.user_id, area: row.area as AiAreaId, sessionId: row.provider_session_id,
    run: randomUUID(), number: 0, lastPosition: rows.at(-1)?.position ?? 0, turn: null, comparisons: new Set(),
    isAgentNamed: readDetails(row).isAgentNamed === true, storing: 0, written: Promise.resolve(), isDeleted: false,
  };
}

/** Lets go of the chats used longest ago. A browser that still watches one asks for a new snapshot when it changes. */
function forgetResting(): void {
  for (const [id, live] of loaded) {
    if (loaded.size <= MAX_RESTING) return;
    if (live.turn || live.storing > 0 || live.comparisons.size > 0) continue;
    loaded.delete(id);
    chats.delete(id);
  }
}

/** The user's chat; a 404 for one of another user, as for one that does not exist. */
export async function getLiveChat(id: string, userId: number): Promise<LiveChat> {
  let loading = chats.get(id);
  if (!loading) {
    loading = load(id);
    chats.set(id, loading);
    loading.then(live => { loaded.set(id, live); }, () => { chats.delete(id); });
  }
  const live = await loading;
  if (live.userId !== userId || live.isDeleted) throw new NotFoundError("Chat not found");
  // It was let go while this waited: another copy may exist by now.
  if (chats.get(id) !== loading) return getLiveChat(id, userId);
  loaded.delete(id);
  loaded.set(id, live);
  forgetResting();
  return live;
}

/** Changes the chat and tells who watches. Both happen before anything else runs, so a snapshot and the updates after it fit. */
export function applyToChat(live: LiveChat, update: AiChatUpdate): void {
  if (live.isDeleted) return;
  const { state, title, providerId } = live.chat;
  live.chat = applyAiUpdate(live.chat, update);
  live.number += 1;
  publisher.update({ chatId: live.chat.id, run: live.run, number: live.number, update });
  if (live.chat.state !== state || live.chat.title !== title || live.chat.providerId !== providerId) publishStatus(live);
}

/** Runs a write of this chat after those before it, so that an older one never lands on a newer. The chat stays in memory until then. */
export function writeInOrder<T>(live: LiveChat, write: () => Promise<T>): Promise<T> {
  live.storing += 1;
  const result = live.written.then(write).finally(() => { live.storing -= 1; });
  live.written = result.then(() => {}, () => {});
  return result;
}

/** Stores the chat's details as they are when it is their turn. */
export const storeDetails = (live: LiveChat): Promise<void> =>
  writeInOrder(live, () => aiChatModel.setDetails(corePool, live.chat.id, chatDetails(live.chat, live.isAgentNamed)));

/** Takes a deleted chat out of memory and tells that it is gone. */
export function forgetDeleted(live: LiveChat): void {
  loaded.delete(live.chat.id);
  chats.delete(live.chat.id);
  publisher.gone(live.userId, live.area, live.chat.id);
}

export const takeSnapshot = ({ run, number, chat }: LiveChat): AiChatSnapshot => ({ run, number, chat });

export const findTurns = (userId?: number): { live: LiveChat; turn: Turn }[] =>
  [...loaded.values()].flatMap(live => (live.turn && (userId === undefined || live.userId === userId) ? [{ live, turn: live.turn }] : []));

export const findComparisons = (): LastComparison[] =>
  [...loaded.values()].flatMap(live => [...live.comparisons]);
