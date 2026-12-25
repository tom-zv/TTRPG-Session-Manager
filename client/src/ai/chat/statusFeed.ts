import type { Socket } from "socket.io-client";
import type { AiAreaId, AiChatStatus } from "shared/domain/ai/chat.js";
import { AiSocketEvents, type AiChatGone, type AiWatchChatsAck } from "shared/sockets/ai/types.js";

const ANSWER_WITHIN_MS = 10_000;
const AGAIN_AFTER_MS = 3000;

interface StatusEvents {
  /** All chats of the area as they are. */
  onChats: (chats: AiChatStatus[]) => void;
  onChat: (chat: AiChatStatus) => void;
  onGone: (chatId: string) => void;
}

/**
 * Follows the state and the name of every chat of the area: all of them on each connection, then each
 * change. What arrives while all are asked for is applied after them, so nothing older wins.
 */
export function createStatusFeed(socket: Socket, area: AiAreaId, events: StatusEvents) {
  let early: (() => void)[] | null = null;
  let asked = 0;
  let again: ReturnType<typeof setTimeout> | undefined;
  let hasEnded = false;

  async function watch(): Promise<void> {
    clearTimeout(again);
    if (hasEnded) return;
    const mine = asked += 1;
    early = [];
    const answer = await new Promise<AiWatchChatsAck | null>(resolve => {
      socket.timeout(ANSWER_WITHIN_MS).emit(AiSocketEvents.WATCH_CHATS, { area }, (late: Error | null, answered: AiWatchChatsAck) => resolve(late ? null : answered));
    });
    if (hasEnded || mine !== asked) return;
    const waiting = early;
    early = null;
    if (!answer?.success) {
      again = setTimeout(() => { if (socket.connected) void watch(); }, AGAIN_AFTER_MS);
      return;
    }
    events.onChats(answer.chats);
    waiting?.forEach(apply => apply());
  }

  const take = (apply: () => void) => {
    if (early) early.push(apply);
    else apply();
  };
  const onChat = (chat: AiChatStatus) => take(() => events.onChat(chat));
  const onGone = ({ chatId }: AiChatGone) => take(() => events.onGone(chatId));
  const onConnect = () => { void watch(); };
  socket.on(AiSocketEvents.CHAT_STATE, onChat);
  socket.on(AiSocketEvents.CHAT_GONE, onGone);
  socket.on("connect", onConnect);
  if (socket.connected) void watch();

  return {
    end() {
      hasEnded = true;
      clearTimeout(again);
      socket.off(AiSocketEvents.CHAT_STATE, onChat);
      socket.off(AiSocketEvents.CHAT_GONE, onGone);
      socket.off("connect", onConnect);
    },
  };
}
