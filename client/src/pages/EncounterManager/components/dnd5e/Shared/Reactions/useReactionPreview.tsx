import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import type { ReactionLeft } from "src/pages/Compendium/components/pcSheet/play/reactionLeft.js";
import { Popover, type PopoverAnchor } from "src/components/Popover/Popover.js";
import styles from "./ReactionPreview.module.css";

export type NamedReactionList = {
  owner: string;
  /** Where the full list stands, as in "All 5 reactions in Play". */
  place: string;
  /** Every named reaction, the first ones first. */
  reactions: readonly { key: string; name: string; cost: string; left?: ReactionLeft }[];
  open?: () => void;
  closed: boolean;
  /** The board is kept behind another page. */
  away: boolean;
};

const OPEN_AFTER = 420;
const CLOSE_AFTER = 180;
const SHOWN = 3;

/** One preview at a time, also when focus holds one and the pointer asks for another. */
let closeOpen: (() => void) | undefined;

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * The preview of a named reaction mark: opens after a short rest of the pointer or keyboard focus, at once on
 * Arrow Down, and never by a press. Reading it marks, pays and selects nothing.
 */
export function useReactionPreview(named: NamedReactionList | undefined, status: string | undefined, markRef: RefObject<HTMLButtonElement | null>) {
  const id = useId();
  const [open, setOpen] = useState<"look" | "enter">();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const over = useRef(false);
  const pressed = useRef(false);
  const available = !!named && !named.closed;
  if (open && !available) setOpen(undefined);
  const shown = available && !!open;
  const away = !!named?.away;

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => { if (!available) clearTimeout(timer.current); }, [available]);
  // Closed after the commit that hides the board, so the preview knows by then to leave focus alone.
  useLayoutEffect(() => {
    if (!away) return;
    clearTimeout(timer.current);
    setOpen(undefined);
  }, [away]);
  useEffect(() => {
    if (!shown) return;
    const close = () => setOpen(undefined);
    closeOpen?.();
    closeOpen = close;
    return () => { if (closeOpen === close) closeOpen = undefined; };
  }, [shown]);

  const later = (then: () => void, wait: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(then, wait);
  };
  const rest = () => {
    if (available && !open && !pressed.current) later(() => setOpen("look"), OPEN_AFTER);
  };
  const close = () => {
    clearTimeout(timer.current);
    setOpen(undefined);
  };
  const inside = (node: EventTarget | null) => node instanceof Node && !!document.getElementById(id)?.contains(node);
  const enter = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    over.current = true;
    pressed.current = false;
    if (open) clearTimeout(timer.current);
    else rest();
  };
  const leave = () => {
    over.current = false;
    if (!open) clearTimeout(timer.current);
    else later(() => { if (!over.current && !inside(document.activeElement)) setOpen(undefined); }, CLOSE_AFTER);
  };

  const [anchorRef] = useState<RefObject<PopoverAnchor>>(() => ({ current: {
    getBoundingClientRect: () => markRef.current?.getBoundingClientRect() ?? new DOMRect(),
    contains: node => !!markRef.current?.contains(node),
    // Escape returns focus only when it was inside; the preview itself does that as it leaves.
    focus: () => {},
  } }));

  return {
    /** For the element around the mark and its preview. */
    host: {
      onPointerEnter: enter,
      onPointerLeave: leave,
      // The row's menu opens there instead.
      onContextMenu: () => {
        pressed.current = true;
        close();
      },
      onFocus: (event: FocusEvent) => {
        if (event.target !== markRef.current || !markRef.current?.matches(":focus-visible")) return;
        pressed.current = false;
        rest();
      },
      onBlur: (event: FocusEvent) => {
        const next = event.relatedTarget;
        if (next === markRef.current || inside(next) || (!next && over.current)) return;
        close();
      },
    },
    mark: named ? {
      "aria-haspopup": "dialog",
      "aria-expanded": shown,
      "aria-controls": shown ? id : undefined,
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key !== "ArrowDown") return;
        event.preventDefault();
        if (event.repeat || !available) return;
        clearTimeout(timer.current);
        setOpen("enter");
      },
    } as const : undefined,
    /** A press marks. It ends the wait or the preview, and no new one opens until the pointer or focus comes again. */
    press: () => {
      pressed.current = true;
      close();
    },
    preview: shown && named && (
      <Popover id={id} label={`Reactions of ${named.owner}`} anchorRef={anchorRef} className={styles.preview}
        isPassing onClose={close}>
        <Content named={named} status={status} enter={open === "enter"} markRef={markRef} onOpen={close} />
      </Popover>
    ) as ReactNode,
  };
}

function Content({ named, status, enter, markRef, onOpen }: {
  named: NamedReactionList; status?: string; enter: boolean; markRef: RefObject<HTMLButtonElement | null>; onOpen: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { owner, place, reactions, open, away } = named;
  const canOpen = !!open;
  const hidden = useRef(away);
  useLayoutEffect(() => {
    if (enter) ref.current?.querySelector<HTMLElement>("button, [tabindex]")?.focus({ preventScroll: true });
  }, [enter, canOpen]);
  useLayoutEffect(() => { hidden.current = away; }, [away]);
  // Whatever closes the preview, focus inside it goes back to the mark instead of being lost. A mark that left
  // the screen with its board does not take it.
  useLayoutEffect(() => {
    const content = ref.current;
    const mark = markRef.current;
    return () => {
      if (!hidden.current && content?.contains(document.activeElement)) mark?.focus({ preventScroll: true });
    };
  }, [markRef]);
  const all = reactions.length > SHOWN;
  return (
    // The preview is drawn elsewhere in the page, but its events would still reach the row it belongs to.
    <div ref={ref} onClick={stop} onKeyDown={stop} onContextMenu={stop}>
      <div className={styles.summary} tabIndex={open ? undefined : -1}>
        <b>Reactions</b> <span>{status ?? owner}</span>
      </div>
      <ul className={styles.list}>
        {reactions.slice(0, SHOWN).map(({ key, name, cost, left }) => (
          <li key={key}>
            <span className={styles.line}><b>{name}</b>{left && <small data-off={left.none || undefined}>{left.text}</small>}</span>
            {cost && <small>{cost}</small>}
          </li>
        ))}
      </ul>
      {open
        ? <button type="button" className={styles.open} onClick={() => { onOpen(); open(); }}>
          {all ? `All ${reactions.length} reactions` : "Reactions"} in {place} <span aria-hidden="true">→</span></button>
        : all && <p className={styles.rest}>{reactions.length - SHOWN} more in {place}</p>}
    </div>
  );
}
