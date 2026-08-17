import { useMemo, useRef, useState, type RefObject } from "react";
import { FiCheck, FiPlay, FiSquare } from "react-icons/fi";
import type { AudioType, CollectionType } from "shared/audio/types.js";
import { Button } from "src/components/Button/Button.js";
import { emptyView, enterHint, PickerBrowser, type PickerRow } from "src/components/Picker/PickerBrowser.js";
import { highlightMatch, kindProps, PickerRowContent } from "src/components/Picker/pickerParts.js";
import { PickerPopup } from "src/components/Picker/PickerPopup.js";
import {
  buildSoundLibrary,
  fileRowId,
  formatDuration,
  rankTargets,
  truncatePathKeepNearest,
  type PickerTarget,
} from "src/components/Picker/soundTree.js";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import { useCollectionQuery } from "../../api/collections/useCollectionQueries.js";
import { useSoundLibrary } from "../../api/files/useSoundLibrary.js";
import { useSoundPreview } from "../../services/AudioService/index.js";
import { isAudioMacro, type AudioCollection, type AudioFile, type AudioMacro } from "../../types/AudioItem.js";
import { itemKey } from "../Deck/deckItems.js";
import { useAppendToCollection } from "../Deck/useAppendToCollection.js";
import pickerStyles from "src/components/Picker/Picker.module.css";
import styles from "./SoundPicker.module.css";

export type SoundDestination = Exclude<CollectionType, "macro">;

/** What fits each destination, and how its members are marked. */
const destinations = {
  playlist: { audioType: "music", filter: "Music", sounds: "music", present: "In playlist" },
  sfx: { audioType: "sfx", filter: "Sfx & macros", sounds: "sfx or macros", present: "In soundboard" },
  ambience: { audioType: "ambience", filter: "Ambience", sounds: "ambience", present: "In scene" },
} satisfies Record<SoundDestination, { audioType: AudioType; filter: string; sounds: string; present: string }>;

/** Macros have no folder, so the tree lists them under one of their own. */
const MACRO_FOLDER_ID = -1;

interface SoundTarget extends PickerTarget {
  item: AudioFile | AudioMacro;
}

type AddState = "adding" | "added" | "failed";

const isMacro = ({ item }: SoundTarget) => isAudioMacro(item);
const rowIdOf = (target: SoundTarget) => (isMacro(target) ? `macro-${target.id}` : fileRowId(target));

/** The files that fit the destination, or all of them, with the macros a soundboard also takes. */
function useSounds(type: SoundDestination, showAll: boolean) {
  const library = useSoundLibrary();
  const macros = useCollectionQuery("macro", -1, { enabled: type === "sfx", refetchOnMount: "always" });
  const { audioType } = destinations[type];

  const all = useMemo(() => {
    const files = (library.files ?? []).map((file): AudioFile & { folderId: number } =>
      ({ ...file, type: "file", duration: file.duration ?? 0 }));
    const build = (listed: typeof files) => {
      const { directory, targets } = buildSoundLibrary(library.folders ?? [], listed);
      return {
        directory,
        targets: targets.map(({ file, ...target }): SoundTarget =>
          ({ ...target, duration: file.duration || undefined, item: file })),
      };
    };
    return {
      fitting: build(files.filter(file => file.audioType === audioType || file.audioType === "any")),
      every: build(files),
    };
  }, [audioType, library.files, library.folders]);

  const macroTargets = useMemo(
    () => (type === "sfx" ? macros.data?.items ?? [] : []).filter(isAudioMacro).map((item): SoundTarget => ({
      id: item.id,
      name: item.name,
      folderPath: "Macros",
      ancestors: [MACRO_FOLDER_ID],
      item,
    })),
    [macros.data, type],
  );

  const { fitting, every } = all;
  const shown = showAll ? every : fitting;
  const directory = useMemo(() => (macroTargets.length === 0 ? shown.directory : [
    ...shown.directory,
    { id: MACRO_FOLDER_ID, name: "Macros", parentId: null, fullPath: "Macros", directChildCount: macroTargets.length },
  ]), [macroTargets, shown]);
  const targets = useMemo(() => [...shown.targets, ...macroTargets], [macroTargets, shown]);

  /** The top folders made for this type start open. */
  const openFolderIds = useMemo(() => {
    const matching = new Set(library.folders?.filter(folder => folder.type === audioType).map(folder => folder.id));
    return new Set([
      MACRO_FOLDER_ID,
      ...fitting.directory.filter(folder => folder.parentId === null && matching.has(folder.id)).map(folder => folder.id),
    ]);
  }, [audioType, fitting, library.folders]);

  return {
    directory,
    targets,
    everyFile: every.targets,
    openFolderIds,
    loading: library.loading || macros.isLoading,
    error: library.error ?? macros.error,
  };
}

