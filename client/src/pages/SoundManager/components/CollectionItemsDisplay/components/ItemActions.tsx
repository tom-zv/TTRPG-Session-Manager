import React, { useEffect } from "react";
import { MdEdit, MdClose, MdMoreVert } from "react-icons/md";
import { Popover } from "src/components/Popover/Popover.js";
import { isAudioFile, isPlaylistCollection, type AudioFile, type AudioItem, type AudioItemActions } from "../types.js";
import { useMenuButton } from "../hooks/useMenuButton.js";
import styles from "./ItemActions.module.css";

interface ItemActionsProps extends AudioItemActions {
  collectionId: number;
  item: AudioItem;
  selectedItems?: AudioItem[];
  isSmall?: boolean;
  onEditClick?: (itemId: number) => void;
  /** Name of the remove command, e.g. "Delete collection"; "Remove" by default. */
  removeLabel?: string;
  /** Ctrl/Cmd-click on Remove: delete the files from the library and disk. The host asks first. */
  onDeleteFiles?: (files: AudioFile[]) => void;
  /** Extra class on the trigger, for a host that places or reveals it. */
  triggerClassName?: string;
  /** -1 for a host whose rows are one Tab stop and reach their buttons with the arrow keys. */
  triggerTabIndex?: number;
  /** What a click on the row, pad or layer does, first in the menu: "Play", "Switch on". */
  primary?: readonly PrimaryCommand[];
}

export interface PrimaryCommand {
  label: string;
  icon: React.ReactNode;
  run: () => void;
}

type MenuCommand = {
  key: string;
  label: string;
  icon: React.ReactNode;
  danger?: boolean;
  hint?: string;
  run: (event: React.MouseEvent) => void;
};

/**
 * The "⋮" actions menu of an audio item (list rows, pads, deck headers): what its row does, Edit and Remove.
 * A right click anywhere on the row or pad opens it there.
 * Keyboard and focus behaviour come from `useMenuButton`.
 */
const ItemActions: React.FC<ItemActionsProps> = ({
  item,
  collectionId,
  selectedItems = [],
  removeItems,
  isSmall = false,
  onEditClick,
  removeLabel = "Remove",
  onDeleteFiles,
  triggerClassName,
  triggerTabIndex,
  primary = [],
}) => {
  const { isOpen, isAtPointer, openAt, close, triggerRef, triggerProps, menuProps, itemProps } = useMenuButton();

  // The host is what reveals the button on hover (ItemActions.module.css).
  useEffect(() => {
    const host = triggerRef.current?.closest<HTMLElement>("tr, [data-actions-reveal]");
    if (!host) return;
    host.addEventListener("contextmenu", openAt);
    return () => host.removeEventListener("contextmenu", openAt);
  }, [openAt, triggerRef]);

  // Don't show actions for create buttons
  if (item.isCreateButton) return null;

  // Removing a selected item removes the whole selection; otherwise just this item. A file and a
  // macro can share an id, so the type is compared too.
  const itemsToRemove =
    selectedItems.length > 0 &&
    selectedItems.some((selected) => selected.id === item.id && selected.type === item.type)
      ? selectedItems
      : [item];

  const commands: MenuCommand[] = primary.map((command) => ({ key: command.label, ...command }));
  if (onEditClick) {
    commands.push({ key: "edit", label: "Edit", icon: <MdEdit />, run: () => onEditClick(item.id) });
  }
  if (removeItems) {
    // A macro has no file on disk, so a mixed selection deletes only its files.
    const filesToDelete = onDeleteFiles ? itemsToRemove.filter(isAudioFile) : [];
    const count = itemsToRemove.length;
    const label = collectionId === -1 && isPlaylistCollection(item)
      ? count > 1 ? `Delete ${count} playlists` : "Delete playlist"
      : count > 1 ? `${removeLabel} ${count} selected` : removeLabel;
    commands.push({
      key: "remove",
      label,
      icon: <MdClose />,
      danger: true,
      hint: filesToDelete.length > 0 ? "Ctrl-click to delete from the library and disk" : undefined,
      run: (event) => {
        if (filesToDelete.length > 0 && (event.ctrlKey || event.metaKey)) onDeleteFiles?.(filesToDelete);
        else removeItems(itemsToRemove);
      },
    });
  }
  if (commands.length === 0) return null;

  const label = `Actions for ${item.name}`;

  return (
    <div className="item-actions">
      <button
        {...triggerProps}
        tabIndex={triggerTabIndex}
        className={[
          "dropdown-toggle",
          isSmall && "dropdown-toggle--small",
          isOpen && "active",
          triggerClassName,
        ].filter(Boolean).join(" ")}
        aria-label={label}
      >
        <MdMoreVert aria-hidden="true" />
      </button>

      {isOpen && (
        <Popover {...menuProps} label={label} align={isAtPointer ? "start" : "end"} className={styles.menu}>
          {commands.map((command, index) => (
            <button
              key={command.key}
              {...itemProps(index)}
              role="menuitem"
              title={command.hint}
              className={command.danger ? `${styles.item} ${styles.danger}` : styles.item}
              onClick={(event) => {
                // The menu is portaled, but React events still bubble to the row or pad around the trigger.
                event.stopPropagation();
                close(true);
                command.run(event);
              }}
            >
              <span className={styles.icon} aria-hidden="true">{command.icon}</span>
              {command.label}
            </button>
          ))}
        </Popover>
      )}
    </div>
  );
};

export default ItemActions;
