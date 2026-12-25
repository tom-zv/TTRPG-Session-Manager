import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FiAlertTriangle, FiFileText, FiPlusSquare } from "react-icons/fi";
import type {
  NoteReferenceDTO,
  NoteReferencesResponseDTO,
  NoteSearchHitDTO,
  NoteUnsupportedReferenceDTO,
} from "shared/DTO/notes/types.js";
import { folderOf, nameOf } from "shared/domain/notes/noteReferences.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
import { useNoteReferences } from "../api/query/useNoteQueries.js";
import styles from "./Notes.module.css";

type View = "backlinks" | "problems";

/** A listed link: where it is, and why it is worth a look when it is not simply a link here. */
interface Row extends NoteSearchHitDTO {
  reason?: string;
  detail?: string;
}

const titleOf = (path: string) => nameOf(path).replace(/\.md$/, "");
const named = (path: string) => path.replace(/\.md$/, "");

const UNSUPPORTED_REASONS: Record<NoteUnsupportedReferenceDTO["syntax"], string> = {
  frontmatter: "Link in frontmatter",
  html: "HTML link",
  "reference-definition": "Reference-style link",
};

function reasonFor({ status, kind, fragment }: NoteReferenceDTO): string | undefined {
  switch (status) {
    case "resolved": return undefined;
    case "ambiguous": return kind === "image" ? "Ambiguous image" : kind === "pdf" ? "Ambiguous PDF" : "Ambiguous";
    case "missing": return kind === "image" ? "Missing image" : kind === "pdf" ? "Missing PDF" : "Missing note";
    case "missing-anchor": return fragment?.startsWith("^") ? "Missing block" : "Missing heading";
    case "unchecked": return "Note could not be read";
    case "unsupported": return "File or path not checked";
  }
}

function rowFor(reference: NoteReferenceDTO): Row {
  const { path, line, excerpt, candidates } = reference;
  return {
    path,
    line,
    excerpt,
    reason: reasonFor(reference),
    ...(candidates && { detail: "Could mean " + candidates.map(named).join(" or ") }),
  };
}

const isProblem = ({ status }: NoteReferenceDTO) =>
  status === "ambiguous" || status === "missing" || status === "missing-anchor";

/** Links to `subject` from other notes, including ambiguous ones that could mean it. */
const backlinksTo = (subject: string, references: NoteReferenceDTO[]) =>
  references.filter(reference => reference.path !== subject &&
    (reference.resolved === subject || reference.candidates?.includes(subject) === true));

function listed(data: NoteReferencesResponseDTO, view: View, subject: string | null) {
  if (view === "backlinks") {
    const rows = subject === null ? [] : backlinksTo(subject, data.references).map(rowFor);
    return { rows, unchecked: 0 };
  }
  const unchecked: Row[] = [
    ...data.references.filter(({ status }) => status === "unsupported" || status === "unchecked").map(rowFor),
    ...data.unsupported.map(({ path, line, excerpt, syntax }) => ({ path, line, excerpt, reason: UNSUPPORTED_REASONS[syntax] })),
  ];
  return { rows: [...data.references.filter(isProblem).map(rowFor), ...unchecked], unchecked: unchecked.length };
}

const count = (amount: number, one: string) => `${amount} ${amount === 1 ? one : one + "s"}`;

function incompleteText({ skippedNotes, unlistedFolders, omittedNotes }: NoteReferencesResponseDTO): string {
  return [
    skippedNotes > 0 && `${count(skippedNotes, "note")} could not be read`,
    unlistedFolders > 0 && `${count(unlistedFolders, "folder")} could not be listed`,
    omittedNotes > 0 && `${count(omittedNotes, "note")} past the limit were left out`,
  ].filter(part => part !== false).join(", ");
}

/**
 * The note whose backlinks are listed: the open one, except that opening a row of the list keeps it,
 * so the next mention can be followed too.
 */
function useSubject(currentPath: string | null) {
  const [kept, setKept] = useState<{ subject: string; opened: ReadonlySet<string> } | null>(null);
  const holds = kept !== null && currentPath !== null && (currentPath === kept.subject || kept.opened.has(currentPath));
  if (kept && !holds) setKept(null);
  const subject = holds ? kept.subject : currentPath;
  const keep = (opened: string) => {
    if (subject !== null) setKept({ subject, opened: new Set([...(holds ? kept.opened : []), currentPath!, opened]) });
  };
  return { subject, keep };
}

interface NoteReferencesProps {
  vaultId: string;
  currentPath: string | null;
  /** Whether requests may be sent (the page is shown to a GM). */
  enabled: boolean;
  /** Open the row's note and reveal its line, as a Find hit does. */
  onOpenHit: (hit: NoteSearchHitDTO, inNewTab?: boolean) => void;
  onClose: () => void;
  onRefresh?: () => void;
}

/**
 * Links to the open note, and links across the vault that lead nowhere or to more than one note.
 * ↑/↓ move through the rows, Enter opens the highlighted one and keeps focus here, Escape leaves.
 */
