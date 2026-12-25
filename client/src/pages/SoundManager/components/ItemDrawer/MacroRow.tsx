import React from "react";
import { LuAudioLines, LuCopy, LuPencil } from "react-icons/lu";
import { PiPlayFill, PiStopFill } from "react-icons/pi";
import { formatDuration } from "src/components/Picker/soundTree.js";
import { isAudioFile, type AudioItem, type AudioMacro } from "../../types/AudioItem.js";
import { padIcon } from "../../utils/soundIcon.js";
import ItemActions from "../CollectionItemsDisplay/components/ItemActions.js";
import { Equalizer } from "../Equalizer/Equalizer.js";
import { SoundIcon } from "../SoundIcon/SoundIcon.js";
import styles from "./MacrosPanel.module.css";

/** A macro without sounds has nothing to start; a running one can always be stopped. */
export const canToggleMacro = (macro: AudioMacro, playing: boolean) =>
  playing || (macro.items?.some(isAudioFile) ?? false);

interface MacroRowProps extends React.HTMLAttributes<HTMLDivElement> {
  macro: AudioMacro;
  playing: boolean;
  /** The row is the list's one Tab stop. */
  active: boolean;
  selected: boolean;
  /** The macros selected with this one, for its menu. */
  selection: AudioItem[];
  /** A contained sound that matched the search when the macro's own text did not. */
  matchedSound?: string;
  onToggle: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  /** Absent while a delete is running. */
  onDelete?: (items: AudioItem[]) => void;
  ref: React.Ref<HTMLDivElement>;
}

/** One macro of the library: play or stop, its name and size, Edit and the item menu. */
export const MacroRow: React.FC<MacroRowProps> = ({
  macro,
  playing,
  active,
  selected,
  selection,
  matchedSound,
  onToggle,
  onEdit,
  onDuplicate,
  onDelete,
  className,
  ...rowProps
}) => {
  const soundCount = macro.items?.filter(isAudioFile).length || macro.itemCount || 0;
  const duration = macro.duration > 0 ? formatDuration(Math.round(macro.duration)) : undefined;
  const icon = padIcon(macro);
  const canToggle = canToggleMacro(macro, playing);
  const playLabel = `${playing ? "Stop" : "Play"} ${macro.name}`;

  return (
    <div
      {...rowProps}
      role="row"
      aria-label={macro.name}
      aria-selected={selected}
      tabIndex={active ? 0 : -1}
      data-actions-reveal
      data-playing={playing || undefined}
      className={[styles.row, className].filter(Boolean).join(" ")}
    >
      <span role="gridcell">
        <button
          type="button"
          tabIndex={-1}
          className={styles.play}
          aria-label={playLabel}
          title={canToggle ? playLabel : "This macro has no sounds"}
          disabled={!canToggle}
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
        >
          {playing ? <PiStopFill aria-hidden /> : <PiPlayFill aria-hidden />}
        </button>
      </span>
      <span role="gridcell" className={styles.text}>
        <span className={styles.name}>
          <span className={styles.icon} aria-hidden>
            {playing ? <Equalizer /> : icon ? <SoundIcon id={icon} /> : <LuAudioLines />}
          </span>
          <span className={styles.label}>{macro.name}</span>
        </span>
        <span className={styles.meta}>
          {soundCount === 0 ? "No sounds" : `${soundCount} ${soundCount === 1 ? "sound" : "sounds"}`}
          {duration && ` · ${duration}`}
          {matchedSound && ` · has ${matchedSound}`}
        </span>
      </span>
      <span role="gridcell" className={styles.actions} onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          tabIndex={-1}
          className={styles.edit}
          aria-label={`Edit ${macro.name}`}
          title="Edit macro"
          onClick={onEdit}
        >
          <LuPencil aria-hidden />
        </button>
        <ItemActions
          collectionId={-1}
          item={macro}
          selectedItems={selection}
          onEditClick={onEdit}
          removeItems={onDelete}
          removeLabel="Delete"
          primary={[
            ...(canToggle
              ? [{ label: playing ? "Stop" : "Play", icon: playing ? <PiStopFill /> : <PiPlayFill />, run: onToggle }]
              : []),
            { label: "Duplicate", icon: <LuCopy />, run: onDuplicate },
          ]}
          triggerTabIndex={-1}
          isSmall
        />
      </span>
    </div>
  );
};
