import React from "react";
import { AudioFileUI } from "../types.js";
import { getFileIcon } from "../utils/icons.js";
import { LuPencil } from "react-icons/lu";
import { handleFileClick } from "../utils/ClickHandlers.js";
import { focusAdjacentTreeItem, focusParentTreeItem } from "../utils/treeNav.js";
import { useFolderTree } from "../context/FolderTreeContext.js";
import styles from "../FolderTree.module.css";

interface FileDisplayProps {
  file: AudioFileUI;
  level: number;
}

/** m:ss, or null when the file has no known length. */
const formatDuration = (seconds: number | undefined): string | null => {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return null;
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
};

const FileDisplay: React.FC<FileDisplayProps> = ({ file, level }) => {
  const {
    selectedFileIds,
    handleFileSelect,
    handleFileDragStart,
    handleFileDragEnd,
    openEditFile,
  } = useFolderTree();

  const isSelected = selectedFileIds.includes(file.id);
  const duration = formatDuration(file.duration);
  const nameId = `file-name-${file.id}`;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLLIElement>) => {
    if (e.target !== e.currentTarget) return;
    switch (e.key) {
      case "Enter":
      case " ":
        e.preventDefault();
        handleFileClick(e, file, handleFileSelect);
        break;
      case "ArrowDown":
        e.preventDefault();
        focusAdjacentTreeItem(e.currentTarget, 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        focusAdjacentTreeItem(e.currentTarget, -1);
        break;
      case "ArrowLeft":
        e.preventDefault();
        focusParentTreeItem(e.currentTarget);
        break;
    }
  };

  return (
    <li
      className={styles.item}
      role="treeitem"
      aria-level={level + 1}
      aria-selected={isSelected}
      aria-labelledby={nameId}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div
        className={[styles.row, isSelected ? styles.selected : ""].filter(Boolean).join(" ")}
        style={{ "--tree-level": level } as React.CSSProperties}
        draggable
        onDragStart={(e) => handleFileDragStart(e, file)}
        onDragEnd={handleFileDragEnd}
        onClick={(e) => handleFileClick(e, file, handleFileSelect)}
        data-type={file.audioType || "default"}
        role="presentation"
      >
        <span className={styles.chevronSpacer} aria-hidden="true" />
        <span className={`${styles.icon} ${styles.fileIcon}`}>{getFileIcon(file.audioType)}</span>
        <span className={styles.name} id={nameId} title={file.name}>
          {file.name}
        </span>
        {duration && <span className={styles.duration}>{duration}</span>}
        <span className={styles.actions}>
          <button
            type="button"
            className={styles.actionButton}
            aria-label={`Edit ${file.name}`}
            title="Edit file"
            onClick={(e) => {
              e.stopPropagation();
              openEditFile(file);
            }}
          >
            <LuPencil aria-hidden="true" />
          </button>
        </span>
      </div>
    </li>
  );
};

export default React.memo(FileDisplay);
