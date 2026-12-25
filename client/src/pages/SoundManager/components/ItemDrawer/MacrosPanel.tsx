import React, { useId, useRef, useState } from "react";
import { LuAudioLines, LuPlus, LuSearchX, LuTriangleAlert } from "react-icons/lu";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useDeleteCollections } from "../../api/collections/index.js";
import { useCollectionQuery } from "../../api/collections/useCollectionQueries.js";
import { useAudioItemControls, useAudioItemState } from "../../services/AudioService/AudioContext.js";
import { isAudioMacro, type AudioItem, type AudioMacro } from "../../types/AudioItem.js";
import { useItemDragDrop } from "../CollectionItemsDisplay/hooks/useItemDragDrop.js";
import { MacroEditorDialog } from "../MacroEditor/MacroEditorDialog.js";
import { canToggleMacro, MacroRow } from "./MacroRow.js";
import styles from "./MacrosPanel.module.css";

/** How many names the delete question lists before it counts the rest. */
const NAMED_IN_QUESTION = 5;

const soundMatch = (macro: AudioMacro, needle: string) =>
  macro.items?.find((item) => item.name.toLowerCase().includes(needle))?.name;

const ownTextMatches = (macro: AudioMacro, needle: string) =>
  `${macro.name}\n${macro.description ?? ""}`.toLowerCase().includes(needle);

const quoted = (macros: readonly AudioMacro[]) => macros.map(({ name }) => `“${name}”`).join(", ");

function deleteQuestion(macros: readonly AudioMacro[]) {
  const rest = macros.length - NAMED_IN_QUESTION;
  const names = quoted(macros.slice(0, NAMED_IN_QUESTION)) + (rest > 0 ? ` and ${rest} more` : "");
  const [them, their] = macros.length === 1 ? ["the macro", "its"] : ["the macros", "their"];
  return `Delete ${names}? This removes ${them} from every soundboard and breaks ${their} links in Notes. The original sounds stay in the library.`;
}

/**
 * The Macros tab of the library: every macro, searchable, to play, edit, delete or drag onto a
 * soundboard. The list is one Tab stop; arrows move through it.
 */
