import { useMemo, useState, type RefObject } from "react";
import { FiAlertTriangle, FiFileText, FiInfo, FiSearch } from "react-icons/fi";
import {
  fillTemplate,
  findBrokenTemplateLinks,
  listTemplates,
  noteTitleFromPath,
  stripLeadingFrontmatter,
} from "shared/domain/notes/noteTemplate.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useNote } from "../../api/query/useNoteQueries.js";
import { useSessionFields } from "../../hooks/useSessionFields.js";
import { FieldGaps } from "../FieldGaps.js";
import { EmbedScopeContext } from "../NoteMarkdown/NoteEmbed.js";
import { NoteMarkdown } from "../NoteMarkdown/NoteMarkdown.js";
import { NoteLinkContext } from "../NoteMarkdown/NotePreview.js";
import styles from "./TemplateDialog.module.css";

interface TemplateDialogProps {
  isOpen: boolean;
  notePath: string;
  notePaths: readonly string[];
  assetPaths: readonly string[];
  /** True when inserting into an empty note (template frontmatter is kept). */
  isEmptyNote: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onInsert: (text: string) => void;
  onClose: () => void;
}

export function TemplateDialog({
  isOpen,
  notePath,
  notePaths,
  assetPaths,
  isEmptyNote,
  returnFocusRef,
  onInsert,
  onClose,
}: TemplateDialogProps) {
  const [openedAt] = useState(() => new Date());
  const [filter, setFilter] = useState("");
  const [chosenPath, setChosenPath] = useState<string | null>(null);

  const templates = useMemo(() => listTemplates(notePaths), [notePaths]);
  const query = filter.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      query
        ? templates.filter(
            entry =>
              entry.name.toLowerCase().includes(query) ||
              entry.folder.toLowerCase().includes(query),
          )
        : templates,
    [query, templates],
  );

  const selected = filtered.find(entry => entry.path === chosenPath) ?? filtered[0] ?? null;
  const selectedPath = selected?.path ?? null;
  const templateNote = useNote(selectedPath, { enabled: isOpen && selectedPath !== null });

  const fields = useSessionFields(templateNote.data?.content ?? null, notePath);
  const { values } = fields;

  const prepared = useMemo(() => {
    if (!templateNote.data || !selectedPath) return null;
    const filled = fillTemplate(templateNote.data.content, {
      title: noteTitleFromPath(notePath),
      now: openedAt,
      fields: values,
    });
    const result = isEmptyNote
      ? { content: filled.startsWith("\uFEFF") ? filled.slice(1) : filled, stripped: false }
      : stripLeadingFrontmatter(filled);
    const brokenLinks = findBrokenTemplateLinks(
      result.content,
      selectedPath,
      notePath,
      { notePaths, assetPaths },
    );
    return {
      text: result.content,
      frontmatterStripped: result.stripped,
      brokenLinks,
    };
  }, [assetPaths, isEmptyNote, notePath, notePaths, openedAt, selectedPath, templateNote.data, values]);

  const canInsert = prepared !== null && !templateNote.isError && !templateNote.isPending && !fields.isLoading;

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Insert template"
      returnFocusRef={returnFocusRef}
      className={styles.dialog}
    >
      <div className={styles.body}>
        {templates.length === 0 ? (
          <div className={styles.emptyVault}>
            <FiFileText className={styles.emptyIcon} aria-hidden="true" />
            <p className={styles.emptyTitle}>No templates in this vault</p>
            <p className={styles.emptyHint}>
              Put notes in a folder named <code>Templates</code> (at any depth) to use them here.
            </p>
          </div>
        ) : (
          <div className={styles.columns}>
            <div className={styles.listPane}>
              <div className={styles.searchWrap}>
                <FiSearch className={styles.searchIcon} aria-hidden="true" />
                <input
                  type="search"
                  className={styles.searchInput}
                  aria-label="Filter templates"
                  placeholder="Filter templates…"
                  value={filter}
                  onChange={event => setFilter(event.target.value)}
                />
              </div>
              {filtered.length === 0 ? (
                <p className={styles.noMatches}>No matching templates.</p>
              ) : (
                <ul className={styles.list} aria-label="Templates">
                  {filtered.map(entry => {
                    const isSelected = entry.path === selectedPath;
                    return (
                      <li key={entry.path}>
                        <button
                          type="button"
                          className={styles.item}
                          aria-current={isSelected ? "true" : undefined}
                          onClick={() => setChosenPath(entry.path)}
                        >
                          <span className={styles.itemName}>{entry.name}</span>
                          <span className={styles.itemFolder}>{entry.folder}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className={styles.previewPane}>
              {selected && (
                <div className={styles.previewHeader}>
                  <span className={styles.previewTitle}>{selected.name}</span>
                  <span className={styles.previewFolder}>{selected.folder}</span>
                </div>
              )}

              {prepared?.frontmatterStripped && (
                <p className={styles.notice} role="status">
                  <FiInfo className={styles.noticeIcon} aria-hidden="true" />
                  <span>The template&apos;s properties block will be left out because this note is not empty.</span>
                </p>
              )}

              <FieldGaps fields={fields} />

              {prepared && prepared.brokenLinks.length > 0 && (
                <p className={styles.warning} role="status">
                  <FiAlertTriangle className={styles.warningIcon} aria-hidden="true" />
                  <span>
                    Relative Markdown {prepared.brokenLinks.length === 1 ? "path" : "paths"} may not work from this
                    note&apos;s folder and will be left as written:{" "}
                    <code>{prepared.brokenLinks.join(", ")}</code>
                  </span>
                </p>
              )}

              <div
                className={styles.previewBody}
                // Keep links inside the preview from navigating away from the open dialog.
                onClickCapture={event => {
                  if (event.target instanceof Element && event.target.closest("a[href]")) {
                    event.preventDefault();
                  }
                }}
              >
                {!selectedPath ? (
                  <p className={styles.previewState}>Select a template to preview it.</p>
                ) : templateNote.isPending ? (
                  <p className={styles.previewState} role="status">Loading template…</p>
                ) : templateNote.isError ? (
                  <p className={styles.previewError} role="alert">
                    Could not read template: {templateNote.error.message}
                  </p>
                ) : prepared && prepared.text.trim() === "" ? (
                  <p className={styles.previewState}>This template has no body text to insert.</p>
                ) : prepared ? (
                  <EmbedScopeContext.Provider value={null}>
                    <NoteLinkContext.Provider value={{ inPreview: true }}>
                      <NoteMarkdown
                        path={notePath}
                        content={prepared.text}
                        notePaths={[...notePaths]}
                        assetPaths={[...assetPaths]}
                        passage={{ range: null }}
                      />
                    </NoteLinkContext.Provider>
                  </EmbedScopeContext.Provider>
                ) : null}
              </div>
            </div>
          </div>
        )}

        <div className={styles.footer}>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!canInsert}
            onClick={() => {
              if (prepared) onInsert(prepared.text);
            }}
          >
            Insert
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
