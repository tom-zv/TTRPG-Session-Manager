import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { FiCheck, FiChevronLeft, FiChevronRight, FiPlayCircle, FiX } from "react-icons/fi";
import type { NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import {
  emptyView,
  enterHint,
  PAGE_SIZE,
  PickerBrowser,
  type PickerRow,
  type PickerView,
} from "src/components/Picker/PickerBrowser.js";
import { highlightMatch, kindIcon, kindProps, PickerRowContent } from "src/components/Picker/pickerParts.js";
import {
  fileRowId,
  formatDuration,
  rankTargets,
  type PickerTarget,
} from "src/components/Picker/soundTree.js";
import pickerStyles from "src/components/Picker/Picker.module.css";
import { effectNames, effectTypes, useActionCatalog } from "./actionCatalog.js";
import { MixOptions, useActionTracks } from "./CollectionOptions.js";
import { searchPlaceholders } from "./pickerMeta.js";
import styles from "./ActionDialog.module.css";

type Level =
  | { kind: "root" }
  | { kind: "type"; type: NoteEffectType }
  | { kind: "playlist" | "ambience"; id: number; name: string };

interface Page extends PickerView {
  level: Level;
}

export interface EffectSelection {
  effect: NoteEffect;
  name: string;
}

export interface ActionBrowserProps {
  focusField: RefObject<HTMLInputElement | null>;
  editing?: EffectSelection;
  occupiedTypes?: ReadonlySet<NoteEffectType>;
  footerAction?: ReactNode;
  onChoose: (selection: EffectSelection) => void;
  onCancel?: () => void;
  /** Whether leaving now would lose a half-picked ambience mix. */
  onUnsavedChange: (unsaved: boolean) => void;
}

const page = (level: Level): Page => ({ level, ...emptyView });
const rowIdOf = (type: NoteEffectType, target: PickerTarget) =>
  type === "sfx" ? fileRowId(target) : `${type}-${target.id}`;

function initialPages(editing?: EffectSelection): Page[] {
  const pages = [page({ kind: "root" })];
  if (!editing) return pages;

  const { effect, name } = editing;
  pages.push({ ...page({ kind: "type", type: effect.type }), active: rowIdOf(effect.type, { id: effect.id, name }) });
  if (effect.type === "playlist" || effect.type === "ambience") {
    pages.push({
      ...page({ kind: effect.type, id: effect.id, name }),
      limit: effect.type === "playlist" && effect.trackIndex !== undefined
        ? Math.max(PAGE_SIZE, effect.trackIndex + 2)
        : PAGE_SIZE,
      active: effect.type === "playlist"
        ? effect.trackIndex === undefined ? "usual" : `track-${effect.trackIndex}`
        : undefined,
    });
  }
  return pages;
}

const occupiedBadge = <span className={styles.occupiedBadge}>Already in cue</span>;
const rowChevron = <FiChevronRight className={styles.rowChevron} aria-hidden="true" />;
const pluralName = (type: NoteEffectType) => `${effectNames[type]}s`;
const rowIcon = (type: NoteEffectType, icon = kindIcon(type)) =>
  <span {...kindProps(type, pickerStyles.rowIcon)}>{icon}</span>;

/** Chooses one effect: its type, its target and, for a playlist or ambience, how it starts. */
export function ActionBrowser({
  focusField, editing, occupiedTypes, footerAction, onChoose, onCancel, onUnsavedChange,
}: ActionBrowserProps) {
  const [pages, setPages] = useState(() => initialPages(editing));
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number>>(() => new Set());
  const [autoExpandedFor, setAutoExpandedFor] = useState<number | null>(null);

  const current = pages[pages.length - 1];
  const { level, query } = current;
  const term = query.trim().toLowerCase();
  const scopedType = level.kind === "type" ? level.type : undefined;
  const sfxTree = scopedType === "sfx" && !term;
  const catalogTypes: NoteEffectType[] = scopedType ? [scopedType] : level.kind === "root" && term ? effectTypes : [];
  const { catalogs, directory, foldersLoaded } = useActionCatalog(new Set(catalogTypes));
  const collection = level.kind === "playlist" || level.kind === "ambience" ? level : null;
  const { tracks, loading: tracksLoading, error: tracksError } =
    useActionTracks(collection?.kind ?? "playlist", collection?.id ?? 0);
  const editingEffect = editing?.effect;
  const isOccupied = (type: NoteEffectType) => occupiedTypes?.has(type) ?? false;

  // Reveal the saved sound once both files and folders are known, so it shows up highlighted in the tree.
  const sfxTargets = catalogs.sfx.targets;
  const editingSoundId = editingEffect?.type === "sfx" ? editingEffect.id : null;
  if (editingSoundId !== null && foldersLoaded && sfxTargets && autoExpandedFor !== editingSoundId) {
    setAutoExpandedFor(editingSoundId);
    const ancestors = sfxTargets.find(target => target.id === editingSoundId)?.ancestors ?? [];
    if (ancestors.length > 0) setExpandedIds(previous => new Set([...previous, ...ancestors]));
  }

  // ===== Navigation =====
  const update = (change: Partial<PickerView>) =>
    setPages(stack => [...stack.slice(0, -1), { ...stack[stack.length - 1], ...change }]);
  const push = (next: Level, fromActive: string) =>
    setPages(stack => [...stack.slice(0, -1), { ...stack[stack.length - 1], active: fromActive }, page(next)]);
  const back = pages.length > 1 ? () => setPages(stack => stack.slice(0, -1)) : undefined;
  /** Widens the same search to every action type. */
  const removeScope = () => setPages([{ ...page({ kind: "root" }), query }]);

  const previousLevel = useRef(level);
  useLayoutEffect(() => {
    if (previousLevel.current !== level) focusField.current?.focus({ preventScroll: true });
    previousLevel.current = level;
  }, [level, focusField]);

  const chooseTarget = (type: NoteEffectType, { id, name }: PickerTarget, rowId: string) => {
    if (type === "playlist" || type === "ambience") {
      push({ kind: type, id, name }, rowId);
      return;
    }
    const effect: NoteEffect = type === "encounter" ? { type, id, system: "dnd5e" } : { type, id };
    update({ active: rowId });
    onChoose({ effect, name });
  };

  // ===== Rows =====
  const targetRow = (type: NoteEffectType, target: PickerTarget): PickerRow => {
    const id = rowIdOf(type, target);
    const duration = type === "sfx" ? formatDuration(target.duration) : undefined;
    const folderPath = type === "sfx" && foldersLoaded ? target.folderPath : undefined;
    let secondary: ReactNode = target.detail;
    if (type === "sfx") {
      secondary = (
        <span className={styles.soundPath} dir="rtl">
          <bdi dir="ltr">
            {level.kind === "root" && effectNames.sfx}
            {folderPath !== undefined && (
              <>{level.kind === "root" && " · "}{highlightMatch(folderPath || "Library root", query)}</>
            )}
          </bdi>
        </span>
      );
    } else if (level.kind === "root") {
      secondary = `${effectNames[type]}${target.detail ? ` · ${target.detail}` : ""}`;
    }
    return {
      id,
      folderPath,
      name: target.name,
      choose: () => chooseTarget(type, target, id),
      content: (
        <PickerRowContent lead={rowIcon(type)} title={highlightMatch(target.name, query)} secondary={secondary}>
          {target.duplicateInFolder && <span className={pickerStyles.rowMeta}>#{target.id}</span>}
          {duration && <span className={pickerStyles.rowMeta}>{duration}</span>}
          {isOccupied(type) && occupiedBadge}
          {enterHint}
          {(type === "playlist" || type === "ambience") && rowChevron}
        </PickerRowContent>
      ),
    };
  };

  const isEditingThis = level.kind === "playlist" && editingEffect?.type === "playlist" && editingEffect.id === level.id;
  const savedTrackIndex = isEditingThis ? editingEffect.trackIndex : undefined;
  const savedTrackMissing = savedTrackIndex !== undefined && tracks !== undefined && !tracks[savedTrackIndex];

  const trackRows = (id: number, name: string): PickerRow[] => {
    const chooseTrack = (rowId: string, trackIndex?: number) => {
      update({ active: rowId });
      onChoose({ name, effect: { type: "playlist", id, ...(trackIndex !== undefined && { trackIndex }) } });
    };
    const rows = (tracks ?? []).flatMap((track, index): PickerRow[] => {
      const number = String(index + 1);
      const title = track.name.trim() || `Track ${number}`;
      if (term && ![title.toLowerCase(), `track ${number}`].some(text => text.includes(term))) return [];
      const rowId = `track-${index}`;
      return [{
        id: rowId,
        name: title,
        choose: () => chooseTrack(rowId, index),
        content: (
          <PickerRowContent
            lead={<span className={styles.trackNumber} aria-hidden="true">{number}</span>}
            title={highlightMatch(title, query)}
            secondary={highlightMatch(`Track ${number}`, query)}
          >
            {isEditingThis && savedTrackIndex === index && (
              <>
                <FiCheck className={styles.savedCheck} aria-hidden="true" />
                <span className="visually-hidden">Current choice</span>
              </>
            )}
            {enterHint}
          </PickerRowContent>
        ),
      }];
    });
    if (term) return rows;
    return [{
      id: "usual",
      name: "Usual start",
      label: "Usual start",
      dividerAfter: rows.length > 0,
      choose: () => chooseTrack("usual"),
      content: (
        <PickerRowContent lead={rowIcon("playlist", <FiPlayCircle aria-hidden="true" />)} title="Usual start">
          {isEditingThis && savedTrackIndex === undefined && <FiCheck className={styles.savedCheck} aria-hidden="true" />}
          {enterHint}
        </PickerRowContent>
      ),
    }, ...rows];
  };

  let rows: PickerRow[] = [];
  if (level.kind === "playlist") {
    rows = trackRows(level.id, level.name);
  } else if (term) {
    rows = rankTargets(catalogTypes.map(type => ({ type, targets: catalogs[type].targets })), query)
      .map(({ type, target }) => targetRow(type, target));
  } else if (level.kind === "root") {
    rows = effectTypes.map(type => ({
      id: type,
      name: effectNames[type],
      choose: () => push({ kind: "type", type }, type),
      content: (
        <PickerRowContent lead={rowIcon(type)} title={effectNames[type]}>
          {isOccupied(type) && occupiedBadge}
          {enterHint}
          {rowChevron}
        </PickerRowContent>
      ),
    }));
  } else if (scopedType && scopedType !== "sfx") {
    rows = (catalogs[scopedType].targets ?? []).map(target => targetRow(scopedType, target));
  }

  // ===== Notices & labels =====
  const notices = catalogTypes.flatMap(type => {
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
    if (savedTrackMissing) notices.push(`Track ${savedTrackIndex + 1} is unavailable.`);
  }
  const scopeLabel = level.kind === "root"
    ? term ? "All actions" : "Action types"
    : level.kind === "type" ? pluralName(level.type) : level.name;

  const showSoundFolder = foldersLoaded && (sfxTree || rows.some(row => row.folderPath !== undefined));
  const cancelEffect = onCancel && (
    <Button className={styles.cancelEffect} size="sm" variant="ghost" onClick={onCancel}>Cancel effect</Button>
  );

  return (
    // The listener handles the browser's Back shortcut from its controls.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className={pickerStyles.shell}
      onKeyDown={event => {
        if (event.altKey && event.key === "ArrowLeft" && back) {
          event.preventDefault();
          back();
        }
      }}
    >
      {collection && (
        <div className={styles.subHeader}>
          <Button size="sm" variant="ghost" icon={<FiChevronLeft aria-hidden="true" />} onClick={back}>Back</Button>
          <span {...kindProps(collection.kind, styles.subHeaderIcon)}>{kindIcon(collection.kind)}</span>
          <span className={styles.subHeaderTitle}>{collection.name}</span>
          {cancelEffect}
        </div>
      )}
      {level.kind === "ambience" ? (
        <MixOptions
          key={level.id}
          tracks={tracks}
          loading={tracksLoading}
          error={tracksError}
          selected={editingEffect?.type === "ambience" && editingEffect.id === level.id ? editingEffect.fileIds : undefined}
          footerAction={footerAction}
          onUnsavedChange={onUnsavedChange}
          onChoose={fileIds =>
            onChoose({ name: level.name, effect: { type: "ambience", id: level.id, ...(fileIds && { fileIds }) } })}
        />
      ) : (
        <PickerBrowser
          key={`${pages.length}-${level.kind}`}
          inputRef={focusField}
          label={level.kind === "playlist" ? "Search tracks" : "Search action targets"}
          placeholder={level.kind === "playlist"
            ? "Search track titles or number…"
            : scopedType ? searchPlaceholders[scopedType] : "Search all actions…"}
          view={current}
          onViewChange={update}
          rows={rows}
          listLabel={level.kind === "playlist" ? `Tracks in ${level.name}` : scopeLabel}
          noDefaultActive={savedTrackMissing && !term && current.active === `track-${savedTrackIndex}`}
          tree={scopedType === "sfx" ? {
            label: "Sound effects",
            directory,
            targets: sfxTargets ?? [],
            expandedIds,
            onExpandedIdsChange: setExpandedIds,
            onChoose: target => chooseTarget("sfx", target, fileRowId(target)),
          } : undefined}
          soundFolder={{
            visible: showSoundFolder,
            render: path => (
              <div
                className={showSoundFolder ? styles.soundFolder : "visually-hidden"}
                role="status"
                aria-label="Sound folder"
                onMouseDown={event => event.preventDefault()}
              >
                {path !== undefined && (path || "Library root")}
              </div>
            ),
          }}
          fieldStart={scopedType && (
            <span {...kindProps(scopedType, styles.scopeChip)}>
              {kindIcon(scopedType)}
              <span className={styles.scopeChipLabel}>{effectNames[scopedType]}</span>
              <button
                type="button"
                className={styles.scopeChipRemove}
                aria-label={`Remove ${effectNames[scopedType]} scope`}
                onClick={removeScope}
              >
                <FiX aria-hidden="true" />
              </button>
            </span>
          )}
          fieldEnd={!collection && cancelEffect}
          scopeLabel={scopeLabel}
          notices={notices}
          emptyText={term
            ? "No matches."
            : scopedType ? `No ${pluralName(scopedType).toLowerCase()} yet.` : "Nothing to show."}
          hints={[
            { keys: ["↑", "↓"], label: "Navigate" },
            sfxTree
              ? { keys: ["←", "→"], label: "Folder" }
              : { keys: ["↵"], label: level.kind === "root" && !term ? "Open" : "Choose" },
          ]}
          footerAction={footerAction}
          onBack={back}
        />
      )}
    </div>
  );
}
