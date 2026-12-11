import React from "react";
import { FolderTreeProvider, useFolderTree, useOptionalFolderTree } from "../context/FolderTreeContext.js";
import { Button } from "src/components/Button/Button.js";
import { Spinner } from "src/components/Spinner/Spinner.js";
import FolderDisplay from "./FolderDisplay.js";
import FolderTreeDialogs from "./FolderTreeDialogs.js";
import styles from "../FolderTree.module.css";

// Inner component that uses the context
const FolderTreeContent: React.FC = () => {
  const { folderTree, loading, error, reload } = useFolderTree();

  if (loading)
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