export function NoteReferences({ vaultId, currentPath, enabled, onOpenHit, onClose, onRefresh }: NoteReferencesProps) {
  const id = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [view, setView] = useState<View>(currentPath === null ? "problems" : "backlinks");
  const [activeIndex, setActiveIndex] = useState(0);
  const { subject, keep } = useSubject(currentPath);
  const query = useNoteReferences(vaultId, { enabled });
  const data = query.data?.vaultId === vaultId ? query.data : undefined;
  const { rows, unchecked } = data ? listed(data, view, subject) : { rows: [], unchecked: 0 };
  const active = rows.length > 0 ? Math.min(activeIndex, rows.length - 1) : -1;
  const optionId = (index: number) => `${id}-row-${index}`;

  // Another list starts at its first row.
  const listKey = view === "problems" ? view : `${view}:${subject}`;
  const [shownList, setShownList] = useState(listKey);
  if (shownList !== listKey) {
    setShownList(listKey);
    setActiveIndex(0);
  }

  useEffect(() => listRef.current?.focus(), []);
  useEffect(() => {
    if (active >= 0) document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
  });

  const open = (index: number, inNewTab = false) => {
    const row = rows[index];
    if (!row) return;
    setActiveIndex(index);
    if (view === "backlinks") keep(row.path);
    onOpenHit({ path: row.path, line: row.line, excerpt: row.excerpt }, inNewTab);
  };

  const rowMenu = useContextMenu<number>(index => rows[index] ? {
    label: `Actions for ${titleOf(rows[index].path)}`,
    items: [
      { label: "Open", icon: <FiFileText />, onSelect: () => open(index) },
      { label: "Open in new tab", icon: <FiPlusSquare />, onSelect: () => open(index, true) },
    ],
  } : null);

  const onKeyDown = (event: KeyboardEvent) => {
    const moves: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: rows.length - 1 };
    const next = moves[event.key];
    if (next !== undefined) {
      event.preventDefault();
      setActiveIndex(Math.max(0, Math.min(rows.length - 1, next)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      open(active);
    }
  };

  const problemCount = data?.references.filter(isProblem).length;
  const backlinkCount = data && subject !== null ? backlinksTo(subject, data.references).length : undefined;

  let status: ReactNode = null;
  if (query.isError) {
    status = (
      <div className={styles.findError} role="alert">
        <FiAlertTriangle aria-hidden="true" />
        <span>{query.error.message}</span>
        <Button size="sm" onClick={() => void query.refetch()}>Retry</Button>
      </div>
    );
  } else if (query.data && !data) {
    status = (
      <div className={styles.findError} role="alert">
        <FiAlertTriangle aria-hidden="true" />
        <span>The vault changed.</span>
        <Button size="sm" onClick={() => { onRefresh?.(); void query.refetch(); }}>Refresh</Button>
      </div>
    );
  } else if (!data) {
    status = <p className={styles.findHint} role="status">Checking links…</p>;
  } else if (view === "backlinks" && subject === null) {
    status = <p className={styles.findHint}>Open a note to see the links to it.</p>;
  } else if (view === "backlinks" && rows.length === 0) {
    status = <p className={styles.findHint} role="status">No saved note links to {titleOf(subject!)}.</p>;
  } else if (view === "problems" && problemCount === 0) {
    status = <p className={styles.findHint} role="status">No broken or ambiguous links found.</p>;
  }

  return (
    // Escape anywhere in the panel leaves it.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className={styles.findPanel}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className={styles.referenceViews} role="group" aria-label="Which links">
        {([["backlinks", "Links here", backlinkCount], ["problems", "Problems", problemCount]] as const).map(([name, label, amount]) => (
          <Button key={name} variant="ghost" size="sm" className={styles.panePill} aria-pressed={view === name} onClick={() => setView(name)}>
            {label}{amount !== undefined && ` (${amount})`}
          </Button>
        ))}
      </div>
      {view === "backlinks" && subject !== null && (
        <p className={styles.findHint}>Links to <strong>{titleOf(subject)}</strong>{folderOf(subject) && ` in ${folderOf(subject)}`}</p>
      )}

      {status}
      {data && !data.complete && (
        <p className={styles.findPartial} role="status">
          <FiAlertTriangle aria-hidden="true" />
          <span>This list may be incomplete: {incompleteText(data)}.</span>
        </p>
      )}
      {unchecked > 0 && <p className={styles.findHint}>{count(unchecked, "link")} could not be checked, listed last.</p>}

      <ul
        ref={listRef}
        role="listbox"
        aria-label={view === "backlinks" ? "Links to this note" : "Link problems"}
        aria-activedescendant={active >= 0 ? optionId(active) : undefined}
        aria-busy={query.isFetching}
        tabIndex={0}
        className={styles.findResults}
        onKeyDown={onKeyDown}
      >
        {rows.map((row, index) => {
          const folder = folderOf(row.path);
          return (
            // The list owns keyboard focus through aria-activedescendant.
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <li
              key={index}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className={styles.findHit}
              // Keep focus in the list so the keyboard keeps working after a click.
              onMouseDown={event => event.preventDefault()}
              onClick={() => { listRef.current?.focus(); open(index); }}
              onContextMenu={event => rowMenu.open(event, index)}
            >
              <span className={styles.findHitHead}>
                <FiFileText className={styles.noteIcon} aria-hidden="true" />
                <span className={styles.findHitTitle}>{titleOf(row.path)}</span>
                <span className={styles.findHitLine}>line {row.line}</span>
              </span>
              {folder && <span className={styles.noteFolder}>{folder}</span>}
              {row.reason && <Badge tone="warning" className={styles.referenceReason}>{row.reason}</Badge>}
              <span className={styles.findHitExcerpt}>{row.excerpt}</span>
              {row.detail && <span className={styles.findHitExcerpt}>{row.detail}</span>}
            </li>
          );
        })}
      </ul>
      {rowMenu.menu}
    </div>
  );
}
