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

/**
 * What a section's reader last showed: the entry it is kept under (no `key` while its record waits for
 * an address) and its page. `away` says why the box no longer tells where the page was: an editor is
 * in it, or the reader was put away for another section or page.
 */
type Shown = { key: string | null; position: Position; away: "editor" | "hidden" | null };

/** Whom the focus goes to: a followed link, or else the reader. `lost` gives it only if nothing has it. */
type Focus = { mention?: Mention; lost?: boolean };

/** What still has to be put back once the page's text has arrived. */
type Pending = { record: string; top: number | null; focus: Focus | null; stop: () => void };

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
  const shown = new Map<string, Shown>();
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

  /**
   * The page a visit shows. An entry without one of its own yet goes on with the page shown before it,
   * if that is the same record: its address is still to be written, or was written around the page.
   * A followed link and an entry returned to do not.
   */
  const pageOf = ({ key, record, action, addressed, followed }: ReaderVisit): Position | undefined => {
    const saved = positions.get(key);
    if (saved?.record === record) return saved;
    if (addressed && (followed || action === "POP")) return undefined;
    return [...shown.values()].find(page => page.position.record === record)?.position;
  };

  const restore = (position: Position, focus: Focus | null) => {
    const started = performance.now();
    let frames = 0;
    let frame = 0;
    /** When the page was tall enough, from the start. */
    let readyAt: number | null = null;
    const next: Pending = {
      record: position.record,
      top: position.top > 0 ? position.top : null,
      focus,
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
      const { mention, lost } = next.focus;
      const target = mention ? mentionsOf(box, mention.text)[mention.occurrence] : undefined;
      // While the page is still too short its text is still coming, the mention with it.
      if (next.top === null) readyAt ??= waited;
      if (!target && mention && (readyAt === null ? waited < SCROLL_WAIT : waited - readyAt < MENTION_WAIT)) return;
      const reader = box.closest<HTMLElement>('[role="dialog"]') ?? box;
      next.focus = null;
      if (lost && document.activeElement !== null && document.activeElement !== document.body) return;
      givingFocus = true;
      (target ?? reader).focus({ preventScroll: true });
      givingFocus = false;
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
      if (next.top !== null || position.top <= 0) box.scrollTop = 0;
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
      const before = shown.get(section);
      const same = before?.position.record === record;
      const replaced = before !== undefined && !same;
      const arrived = visit.addressed && !entry.placed;
      if (visit.addressed) entry.placed = true;

      if (!visit.enabled) {
        // The page under an editor waits as it was last read, for the editor to close.
        stop();
        if (replaced && !visit.addressed) box.scrollTop = 0;
        const page = same ? before.position : positions.get(key);
        const position = page?.record === record ? { ...page } : { record, top: 0 };
        if (visit.addressed) positions.set(key, position);
        shown.set(section, { key: visit.addressed ? key : null, position, away: "editor" });
        return;
      }

      /** Shows the page again where it was, after an editor or another section or page took its place. */
      const resume = (page: Shown) => {
        page.away = null;
        restore(page.position, visit.hasRecord ? { lost: true } : null);
      };

      if (!visit.addressed) {
        // The address has not caught up, so this entry is still the page before's. Another record
        // (a row chosen) starts at the top at once, and what is done to it goes with it.
        if (replaced) {
          stop();
          box.scrollTop = 0;
        }
        if (!same) shown.set(section, { key: null, position: { record, top: 0 }, away: null });
        else if (before.away && !visit.followed) resume(before);
        return;
      }

      // Nothing new, unless it is back on an entry it showed before another reader was shown.
      if (!arrived && same && before.key === key) {
        if (before.away === "editor") resume(before);
        before.away = null;
        return;
      }
      if (replaced) stop();
      const keep = (position: Position) => {
        shown.set(section, { key, position, away: null });
        set(key, position);
      };

      if (arrived && action === "POP") {
        const saved = positions.get(key);
        if (saved?.record === record) {
          keep(saved);
          restore(saved, visit.hasRecord ? { mention: saved.mention } : null);
        } else {
          keep({ record, top: 0 });
          box.scrollTop = 0;
        }
        return;
      }
      // A followed link, or another record in this reader (a row chosen), starts at the top.
      const followed = arrived && visit.followed;
      if (followed || replaced) box.scrollTop = 0;
      // Otherwise the address was rewritten around the same page, or the page is shown again.
      const kept = same && !followed ? before : undefined;
      if (kept?.away) resume(kept);
      keep({ ...kept?.position, record, top: pending?.top ?? box.scrollTop });
    },

    /** A section's reader is put away: another section or page is shown. */
    hide(section: string) {
      const page = shown.get(section);
      if (page) page.away ??= "hidden";
    },

    /** The reader scrolled. */
    scrolled(section: string, box: HTMLElement) {
      const page = shown.get(section);
      if (page && !page.away && !pending) page.position.top = box.scrollTop;
    },

    /** A link is being followed from `element`: a link in the reader, or the mention whose preview held it. */
    follow(element: HTMLElement) {
      if (!current?.box.contains(element)) return;
      const position = shown.get(current.section)?.position;
      const text = element.textContent ?? "";
      const occurrence = mentionsOf(current.box, text).indexOf(element);
      if (position && occurrence >= 0) position.mention = { text, occurrence };
    },

    /** Whether the entry's page has `part` opened. */
    isOpen: (visit: ReaderVisit, part: string) => pageOf(visit)?.open?.has(part) === true,

    setOpen(visit: ReaderVisit, part: string, open: boolean) {
      const page = pageOf(visit);
      const parts = new Set(page?.open);
      if (open) parts.add(part);
      else parts.delete(part);
      if (page) {
        page.open = parts;
        listeners.forEach(listener => listener());
      } else if (visit.addressed) set(visit.key, { record: visit.record, top: 0, open: parts });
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
    if (!store || section === null) return;
    return () => store.hide(section);
  }, [store, section]);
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
