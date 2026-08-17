import React, { useState } from "react";
import { Folder } from "../types.js";
import { handleFolderClick } from "../utils/ClickHandlers.js";
import {
  focusAdjacentTreeItem,
  focusFirstChildTreeItem,
  focusParentTreeItem,
} from "../utils/treeNav.js";
import FolderHeader from "./FolderHeader.js";
import FileDisplay from "./FileDisplay.js";
import FolderDisplay from "./FolderDisplay.js";
import DownloadStatus from "./DownloadStatus.js";
import { useFolderTree } from "../context/FolderTreeContext.js";
import { DownloadProgress } from "../hooks/useDownloadProgress.js";
import styles from "../FolderTree.module.css";

interface FolderItemProps {
  folder: Folder;
  level?: number;
  downloadProgress?: Record<string, DownloadProgress>;
}

const FolderItem: React.FC<FolderItemProps> = ({
  folder,
  level = 0,
  downloadProgress,
}) => {
  const [isOpen, setIsOpen] = useState(level === 0); // Auto-expand root level

  const { selectedFolderIds } = useFolderTree();

  const hasChildren = folder.children && folder.children.length > 0;
  const hasFiles = folder.files ? folder.files.length > 0 : false;
  const hasContents = Boolean(hasChildren || hasFiles);
  const jobs = downloadProgress ? Object.entries(downloadProgress) : [];

  const handleKeyDown = (e: React.KeyboardEvent<HTMLLIElement>) => {
    // Only the focused item reacts: a key pressed on a child item also bubbles through here.
    if (e.target !== e.currentTarget) return;
    switch (e.key) {
      case "Enter":
      case " ":
        e.preventDefault();
        handleFolderClick(e, folder, isOpen, setIsOpen);
        break;
      case "ArrowDown":
        e.preventDefault();
        focusAdjacentTreeItem(e.currentTarget, 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        focusAdjacentTreeItem(e.currentTarget, -1);
        break;
      case "ArrowRight":
        e.preventDefault();
        if (!hasContents) break;
        if (!isOpen) setIsOpen(true);
        else focusFirstChildTreeItem(e.currentTarget);
        break;
      case "ArrowLeft":
        e.preventDefault();
        if (isOpen && hasContents) setIsOpen(false);
        else focusParentTreeItem(e.currentTarget);
        break;
    }
  };

  return (
    <li
      className={styles.item}
      role="treeitem"
      aria-level={level + 1}
      aria-expanded={hasContents ? isOpen : undefined}
      aria-selected={selectedFolderIds.includes(folder.id)}
      aria-labelledby={`folder-name-${folder.id}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <FolderHeader
        folder={folder}
        level={level}
        isOpen={isOpen}
        hasContents={hasContents}
        onClick={(e) => handleFolderClick(e, folder, isOpen, setIsOpen)}
        setIsOpen={setIsOpen}
      />

      {isOpen && (
        <>
          {hasContents && (
            <ul role="group" className={styles.group}>
              {/* Render subfolders first */}
              {hasChildren && folder.children && (
                <FolderDisplay folders={folder.children} level={level + 1} />
              )}

              {hasFiles &&
                folder.files!.map((file) => (
                  <FileDisplay key={`file-${file.id}`} file={file} level={level + 1} />
                ))}
            </ul>
          )}

          {/* One status block per download job of this folder. */}
          {jobs.map(([jobId, progress]) => (
            <DownloadStatus
              key={`download-job-${jobId}`}
              jobId={jobId}
              folderId={folder.id}
              level={level + 1}
              progress={progress}
            />
          ))}
        </>
      )}
    </li>
  );
};

export default FolderItem;
