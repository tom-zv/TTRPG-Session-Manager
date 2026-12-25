import type { AiAreaId } from "shared/domain/ai/chat.js";

/** What is typed for a chat and not sent. It is kept by chat, so another tab or a reload does not lose it. */
export interface Draft {
  text: string;
  /** The note being read is not sent along. */
  activeNoteOff: boolean;
  /** Sent with every message of this chat. */
  pinned: string[];
  /** The profile a new chat was given by hand, by path, or null for none. */
  profile?: string | null;
  /** A model was picked for this new chat: no profile or prompt changes it. */
  modelByHand?: boolean;
  /** The words are the text of this prompt, put here to be looked over. */
  prompt?: { name: string; path: string; readOnly: boolean };
}

export const EMPTY_DRAFT: Draft = { text: "", activeNoteOff: false, pinned: [] };
export type Drafts = Readonly<Record<string, Draft>>;

const NONE: Drafts = {};
const AREAS: readonly AiAreaId[] = ["notes"];
export const draftsKey = (userId: number, area: AiAreaId) => `ttrpg:ai:drafts:${userId}:${area}`;

const listeners = new Set<() => void>();
/** The last reading of each key, so that unchanged drafts keep their identity. */
const read = new Map<string, { raw: string; drafts: Drafts }>();
/** What the full storage did not take. It lasts until the page is left. */
const unstored = new Map<string, Drafts>();

function toDraft(value: unknown): Draft | null {
  if (typeof value !== "object" || value === null) return null;
  const { text, activeNoteOff, pinned, profile, modelByHand, prompt } = value as Partial<Draft>;
  if (typeof text !== "string") return null;
  return {
    text, activeNoteOff: activeNoteOff === true, pinned: Array.isArray(pinned) ? pinned.filter(path => typeof path === "string") : [],
    ...((profile === null || typeof profile === "string") && { profile }),
    ...(modelByHand === true && { modelByHand }),
    ...(typeof prompt?.path === "string" && typeof prompt.name === "string" && { prompt: { name: prompt.name, path: prompt.path, readOnly: prompt.readOnly === true } }),
  };
}

export function readDrafts(key: string): Drafts {
  const kept = unstored.get(key);
  if (kept) return kept;
  const raw = localStorage.getItem(key);
  if (!raw) return NONE;
  const known = read.get(key);
  if (known?.raw === raw) return known.drafts;
  let drafts = NONE;
  try {
    const stored: unknown = JSON.parse(raw);
    if (typeof stored === "object" && stored !== null) {
      drafts = Object.fromEntries(Object.entries(stored).flatMap(([id, value]) => {
        const draft = toDraft(value);
        return draft ? [[id, draft]] : [];
      }));
    }
  } catch { /* A broken entry is as none. */ }
  read.set(key, { raw, drafts });
  return drafts;
}

export function subscribeDrafts(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const isEmpty = ({ text, activeNoteOff, pinned, profile, modelByHand, prompt }: Draft) =>
  !text && !activeNoteOff && pinned.length === 0 && profile === undefined && !modelByHand && !prompt;

function store(key: string, drafts: Drafts): void {
  try {
    if (Object.keys(drafts).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(drafts));
    unstored.delete(key);
  } catch {
    unstored.set(key, drafts);
  }
  listeners.forEach(listener => listener());
}

/** Keeps a draft, or forgets it with null or when nothing is in it. */
export function writeDraft(key: string, chatId: string, change: Draft | null | ((draft: Draft) => Draft)): void {
  const all = readDrafts(key);
  const next = typeof change === "function" ? change(all[chatId] ?? EMPTY_DRAFT) : change;
  const { [chatId]: known, ...rest } = all;
  const kept = next && !isEmpty(next) ? next : null;
  if (!kept && !known) return;
  store(key, kept ? { ...all, [chatId]: kept } : rest);
}

/** Notes were renamed or moved in the app: the pins go with them. `rename` answers where a path is now. */
export function renameAiPins(userId: number, rename: (path: string) => string): void {
  for (const area of AREAS) {
    const key = draftsKey(userId, area);
    let isChanged = false;
    const next = Object.fromEntries(Object.entries(readDrafts(key)).map(([id, draft]) => {
      const pinned = [...new Set(draft.pinned.map(rename))];
      if (pinned.join("\n") === draft.pinned.join("\n")) return [id, draft];
      isChanged = true;
      return [id, { ...draft, pinned }];
    }));
    if (isChanged) store(key, next);
  }
}
