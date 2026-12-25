import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FiArrowDown, FiArrowUp } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { textareaValue, type LineEnding } from "../../hooks/useNoteDraft.js";
import { count } from "../../services/vaultText.js";
import { loadCompare } from "./compare/loadCompare.js";
import type { Compare } from "./compare/noteCompare.js";
import styles from "./NoteHistory.module.css";

/** Below this width of the dialog the two texts share one column. */
const TWO_COLUMNS_WIDTH = 700;

interface CompareViewProps {
  left: string;
  /** With `edit` only the text to start from: give the view another key for another one. */
  right: string;
  leftLabel: string;
  rightLabel: string;
  edit?: { eol: LineEnding; takeLabel: string; onEdit: (source: string) => void };
  /** Stands before the buttons that go through the changes. */
  children?: ReactNode;
}

/** Two texts of a note beside each other, or in one column in a narrow dialog, with their changes marked. */
export function CompareView({ left, right, leftLabel, rightLabel, edit, children }: CompareViewProps) {
  const frame = useRef<HTMLDivElement>(null);
  const compare = useRef<Compare | null>(null);
  const [changes, setChanges] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [isNarrow, setIsNarrow] = useState<boolean | null>(null);
  // What was edited so far outlives a change of the width.
  const current = useRef(right);
  const latestEdit = useRef(edit);
  useLayoutEffect(() => { latestEdit.current = edit; });
  const isEditable = edit !== undefined;
  const eol = edit?.eol;
  const takeLabel = edit?.takeLabel;

  useLayoutEffect(() => {
    const box = frame.current?.closest<HTMLElement>("[role=dialog]") ?? frame.current;
    if (!box) return;
    const measure = () => {
      const { width } = box.getBoundingClientRect();
      setIsNarrow(width > 0 && width < TWO_COLUMNS_WIDTH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const shownRight = isEditable ? null : right;
  useEffect(() => {
    if (isNarrow === null) return;
    let isGone = false;
    let made: Compare | null = null;
    loadCompare().then(({ createCompare }) => {
      if (isGone || !frame.current) return;
      made = compare.current = createCompare(frame.current, {
        left,
        right: shownRight ?? current.current,
        leftLabel,
        rightLabel,
        unified: isNarrow,
        ...isEditable && {
          edit: {
            eol: eol!,
            takeLabel: takeLabel!,
            onEdit: (source: string) => {
              current.current = source;
              latestEdit.current?.onEdit(source);
            },
          },
        },
        onCount: setChanges,
      });
    }).catch((error: unknown) => {
      if (!isGone) setFailure(error instanceof Error ? error.message : "Failed to load it");
    });
    return () => {
      isGone = true;
      made?.destroy();
      compare.current = null;
    };
  }, [attempt, eol, isEditable, isNarrow, left, leftLabel, rightLabel, shownRight, takeLabel]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowDown") compare.current?.next();
    else if (event.key === "ArrowUp") compare.current?.previous();
    else return;
    event.preventDefault();
  };

  // Changes to the right text are counted by the editor, but these it cannot show.
  const onlyBytesDiffer = !isEditable && changes === 0 && left !== right && textareaValue(left) === textareaValue(right);

  return (
    // The keys of the texts and buttons inside; the div itself is not a control.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className={styles.compare} onKeyDown={onKeyDown}>
      <div className={styles.toolbar}>
        {children}
        <span className={styles.changes} role="status">
          {changes === null
            ? "Comparing…"
            : onlyBytesDiffer
              ? "Only line endings or the mark at the start of the file differ"
              : changes === 0 ? "No differences" : count(changes, "change")}
        </span>
        <Button size="sm" variant="ghost" icon={<FiArrowUp aria-hidden="true" />} title="Previous change (Alt+↑)" aria-keyshortcuts="Alt+ArrowUp" disabled={!changes} onClick={() => compare.current?.previous()}>
          Previous change
        </Button>
        <Button size="sm" variant="ghost" icon={<FiArrowDown aria-hidden="true" />} title="Next change (Alt+↓)" aria-keyshortcuts="Alt+ArrowDown" disabled={!changes} onClick={() => compare.current?.next()}>
          Next change
        </Button>
        {edit && (
          <Button size="sm" title={`${edit.takeLabel}, at the change the caret is in`} disabled={!changes} onClick={() => compare.current?.take()}>
            {edit.takeLabel}
          </Button>
        )}
      </div>
      {failure && (
        <p className={styles.problem} role="alert">
          The comparison could not be loaded: {failure}.{" "}
          <Button size="sm" onClick={() => { setFailure(null); setAttempt(value => value + 1); }}>Try again</Button>
        </p>
      )}
      <div className={styles.sides} data-narrow={isNarrow || undefined}>
        <p className={styles.side} data-side="left">{leftLabel}</p>
        <p className={styles.side} data-side="right">{rightLabel}</p>
      </div>
      <div ref={frame} className={styles.texts} />
    </div>
  );
}
