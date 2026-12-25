import { createContext, useContext, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { FiBookmark, FiCopy, FiCornerUpRight, FiEdit3, FiFilePlus, FiFolderPlus, FiMoreHorizontal, FiTrash2 } from "react-icons/fi";
import { ActionMenu, type ActionMenuItem, type ActionMenuLook } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import { VAULT_ENTRY_MIME } from "../services/noteDrag.js";
import styles from "./VaultEntryRow.module.css";

export type VaultEntryKind = "note" | "image" | "folder";
export type VaultCommand = "rename" | "move" | "duplicate" | "session" | "new-note" | "new-folder" | "trash";

/** Runs a command of the vault tree; null where nothing can be changed. Its identity must not change. */
export const VaultCommandContext = createContext<((command: VaultCommand, path: string, kind: VaultEntryKind) => void) | null>(null);

const RENAME = { label: "Rename", icon: <FiEdit3 />, command: "rename" } as const;
const MOVE = { label: "Move to…", icon: <FiCornerUpRight />, command: "move" } as const;
const TRASH = { label: "Move to trash", icon: <FiTrash2 />, command: "trash", danger: true, ruleBefore: true } as const;
const COMMANDS: Record<VaultEntryKind, readonly (ActionMenuItem & { command: VaultCommand })[]> = {
  note: [
    RENAME,
    MOVE,
    { label: "Duplicate", icon: <FiCopy />, command: "duplicate" },
    { label: "Use as this session's note", icon: <FiBookmark />, command: "session" },
    TRASH,
  ],
  image: [RENAME, MOVE, TRASH],
  folder: [
    { label: "New note here", icon: <FiFilePlus />, command: "new-note" },
    { label: "New folder", icon: <FiFolderPlus />, command: "new-folder" },
    RENAME,
    MOVE,
    TRASH,
  ],
};

/** The look of the menus in the vault's sidebar. */
export const VAULT_MENU_LOOK: ActionMenuLook = {
  menu: styles.commands!, item: styles.command!, itemIcon: styles.commandIcon!, danger: styles.danger!, rule: styles.rule!,
};

interface VaultEntryRowProps {
  path: string;
  kind: VaultEntryKind;
  /** The row itself; spread the given props on its focusable element. */
  children: (row: HTMLAttributes<HTMLElement> & { "data-entry-path"?: string }) => ReactNode;
}

/**
 * Adds the menu of a note, image or folder to its row: by right click, the context menu key or
 * Shift+F10, and a ⋯ button that shows on hover and focus. F2 renames, Delete asks to move it to the trash, and the row can be dragged.
 */
export function VaultEntryRow({ path, kind, children }: VaultEntryRowProps) {
  const run = useContext(VaultCommandContext);
  // A vault has thousands of rows. Only the ones the GM came to get a menu.
  const [isArmed, setIsArmed] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (!run) return children({});
  const arm = () => setIsArmed(true);
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
  return (
    <div className={styles.row}>
      {children({
        "data-entry-path": path,
        draggable: true,
        onPointerEnter: arm,
        onFocus: arm,
        onDragStart: event => {
          event.dataTransfer.setData(VAULT_ENTRY_MIME, path);
          event.dataTransfer.effectAllowed = kind === "note" ? "copyMove" : "move";
        },
        onContextMenu: event => {
          if (!triggerRef.current) return;
          event.preventDefault();
          if (triggerRef.current.getAttribute("aria-expanded") !== "true") triggerRef.current.click();
        },
        onKeyDown: event => {
          if (event.key !== "F2" && event.key !== "Delete") return;
          event.preventDefault();
          run(event.key === "F2" ? "rename" : "trash", path, kind);
        },
      })}
      {isArmed && (
        <div className={styles.menu}>
          <ActionMenu
            label={`Actions for ${name}`}
            icon={<FiMoreHorizontal aria-hidden="true" />}
            triggerRef={triggerRef}
            triggerClassName={styles.trigger}
            floating
            look={VAULT_MENU_LOOK}
            items={COMMANDS[kind].map(({ command, ...item }) => ({ ...item, onSelect: () => run(command, path, kind) }))}
          />
        </div>
      )}
    </div>
  );
}
