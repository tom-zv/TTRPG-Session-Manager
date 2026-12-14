import React from "react";
import { FolderTreeProvider, useFolderTree, useOptionalFolderTree } from "../context/FolderTreeContext.js";
import { Button } from "src/components/Button/Button.js";
import { Spinner } from "src/components/Spinner/Spinner.js";
import { LuX } from "react-icons/lu";
import FolderDisplay from "./FolderDisplay.js";
import FolderTreeDialogs from "./FolderTreeDialogs.js";
import styles from "../FolderTree.module.css";

// Inner component that uses the context
const FolderTreeContent: React.FC = () => {
  const { folderTree, loading, error, reload, notice, clearNotice } = useFolderTree();

  // Only the first load replaces the tree. A reload keeps it mounted: unmounting would collapse
  // every folder the GM had open and lose the scroll position.
  if (loading && folderTree.length === 0)
    return (
      <div className={styles.status} role="status">
        <Spinner size="sm" />
        <span>Loading audio library…</span>
      </div>
    );

  if (error)
    return (
      <div className={styles.status}>
        <p className={styles.errorText} role="alert">{error}</p>
        <Button size="sm" onClick={reload}>Retry</Button>
      </div>
    );

  return (
    <>
      {notice && (
        <div className={styles.notice} role={notice.isError ? "alert" : "status"}>
          <span className={notice.isError ? styles.errorText : undefined}>{notice.text}</span>
          <button
            type="button"
            className={styles.actionButton}
            aria-label="Dismiss message"
            title="Dismiss"
            onClick={clearNotice}
          >
            <LuX aria-hidden="true" />
          </button>
        </div>
      )}
      {/* Only pass the folders prop - everything else comes from context */}
      <ul role="tree" aria-label="Audio library" aria-multiselectable="true" className={styles.tree}>
        <FolderDisplay folders={folderTree} />
      </ul>
      <FolderTreeDialogs />
    </>
  );
};

// Main component that reuses an ancestor FolderTreeProvider when present
const FolderTree: React.FC = () => {
  const existingContext = useOptionalFolderTree();
  if (existingContext) {
    return <FolderTreeContent />;
  }
  return (
    <FolderTreeProvider>
      <FolderTreeContent />
    </FolderTreeProvider>
  );
};

export default FolderTree;
