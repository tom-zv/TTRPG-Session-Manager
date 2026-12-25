import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FiCheck, FiPlay, FiSquare } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { emptyView, enterHint, PickerBrowser, type PickerRow } from "src/components/Picker/PickerBrowser.js";
import { highlightMatch, kindProps, PickerRowContent } from "src/components/Picker/pickerParts.js";
import {
  buildSoundLibrary,
  fileRowId,
  formatDuration,
  rankTargets,
  truncatePathKeepNearest,
  type PickerTarget,
} from "src/components/Picker/soundTree.js";
import pickerStyles from "src/components/Picker/Picker.module.css";
import { refreshSoundLibrary, useSoundLibrary } from "../../api/files/useSoundLibrary.js";
import type { useSoundPreview } from "../../services/AudioService/index.js";
import type { AudioFile } from "../../types/AudioItem.js";
import styles from "./MacroEditor.module.css";

interface SoundTarget extends PickerTarget {
  file: AudioFile;
}

export const sourceKey = (id: number) => `file:${id}`;

interface MacroSoundLibraryProps {
  /** The sounds already in the mix; a sound is in a macro only once. */
  addedIds: ReadonlySet<number>;
  onAdd: (file: AudioFile) => void;
  preview: ReturnType<typeof useSoundPreview>;
}

/** Every sound file of the library, searchable, to hear and to add to the mix. */
export function MacroSoundLibrary({ addedIds, onAdd, preview }: MacroSoundLibraryProps) {
  const library = useSoundLibrary();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState(emptyView);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number> | null>(null);

  const { directory, targets } = useMemo(() => {
    const files = (library.files ?? []).map((file): AudioFile & { folderId: number } =>
      ({ ...file, type: "file", duration: file.duration ?? 0 }));
    const built = buildSoundLibrary(library.folders ?? [], files);
    return {
      directory: built.directory,
      targets: built.targets.map((target): SoundTarget => ({ ...target, duration: target.file.duration || undefined })),
    };
  }, [library.files, library.folders]);
  const soundFolderIds = useMemo(
    () => new Set(library.folders?.filter((folder) => folder.type === "sfx").map((folder) => folder.id)),
    [library.folders],
  );

  const add = ({ file }: SoundTarget) => {
    // The next search replaces this one.
    inputRef.current?.select();
    if (!addedIds.has(file.id)) onAdd(file);
  };
  const togglePreview = ({ file }: SoundTarget) =>
    preview.toggle(sourceKey(file.id), { ...file, volume: 1, delay: 0 }, "sfx");

  const stateText = ({ id }: SoundTarget) =>
    preview.failedKey === sourceKey(id) ? "Can't play" : addedIds.has(id) ? "In mix" : undefined;
  const rowLabel = (target: SoundTarget) =>
    [target.name, target.folderPath, formatDuration(target.duration), stateText(target)].filter(Boolean).join(", ");
  const renderPreview = (target: SoundTarget) => {
    const isPlaying = preview.playingKey === sourceKey(target.id);
    const label = isPlaying ? `Stop ${target.name}` : `Play ${target.name}`;
    return (
      // Shift+Enter does the same from the search field, which keeps the focus.
      <button
        type="button"
        tabIndex={-1}
        {...kindProps("sfx", styles.sourcePreview)}
        data-playing={isPlaying || undefined}
        aria-label={label}
        title={`${isPlaying ? "Stop" : "Preview"} (Shift+Enter)`}
        onClick={(event) => {
          event.stopPropagation();
          togglePreview(target);
        }}
      >
        {isPlaying ? <FiSquare aria-hidden="true" /> : <FiPlay aria-hidden="true" />}
      </button>
    );
  };
  const renderState = (target: SoundTarget) => {
    const text = stateText(target);
    return text && (
      <span className={styles.sourceState} data-failed={preview.failedKey === sourceKey(target.id) || undefined}>
        {addedIds.has(target.id) && <FiCheck aria-hidden="true" />}
        {text}
      </span>
    );
  };

  const rows = rankTargets([{ type: "sound", targets }], view.query).map(({ target }): PickerRow => {
    const duration = formatDuration(target.duration);
    return {
      id: fileRowId(target),
      name: target.name,
      label: rowLabel(target),
      choose: () => {
        setView((current) => ({ ...current, active: fileRowId(target) }));
        add(target);
      },
      content: (
        <PickerRowContent
          lead={renderPreview(target)}
          title={<span title={target.name}>{highlightMatch(target.name, view.query)}</span>}
          secondary={highlightMatch(truncatePathKeepNearest(target.folderPath || "Library root"), view.query)}
        >
          {duration && <span className={pickerStyles.rowMeta}>{duration}</span>}
          {renderState(target)}
          {enterHint}
        </PickerRowContent>
      ),
    };
  });

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape from the search clears it
    <section
      className={styles.library}
      aria-label="Sound library"
      onKeyDown={(event) => {
        // Handled here, before the dialog sees it: the first Escape only empties the search.
        if (event.key !== "Escape" || view.query === "") return;
        event.preventDefault();
        event.stopPropagation();
        setView(emptyView);
        inputRef.current?.focus();
      }}
    >
      <PickerBrowser
        inputRef={inputRef}
        label="Search sounds to add"
        placeholder="Search all sounds…"
        view={view}
        onViewChange={(change) => setView((current) => ({ ...current, ...change }))}
        rows={rows}
        listLabel="Sounds"
        tree={{
          label: "Sounds",
          kind: "sfx",
          directory,
          targets,
          expandedIds: expandedIds ?? soundFolderIds,
          onExpandedIdsChange: setExpandedIds,
          onChoose: add,
          rowId: fileRowId,
          rowLabel,
          renderLead: renderPreview,
          renderTrailing: renderState,
        }}
        scopeLabel="All sounds"
        notices={library.error ? ["Could not load the library."] : library.loading ? ["Loading sounds…"] : []}
        emptyText={view.query.trim() ? "No matches." : "No sounds in the Library yet."}
        hints={[
          { keys: ["↵"], label: "Add" },
          { keys: ["⇧", "↵"], label: "Preview" },
        ]}
        footerAction={library.error
          ? <Button size="sm" onClick={() => void refreshSoundLibrary(queryClient)}>Retry</Button>
          : undefined}
        onShiftEnter={(rowId) => {
          const target = targets.find((candidate) => fileRowId(candidate) === rowId);
          if (target) togglePreview(target);
        }}
      />
    </section>
  );
}
