import React from "react";
import { AudioFileUI } from "../types.js";
import { getFileIcon } from "../utils/icons.js";
import { LuPencil } from "react-icons/lu";
import { formatDuration } from "src/components/Picker/soundTree.js";
import { useFolderTree } from "../context/FolderTreeContext.js";
import styles from "../FolderTree.module.css";

interface FileDisplayProps {
  file: AudioFileUI;
  level: number;
  path?: string;
}

const FileDisplay: React.FC<FileDisplayProps> = ({ file, level, path }) => {
  const {
    selectedFileIds,
    handleFileDragStart,
    handleFileDragEnd,
    openEditFile,
  } = useFolderTree();

  const isSelected = selectedFileIds.includes(file.id);
  const duration = formatDuration(file.duration);
  const nameId = `file-name-${file.id}`;

  return (
      <div
        className={[styles.row, isSelected ? styles.selected : ""].filter(Boolean).join(" ")}
        style={{ "--tree-level": level } as React.CSSProperties}
        draggable
        onDragStart={(e) => handleFileDragStart(e, file)}
        onDragEnd={handleFileDragEnd}
        data-type={file.audioType || "default"}
        role="presentation"
      >
        <span className={styles.chevronSpacer} aria-hidden="true" />
        <span className={`${styles.icon} ${styles.fileIcon}`}>{getFileIcon(file.audioType)}</span>
        <span className={styles.name} id={nameId} title={path ? path + " / " + file.name : file.name}>
          {file.name}
        </span>
        {path && <span className={styles.path}>{path}</span>}
        {duration && <span className={styles.duration}>{duration}</span>}
        <span className={styles.actions}>
          <button
            tabIndex={-1}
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
  );
};

export default React.memo(FileDisplay);
