import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { FiFileText, FiSearch } from "react-icons/fi";
import { parsePageNumber } from "shared/domain/notes/linkTarget.js";
import { folderLabelOf } from "shared/domain/notes/linkText.js";
import { folderOf, nameOf } from "shared/domain/notes/noteReferences.js";
import { isPdfPath } from "shared/domain/notes/vaultPath.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { matchScore } from "src/components/Picker/soundTree.js";
import { useNoteImages } from "../../api/query/useNoteQueries.js";
import { usesText } from "../../services/vaultText.js";
import { Thumbnail } from "../Thumbnail.js";
import styles from "./VaultFilePicker.module.css";

/** More files than this are found by typing. */
const MAX_ROWS = 300;

export interface PickedFile {
  path: string;
  /** For a picture; empty for none. */
  description: string;
  /** For a PDF. */
  page: number | null;
}

interface VaultFilePickerProps {
  notePath: string;
  vaultId: string | null;
  imagePaths: readonly string[];
  pdfPaths: readonly string[];
  /** The vault has more files than were listed. */
  isCut: boolean;
  /** The selected words a link to a PDF gets. */
  label: string | undefined;
  returnFocusRef: RefObject<HTMLElement | null>;
  /** Puts the file into the note and closes this, or gives the reason why not. */
  onInsert: (file: PickedFile) => string | null;
  onClose: () => void;
}

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;

/** The files a typed name or folder could mean, best first; those beside the note before others as good. */
function findFiles(paths: readonly string[], typed: string, notePath: string): string[] {
  const term = typed.trim().toLowerCase();
  const tokens = term.split(/\s+/);
  const folder = folderOf(notePath);
  return paths
    .flatMap(path => {
      const score = term ? matchScore({ id: 0, name: nameOf(path), folderPath: path }, term, tokens) : 0;
      return score === null ? [] : [{ path, score, away: Number(folderOf(path) !== folder) }];
    })
    .sort((a, b) => a.score - b.score || a.away - b.away || compare(a.path, b.path))
    .map(({ path }) => path);
}

/** Every picture and PDF of the vault, to put one into the note. No file is copied or changed. */
export function VaultFilePicker({
  notePath, vaultId, imagePaths, pdfPaths, isCut, label, returnFocusRef, onInsert, onClose,
}: VaultFilePickerProps) {
  const id = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLLIElement>(null);
  const [typed, setTyped] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [page, setPage] = useState("");
  const [error, setError] = useState<string | null>(null);

  const files = useMemo(() => [...imagePaths, ...pdfPaths], [imagePaths, pdfPaths]);
  const found = useMemo(() => findFiles(files, typed, notePath), [files, notePath, typed]);
  const rows = found.slice(0, MAX_ROWS);
  const active = chosen !== null && rows.includes(chosen) ? chosen : rows[0] ?? null;
  const isPdf = active !== null && isPdfPath(active);

  // The uses come from a read of every note. The list does not wait for them.
  const images = useNoteImages(vaultId, { enabled: true });
  const uses = useMemo(() => new Map(images.data?.images.map(image => [image.path, image.uses])), [images.data]);

  useLayoutEffect(() => { activeRef.current?.scrollIntoView?.({ block: "nearest" }); }, [active]);

  const choose = (path: string) => {
    setChosen(path);
    setError(null);
  };

  const insert = () => {
    if (active === null) return;
    const number = page.trim() ? parsePageNumber(page.trim()) : null;
    if (isPdf && page.trim() && number === null) {
      setError("A page is a whole number from 1 up");
      return;
    }
    setError(onInsert({ path: active, description: isPdf ? "" : description, page: isPdf ? number : null }));
  };

  const onSearchKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" || event.nativeEvent.isComposing || rows.length === 0) return;
    event.preventDefault();
    const at = active === null ? -1 : rows.indexOf(active);
    choose(rows[(at + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]!);
  };

  const optionId = (index: number) => `${id}-${index}`;
  const message = files.length === 0 ? "This vault has no pictures or PDFs."
    : found.length === 0 ? "No picture or PDF matches."
      : found.length > rows.length ? `The first ${rows.length} of ${found.length.toLocaleString()}. Type to find others.`
        : isCut ? "The vault is larger than what is listed, so a file can be missing here." : null;

  return (
    <Dialog isOpen onClose={onClose} title="Insert picture or PDF" className={styles.dialog} initialFocusRef={searchRef} returnFocusRef={returnFocusRef}>
      <form className={styles.body} onSubmit={event => { event.preventDefault(); insert(); }}>
        <div className={styles.search}>
          <FiSearch aria-hidden="true" />
          <input
            ref={searchRef}
            type="text"
            role="combobox"
            aria-label="Search by name or folder"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={`${id}-list`}
            aria-activedescendant={active === null ? undefined : optionId(rows.indexOf(active))}
            placeholder="Search by name or folder"
            autoComplete="off"
            value={typed}
            onChange={event => {
              setTyped(event.target.value);
              setChosen(null);
              setError(null);
            }}
            onKeyDown={onSearchKey}
          />
        </div>
        <ul id={`${id}-list`} className={styles.list} role="listbox" aria-label="Pictures and PDFs" tabIndex={-1}>
          {rows.map((path, index) => {
            const used = uses.get(path);
            return (
              <li
                key={path}
                ref={path === active ? activeRef : undefined}
                id={optionId(index)}
                role="option"
                aria-selected={path === active}
                className={styles.file}
                // The search field keeps the focus, so the arrows go on from here.
                onMouseDown={event => event.preventDefault()}
                onClick={() => choose(path)}
                onDoubleClick={insert}
              >
                {isPdfPath(path) ? <span className={styles.pdf} aria-hidden="true"><FiFileText /></span> : <Thumbnail path={path} />}
                <span className={styles.names}>
                  <span className={styles.name}>{nameOf(path)}</span>
                  <span className={styles.folder}>{folderLabelOf(path)}</span>
                </span>
                {used !== undefined && used.length > 0 && <span className={styles.uses}>{usesText(used)}</span>}
              </li>
            );
          })}
        </ul>
        <p className={styles.message} role="status">{message}</p>
        {active !== null && (isPdf ? (
          <div className={styles.field}>
            <label htmlFor={`${id}-page`}>Page</label>
            <input id={`${id}-page`} className={styles.page} inputMode="numeric" autoComplete="off" placeholder="First" value={page}
              onChange={event => { setPage(event.target.value); setError(null); }} />
            {label && <span className={styles.message}>The link will read “{label}”.</span>}
          </div>
        ) : (
          <div className={styles.field}>
            <label htmlFor={`${id}-description`}>Description</label>
            <input id={`${id}-description`} autoComplete="off" placeholder="Optional" value={description}
              onChange={event => { setDescription(event.target.value); setError(null); }} />
          </div>
        ))}
        {error && <p className={styles.error} role="alert">{error}. Nothing was inserted.</p>}
        <div className={styles.footer}>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm" disabled={active === null}>Insert</Button>
        </div>
      </form>
    </Dialog>
  );
}
