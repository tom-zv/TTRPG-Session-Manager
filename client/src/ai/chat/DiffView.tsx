import { useMemo, useState } from "react";
import { LuChevronDown, LuChevronUp } from "react-icons/lu";
import { diffLines } from "./diffLines.js";
import styles from "./Message.module.css";

const MARKS = { same: " ", added: "+", removed: "−" };

/** What changed in one note, folded after `foldAfter` lines. */
export const DiffView = ({ before, after, foldAfter = 12 }: { before: string | null; after: string | null; foldAfter?: number }) => {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  const [isOpen, setIsOpen] = useState(false);
  // Folding two lines away costs as much room as they take.
  const folds = lines.length > foldAfter + 2;
  const shown = folds && !isOpen ? lines.slice(0, foldAfter) : lines;
  return (
    <div className={styles.diff}>
      <div className={styles.diffLines}>
        {shown.map((line, index) => line.type === "gap" ? (
          <div key={index} className={styles.diffGap}>{line.text}</div>
        ) : (
          <div key={index} className={styles.diffLine} data-type={line.type}>
            <span className={styles.diffMark} aria-hidden="true">{MARKS[line.type]}</span>
            {line.type !== "same" && <span className="visually-hidden">{line.type === "added" ? "Added: " : "Removed: "}</span>}
            <span className={styles.diffText}>
              {line.words?.map((word, at) => word.isChanged ? <mark key={at}>{word.text}</mark> : word.text) ?? line.text}
            </span>
          </div>
        ))}
      </div>
      {folds && (
        <button type="button" className={styles.diffFold} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
          {isOpen ? "Show less" : `${lines.length - foldAfter} more lines`}
          {isOpen ? <LuChevronUp aria-hidden="true" /> : <LuChevronDown aria-hidden="true" />}
        </button>
      )}
    </div>
  );
};
