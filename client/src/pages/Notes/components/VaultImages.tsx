import { useEffect, useMemo, useRef, useState } from "react";
import { FiImage } from "react-icons/fi";
import type { NoteImageDTO, NoteOperationLinkDTO } from "shared/DTO/notes/types.js";
import { MAX_TRASH_SOURCES } from "shared/DTO/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useNoteImages } from "../api/query/useNoteQueries.js";
import { count, formatSize } from "../services/vaultText.js";
import { AuthImage } from "./NoteMarkdown/AuthImage.js";
import { assetUrl } from "./NoteMarkdown/noteUrls.js";
import { Issues } from "./VaultIssues.js";
import type { TrashRequest } from "./VaultTrash.js";
import moveStyles from "./VaultMove.module.css";
import styles from "./VaultImages.module.css";

/** Loads its picture once it comes near the visible part of the list. */
function Thumbnail({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [isNear, setIsNear] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setIsNear(true);
      observer.disconnect();
    }, { rootMargin: "100px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  // The row's label names it.
  return <span ref={ref} className={styles.thumbnail} aria-hidden="true">{isNear && <AuthImage src={assetUrl(path)} />}</span>;
}

/** "Used in 2 notes", with a canvas counted apart: it cannot be opened here. */
function usesText(uses: readonly NoteOperationLinkDTO[]): string {
  const paths = [...new Set(uses.map(use => use.path))];
  const notes = paths.filter(path => path.endsWith(".md")).length;
  const canvases = paths.length - notes;
  return `Used in ${[notes > 0 && count(notes, "note"), canvases > 0 && count(canvases, "canvas", "canvases")].filter(Boolean).join(" and ")}`;
}

interface ImageRowProps {
  image: NoteImageDTO;
  isComplete: boolean;
  isChosen: boolean;
  /** Null when nothing can be removed. */
  onChoose: ((isChosen: boolean) => void) | null;
  onOpenNote: (place: NoteOperationLinkDTO) => void;
}

function ImageRow({ image: { path, size, uses }, isComplete, isChosen, onChoose, onOpenNote }: ImageRowProps) {
  return (
    <li className={styles.image}>
      <label className={styles.choice}>
        <input type="checkbox" checked={isChosen} disabled={onChoose === null} onChange={event => onChoose?.(event.target.checked)} />
        <Thumbnail path={path} />
        <span className={styles.path}>{path}</span>
        <span className={styles.meta}>{formatSize(size)}</span>
      </label>
      {uses.length === 0 ? <span className={styles.meta}>{isComplete ? "Possibly unused" : "Use unknown"}</span> : (
        <details className={styles.uses}>
          <summary>{usesText(uses)}</summary>
          <ul>
            {uses.map((use, index) => (
              // One line can hold the image twice, and nothing here is reordered.
              // eslint-disable-next-line react/no-array-index-key
              <li key={index}>
                {use.path.endsWith(".md")
                  ? <button type="button" className={styles.place} onClick={() => onOpenNote(use)}>{use.path}, line {use.line}</button>
                  : use.path}
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

interface VaultImagesProps {
  vaultId: string | null;
  isOpen: boolean;
  /** Why nothing can go to the trash. The images are listed all the same. */
  problems: string[];
  /** Their images are looked up in the saved text only. */
  hasUnsavedNotes: boolean;
  onClose: () => void;
  onTrash: (request: TrashRequest) => void;
  onOpenNote: (place: NoteOperationLinkDTO) => void;
}

/** The images of the vault and the notes that use each, to find those that nothing uses. */
export function VaultImages({ vaultId, isOpen, problems, hasUnsavedNotes, onClose, onTrash, onOpenNote }: VaultImagesProps) {
  const query = useNoteImages(vaultId, { enabled: isOpen });
  const data = query.data?.vaultId === vaultId ? query.data : undefined;
  const [onlyUnused, setOnlyUnused] = useState(true);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    // Every opening starts with nothing chosen.
    setOnlyUnused(true);
    setChosen(new Set());
  }
  const shown = useMemo(() => data?.images.filter(image => !onlyUnused || image.uses.length === 0) ?? [], [data, onlyUnused]);
  // Only what the GM can see is ever sent.
  const sources = shown.map(image => image.path).filter(path => chosen.has(path));
  const isTooMany = sources.length > MAX_TRASH_SOURCES;
  // An older list may not know a use made since.
  const canTrash = problems.length === 0 && sources.length > 0 && !isTooMany && !query.isFetching;
  const filterName = data?.complete === false ? "Use unknown" : "Possibly unused";

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Images" className={styles.dialog}>
      <div className={moveStyles.body}>
        <Issues tone="warning" title="Images cannot be removed yet" issues={problems.map(message => ({ message, links: [] }))} />
        {data?.incompleteReason && (
          <Issues tone="warning" title="It is not certain which images are unused" issues={[{ message: data.incompleteReason, links: [] }]} />
        )}
        {hasUnsavedNotes && <p className={moveStyles.hint}>Unsaved changes in open notes are not looked at. Save them first.</p>}
        {!data && query.isFetching && <p className={moveStyles.hint} role="status">Looking for images in every note…</p>}
        {query.isError && (
          <p className={moveStyles.refusal} role="alert">{query.error.message} <Button size="sm" onClick={() => void query.refetch()}>Retry</Button></p>
        )}
        {data && data.images.length === 0 && <EmptyState compact headingLevel={3} icon={<FiImage />} title="No images in the vault" />}
        {data && data.images.length > 0 && (
          <>
            <div className={styles.toolbar}>
              <Button size="sm" variant="ghost" aria-pressed={onlyUnused} onClick={() => setOnlyUnused(value => !value)}>{filterName}</Button>
              <span className={styles.meta} role="status">{shown.length.toLocaleString()} of {count(data.images.length, "image")}</span>
              <Button
                size="sm"
                variant="danger-ghost"
                aria-haspopup="dialog"
                // Not `disabled`: the focus comes back here once the chosen images are gone.
                aria-disabled={!canTrash || undefined}
                onClick={() => { if (canTrash) onTrash({ how: "trash", sources }); }}
              >
                Move to trash{sources.length > 0 && ` (${sources.length})`}
              </Button>
            </div>
            {isTooMany && <p className={moveStyles.refusal} role="alert">At most {MAX_TRASH_SOURCES} images can go at once.</p>}
            {shown.length === 0 ? <p className={moveStyles.hint}>Every image is used by a note or canvas.</p> : (
              <ul className={styles.list} aria-label="Images">
                {shown.map(image => (
                  <ImageRow
                    key={image.path}
                    image={image}
                    isComplete={data.complete}
                    isChosen={chosen.has(image.path)}
                    onChoose={problems.length > 0 ? null : isChosen => setChosen(current => {
                      const next = new Set(current);
                      if (isChosen) next.add(image.path);
                      else next.delete(image.path);
                      return next;
                    })}
                    onOpenNote={onOpenNote}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
