import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AiPromptDTO } from "shared/DTO/ai/chats.js";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import type { AiChat, AiChatState, AiChatStatus, AiNotice } from "shared/domain/ai/chat.js";
import { runningAnswer } from "shared/domain/ai/chatUpdates.js";
import { parseCommand } from "shared/domain/ai/library.js";
import { AiSocketEvents } from "shared/sockets/ai/types.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { disconnectSocket, getSocket } from "src/services/SocketService/socket.js";
import { AiChatError, answerAiApproval, createAiChat, deleteAiChat, expandAiPrompt, getAiChat, getAiChats, renameAiChat, sendAiPrompt, stopAiAnswer } from "../aiApi.js";
import { AI_KEYS } from "../keys.js";
import type { AiChatArea } from "./area.js";
import { createChatFeed, type ChatFeed, type FeedState } from "./chatFeed.js";
import { keepConnected } from "./connection.js";
import { draftsKey, EMPTY_DRAFT, readDrafts, subscribeDrafts, writeDraft, type Draft } from "./draftStore.js";
import { createStatusFeed } from "./statusFeed.js";
import {
  closeTabs, fillNewTab, forgetChat, heardState, markOf, mostUrgent, NEW_TAB, openBehind, openTab, readTabs, seeShown, selectTab, writeTabs, type ChatMarkInfo, type Tabs,
} from "./tabs.js";
import { useChanges } from "./useChanges.js";
import { useLibrary } from "./useLibrary.js";
import { useModelChoice } from "./useModelChoice.js";
import { usePictures } from "./usePictures.js";

export type { Draft };

const NO_FEED: FeedState = { chat: null, isOffline: false };
const GO_ON = "Go on where you stopped.";

/** What a tab shows of its chat. */
export interface TabInfo {
  id: string;
  title: string | null;
  providerId: string;
  state: AiChatState;
  mark: ChatMarkInfo | null;
}

interface ChatOptions {
  userId: number;
  area: AiChatArea;
  /** The lock is open. Only then anything is asked of the server. */
  isOpen: boolean;
  /** The panel is on the screen, so the shown chat is looked at. */
  isVisible: boolean;
  onLock: (lock: AiLockDTO) => void;
  /** A refusal that the lock can be the reason of. */
  onRefused: () => void;
}

type SentAlong = Omit<AiPromptDTO, "id" | "text">;

const set = <T>(record: Readonly<Record<string, T>>, id: string, value: T | null): Record<string, T> => {
  const rest = Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
  return value === null ? rest : { ...rest, [id]: value };
};

/**
 * The open chats and the one that is shown. What is typed and which chats are open outlive the lock; the
 * connection does not: the server looks at the browser's cookie when it is made, so each unlock makes a new one.
 */
