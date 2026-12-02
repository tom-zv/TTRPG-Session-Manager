import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { FiChevronLeft, FiChevronRight } from "react-icons/fi";
import type { NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { effectNames, effectTypes, useActionCatalog, type Target } from "./actionCatalog.js";
import { MixOptions, useActionTracks } from "./CollectionOptions.js";
import styles from "./ActionDialog.module.css";

type Level =
  | { kind: "root" }
  | { kind: "type"; type: NoteEffectType }
  | { kind: "folder"; id: number }
  | { kind: "playlist" | "ambience"; id: number; name: string };

interface Page {
  level: Level;
  query: string;
  active?: string;
  limit: number;
}

interface Row {
  id: string;
  name: string;
  detail?: string;
  next?: boolean;
  choose: () => void;
}

export interface EffectSelection {
  effect: NoteEffect;
  name: string;
}

const pageSize = 60;
const page = (level: Level): Page => ({ level, query: "", limit: pageSize });
const levelType = (level: Level): NoteEffectType | undefined =>
  level.kind === "type" ? level.type : level.kind === "folder" ? "sfx" : undefined;

function initialPages(editing?: EffectSelection): Page[] {
  const pages = [page({ kind: "root" })];
  if (!editing) return pages;

  const { effect, name } = editing;
  pages.push({ ...page({ kind: "type", type: effect.type }), active: `${effect.type}-${effect.id}` });
  if (effect.type === "playlist" || effect.type === "ambience") {
    const options = page({ kind: effect.type, id: effect.id, name });
    if (effect.type === "playlist") {
      options.active = effect.trackIndex === undefined ? "usual" : `track-${effect.trackIndex}`;
    }
    pages.push(options);
  }
  return pages;
}

interface ActionBrowserProps {
  focusField: RefObject<HTMLInputElement | null>;
  editing?: EffectSelection;
  onChoose: (selection: EffectSelection) => void;
  onCancel?: () => void;
}

export function ActionBrowser({ focusField, editing, onChoose, onCancel }: ActionBrowserProps) {
  const [pages, setPages] = useState(() => initialPages(editing));
  const current = pages[pages.length - 1];
  const { level, query } = current;
  const term = query.trim().toLowerCase();
  const type = levelType(level);
  const types = type ? [type] : level.kind === "root" && term ? effectTypes : [];
  const { catalogs, directory } = useActionCatalog(new Set(types));
  const collection = level.kind === "playlist" || level.kind === "ambience" ? level : null;
  const { tracks, loading: tracksLoading, error: tracksError } = useActionTracks(collection?.kind ?? "playlist", collection?.id ?? 0);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);

  const update = (change: Partial<Page>) =>
    setPages(stack => [...stack.slice(0, -1), { ...stack[stack.length - 1], ...change }]);
  const push = (next: Level) => setPages(stack => [...stack, page(next)]);
  const back = () => setPages(stack => stack.length > 1 ? stack.slice(0, -1) : stack);

  const folder = level.kind === "folder" ? directory.find(entry => entry.id === level.id) : undefined;
  const scope = collection?.name ?? folder?.name ?? (type ? effectNames[type] : "All action targets");
  const soundPath = type === "sfx" ? [
    "Sound effects",
    ...(folder?.path.map(id => directory.find(entry => entry.id === id)?.name ?? "") ?? []),
  ].join(" / ") : undefined;

  const chooseTarget = (type: NoteEffectType, target: Target) => {
    const { id, name } = target;
    if (type === "playlist" || type === "ambience") {
      push({ kind: type, id, name });
      return;
    }
    const effect: NoteEffect = type === "encounter" ? { type, id, system: "dnd5e" } : { type, id };
    onChoose({ effect, name });
  };

  const rows: Row[] = [];
  if (level.kind === "root" && !term) {
    for (const type of effectTypes) {
      rows.push({ id: type, name: effectNames[type], next: true, choose: () => push({ kind: "type", type }) });
    }
  }

  if (type === "sfx" && !term) {
    for (const child of directory.filter(entry => entry.parentId === (folder?.id ?? null))) {
      rows.push({ id: `folder-${child.id}`, name: child.name, detail: "Folder", next: true, choose: () => push({ kind: "folder", id: child.id }) });
    }
  }

  for (const type of types) {
    const matches = (catalogs[type].targets ?? []).filter(target => {
      if (term && !target.name.toLowerCase().includes(term)) return false;
      if (type !== "sfx") return true;
      const path = target.ancestors ?? [];
      return term ? !folder || path.includes(folder.id) : (path.at(-1) ?? null) === (folder?.id ?? null);
    });
    for (const target of matches) {
      const detail = [
        level.kind === "root" && effectNames[type],
        (term || type !== "sfx") && target.detail,
        target.duplicateInFolder && `#${target.id}`,
      ].filter(Boolean).join(" · ");
      rows.push({
        id: `${type}-${target.id}`,
        name: target.name,
        detail,
        next: type === "playlist" || type === "ambience",
        choose: () => chooseTarget(type, target),
      });
    }
  }

  if (level.kind === "playlist") {
    const { id, name } = level;
    const chooseTrack = (trackIndex?: number) =>
      onChoose({ name, effect: { type: "playlist", id, ...(trackIndex !== undefined && { trackIndex }) } });
    if (!term) rows.push({ id: "usual", name: "Usual start", choose: () => chooseTrack() });
    tracks?.forEach((track, index) => {
      const number = `Track ${index + 1}`;
      if (!track.name.toLowerCase().includes(term) && !number.toLowerCase().includes(term)) return;
      rows.push({ id: `track-${index}`, name: track.name, detail: number, choose: () => chooseTrack(index) });
    });
  }

  const visible = rows.slice(0, current.limit);
  if (visible.length < rows.length) {
    visible.push({
      id: "more",
      name: "Show more results",
      choose: () => update({ limit: current.limit + pageSize, active: rows[current.limit].id }),
    });
  }
  const active = visible.findIndex(row => row.id === current.active);
  const activeIndex = active >= 0 ? active : 0;
  const activeId = visible[activeIndex]?.id;
  const choose = (row: Row) => {
    update({ active: row.id });
    row.choose();
  };

  const previousLevel = useRef(level);
  useLayoutEffect(() => {
    if (previousLevel.current !== level) focusField.current?.focus({ preventScroll: true });
    previousLevel.current = level;
  }, [level, focusField]);
  useLayoutEffect(() => {
    const container = list.current;
    const option = container?.children[activeIndex];
    if (!container || !option) return;
    const viewport = container.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (row.bottom > viewport.bottom) container.scrollTop += row.bottom - viewport.bottom;
    else if (row.top < viewport.top) container.scrollTop += row.top - viewport.top;
  }, [activeIndex, level, activeId]);

  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Backspace" && query === "" && pages.length > 1) {
      event.preventDefault();
      back();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (visible.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = Math.max(0, Math.min(activeIndex + delta, visible.length - 1));
      update({ active: visible[next].id });
    } else if (event.key === "Enter" && visible[activeIndex]) {
      event.preventDefault();
      choose(visible[activeIndex]);
    }
  };

  const notices = types.flatMap(type => {
    const { unavailable, error, loading } = catalogs[type];
    if (unavailable) return [unavailable];
    if (error) return [`Could not load ${effectNames[type].toLowerCase()} targets.`];
    if (loading) return [`Loading ${effectNames[type].toLowerCase()} targets…`];
    return [];
  });
  if (level.kind === "playlist") {
    if (tracksLoading) notices.push("Loading tracks…");
    if (tracksError) notices.push("Could not load tracks.");
    if (tracks?.length === 0) notices.push("This playlist has no tracks.");
    const original = editing?.effect;
    if (original?.type === "playlist" && original.id === level.id && original.trackIndex !== undefined
      && tracks && !tracks[original.trackIndex]) notices.push(`Track ${original.trackIndex + 1} is unavailable.`);
  }
  const mix = level.kind === "ambience";
  const selectedMix = editing?.effect.type === "ambience" && mix && editing.effect.id === level.id
    ? editing.effect.fileIds
    : undefined;

  return (
    // The listener handles the browser's Back shortcut from its controls.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className={styles.browser} onKeyDown={event => {
      if (event.altKey && event.key === "ArrowLeft" && pages.length > 1) {
        event.preventDefault();
        back();
      }
    }}>
      <div className={styles.scope}>
        {pages.length > 1 && (
          <Button size="sm" variant="ghost" icon={<FiChevronLeft aria-hidden="true" />} onClick={back}>Back</Button>
        )}
        <span>{soundPath ?? scope}</span>
        {onCancel && <Button className={styles.cancelEffect} size="sm" variant="ghost" onClick={onCancel}>Cancel effect</Button>}
      </div>
      {mix ? (
        <MixOptions
          key={level.id}
          tracks={tracks}
          loading={tracksLoading}
          error={tracksError}
          selected={selectedMix}
          onChoose={fileIds => onChoose({ name: level.name, effect: { type: "ambience", id: level.id, ...(fileIds && { fileIds }) } })}
        />
      ) : (
        <>
          <input
            ref={focusField}
            className={styles.search}
            type="text"
            role="combobox"
            aria-label={level.kind === "playlist" ? "Search tracks" : "Search action targets"}
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeId ? `${listId}-${activeId}` : undefined}
            value={query}
            placeholder={level.kind === "playlist" ? "Search track titles…" : "Search by name…"}
            onChange={event => update({ query: event.target.value, active: undefined, limit: pageSize })}
            onKeyDown={navigate}
          />
          <ul ref={list} id={listId} role="listbox" aria-label={scope} className={styles.results}>
            {visible.map(row => (
              // The combobox owns keyboard focus through aria-activedescendant.
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events
              <li
                key={row.id}
                id={`${listId}-${row.id}`}
                role="option"
                aria-selected={row.id === activeId}
                onMouseDown={event => event.preventDefault()}
                onClick={() => choose(row)}
                className={styles.result}
              >
                <span>{row.name}</span>
                {row.detail && <span className={styles.detail}>{row.detail}</span>}
                {row.next && <FiChevronRight aria-hidden="true" />}
              </li>
            ))}
          </ul>
        </>
      )}
      {notices.map(notice => <p role="status" className={styles.status} key={notice}>{notice}</p>)}
      {!mix && visible.length === 0 && notices.length === 0 && <p className={styles.status} role="status">No matches.</p>}
      <p className="visually-hidden" role="status">
        {soundPath ?? scope}{!mix && visible[activeIndex] ? ` · ${visible[activeIndex].name}` : ""}
      </p>
    </div>
  );
}
