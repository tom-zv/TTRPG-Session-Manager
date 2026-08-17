import React from "react";
import { Folder } from "../types.js";
import { getFolderIcon } from "../utils/icons.js";
import { LuChevronRight, LuFilePlus2, LuFolderPlus } from "react-icons/lu";
import { useFolderTree } from "../context/FolderTreeContext.js";
import FileScanButton from "./FileScanButton.js";
import styles from "../FolderTree.module.css";

interface FolderHeaderProps {
  folder: Folder;
  level: number;
  isOpen: boolean;
  hasContents: boolean;
  onClick: (e: React.MouseEvent) => void;
  setIsOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

/** The visible row of a folder. The enclosing `treeitem` owns focus and the tree semantics. */
const FolderHeader: React.FC<FolderHeaderProps> = ({
  folder,
  level,
  isOpen,
  hasContents,
  onClick,
  setIsOpen,
}) => {
  const {
    selectedFolderIds,
    handleFolderDragStart,
    handleFolderDragEnd,
    handleFolderCreated,
    openCreateFile,
    openCreateFolder,
    reload,
  } = useFolderTree();

  const isSelected = selectedFolderIds.includes(folder.id);

  return (
    <div
      className={[styles.row, isSelected ? styles.selected : ""].filter(Boolean).join(" ")}
      style={{ "--tree-level": level } as React.CSSProperties}
      draggable
      onClick={onClick}
      onDragStart={(e) => handleFolderDragStart(e, folder)}
      onDragEnd={handleFolderDragEnd}
      data-type={folder.type}
      role="presentation"
    >
      <LuChevronRight
        className={[styles.chevron, isOpen ? styles.chevronOpen : "", hasContents ? "" : styles.chevronEmpty]
          .filter(Boolean)
          .join(" ")}
        aria-hidden="true"
      />
      <span className={styles.icon}>{getFolderIcon(isOpen)}</span>
      <span className={styles.name} id={`folder-name-${folder.id}`}>{folder.name}</span>

      <span className={styles.actions}>
        <button
          type="button"
          className={styles.actionButton}
          aria-label={`New file in ${folder.name}`}
          title="New file"
          onClick={(e) => {
            e.stopPropagation();
            openCreateFile(folder);
          }}
        >
          <LuFilePlus2 aria-hidden="true" />
        </button>

        <button
          type="button"
          className={styles.actionButton}
          aria-label={`New folder in ${folder.name}`}
          title="New folder"
          onClick={(e) => {
            e.stopPropagation();
            openCreateFolder(folder, (created) => {
              setIsOpen(true);
              handleFolderCreated(created);
            });
          }}
        >
          <LuFolderPlus aria-hidden="true" />
        </button>

        {folder.type === "root" && <FileScanButton onScanComplete={reload} />}
      </span>
    </div>
  );
};

export default FolderHeader;