export function useChat({ userId, area, isOpen, isVisible, onLock, onRefused }: ChatOptions) {
  const client = useQueryClient();
  const [tabs, setTabs] = useState(() => readTabs(userId, area.id));
  useEffect(() => writeTabs(userId, area.id, tabs), [userId, area.id, tabs]);
  // Looking at a chat is what makes its answer seen.
  if (isVisible && tabs.unseen.includes(tabs.shown)) setTabs(seeShown);
  const shownTab = tabs.shown;
  const chatId = shownTab === NEW_TAB ? null : shownTab;

  const key = draftsKey(userId, area.id);
  const drafts = useSyncExternalStore(subscribeDrafts, () => readDrafts(key));
  const [statuses, setStatuses] = useState<ReadonlyMap<string, AiChatStatus>>(new Map());
  const pictures = usePictures();
  const [problems, setProblems] = useState<Readonly<Record<string, AiNotice>>>({});
  /** The answers whose notice was closed. */
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  /** The messages on their way. Sent again they keep their id, so that nothing is ever asked twice. */
  const [sending, setSending] = useState<Readonly<Record<string, AiPromptDTO>>>({});
  const unconfirmed = useRef(new Map<string, AiPromptDTO>());
  /** Another new chat was asked for while the one before it was still being made. */
  const another = useRef<"open" | "cancelled" | null>(null);
  const [feed, setFeed] = useState<ChatFeed | null>(null);
  /** The last reading of each chat of this connection, shown until the next snapshot comes. */
  const [known] = useState(() => new Map<string, AiChat>());
  const feedState = useSyncExternalStore(feed?.subscribe ?? noSubscription, feed?.getState ?? noFeed);
  const { isOffline } = feedState;
  const chat = chatId === null ? null : feedState.chat?.id === chatId ? feedState.chat : known.get(chatId) ?? null;
  useEffect(() => { if (feedState.chat) known.set(feedState.chat.id, feedState.chat); }, [known, feedState.chat]);

  const recent = useQuery({ queryKey: AI_KEYS.chats(userId, area.id), queryFn: ({ signal }) => getAiChats(area.id, signal), enabled: isOpen, staleTime: 0 });

  const reread = useStableCallback(() => { void client.invalidateQueries({ queryKey: AI_KEYS.chats(userId, area.id) }); });
  const heardLock = useStableCallback(onLock);
  const wasRefused = useStableCallback(onRefused);
  const look = useStableCallback(area.look);

  const setProblem = (id: string, problem: AiNotice | null) => setProblems(now => set(now, id, problem));
  /** Forgets a chat that is gone for good, with what was typed for it. */
  const forget = useStableCallback((id: string) => {
    known.delete(id);
    unconfirmed.current.delete(id);
    writeDraft(key, id, null);
    pictures.forget(id);
    setProblem(id, null);
    setStatuses(now => {
      const next = new Map(now);
      next.delete(id);
      return next;
    });
    setTabs(now => forgetChat(now, id));
    reread();
  });
  const hearState = useStableCallback((status: AiChatStatus) => {
    setStatuses(now => new Map(now).set(status.id, status));
    setTabs(now => heardState(now, status.id, status.state, isVisible && status.id === now.shown));
    reread();
  });
  const lookFor = async (id: string) => {
    try {
      const { chat: { title, providerId, state } } = await getAiChat(id);
      setStatuses(now => (now.has(id) ? now : new Map(now).set(id, { id, title, providerId, state })));
    } catch (error) {
      // Any other failure says nothing about the chat.
      if (error instanceof AiChatError && error.status === 404) forget(id);
    }
  };
  const hearAll = useStableCallback((chats: AiChatStatus[]) => {
    const all = new Map(chats.map(status => [status.id, status]));
    setStatuses(all);
    setTabs(now => chats.reduce((next, { id, state }) => heardState(next, id, state, isVisible && id === next.shown), now));
    // Not in the list: deleted while nothing was heard, made after it was read, or too old for it.
    for (const id of tabs.tabs) if (id !== NEW_TAB && !all.has(id)) void lookFor(id);
  });

  useEffect(() => {
    if (!isOpen) return;
    const socket = getSocket("/ai");
    socket.on(AiSocketEvents.LOCK, heardLock);
    const connection = keepConnected(socket, wasRefused);
    const statusFeed = createStatusFeed(socket, area.id, { onChats: hearAll, onChat: hearState, onGone: forget });
    return () => {
      statusFeed.end();
      connection.end();
      socket.off(AiSocketEvents.LOCK, heardLock);
      disconnectSocket("/ai");
      known.clear();
      setStatuses(new Map());
    };
  }, [isOpen, area.id, heardLock, wasRefused, hearAll, hearState, forget, known]);

  const fail = (id: string, title: string, error: unknown) => {
    if (error instanceof AiChatError && error.isLocked) onRefused();
    setProblem(id, { tone: "error", title, message: error instanceof Error ? error.message : "Something went wrong. Try again." });
  };

  const draft = drafts[shownTab] ?? EMPTY_DRAFT;
  const setDraft = (next: Draft) => writeDraft(key, shownTab, next);
  const library = useLibrary({ userId, isOpen, chat, chatId, draft, notePath: area.activeNote?.path });
  const rereadLibrary = library.reread;

  const changes = useChanges({ userId, chatId, chat, area, onLocked: onRefused });
  const models = useModelChoice({
    userId, area: area.id, isOpen, chatId, chat, onLocked: onRefused,
    onFailed: error => fail(shownTab, "Not chosen", error),
    preset: library.newChat && { providerId: library.newChat.agent?.id ?? null, modelId: library.newChat.modelId },
    onPick: () => {
      if (!library.newChat || draft.modelByHand) return () => {};
      writeDraft(key, shownTab, now => ({ ...now, modelByHand: true }));
      return () => writeDraft(key, shownTab, now => ({ ...now, modelByHand: undefined }));
    },
  });
  const rereadProviders = useStableCallback(models.reread);

  useEffect(() => {
    if (!isOpen) return;
    const next = createChatFeed(getSocket("/ai"), chatId, {
      onUpdate: update => {
        if (update.type === "tool" && (update.call.state === "done" || update.call.state === "failed")) look();
        if (update.type === "end" || update.type === "changes") look();
        // The agent can have written a prompt or a profile.
        if (update.type === "end" || update.type === "changes") rereadLibrary();
        if (update.type === "end" || update.type === "prompt") reread();
        // A session tells what its agent offers when it opens, and its commands a little later.
        if (update.type === "working" || update.type === "choice" || update.type === "next" || update.type === "agent" || update.type === "end") rereadProviders();
      },
      onSnapshot: look,
      onGone: () => { if (chatId !== null) forget(chatId); },
      onRefused: wasRefused,
    }, chatId === null ? null : known.get(chatId) ?? null);
    // The feed belongs to the connection, which only an effect may open.
    // oxlint-disable-next-line react/react-compiler
    setFeed(next);
    return () => {
      next.end();
      setFeed(null);
    };
  }, [isOpen, chatId, known, forget, look, reread, rereadProviders, rereadLibrary, wasRefused]);

  const dropSent = useStableCallback(pictures.removeSent);

  // Its reply was lost, but the message arrived.
  const awaited = unconfirmed.current.get(shownTab);
  const arrived = !sending[shownTab] && awaited !== undefined && chat?.messages.some(({ id }) => id === awaited.id) ? awaited : null;
  useEffect(() => {
    if (!arrived) return;
    unconfirmed.current.delete(shownTab);
    writeDraft(key, shownTab, now => (now.text === arrived.text ? { ...now, text: "", prompt: undefined, profile: undefined, modelByHand: undefined } : now));
    dropSent(shownTab, arrived.pictures);
    setProblems(now => set(now, shownTab, null));
  }, [arrived, shownTab, key, dropSent]);

  async function send(tab: string, text: string, { activeNote, pinned, pictures: known, ...wishes }: SentAlong, isDraft: boolean): Promise<void> {
    if (sending[tab]) return;
    const added = isDraft ? pictures.of(tab) : [];
    const before = unconfirmed.current.get(tab);
    let at = tab;
    // The draft and pictures here are the ones at Send, even if the input was cleared since.
    const restore = (now: Draft) => ({ ...draft, pinned: [...new Set([...draft.pinned, ...now.pinned])] });
    const giveBack = () => {
      if (at !== NEW_TAB || !another.current || readDrafts(key)[tab]?.text) return;
      writeDraft(key, tab, restore);
      pictures.move(tab, tab, added, false);
    };
    const mark = (value: AiPromptDTO | null) => {
      // Read now: the updater runs later, when `at` can name another tab.
      const marked = at;
      setSending(now => set(now, marked, value));
    };
    const words = { ...wishes, text, ...(activeNote && { activeNote }), ...(pinned?.length && { pinned }) };
    // Busy from here on; its id is not known before the pictures are at the server.
    mark({ id: "", ...words });
    setProblem(tab, null);
    try {
      // The agent reads the files, so what is typed in them goes first.
      const unsettled = await area.settle();
      if (unsettled) {
        giveBack();
        return setProblem(at, { tone: "error", title: "Not sent", message: unsettled });
      }
      // A prompt that is to be looked over comes back as its text, and nothing is sent.
      const providerId = models.baseProviderId;
      if (isDraft && !wishes.prompt && library.commandsOf && parseCommand(text)) {
        const { prompt } = await expandAiPrompt({ providerId: library.commandsOf, text, ...(activeNote && { activeNote }) });
        if (prompt?.text !== undefined) {
          const { name, path, readOnly, text: full } = prompt;
          giveBack();
          writeDraft(key, at, now => (now.text === text ? { ...now, text: full, prompt: { name, path, readOnly } } : now));
          return;
        }
      }
      if (at === NEW_TAB) {
        const id = (await createAiChat(area.id, providerId)).chat.id;
        // Asked for once. The next message of a new chat can be on its way before this one has arrived.
        const isAnother = another.current === "open";
        const asked = another.current !== null;
        another.current = null;
        const typed = readDrafts(key)[NEW_TAB] ?? EMPTY_DRAFT;
        // Only what came after the message belongs to the next chat.
        const later = typed.text.startsWith(text) ? typed.text.slice(text.length) : typed.text;
        const pinned = typed.pinned.filter(path => !draft.pinned.includes(path));
        const kept = asked && !typed.text ? restore(typed) : typed;
        writeDraft(key, id, isAnother ? draft : kept);
        writeDraft(key, NEW_TAB, isAnother ? { ...EMPTY_DRAFT, text: later, pinned } : null);
        pictures.move(NEW_TAB, id, asked ? added : [], isAnother);
        setTabs(now => (isAnother ? openTab(fillNewTab(now, id), NEW_TAB) : fillNewTab(now, id)));
        mark(null);
        at = id;
        mark({ id: "", ...words });
      }
      const ids = isDraft ? await pictures.save(at, added) : known;
      const content = { ...words, ...(ids?.length && { pictures: ids }) };
      // The same message as the one that may have arrived keeps its id, so that nothing is ever asked twice.
      const isSame = before !== undefined && JSON.stringify({ ...before, id: undefined }) === JSON.stringify(content);
      const prompt: AiPromptDTO = isSame ? before : { id: crypto.randomUUID(), ...content };
      unconfirmed.current.set(at, prompt);
      await sendAiPrompt(at, prompt);
      unconfirmed.current.delete(at);
      if (isDraft) {
        // What was chosen for the first message is used up with it.
        writeDraft(key, at, now => (now.text === text ? { ...now, text: "", prompt: undefined, profile: undefined, modelByHand: undefined } : now));
        pictures.removeSent(at, ids);
      }
    } catch (error) {
      giveBack();
      fail(at, "Not sent", error);
      // Closed meanwhile: it comes back with what was not sent, or nobody would know.
      const failedAt = at;
      if (!(error instanceof AiChatError && error.status === 404)) setTabs(now => openBehind(now, failedAt));
    } finally {
      if (at === NEW_TAB) another.current = null;
      mark(null);
    }
  }

  // A pinned note that is gone is not sent; the one being read is not sent twice.
  const pinned = draft.pinned.filter(path => area.notePaths.includes(path));
  const read = area.activeNote;
  // A prompt is filled in with the note that goes along, so a pinned one is named too.
  const typed = parseCommand(draft.text)?.command;
  const isPrompt = library.prompts.some(({ command }) => command === typed);
  const isSent = read !== null && !draft.activeNoteOff && (isPrompt || read.lines !== undefined || !pinned.includes(read.path));
  const { newChat } = library;
  const along: SentAlong = {
    ...(isSent && { activeNote: read }), pinned,
    ...(draft.prompt && { prompt: draft.prompt.path, ...(draft.prompt.readOnly && { readOnly: true }) }),
    ...(newChat && {
      ...(library.chosen !== undefined && { profile: library.chosen }),
      ...(read && newChat.profiles.length > 0 && { beside: read.path }),
      ...(draft.modelByHand && { modelByHand: true }),
    }),
  };
  const sendDraft = () => send(shownTab, draft.text, along, true);
  const running = chat && runningAnswer(chat.messages);
  const last = chat?.messages.at(-1);
  const problem = problems[shownTab];
  const notice = problem ?? (last?.role === "answer" && last.notice && !closed.has(last.id) ? last.notice : null);
  const lastAsked = chat ? [...chat.messages].reverse().find(message => message.role === "user") : undefined;

  const history = useMemo(() => recent.data ?? [], [recent.data]);
  const tabInfos: TabInfo[] = tabs.tabs.map(id => {
    const status = statuses.get(id);
    const summary = history.find(entry => entry.id === id);
    const state: AiChatState = (id === shownTab ? chat?.state : undefined) ?? status?.state ?? "idle";
    return {
      id,
      title: (id === shownTab ? chat?.title : undefined) ?? status?.title ?? summary?.title ?? null,
      providerId: (id === NEW_TAB && shownTab === NEW_TAB ? models.selection.providerId : status?.providerId ?? summary?.providerId) ?? models.newChatProviderId,
      state,
      mark: markOf(state, tabs.unseen.includes(id)),
    };
  });
  /** A tab that is there already and has nothing in it. */
  const isEmptyChat = (id: string) => id === NEW_TAB || (statuses.get(id)?.title === null && statuses.get(id)?.state === "idle");

  /** Whoever goes elsewhere wants no other new chat any more. */
  const go = (change: (now: Tabs) => Tabs) => {
    if (another.current) another.current = "cancelled";
    setTabs(change);
  };
  const select = (id: string) => go(now => selectTab(now, id));
  return {
    shownTab, chatId, chat, changes, isOffline, draft, setDraft, notice, library,
    tabs: tabInfos,
    /** The most urgent mark of all chats, also of those that are closed. */
    mark: mostUrgent([
      ...tabInfos.map(tab => tab.mark),
      ...[...statuses.values()].filter(({ state }) => state === "asking" || state === "working" || state === "connecting").map(({ state }) => markOf(state, false)),
    ]),
    providers: models.providers,
    models,
    pictures: pictures.of(shownTab),
    addPictures: (files: readonly File[]) => pictures.add(shownTab, files),
    removePicture: (id: string) => pictures.remove(shownTab, id),
    history,
    listError: recent.error?.message,
    isBusy: sending[shownTab] !== undefined || (running !== null && running !== undefined),
    canStop: Boolean(running),
    selectChat: select,
    newChat: () => {
      // The new tab is taken by a message on its way. It opens again once that one has a chat of its own.
      if (sending[NEW_TAB]) another.current = "open";
      else setTabs(now => (isEmptyChat(now.shown) ? now : openTab(now, now.tabs.find(isEmptyChat) ?? NEW_TAB)));
    },
    openChat: (id: string) => go(now => {
      // An empty chat makes room for the one that is opened.
      const isUntouched = now.shown === NEW_TAB && !readDrafts(key)[NEW_TAB] && pictures.of(NEW_TAB).length === 0;
      return openTab(now, id, isUntouched ? NEW_TAB : undefined);
    }),
    closeChat: (id: string) => go(now => closeTabs(now, [id])),
    closeOthers: (id: string) => go(now => selectTab(closeTabs(now, now.tabs.filter(tab => tab !== id)), id)),
    renameChat: async (id: string, title: string) => {
      try {
        await renameAiChat(id, title);
        reread();
      } catch (error) {
        fail(shownTab, "Not renamed", error);
      }
    },
    /** Answers why it could not be deleted. */
    deleteChat: async (id: string): Promise<string | null> => {
      try {
        await deleteAiChat(id);
      } catch (error) {
        if (error instanceof AiChatError && error.isLocked) onRefused();
        return error instanceof Error ? error.message : "The chat could not be deleted";
      }
      forget(id);
      return null;
    },
    context: {
      along,
      omitted: draft.pinned.filter(path => !pinned.includes(path)),
      request: {
        providerId: models.baseProviderId, fixed: !newChat,
        profile: newChat ? along.profile : chat?.profile?.path ?? null,
        prompt: along.prompt, command: along.prompt ? undefined : typed,
        beside: along.beside ?? along.activeNote?.path, modelByHand: along.modelByHand || Boolean(chat?.next),
      },
    },
    send: sendDraft,
    goOn: () => send(shownTab, GO_ON, lastAsked?.role === "user" && lastAsked.readOnly ? { readOnly: true } : {}, false),
    /** Asks again what failed, or sends again what did not arrive. */
    retry: () => (problem ? sendDraft()
      : lastAsked?.role === "user"
        ? send(shownTab, lastAsked.text, {
          activeNote: lastAsked.activeNote, pinned: lastAsked.pinned, pictures: lastAsked.pictures?.map(({ id }) => id),
          ...(lastAsked.prompt?.reviewed && { prompt: lastAsked.prompt.path }), ...(lastAsked.readOnly && { readOnly: true }),
        }, false) : Promise.resolve()),
    closeNotice: () => {
      setProblem(shownTab, null);
      if (!problem && last) setClosed(now => new Set(now).add(last.id));
    },
    stop: async () => {
      if (!chatId || !running) return;
      try {
        await stopAiAnswer(chatId, running.id);
        if (lastAsked?.role === "user") {
          const { text, prompt, readOnly } = lastAsked;
          const reviewed = prompt?.reviewed ? { name: prompt.name, path: prompt.path, readOnly: readOnly === true } : undefined;
          writeDraft(key, chatId, now => (now.text === "" ? { ...now, text, prompt: reviewed } : now));
        }
      } catch (error) {
        fail(chatId, "Not stopped", error);
      }
    },
    answer: async (approvalId: string, choiceId: string) => {
      if (!chatId) return;
      try {
        await answerAiApproval(chatId, approvalId, choiceId);
      } catch (error) {
        // Another browser was quicker, and what it chose is told.
        if (!(error instanceof AiChatError && error.status === 409)) fail(chatId, "Not answered", error);
      }
    },
  };
}

export type ShownChat = ReturnType<typeof useChat>;
export type { AiChat };

const noSubscription = () => () => {};
const noFeed = () => NO_FEED;
