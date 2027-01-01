import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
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
  const kept = result.missing?.fileIds.length ?? 0;
  if (kept) {
    const changes = parts.length ? `${parts.join(", ")}. ` : "";
    return `Scan: ${changes}${count(kept, "missing file")} ${kept === 1 ? "was" : "were"} kept.`;
  }
  return parts.length > 0 ? `Scan: ${parts.join(", ")}.` : "Scan: the library is up to date.";
};

const FileScanButton: React.FC<FileScanButtonProps> = ({ onScanComplete }) => {
  const [isScanning, setIsScanning] = useState(false);
  const queryClient = useQueryClient();
  const tree = useOptionalFolderTree();

  const scan = async (removeMissingFileIds?: number[]) => {
    const ask = tree?.reserveScanDialog();
    setIsScanning(true);
    try {
      const result = await AudioApi.scanAudioLibrary(removeMissingFileIds ? { removeMissingFileIds } : undefined);
      ambienceModule.stopDeletedFiles(result.deletedFileIds);
      tree?.showNotice(describeScan(result));

      // A scan can remove files, and with them collection memberships, or move them to new paths.
      await Promise.all([
        refreshCollectionQueries(queryClient, { queryKey: collectionKeys.all }),
        onScanComplete ? onScanComplete() : refreshSoundLibrary(queryClient),
      ]);
      const { missing } = result;
      if (missing) ask?.(missing, () => void scan(missing.fileIds));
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
      onClick={event => {
        event.stopPropagation();
        void scan();
      }}
      disabled={isScanning}
      aria-busy={isScanning || undefined}
      aria-label="Scan library for new files"
      title="Scan for new files"
    >
      {isScanning ? <Spinner size="sm" /> : <VscSync aria-hidden="true" />}
    </button>
  );
};

interface MissingFilesDialogProps {
  missing: NonNullable<ScanResult["missing"]>;
  onClose: () => void;
  remove: () => void;
}

export function MissingFilesDialog({ missing, onClose, remove }: MissingFilesDialogProps) {
  const n = missing.fileIds.length;
  const uses = [
    missing.collections && count(missing.collections, "collection"),
    missing.macros && count(missing.macros, "macro"),
  ].filter(Boolean).join(" and ");
  return (
    <ConfirmDialog
      isOpen
      danger
      title={`${count(n, "file")} ${n === 1 ? "is" : "are"} missing`}
      message={
        <>
          {n === 1 ? "It is" : "They are"} used in {uses}.{" "}
          {n === 1
            ? "Keep it if it will come back. Its place and volume will stay."
            : "Keep them if they will come back. Their places and volumes will stay."}
          <br />
          Removal is permanent across all playlists, scenes, soundboards and macros.
        </>
      }
      cancelLabel="Keep"
      confirmLabel={`Remove ${count(n, "file")}`}
      onCancel={onClose}
      onConfirm={() => {
        onClose();
        remove();
      }}
    />
  );
}

export default FileScanButton;
