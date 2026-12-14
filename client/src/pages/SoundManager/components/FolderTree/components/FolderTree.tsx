import React from "react";
import { FolderTreeProvider, useFolderTree, useOptionalFolderTree } from "../context/FolderTreeContext.js";
import { Button } from "src/components/Button/Button.js";
import { Spinner } from "src/components/Spinner/Spinner.js";
import { LuX } from "react-icons/lu";
import DownloadStatus from "./DownloadStatus.js";
import FolderDisplay from "./FolderDisplay.js";
import FolderTreeDialogs from "./FolderTreeDialogs.js";
import styles from "../FolderTree.module.css";

// Inner component that uses the context
const FolderTreeContent: React.FC = () => {
  const { flatFolders, folderDownloadProgress, search, setSearch, loading, error, reload, notice, clearNotice, selectedFileIds, fileSelection, requestDeleteFiles } = useFolderTree();

  // Background refreshes keep the scroll container and active row mounted.
  if (loading && flatFolders.length === 0)
    return (
      <div className={styles.status} role="status">
        <Spinner size="sm" />
        <span>Loading audio library…</span>
      </div>
    );

  if (error && !flatFolders.length)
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
      {error && <div role="alert">{error} <Button size="sm" onClick={reload}>Retry</Button></div>}
      <input className={styles.search} type="search" aria-label="Search library" placeholder="Search library"
        value={search} onChange={event => setSearch(event.target.value)} />
      {selectedFileIds.length > 0 && (
        <div className={styles.selectionBar} role="toolbar" aria-label="Selected files">
          <span className={styles.selectionCount} role="status">{selectedFileIds.length} selected</span>
          <Button size="sm" variant="danger" onClick={() => requestDeleteFiles()}>Delete</Button>
          <Button size="sm" variant="ghost" onClick={fileSelection.clearSelection}>Clear</Button>
        </div>
      )}
      <FolderDisplay />
      {/* Variable-height job details stay outside the fixed-height row window. */}
      {Object.keys(folderDownloadProgress).length > 0 && (
        <div className={styles.downloads}>
          {flatFolders.map(folder => {
            const jobs = Object.entries(folderDownloadProgress[folder.id] ?? {});
            return jobs.length > 0 && (
              <section key={folder.id} aria-label={folder.name}>
                <strong>{folder.name}</strong>
                {jobs.map(([jobId, progress]) => (
                  <DownloadStatus key={jobId} jobId={jobId} folderId={folder.id} level={0} progress={progress} />
                ))}
              </section>
            );
          })}
        </div>
      )}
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
