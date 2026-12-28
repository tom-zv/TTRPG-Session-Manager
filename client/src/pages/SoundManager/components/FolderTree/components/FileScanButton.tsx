import { refreshSoundLibrary } from "../../../api/files/useSoundLibrary.js";
import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import AudioApi, { ScanResult } from "src/pages/SoundManager/api/AudioApi.js";
import { useOptionalFolderTree } from "../context/FolderTreeContext.js";
import { collectionKeys } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { refreshCollectionQueries } from "src/pages/SoundManager/api/collections/refreshCollections.js";
import { ambienceModule } from "../../../services/AudioService/playback.js";
import { Spinner } from "src/components/Spinner/Spinner.js";
import { VscSync } from "react-icons/vsc";
import styles from "../FolderTree.module.css";

interface FileScanButtonProps {
  onScanComplete?: () => Promise<void>;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * "Scan: 3 files added, 1 file moved, 1 file removed." A removal also removes the file from its
 * collections; a moved file stays in them.
 */
const describeScan = (result: Partial<ScanResult> = {}): string => {
  const parts = [
    result.filesAdded ? `${count(result.filesAdded, "file")} added` : "",
    result.filesMoved ? `${count(result.filesMoved, "file")} moved` : "",
    result.filesDeleted ? `${count(result.filesDeleted, "file")} removed` : "",
    result.foldersAdded ? `${count(result.foldersAdded, "folder")} added` : "",
    result.foldersDeleted ? `${count(result.foldersDeleted, "folder")} removed` : "",
    result.skipped?.length ? `${count(result.skipped.length, "file")} skipped (path too long)` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `Scan: ${parts.join(", ")}.` : "Scan: the library is up to date.";
};

const FileScanButton: React.FC<FileScanButtonProps> = ({ onScanComplete }) => {
  const [isScanning, setIsScanning] = useState(false);
  const queryClient = useQueryClient();
  const tree = useOptionalFolderTree();

  const handleScanClick = async (e: React.MouseEvent) => {
    e.stopPropagation(); // Prevent triggering folder click
    setIsScanning(true);
    try {
      const result = await AudioApi.scanAudioLibrary();
      ambienceModule.stopDeletedFiles(result.deletedFileIds);
      tree?.showNotice(describeScan(result));

      // A scan can remove files, and with them collection memberships, or move them to new paths.
      await Promise.all([
        refreshCollectionQueries(queryClient, { queryKey: collectionKeys.all }),
        onScanComplete ? onScanComplete() : refreshSoundLibrary(queryClient),
      ]);
    } catch (error) {
      tree?.showNotice(error instanceof Error ? error.message : "Scan failed", true);
    } finally {
      setIsScanning(false);
    }
  };

  return (
    <button
      tabIndex={tree ? -1 : 0}
      type="button"
      className={styles.actionButton}
      onClick={handleScanClick}
      disabled={isScanning}
      aria-busy={isScanning || undefined}
      aria-label="Scan library for new files"
      title="Scan for new files"
    >
      {isScanning ? <Spinner size="sm" /> : <VscSync aria-hidden="true" />}
    </button>
  );
};

export default FileScanButton;
