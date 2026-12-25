import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import styles from "./Notes.module.css";

export interface OutlineHeading {
  line: string;
  label: string;
  level: number;
  children: OutlineHeading[];
}

/** How far under the top of the view a heading counts as reached. */
const READING_LINE_PX = 96;

/** What the GM scrolls with; a scroll without one of them is a jump. */
const HAND_SCROLLS = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/**
 * The heading of the section being read: the last one above a line near the top of the view. Towards the
 * end of the note that line moves down to the bottom, so that the final sections get their turn too.
 */
function headingInView(body: HTMLElement): string | null {
  const view = body.getBoundingClientRect();
  if (view.height === 0) return null;
  const furthest = body.scrollHeight - body.clientHeight;
  const lastScreen = Math.min(furthest, body.clientHeight);
  const progress = lastScreen > 0 ? Math.max(0, (body.scrollTop - (furthest - lastScreen)) / lastScreen) : 0;
  const line = view.top + READING_LINE_PX + progress ** 3 * Math.max(0, view.height - READING_LINE_PX);
  let current: string | null = null;
  for (const heading of body.querySelectorAll<HTMLElement>("[data-heading-line]")) {
    const { top } = heading.getBoundingClientRect();
    // Beside each other in two columns, the later heading can stand higher; the first in view wins there.
    if (current !== null && top > line) break;
    current = heading.dataset.headingLine ?? null;
  }
  return current;
}

function OutlineList({ headings, depth = 0, current, onSelect }: {
  headings: OutlineHeading[];
  depth?: number;
  current: string | null;
  onSelect: (line: string) => void;
}) {
  return (
    <ul className={styles.outlineList}>
      {headings.map(({ line, label, children }) => (
        <li key={line}>
          <button
            type="button"
            className={styles.outlineItem}
            style={{ "--outline-depth": depth } as CSSProperties}
            aria-current={line === current ? "location" : undefined}
            onClick={() => onSelect(line)}
          >
            {label}
          </button>
          {children.length > 0 && <OutlineList headings={children} depth={depth + 1} current={current} onSelect={onSelect} />}
        </li>
      ))}
    </ul>
  );
}

/** The note's headings beside it. It keeps the section in view itself, so scrolling draws only the rail again. */
export function NoteOutline({ headings, bodyRef, follows, onSelect }: {
  headings: OutlineHeading[];
  /** What scrolls the rendered note. */
  bodyRef: RefObject<HTMLElement | null>;
  /** The rendered note is shown, not its text in the editor. */
  follows: boolean;
  onSelect: (line: string) => void;
}) {
  const railRef = useRef<HTMLElement>(null);
  const [current, setCurrent] = useState<string | null>(null);
  /** A heading was chosen here: it stays the current one, wherever the jump could end, until the GM scrolls. */
  const isChosen = useRef(false);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !follows) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      if (!isChosen.current) setCurrent(headingInView(body));
    };
    const lookSoon = () => { frame ||= requestAnimationFrame(look); };
    const letGo = () => { isChosen.current = false; };
    letGo();
    lookSoon();
    for (const type of HAND_SCROLLS) body.addEventListener(type, letGo, { passive: true });
    body.addEventListener("scroll", lookSoon, { passive: true });
    window.addEventListener("resize", lookSoon);
    return () => {
      cancelAnimationFrame(frame);
      for (const type of HAND_SCROLLS) body.removeEventListener(type, letGo);
      body.removeEventListener("scroll", lookSoon);
      window.removeEventListener("resize", lookSoon);
    };
    // New headings come with a newly rendered note, whose scroller can be a new element.
  }, [bodyRef, follows, headings]);

  // Only the rail scrolls: `scrollIntoView` could move the page around it.
  useEffect(() => {
    const rail = railRef.current;
    const item = rail?.querySelector<HTMLElement>("[aria-current]");
    if (!rail || !item) return;
    const view = rail.getBoundingClientRect();
    const { top, bottom } = item.getBoundingClientRect();
    if (top < view.top) rail.scrollTop += top - view.top;
    else if (bottom > view.bottom) rail.scrollTop += bottom - view.bottom;
  }, [current]);

  const choose = (line: string) => {
    isChosen.current = true;
    setCurrent(line);
    onSelect(line);
  };

  return (
    <nav ref={railRef} className={styles.outlineRail} aria-label="On this page">
      <p className={styles.outlineTitle}>On this page</p>
      <OutlineList headings={headings} current={follows ? current : null} onSelect={choose} />
    </nav>
  );
}
