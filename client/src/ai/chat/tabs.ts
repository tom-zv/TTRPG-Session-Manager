import type { AiAreaId, AiChatState } from "shared/domain/ai/chat.js";

/** The empty chat that is not at the server yet: it is made with its first message. */
export const NEW_TAB = "+new";

/** The open chats of this browser. Another computer has its own. */
export interface Tabs {
  /** At least one. */
  tabs: string[];
  shown: string;
  /** Answers that ended while their chat was not looked at. */
  unseen: string[];
  /** Chats that were answering when last heard of. */
  busy: string[];
}

const tabsKey = (userId: number, area: AiAreaId) => `ttrpg:ai:tabs:${userId}:${area}`;
/** Where the one shown chat was kept before there were tabs. */
const shownKey = (userId: number, area: AiAreaId) => `ttrpg:ai:chat:${userId}:${area}`;

const texts = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string"))] : []);

const withTabs = (tabs: string[], shown: string, rest: Pick<Tabs, "unseen" | "busy">): Tabs => {
  const open = tabs.length > 0 ? tabs : [NEW_TAB];
  return { ...rest, tabs: open, shown: open.includes(shown) ? shown : open[0]! };
};

export function readTabs(userId: number, area: AiAreaId): Tabs {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(tabsKey(userId, area)) ?? "null");
    if (typeof stored === "object" && stored !== null) {
      const { tabs, shown, unseen, busy } = stored as Partial<Tabs>;
      return withTabs(texts(tabs), String(shown), { unseen: texts(unseen), busy: texts(busy) });
    }
  } catch { /* A broken entry is as none. */ }
  const before = localStorage.getItem(shownKey(userId, area));
  return withTabs(before ? [before] : [], before ?? NEW_TAB, { unseen: [], busy: [] });
}

export function writeTabs(userId: number, area: AiAreaId, tabs: Tabs): void {
  try {
    localStorage.setItem(tabsKey(userId, area), JSON.stringify(tabs));
    localStorage.removeItem(shownKey(userId, area));
  } catch { /* The storage is full: they last until the page is left. */ }
}

export const selectTab = (tabs: Tabs, id: string): Tabs => (tabs.shown === id || !tabs.tabs.includes(id) ? tabs : { ...tabs, shown: id });

/** Shows a chat in a tab of its own, or in the place of `instead`. */
export function openTab(tabs: Tabs, id: string, instead?: string): Tabs {
  if (tabs.tabs.includes(id)) return selectTab(tabs, id);
  const open = instead !== undefined && tabs.tabs.includes(instead)
    ? tabs.tabs.map(tab => (tab === instead ? id : tab))
    : [...tabs.tabs, id];
  return { ...tabs, tabs: open, shown: id };
}

/** The new chat has been made. The GM can have gone on to another tab meanwhile, or closed this one. */
export const fillNewTab = (tabs: Tabs, id: string): Tabs =>
  ({ ...tabs, tabs: tabs.tabs.map(tab => (tab === NEW_TAB ? id : tab)), shown: tabs.shown === NEW_TAB ? id : tabs.shown });

/** Opens a tab for the chat, if it has none, without showing it. */
export const openBehind = (tabs: Tabs, id: string): Tabs => (tabs.tabs.includes(id) ? tabs : { ...tabs, tabs: [...tabs.tabs, id] });

/** Closes these. When the shown one is among them, its right neighbour is shown, else the last one left. */
export function closeTabs(tabs: Tabs, ids: readonly string[]): Tabs {
  if (!tabs.tabs.some(tab => ids.includes(tab))) return tabs;
  const left = tabs.tabs.filter(tab => !ids.includes(tab));
  const at = tabs.tabs.indexOf(tabs.shown);
  const shown = ids.includes(tabs.shown) ? tabs.tabs.slice(at + 1).find(tab => !ids.includes(tab)) ?? left.at(-1) ?? NEW_TAB : tabs.shown;
  return withTabs(left, shown, { unseen: tabs.unseen.filter(id => !ids.includes(id)), busy: tabs.busy });
}

const without = (list: string[], id: string) => list.filter(item => item !== id);

/** A chat that is gone for good. */
export const forgetChat = (tabs: Tabs, id: string): Tabs => {
  const closed = closeTabs(tabs, [id]);
  return closed.busy.includes(id) || closed.unseen.includes(id) ? { ...closed, busy: without(closed.busy, id), unseen: without(closed.unseen, id) } : closed;
};

export const isAnswering = (state: AiChatState): boolean => state === "working" || state === "connecting" || state === "asking";

/** What the state of a chat means for its mark. `isWatched`: the GM looks at it now. */
export function heardState(tabs: Tabs, id: string, state: AiChatState, isWatched: boolean): Tabs {
  const was = tabs.busy.includes(id);
  if (isAnswering(state)) return was ? tabs : { ...tabs, busy: [...tabs.busy, id], unseen: without(tabs.unseen, id) };
  if (!was) return tabs;
  const isNews = !isWatched && tabs.tabs.includes(id);
  return { ...tabs, busy: without(tabs.busy, id), unseen: isNews ? [...without(tabs.unseen, id), id] : tabs.unseen };
}

export const seeShown = (tabs: Tabs): Tabs => (tabs.unseen.includes(tabs.shown) ? { ...tabs, unseen: without(tabs.unseen, tabs.shown) } : tabs);

export type ChatMarkName = "asking" | "failed" | "working" | "unseen";
export interface ChatMarkInfo { mark: ChatMarkName; label: string }

const MARKS: Record<ChatMarkName, string> = {
  asking: "Waiting for your answer", failed: "Failed", working: "Answering", unseen: "Finished, not seen yet",
};
const URGENCY: ChatMarkName[] = ["asking", "failed", "working", "unseen"];

/** The one thing about a chat worth a mark. */
export function markOf(state: AiChatState, isUnseen: boolean): ChatMarkInfo | null {
  const mark: ChatMarkName | null = state === "asking" || state === "failed" ? state
    : state === "working" || state === "connecting" ? "working" : isUnseen ? "unseen" : null;
  if (!mark) return null;
  return { mark, label: state === "connecting" ? "Starting" : MARKS[mark] };
}

export const mostUrgent = (marks: readonly (ChatMarkInfo | null)[]): ChatMarkInfo | null =>
  URGENCY.map(name => marks.find(mark => mark?.mark === name)).find(Boolean) ?? null;