interface SoundPickerProps {
  type: SoundDestination;
  collection: AudioCollection;
  anchorRef: RefObject<PopoverAnchor | null>;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/** Finds sounds and adds them to the end of one collection. It stays open, to add several. */
export function SoundPicker({ type, collection, anchorRef, returnFocusRef, onClose }: SoundPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState(emptyView);
  const [showAll, setShowAll] = useState(false);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number> | null>(null);
  const [addStates, setAddStates] = useState<ReadonlyMap<string, AddState>>(new Map());
  const [announcement, setAnnouncement] = useState("");

  const destination = destinations[type];
  const { query } = view;
  const sounds = useSounds(type, showAll);
  const { data: detail } = useCollectionQuery(type, collection.id);
  const presentKeys = useMemo(() => new Set(detail?.items?.map(itemKey)), [detail]);
  const { mutateAsync: append } = useAppendToCollection(type);
  const preview = useSoundPreview();

  const add = async ({ item, name }: SoundTarget) => {
    const key = itemKey(item);
    // The next search replaces this one.
    inputRef.current?.select();
    const state = addStates.get(key);
    if (state === "adding" || state === "added" || presentKeys.has(key)) return;
    const mark = (next: AddState) => setAddStates(states => new Map(states).set(key, next));
    mark("adding");
    try {
      await append({ collectionId: collection.id, items: [item] });
      mark("added");
      setAnnouncement(`Added ${name} to ${collection.name}`);
    } catch {
      mark("failed");
      setAnnouncement(`Couldn't add ${name}`);
    }
  };
  const togglePreview = ({ item }: SoundTarget) => preview.toggle(itemKey(item), item, type);

  const filterBy = (all: boolean) => {
    setShowAll(all);
    setView(current => ({ ...emptyView, query: current.query }));
    inputRef.current?.focus({ preventScroll: true });
  };

  // ===== Rows =====
  const stateOf = ({ item }: SoundTarget): { text: string; tone?: "added" | "failed" } | undefined => {
    const key = itemKey(item);
    if (preview.failedKey === key) return { text: "Can't play", tone: "failed" };
    switch (addStates.get(key)) {
      case "adding": return { text: "Adding…" };
      case "added": return { text: "Added", tone: "added" };
      case "failed": return { text: "Couldn't add", tone: "failed" };
      case undefined: return presentKeys.has(key) ? { text: destination.present } : undefined;
    }
  };
  const rowLabel = (target: SoundTarget) =>
    [target.name, target.folderPath, formatDuration(target.duration), stateOf(target)?.text].filter(Boolean).join(", ");

  const renderPreview = (target: SoundTarget) => {
    const isPlaying = preview.playingKey === itemKey(target.item);
    const label = isPlaying ? `Stop ${target.name}` : `Play ${target.name}`;
    return (
      // Shift+Enter does the same from the search field, which keeps the focus.
      <button
        type="button"
        tabIndex={-1}
        {...kindProps(isMacro(target) ? "macro" : type, styles.preview)}
        data-playing={isPlaying || undefined}
        aria-label={label}
        title={`${isPlaying ? "Stop" : "Preview"} (Shift+Enter)`}
        onClick={event => {
          event.stopPropagation();
          togglePreview(target);
        }}
      >
        {isPlaying ? <FiSquare aria-hidden="true" /> : <FiPlay aria-hidden="true" />}
      </button>
    );
  };
  const renderState = (target: SoundTarget) => {
    const state = stateOf(target);
    return state && (
      <span className={styles.state} data-tone={state.tone}>
        {state.text}
        {state.tone === "added" && <FiCheck aria-hidden="true" />}
      </span>
    );
  };

  const matches = useMemo(() => rankTargets([{ type: "sound", targets: sounds.targets }], query), [query, sounds.targets]);
  const rows = matches.map(({ target }): PickerRow => {
    const duration = formatDuration(target.duration);
    return {
      id: rowIdOf(target),
      name: target.name,
      label: rowLabel(target),
      choose: () => {
        setView(current => ({ ...current, active: rowIdOf(target) }));
        void add(target);
      },
      content: (
        <PickerRowContent
          lead={renderPreview(target)}
          title={highlightMatch(target.name, query)}
          secondary={(
            <>
              {highlightMatch(truncatePathKeepNearest(target.folderPath || "Library root"), query)}
              {target.duplicateInFolder && ` · #${target.id}`}
            </>
          )}
        >
          {duration && <span className={pickerStyles.rowMeta}>{duration}</span>}
          {renderState(target)}
          {enterHint}
        </PickerRowContent>
      ),
    };
  });

  const otherMatches = showAll || rows.length > 0
    ? 0
    : rankTargets([{ type: "sound", targets: sounds.everyFile }], query).length;
  const searchAllText = `Search all files (${otherMatches} ${otherMatches === 1 ? "match" : "matches"})`;

  return (
    <PickerPopup
      title={`Adding to ${collection.name}`}
      heading={<><span className={styles.addingTo}>Adding to</span> {collection.name}</>}
      headerEnd={(
        <div className={styles.filter} role="group" aria-label="Show">
          <button type="button" aria-pressed={!showAll} onClick={() => filterBy(false)}>{destination.filter}</button>
          <button type="button" aria-pressed={showAll} onClick={() => filterBy(true)}>All files</button>
        </div>
      )}
      anchorRef={anchorRef}
      returnFocusRef={returnFocusRef}
      initialFocusRef={inputRef}
      className={styles.popup}
      onClose={onClose}
    >
      <PickerBrowser
        inputRef={inputRef}
        label="Search sounds"
        placeholder={showAll ? "Search all files…" : `Search ${destination.sounds}…`}
        view={view}
        onViewChange={change => setView(current => ({ ...current, ...change }))}
        rows={rows}
        listLabel="Sounds"
        fallbackRow={otherMatches > 0 ? {
          id: "search-all",
          name: searchAllText,
          choose: () => filterBy(true),
          content: <PickerRowContent lead={null} title={searchAllText} secondary={`No ${destination.sounds} match`}>{enterHint}</PickerRowContent>,
        } : undefined}
        tree={{
          label: "Sounds",
          kind: type,
          directory: sounds.directory,
          targets: sounds.targets,
          expandedIds: expandedIds ?? sounds.openFolderIds,
          onExpandedIdsChange: setExpandedIds,
          onChoose: target => void add(target),
          rowId: rowIdOf,
          rowLabel,
          renderLead: renderPreview,
          renderTrailing: renderState,
        }}
        scopeLabel={showAll ? "All files" : destination.filter}
        notices={sounds.error ? ["Could not load the library."] : sounds.loading ? ["Loading sounds…"] : []}
        emptyText={query.trim() ? "No matches." : `No ${destination.sounds} in the Library yet.`}
        hints={[
          { keys: ["↵"], label: "Add" },
          { keys: ["⇧", "↵"], label: "Preview" },
          { keys: ["↑", "↓"], label: "Navigate" },
        ]}
        footerAction={<Button size="sm" onClick={onClose}>Done</Button>}
        onShiftEnter={rowId => {
          const target = sounds.targets.find(candidate => rowIdOf(candidate) === rowId);
          if (target) togglePreview(target);
        }}
      />
      <p className="visually-hidden" role="status">{announcement}</p>
    </PickerPopup>
  );
}
