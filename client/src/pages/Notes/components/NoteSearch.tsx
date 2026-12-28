import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FiAlertTriangle, FiFileText, FiPlusSquare, FiX } from "react-icons/fi";
import { LuTextSearch } from "react-icons/lu";
import type { NoteSearchHitDTO } from "shared/DTO/notes/types.js";
import { originalRange } from "shared/domain/notes/noteSearch.js";
import { Button } from "src/components/Button/Button.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
import { useDebouncedValue } from "src/hooks/useDebouncedValue.js";
import { isPartialSearch, searchableQuery, useNoteSearch, MAX_SEARCH_LENGTH, MIN_SEARCH_LENGTH } from "../api/query/useNoteQueries.js";
import styles from "./Notes.module.css";

/** Typing pauses this long before a search is sent. */
const SEARCH_DELAY_MS = 200;

const titleOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

function highlight(text: string, query: string): ReactNode {
  const needle = query.toLowerCase();
  const index = text.toLowerCase().indexOf(needle);
  if (!needle || index === -1) return text;
  const { start, end } = originalRange(text, index, needle.length);
  return (
    <>
      {text.slice(0, start)}
      <mark className={styles.matchHighlight}>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

interface NoteSearchProps {
  /** Whether requests may be sent (the page is shown to a GM). */
  enabled: boolean;
  /** Open the hit's note and reveal its line. */
  onOpenHit: (hit: NoteSearchHitDTO, inNewTab?: boolean) => void;
  /** Leave Find; the explorer puts focus back where Find was opened. */
  onClose: () => void;
}

/**
 * Find in the saved text of every note. A combobox: ↑/↓ move through the hits, Enter opens the
 * highlighted one and keeps focus here so another hit can follow, Escape leaves Find.
 */
export function NoteSearch({ enabled, onOpenHit, onClose }: NoteSearchProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => inputRef.current?.focus(), []);

  const query = useDebouncedValue(text, SEARCH_DELAY_MS);

  const search = useNoteSearch(query, { enabled });
  const sent = searchableQuery(query);
  // A query still being typed has no results yet, even if an older one does.
  const settled = sent !== null && sent === searchableQuery(text);
  const result = settled ? search.data : undefined;
  const hits = result?.hits ?? [];
  // New results start at their first hit.
  const [shownResult, setShownResult] = useState(result);
  if (shownResult !== result) {
    setShownResult(result);
    setActiveIndex(0);
  }
  const active = hits.length > 0 ? Math.min(activeIndex, hits.length - 1) : -1;
  const optionId = (index: number) => `${id}-hit-${index}`;

  useEffect(() => {
    if (active < 0) return;
    document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
  });

  const open = (index: number, inNewTab = false) => {
    const hit = hits[index];
    if (!hit) return;
    setActiveIndex(index);
    onOpenHit(hit, inNewTab);
  };

  const hitMenu = useContextMenu<number>(index => hits[index] ? {
    label: `Actions for ${titleOf(hits[index].path)}`,
    items: [
      { label: "Open", icon: <FiFileText />, onSelect: () => open(index) },
      { label: "Open in new tab", icon: <FiPlusSquare />, onSelect: () => open(index, true) },
    ],
  } : null);

  let status: ReactNode = null;
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    status = <p className={styles.findHint}>Search the text of every saved note.</p>;
  } else if (trimmed.length < MIN_SEARCH_LENGTH) {
    status = <p className={styles.findHint}>Type at least {MIN_SEARCH_LENGTH} characters.</p>;
  } else if (searchableQuery(text) === null) {
    status = <p className={styles.findHint}>Search for at most {MAX_SEARCH_LENGTH} characters.</p>;
  } else if (!settled || search.isPending) {
    status = <p className={styles.findHint} role="status">Searching…</p>;
  } else if (search.isError) {
    status = (
      <div className={styles.findError} role="alert">
        <FiAlertTriangle aria-hidden="true" />
        <span>{search.error.message}</span>
        <Button size="sm" onClick={() => void search.refetch()}>Retry</Button>
      </div>
    );
  } else if (result && hits.length === 0) {
    status = (
      <p className={styles.findHint} role="status">
        No saved notes contain “{sent}”.
        {isPartialSearch(result) && " Some notes could not be searched."}
      </p>
    );
  }

  const partial = result && hits.length > 0 && isPartialSearch(result) ? (
    <p className={styles.findPartial} role="status">
      <FiAlertTriangle aria-hidden="true" />
      <span>
        Results may be incomplete
        {result.skipped > 0 && `: ${result.skipped} ${result.skipped === 1 ? "note" : "notes"} could not be read`}
        {result.truncated && (result.skipped > 0 ? ", and the list was cut short" : ": the list was cut short")}.
      </span>
    </p>
  ) : null;

  return (
    <div className={styles.findPanel}>
      <div className={styles.searchWrap}>
        <label htmlFor={id} className="visually-hidden">Find in notes</label>
        <LuTextSearch className={styles.searchIcon} aria-hidden="true" />
        <input
          ref={inputRef}
          id={id}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={hits.length > 0}
          aria-controls={`${id}-hits`}
          aria-activedescendant={active >= 0 ? optionId(active) : undefined}
          className={styles.searchInput}
          placeholder="Find in notes…"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (hits.length === 0) return;
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActiveIndex(Math.min(hits.length - 1, Math.max(0, active + step)));
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (active >= 0) open(active);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
        />
        {text && (
          <button
            type="button"
            className={styles.searchClear}
            aria-label="Clear search"
            onClick={() => {
              setText("");
              inputRef.current?.focus();
            }}
          >
            <FiX aria-hidden="true" />
          </button>
        )}
      </div>

      {status}
      {partial}

      <ul id={`${id}-hits`} role="listbox" aria-label="Search results" className={styles.findResults}>
        {hits.map((hit, index) => {
          const folder = folderOf(hit.path);
          return (
            // The combobox owns keyboard focus through aria-activedescendant.
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <li
              key={hit.path}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className={styles.findHit}
              // Keep focus in the field so the keyboard keeps working after a click.
              onMouseDown={event => event.preventDefault()}
              onClick={() => open(index)}
              onContextMenu={event => hitMenu.open(event, index)}
            >
              <span className={styles.findHitHead}>
                <FiFileText className={styles.noteIcon} aria-hidden="true" />
                <span className={styles.findHitTitle}>{highlight(titleOf(hit.path), sent ?? "")}</span>
                <span className={styles.findHitLine}>line {hit.line}</span>
              </span>
              {folder && <span className={styles.noteFolder}>{folder}</span>}
              <span className={styles.findHitExcerpt}>{highlight(hit.excerpt, sent ?? "")}</span>
            </li>
          );
        })}
      </ul>
      {hitMenu.menu}
    </div>
  );
}
