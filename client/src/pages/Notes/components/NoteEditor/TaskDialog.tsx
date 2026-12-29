import { GFM, parser } from "@lezer/markdown";
import { useMemo, useState, type RefObject } from "react";
import { scanObsidianSpans } from "shared/domain/notes/actionScanner.js";
import { linkTextFor, spliceLink } from "shared/domain/notes/linkText.js";
import type { VaultPaths } from "shared/domain/notes/noteReferences.js";
import { previousNotePath } from "shared/domain/notes/sessionFields.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useNote } from "../../api/query/useNoteQueries.js";
import styles from "./TaskDialog.module.css";

const markdown = parser.configure(GFM);

/** Keep the first line of each list item, without its enclosing quote or list indentation. */
function tasksIn(content: string, openOnly: boolean) {
  const source = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const spans = scanObsidianSpans(source);
  const tasks = new Map<string, string>();
  let span = 0;
  markdown.parse(source).iterate({
    enter(node) {
      if (node.name !== "TaskMarker") return;
      if (openOnly && source.slice(node.from, node.to) !== "[ ]") return;
      while (spans[span] && spans[span]!.end <= node.from) span++;
      if (spans[span] && spans[span]!.start <= node.from) return;
      const start = node.node.parent?.parent?.from;
      if (start === undefined || source.slice(start, node.from).includes("\n")) return;
      const newline = source.indexOf("\n", node.to);
      const end = newline < 0 ? source.length : newline;
      const words = source.slice(node.to, end).trim();
      if (words && !tasks.has(words)) tasks.set(words, source.slice(start, end));
    },
  });
  return tasks;
}

interface TaskDialogProps {
  path: string;
  draft: string;
  vault: VaultPaths;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onCopy: (next: string) => string | null;
}

export function TaskDialog({ path, draft, vault, returnFocusRef, onClose, onCopy }: TaskDialogProps) {
  const [chosen, setChosen] = useState(() => previousNotePath(path, vault.notePaths) ?? "");
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const from = chosen !== path && vault.notePaths.includes(chosen) ? chosen : "";
  const note = useNote(from || null, { enabled: !!from });
  const target = useMemo(() => from && linkTextFor(from, path, vault), [from, path, vault]);
  const existing = useMemo(() => tasksIn(draft, false), [draft]);
  const tasks = useMemo(() => [...tasksIn(note.data?.content ?? "", true)], [note.data]);
  const lines = tasks.filter(([words, line]) => !existing.has(words) && selected.includes(line)).map(([, line]) => line);

  function copy() {
    if (!target || !lines.length) return;
    const eol = /\r\n|\r|\n/.exec(draft)?.[0] ?? "\n";
    const gap = draft === "" || draft === "\uFEFF" || draft.endsWith(eol + eol) ? "" : draft.endsWith(eol) ? eol : eol + eol;
    const before = draft + gap + "From ";
    const linked = spliceLink(before + eol + eol + lines.join(eol), {
      range: { start: before.length, end: before.length },
      path: from, fromPath: path, vault, parts: { target },
    });
    setError(linked.ok ? onCopy(linked.value.source) : linked.error);
  }

  const message = !from ? null
    : !target ? <p role="alert">This note can’t be linked from here.</p>
      : note.isError ? <p role="alert">{note.error.message}</p>
        : note.isFetching || note.isPending ? <p role="status">Reading tasks…</p>
          : tasks.length === 0 ? <p>No open tasks in this note.</p>
            : null;

  return (
    <Dialog isOpen className={styles.dialog} title="Copy open tasks" onClose={onClose} returnFocusRef={returnFocusRef} keepScrollOnReturn>
      <div className={styles.body}>
        <label>
          Previous note
          <select value={from} onChange={event => {
            setChosen(event.target.value);
            setSelected([]);
            setError(null);
          }}>
            <option value="">Choose a note…</option>
            {vault.notePaths.filter(entry => entry !== path).map(entry => <option key={entry}>{entry}</option>)}
          </select>
        </label>
        <p>Copies go at the end of this draft with a link to the saved note. They don’t sync. Save manually to keep them.</p>
        {message}
        {from && !message && (
          <div className={styles.tasks}>
            {tasks.map(([words, line]) => (
              <label key={words}>
                <input
                  type="checkbox"
                  disabled={existing.has(words)}
                  checked={selected.includes(line)}
                  onChange={event => setSelected(event.target.checked ? [...selected, line] : selected.filter(item => item !== line))}
                />
                <span>{line}{existing.has(words) && " (already in draft)"}</span>
              </label>
            ))}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <div className={styles.footer}>
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" disabled={!target || note.isFetching || note.isError || !lines.length} onClick={copy}>Copy to end</Button>
        </div>
      </div>
    </Dialog>
  );
}