export const MacrosPanel: React.FC = () => {
  const { data: list, isPending, isError, isFetching, refetch } = useCollectionQuery("macro", -1);
  const { mutateAsync: deleteMacros } = useDeleteCollections("macro");
  const { toggleAudioItem } = useAudioItemControls();
  const { getAudioItemPlayState } = useAudioItemState();

  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [anchorId, setAnchorId] = useState<number>();
  const [activeId, setActiveId] = useState<number>();
  /** The open editor: on a stored macro, on a copy of one, or on a blank one. */
  const [editor, setEditor] = useState<{ macroId?: number; copyOfId?: number }>();
  const [deleting, setDeleting] = useState<AudioMacro[]>();
  const [deleteError, setDeleteError] = useState<string>();
  const [isDeleting, setIsDeleting] = useState(false);
  // Set at once, before a render can take the Delete commands away.
  const deletePending = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<number, HTMLDivElement>());
  const helpId = useId();

  // An optimistic create holds a name only until the list is read again.
  const macros = (list?.items ?? []).filter(isAudioMacro);
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? macros.filter((macro) => ownTextMatches(macro, needle) || soundMatch(macro, needle) !== undefined)
    : macros;
  // A row that leaves the list leaves the selection too, so it cannot come back selected and no
  // command reaches a macro the search hides. Own state rather than `useSelection`, whose range only
  // adds: here Shift moves the far end of the range, and Ctrl+A sets the whole selection.
  const isShown = (id: number) => shown.some((macro) => macro.id === id);
  if (!selectedIds.every(isShown)) setSelectedIds(selectedIds.filter(isShown));
  if (anchorId !== undefined && !isShown(anchorId)) setAnchorId(undefined);
  const selected = shown.filter(({ id }) => selectedIds.includes(id));
  const activeIndex = Math.max(0, shown.findIndex(({ id }) => id === activeId));

  const { dragItemProps } = useItemDragDrop({
    collectionId: -1,
    collectionType: "macro",
    items: shown,
    selectedItemIds: selected.map(({ id }) => id),
    isDragSource: true,
  });

  const isPlaying = (macro: AudioMacro) => getAudioItemPlayState(macro, list) === "playing";
  const toggle = (macro: AudioMacro) => {
    if (canToggleMacro(macro, isPlaying(macro))) toggleAudioItem(macro, list);
  };

  const select = (id: number, toggleOne: boolean, range: boolean) => {
    const from = shown.findIndex((macro) => macro.id === anchorId);
    if (range && from >= 0) {
      const to = shown.findIndex((macro) => macro.id === id);
      setSelectedIds(shown.slice(Math.min(from, to), Math.max(from, to) + 1).map((macro) => macro.id));
      return;
    }
    setAnchorId(id);
    setSelectedIds((ids) => {
      if (!toggleOne) return [id];
      return ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];
    });
  };

  const focusRow = (index: number) => {
    const macro = shown[index];
    if (!macro) return undefined;
    setActiveId(macro.id);
    rowRefs.current.get(macro.id)?.focus();
    return macro;
  };

  const askToDelete = (items: AudioItem[]) => {
    if (deletePending.current) return;
    setDeleteError(undefined);
    setDeleting(items.filter(isAudioMacro));
  };

  const confirmDelete = async () => {
    const targets = deleting ?? [];
    setDeleting(undefined);
    if (deletePending.current || targets.length === 0) return;
    deletePending.current = true;
    setIsDeleting(true);
    try {
      await deleteMacros({ ids: targets.map(({ id }) => id) });
    } catch (error) {
      console.error("Could not delete macros:", error);
      // The error does not say which failed, so read what is still there.
      const fresh = await refetch();
      if (!fresh.isSuccess) {
        setDeleteError("Could not delete every macro, and the list did not reload.");
      } else {
        const left = targets.filter((macro) => fresh.data.items?.some(({ id }) => id === macro.id));
        if (left.length > 0) {
          setDeleteError(`Could not delete ${quoted(left)}. Try again.`);
          // Selected for another try, unless something else has been selected meanwhile.
          setSelectedIds((ids) => (ids.length > 0 ? ids : left.map(({ id }) => id)));
        }
      }
    } finally {
      deletePending.current = false;
      setIsDeleting(false);
      // The row that had focus is gone.
      if (document.activeElement === document.body) searchRef.current?.focus();
    }
  };

  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, macro: AudioMacro, index: number) => {
    const row = event.currentTarget;
    const target = event.target as HTMLElement;
    // The item menu is portaled out of the row and handles its own keys.
    if (!row.contains(target)) return;
    const consume = () => {
      event.preventDefault();
      event.stopPropagation();
    };

    if (target !== row) {
      const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>("button:enabled"));
      if (event.key === "Escape" || event.key === "F2") row.focus();
      else if (event.key === "ArrowRight") buttons[(buttons.indexOf(target as HTMLButtonElement) + 1) % buttons.length]?.focus();
      else if (event.key === "ArrowLeft") buttons.at(buttons.indexOf(target as HTMLButtonElement) - 1)?.focus();
      else return;
      consume();
      return;
    }

    const move = (next: number) => {
      const reached = focusRow(next);
      if (!reached || !event.shiftKey) return;
      if (anchorId === undefined || !selectedIds.includes(anchorId)) {
        setAnchorId(macro.id);
        setSelectedIds([macro.id, reached.id]);
      } else select(reached.id, false, true);
    };

    switch (event.key) {
      case "ArrowDown": move(index + 1); break;
      case "ArrowUp":
        if (index === 0 && !event.shiftKey) searchRef.current?.focus();
        else move(index - 1);
        break;
      case "Home": move(0); break;
      case "End": move(shown.length - 1); break;
      case "ArrowRight":
      case "F2":
        row.querySelector<HTMLButtonElement>("button:enabled")?.focus();
        break;
      case "Enter": toggle(macro); break;
      case " ": select(macro.id, true, event.shiftKey); break;
      case "a":
      case "A":
        if (!event.ctrlKey && !event.metaKey) return;
        setSelectedIds(shown.map(({ id }) => id));
        break;
      case "Delete":
        askToDelete(selected.some(({ id }) => id === macro.id) ? selected : [macro]);
        break;
      case "Escape":
        // With nothing selected, Escape goes on to close the library.
        if (selected.length === 0) return;
        setSelectedIds([]);
        break;
      default: return;
    }
    consume();
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && needle && shown[0]) toggle(shown[0]);
    else if (event.key === "ArrowDown" && shown.length > 0) focusRow(activeIndex);
    else if (event.key === "Escape" && query) setQuery("");
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const newMacro = (
    <Button variant="primary" size="sm" icon={<LuPlus />} onClick={() => setEditor({})}>
      New macro
    </Button>
  );

  let body: React.ReactNode;
  if (isPending) {
    body = (
      <div className={styles.loading} aria-busy="true">
        <span className="visually-hidden" role="status">Loading macros…</span>
        {[0, 1, 2, 3].map((row) => <span key={row} className={`skeleton ${styles.skeleton}`} aria-hidden />)}
      </div>
    );
  } else if (!list) {
    body = (
      <div role="alert">
        <EmptyState
          compact
          headingLevel={3}
          icon={<LuTriangleAlert />}
          title="Macros did not load"
          action={<Button size="sm" loading={isFetching} onClick={() => void refetch()}>Retry</Button>}
        >
          Check the connection to the server.
        </EmptyState>
      </div>
    );
  } else if (macros.length === 0) {
    body = (
      <EmptyState compact headingLevel={3} icon={<LuAudioLines />} title="No macros yet">
        A macro plays several sounds together, each with its own delay and volume.
      </EmptyState>
    );
  } else if (shown.length === 0) {
    body = (
      <EmptyState
        compact
        headingLevel={3}
        icon={<LuSearchX />}
        title="No macros match"
        action={<Button size="sm" onClick={() => { setQuery(""); searchRef.current?.focus(); }}>Clear search</Button>}
      >
        Search looks at names, descriptions and the sounds inside.
      </EmptyState>
    );
  } else {
    body = (
      <div role="grid" aria-label="Macros" aria-multiselectable="true" aria-describedby={helpId} className={styles.list}>
        {shown.map((macro, index) => {
          const drag = dragItemProps(macro);
          return (
            <MacroRow
              {...drag}
              key={macro.id}
              ref={(element) => {
                if (element) rowRefs.current.set(macro.id, element);
                else rowRefs.current.delete(macro.id);
              }}
              macro={macro}
              playing={isPlaying(macro)}
              active={index === activeIndex}
              selected={selected.includes(macro)}
              selection={selected}
              matchedSound={needle && !ownTextMatches(macro, needle) ? soundMatch(macro, needle) : undefined}
              onToggle={() => toggle(macro)}
              onEdit={() => setEditor({ macroId: macro.id })}
              onDuplicate={() => setEditor({ copyOfId: macro.id })}
              onDelete={isDeleting ? undefined : askToDelete}
              onFocus={() => setActiveId(macro.id)}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                select(macro.id, event.ctrlKey || event.metaKey, event.shiftKey);
              }}
              onKeyDown={(event) => handleRowKeyDown(event, macro, index)}
            />
          );
        })}
      </div>
    );
  }

  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <input
          ref={searchRef}
          type="search"
          className={styles.search}
          aria-label="Search macros"
          placeholder="Search macros or sounds"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleSearchKeyDown}
        />
        {newMacro}
      </div>
      <span id={helpId} className="visually-hidden">
        Enter plays or stops. Space selects. Delete removes from the library. F2 for the row's buttons.
      </span>

      {deleteError && (
        <div className={styles.notice} role="alert">
          <span>{deleteError}</span>
          <Button variant="ghost" size="sm" onClick={() => setDeleteError(undefined)}>Dismiss</Button>
        </div>
      )}
      {isError && list && (
        <div className={styles.notice} role="alert">
          <span>Could not refresh the macros.</span>
          <Button variant="ghost" size="sm" loading={isFetching} onClick={() => void refetch()}>Retry</Button>
        </div>
      )}
      {isDeleting && <p className={styles.selection} role="status">Deleting…</p>}
      {selected.length > 1 && (
        <p className={styles.selection} role="status">{selected.length} macros selected</p>
      )}

      <div className={styles.body}>{body}</div>

      {editor && (
        <MacroEditorDialog
          {...editor}
          onClose={() => setEditor(undefined)}
          // So that a new macro is on show.
          onSaved={editor.macroId === undefined ? () => setQuery("") : undefined}
        />
      )}
      <ConfirmDialog
        isOpen={deleting !== undefined}
        title={deleting && deleting.length > 1 ? `Delete ${deleting.length} macros` : "Delete macro"}
        message={<span className={styles.question}>{deleteQuestion(deleting ?? [])}</span>}
        confirmLabel="Delete"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(undefined)}
      />
    </div>
  );
};
