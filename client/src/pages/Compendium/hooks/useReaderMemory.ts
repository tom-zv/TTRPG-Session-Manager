import { createContext, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { NavigationType } from "react-router-dom";

/** The history entry the Compendium shows, and the record shown for it. */
export type ReaderVisit = {
  /** The entry's location key. */
  key: string;
  action: NavigationType;
  /** The section and what is selected in it. */
  record: string;
  /** The entry's address names what is shown. Until it does, nothing is kept under `key`. */
  addressed: boolean;
  /** Something is selected, so there is a reader to focus. */
  hasRecord: boolean;
  /** A link to a record made the entry, so Back leads to where the link was. */
  linked: boolean;
  /** That link was followed just now. */
  followed: boolean;
  /** False while an editor is open: it keeps its own scroll and focus. */
  enabled: boolean;
};

/** A followed link: its words, and which of the mentions with those words it was. */
type Mention = { text: string; occurrence: number };

/** One entry's page: its scroll position, the link followed from it and the parts opened on it. */
type Position = { record: string; top: number; mention?: Mention; open?: ReadonlySet<string> };

/** What still has to be put back once the page's text has arrived. */
type Pending = { record: string; top: number | null; focus: { mention?: Mention } | null; stop: () => void };

const MENTIONS = 'a[href], button[aria-haspopup="dialog"]';
/** A mention that has not arrived by then is not coming back: the reader takes the focus. */
const MENTION_WAIT = 2000;
/** A page that is still shorter than the position by then is read as low as it goes. */
const SCROLL_WAIT = 10_000;
const INPUTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

const mentionsOf = (box: HTMLElement, text: string) =>
  [...box.querySelectorAll<HTMLElement>(MENTIONS)].filter(element => element.textContent === text);

/** What each history entry's reader was like. Kept in memory only, so a reload starts at the top. */
function createReaderStore() {
  const positions = new Map<string, Position>();
  /** What each section's reader last showed; no `key` while its record waits for an address. */
  const shown = new Map<string, { key: string | null; record: string }>();
  const listeners = new Set<() => void>();
  /**
   * The entry the history is on. Not `placed` until a reader's box has been there for it: a box can
   * arrive some renders after its entry, and a character sheet or another page has none at all, so
   * that coming back from one is an arrival again.
   */
  let entry = { key: "", placed: false };
  let givingFocus = false;
  let current: { section: string; box: HTMLElement } | null = null;
  let pending: Pending | null = null;

  const stop = () => {
    pending?.stop();
    pending = null;
  };

  /** Every history entry is told here, with or without a reader for it. */
  const enter = ({ key, action, record }: ReaderVisit) => {
    if (key === entry.key) return;
    entry = { key, placed: false };
    // An address rewritten around the same page leaves what is being put back alone.
    if (action !== "REPLACE" || pending?.record !== record) stop();
  };

  const set = (key: string, position: Position) => {
    positions.set(key, position);
    listeners.forEach(listener => listener());
  };

  const restore = (position: Position, focus: boolean) => {
    const started = performance.now();
    let frames = 0;
    let frame = 0;
    /** When the page was tall enough, from the start. */
    let readyAt: number | null = null;
    const next: Pending = {
      record: position.record,
      top: position.top > 0 ? position.top : null,
      focus: focus ? { mention: position.mention } : null,
      stop: () => {
        window.cancelAnimationFrame(frame);
        INPUTS.forEach(type => window.removeEventListener(type, stop, true));
      },
    };
    const scroll = (box: HTMLElement, giveUp = false) => {
      if (next.top === null) return;
      const lowest = box.scrollHeight - box.clientHeight;
      if (lowest < next.top - 1) {
        if (!giveUp) return;
        // The page stays too short: as low as it goes, and the focus to the reader.
        if (next.focus) next.focus = {};
      }
      box.scrollTop = Math.max(0, Math.min(next.top, lowest));
      next.top = null;
    };
    const giveFocus = (box: HTMLElement, waited: number) => {
      // A phone dialog moves focus into itself in the first frame; this comes after it.
      if (!next.focus || frames < 2) return;
      const { mention } = next.focus;
      const target = mention ? mentionsOf(box, mention.text)[mention.occurrence] : undefined;
      // While the page is still too short its text is still coming, the mention with it.
      if (next.top === null) readyAt ??= waited;
      if (!target && mention && (readyAt === null ? waited < SCROLL_WAIT : waited - readyAt < MENTION_WAIT)) return;
      const reader = box.closest<HTMLElement>('[role="dialog"]') ?? box;
      givingFocus = true;
      (target ?? reader).focus({ preventScroll: true });
      givingFocus = false;
      next.focus = null;
    };
    const tick = () => {
      frames += 1;
      const waited = performance.now() - started;
      // The reader can be mounted anew while its page is read again: the box there now is the one.
      const box = current?.box;
      if (box?.isConnected) {
        scroll(box, waited >= SCROLL_WAIT);
        giveFocus(box, waited);
      }
      if ((next.top === null && !next.focus) || waited >= SCROLL_WAIT) stop();
      else frame = window.requestAnimationFrame(tick);
    };

    pending = next;
    INPUTS.forEach(type => window.addEventListener(type, stop, true));
    const box = current?.box;
    if (box) {
      scroll(box);
      // Until its text has arrived the page is read from the top, not from where the last one was.
      if (next.top !== null) box.scrollTop = 0;
    }
    frame = window.requestAnimationFrame(tick);
  };

  return {
    enter,

    /** A section's reader shows `visit`. `box` is its scroll box, null while a narrow screen has it closed. */
    show(section: string, box: HTMLElement | null, visit: ReaderVisit) {
      const { key, record, action } = visit;
      enter(visit);
      current = box ? { section, box } : null;
      if (!box) return;
      const previous = shown.get(section);
      const replaced = previous !== undefined && previous.record !== record;
      if (!visit.addressed) {
        // The address has not caught up, so this entry is still the page before's. Another record
        // (a row chosen) starts at the top at once.
        if (replaced) {
          stop();
          box.scrollTop = 0;
          shown.set(section, { key: null, record });
        }
        return;
      }
      const arrived = !entry.placed;
      entry.placed = true;
      shown.set(section, { key, record });
      // Nothing new, unless it is back on an entry it showed before another reader was shown.
      if (!arrived && previous?.key === key && previous.record === record) return;
      if (replaced) stop();
      if (!visit.enabled) return stop();

      const saved = positions.get(key);
      if (arrived && action === "POP") {
        set(key, saved?.record === record ? saved : { record, top: 0 });
        if (saved?.record === record) restore(saved, visit.hasRecord);
        else box.scrollTop = 0;
        return;
      }
      const followed = arrived && visit.followed;
      // A followed link, or another record in this reader (a row chosen), starts at the top.
      if (followed || replaced) box.scrollTop = 0;
      // Otherwise the address was rewritten around the same page, which stays as it is.
      const kept = !followed && !replaced && previous?.key ? positions.get(previous.key) : undefined;
      set(key, { record, top: pending?.top ?? box.scrollTop, mention: kept?.mention, open: kept?.open });
    },

    /** The reader scrolled. */
    scrolled(section: string, box: HTMLElement) {
      const at = shown.get(section);
      const position = at?.key ? positions.get(at.key) : undefined;
      if (position && position.record === at?.record && !pending) position.top = box.scrollTop;
    },

    /** A link is being followed from `element`: a link in the reader, or the mention whose preview held it. */
    follow(element: HTMLElement) {
      if (!current?.box.contains(element)) return;
      const at = shown.get(current.section);
      const position = at?.key ? positions.get(at.key) : undefined;
      const text = element.textContent ?? "";
      const occurrence = mentionsOf(current.box, text).indexOf(element);
      if (position && occurrence >= 0) position.mention = { text, occurrence };
    },

    /** Whether the entry's page had `part` opened. */
    isOpen: ({ key, record }: ReaderVisit, part: string) => {
      const position = positions.get(key);
      return position?.record === record && position.open?.has(part) === true;
    },

    setOpen({ key, record }: ReaderVisit, part: string, open: boolean) {
      const saved = positions.get(key);
      const position = saved?.record === record ? saved : { record, top: 0 };
      const parts = new Set(position.open);
      if (open) parts.add(part);
      else parts.delete(part);
      set(key, { ...position, open: parts });
    },

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** The focus being given is a restore's, not the reader's own. */
    restoringFocus: () => givingFocus,

    stop,
  };
}

type ReaderStore = ReturnType<typeof createReaderStore>;

export const ReaderMemory = createContext<{ store: ReaderStore; visit: ReaderVisit } | null>(null);

/** The Compendium's memory of where its readers were; null `visit` while another page is shown. */
export function useReaderMemory(visit: ReaderVisit) {
  const [store] = useState(createReaderStore);
  useEffect(() => store.stop, [store]);
  useLayoutEffect(() => store.enter(visit));
  return { store, visit };
}

const noStore = () => () => {};

/**
 * Whether a named part of the page is opened, kept with the history entry so that Back finds it as it
 * was left. Outside the Compendium's readers it is the component's own state.
 */
export function useReaderPart(part: string): [boolean, (open: boolean) => void] {
  const memory = useContext(ReaderMemory);
  const [own, setOwn] = useState(false);
  const kept = useSyncExternalStore(
    memory?.store.subscribe ?? noStore,
    () => memory?.store.isOpen(memory.visit, part) ?? false,
  );
  return memory ? [kept, open => memory.store.setOpen(memory.visit, part, open)] : [own, setOwn];
}

/**
 * Remembers where a reader's scroll box was for each history entry, and puts it back on Back and
 * Forward. `detailPane` is the box beside the list, `dialogBody` an element inside a narrow screen's
 * dialog, whose parent scrolls. `section` is null for a reader that is not to be touched.
 */
export function useReaderScroll(section: string | null, detailPane: HTMLElement | null, dialogBody: RefObject<HTMLElement | null>, dialogShown: boolean) {
  const memory = useContext(ReaderMemory);
  const store = memory?.store;
  const visit = memory?.visit;
  useLayoutEffect(() => {
    if (!store || !visit || section === null) return;
    const box = dialogShown ? dialogBody.current?.parentElement ?? null : detailPane;
    store.show(section, box, visit);
    if (!box) return;
    const onScroll = () => store.scrolled(section, box);
    // A link in the page itself; one in a mention's preview is reported by the preview.
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLElement>("a[href]") : null;
      if (link) store.follow(link);
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    box.addEventListener("click", onClick, true);
    return () => {
      box.removeEventListener("scroll", onScroll);
      box.removeEventListener("click", onClick, true);
    };
  });
}
