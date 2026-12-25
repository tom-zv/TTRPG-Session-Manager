import type { Socket } from "socket.io-client";
import type { AiChat, AiChatUpdate, AiNumberedUpdate } from "shared/domain/ai/chat.js";
import { applyAiUpdate } from "shared/domain/ai/chatUpdates.js";
import { AiSocketEvents, type AiWatchAck } from "shared/sockets/ai/types.js";

/** Words arrive faster than they are worth drawing. */
const TELL_EVERY_MS = 40;
const ANSWER_WITHIN_MS = 10_000;
const AGAIN_AFTER_MS = 3000;
/** A short gap is not worth a card. */
const OFFLINE_AFTER_MS = 1500;

export interface FeedState {
  /** Null until the first snapshot. */
  chat: AiChat | null;
  isOffline: boolean;
}

interface FeedEvents {
  /** An update just happened; not for what a snapshot brings. */
  onUpdate: (update: AiChatUpdate) => void;
  /** Another part of the chat than known was read, so something can have been missed. */
  onSnapshot: () => void;
  onGone: () => void;
  /** The server does not let this browser watch. The lock says why. */
  onRefused: () => void;
}

/**
 * Follows one chat: a snapshot, then every update by its number. After a gap, a lost connection or a
 * restart of the server it takes a new snapshot, so nothing is missing or there twice.
 */
export function createChatFeed(socket: Socket, chatId: string | null, events: FeedEvents, known: AiChat | null = null) {
  // What was read of it before is shown until the snapshot comes.
  let state: FeedState = { chat: known, isOffline: false };
  let at: { run: string; number: number } | null = null;
  /** What arrived while the snapshot was asked for. */
  let early: AiNumberedUpdate[] | null = null;
  let asked = 0;
  let hasEnded = false;
  let telling: ReturnType<typeof setTimeout> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let offline: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  const tell = () => {
    clearTimeout(telling);
    telling = undefined;
    listeners.forEach(listener => listener());
  };
  const change = (next: Partial<FeedState>, isUrgent = true) => {
    state = { ...state, ...next };
    if (isUrgent) tell();
    else telling ??= setTimeout(tell, TELL_EVERY_MS);
  };

  const setOnline = (isOnline: boolean) => {
    clearTimeout(offline);
    offline = undefined;
    if (isOnline) { if (state.isOffline) change({ isOffline: false }); }
    else if (!state.isOffline) offline = setTimeout(() => change({ isOffline: true }), OFFLINE_AFTER_MS);
  };
  /** Socket.IO tries again by itself only when it lost the connection, not when the server ended or refused it. */
  const tryAgain = () => {
    clearTimeout(again);
    again = setTimeout(() => {
      if (socket.connected) void watch();
      else if (!socket.active) socket.connect();
    }, AGAIN_AFTER_MS);
  };

  const take = ({ run, number, update }: AiNumberedUpdate): boolean => {
    if (!at || run !== at.run || number > at.number + 1) return false;
    if (number <= at.number || !state.chat) return true;
    at = { run, number };
    change({ chat: applyAiUpdate(state.chat, update) }, update.type !== "text" && update.type !== "thinking");
    events.onUpdate(update);
    return true;
  };

  async function watch(): Promise<void> {
    if (chatId === null || hasEnded) return;
    const mine = asked += 1;
    early = [];
    const answer = await new Promise<AiWatchAck | null>(resolve => {
      socket.timeout(ANSWER_WITHIN_MS).emit(AiSocketEvents.WATCH, { chatId }, (late: Error | null, answered: AiWatchAck) => resolve(late ? null : answered));
    });
    if (hasEnded || mine !== asked) return;
    const waiting = early;
    early = null;
    if (!answer) return tryAgain();
    if (!answer.success) {
      if (answer.isGone) return events.onGone();
      events.onRefused();
      return tryAgain();
    }
    const { run, number, chat } = answer.snapshot;
    at = { run, number };
    change({ chat });
    events.onSnapshot();
    if (!waiting.every(take)) void watch();
  }

  const onUpdate = (update: AiNumberedUpdate) => {
    if (update.chatId !== chatId) return;
    if (early) early.push(update);
    else if (!take(update)) void watch();
  };
  const onConnect = () => {
    setOnline(true);
    void watch();
  };
  const onDisconnect = (reason: string) => {
    setOnline(false);
    if (reason !== "io server disconnect") return;
    events.onRefused();
    tryAgain();
  };
  const onConnectError = () => {
    setOnline(false);
    if (socket.active) return;
    events.onRefused();
    tryAgain();
  };
  socket.on(AiSocketEvents.UPDATE, onUpdate);
  socket.on("connect", onConnect);
  socket.on("disconnect", onDisconnect);
  socket.on("connect_error", onConnectError);
  if (socket.connected) void watch();
  else setOnline(false);

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    end() {
      hasEnded = true;
      for (const timer of [telling, again, offline]) clearTimeout(timer);
      socket.off(AiSocketEvents.UPDATE, onUpdate);
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
    },
  };
}

export type ChatFeed = ReturnType<typeof createChatFeed>;
