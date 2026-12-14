import React from "react";
import { Folder } from "../types.js";
import { getFolderIcon } from "../utils/icons.js";
import { LuChevronRight, LuFilePlus2, LuFolderPlus } from "react-icons/lu";
import { useFolderTree } from "../context/FolderTreeContext.js";
import { visibleMarkerKind } from "../utils/downloadMarkers.js";
import FileScanButton from "./FileScanButton.js";
import styles from "../FolderTree.module.css";

interface FolderHeaderProps {
  folder: Folder;
  level: number;
  isOpen: boolean;
  hasContents: boolean;
}

/** The visible row of a folder. The enclosing `treeitem` owns focus and the tree semantics. */
const FolderHeader: React.FC<FolderHeaderProps> = ({
  folder,
  level,
  isOpen,
  hasContents,
}) => {
  const {
    setExpanded,
    handleFolderDragStart,
    handleFolderDragEnd,
    handleFolderCreated,
    openCreateFile,
    openCreateFolder,
    reload,
    downloadMarkers,
  } = useFolderTree();
  // A folder shows its own jobs. A collapsed one also shows the jobs hidden below it.
  const markerKind = visibleMarkerKind(downloadMarkers.get(folder.id), isOpen);

  return (
    <div
      className={styles.row}
      style={{ "--tree-level": level } as React.CSSProperties}
      draggable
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
      {markerKind && (
        <span
          className={`${styles.downloadMarker} ${markerKind === "failed" ? styles.downloadMarkerFailed : ""}`}
          role="img"
          aria-label={markerKind === "failed" ? "Download failed" : "Download in progress"}
          title={markerKind === "failed" ? "Download failed" : "Download in progress"}
        />
      )}

      <span className={styles.actions}>
        <button
          tabIndex={-1}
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
          tabIndex={-1}
          type="button"
          className={styles.actionButton}
          aria-label={`New folder in ${folder.name}`}
          title="New folder"
          onClick={(e) => {
            e.stopPropagation();
            openCreateFolder(folder, (created) => {
              setExpanded(folder.id, true);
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
