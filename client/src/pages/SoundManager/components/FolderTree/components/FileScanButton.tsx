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

function preview(lines: string[], total: number): string {
  const rest = total - lines.length;
  return lines.join("\n") + (rest > 0 ? ` and ${rest} more` : "");
}

const describeScan = (result: ScanResult): string => {
  const parts = [
    result.filesAdded ? `${count(result.filesAdded, "file")} added` : "",
    result.filesMoved ? `${count(result.filesMoved, "file")} moved` : "",
    result.filesDeleted ? `${count(result.filesDeleted, "file")} removed` : "",
    result.foldersAdded ? `${count(result.foldersAdded, "folder")} added` : "",
    result.foldersDeleted ? `${count(result.foldersDeleted, "folder")} removed` : "",
    result.skipped?.length ? `${count(result.skipped.length, "file")} skipped (path too long)` : "",
  ].filter(Boolean);
  const kept = result.missing?.fileIds.length ?? 0;
  const summary = parts.length ? `${parts.join(", ")}.` : "";
  const retained = kept ? `${count(kept, "missing file")} ${kept === 1 ? "was" : "were"} kept.` : "";
  const changes = [summary, retained].filter(Boolean).join(" ");
  const moved = result.movedExamples?.map(({ name, from, to }) => `“${name}” (${from} → ${to})`);
  const details = moved?.length ? `\n${preview(moved, result.filesMoved)}` : "";
  return `Scan: ${changes || "the library is up to date."}${details}`;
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
  const files = missing.examples.map(({ name, path }) => `“${name}” (${path})`);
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
          <span className={styles.missingFiles}>{preview(files, n)}</span>
          {uses && <>Removal affects {uses}. Keeping the files preserves their places and volumes.<br /></>}
          {n === 1 ? "Keep it if it will come back." : "Keep them if they will come back."}{" "}
          Removal is permanent and breaks {n === 1 ? "its" : "their"} links in Notes.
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
