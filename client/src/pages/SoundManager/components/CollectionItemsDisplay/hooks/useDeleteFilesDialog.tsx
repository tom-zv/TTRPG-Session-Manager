import { useState, type ReactNode } from "react";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useDeleteFiles } from "../../../api/files/useFileMutations.js";
import type { AudioFile } from "../../../types/AudioItem.js";
import { deleteFilesMessage } from "../../FolderTree/utils/deleteMessage.js";

/**
 * Deletes a deck's or playlist's files from the library and disk, after a question. A failure has its own dialog,
 * because the library's notice is hidden while its drawer is closed. The caller renders `deleteDialogs`.
 */
export function useDeleteFilesDialog(onDeleted: () => void): {
  askToDelete: (files: AudioFile[]) => void;
  deleteDialogs: ReactNode;
} {
  const [files, setFiles] = useState<AudioFile[] | null>(null);
  const { mutate, reset, error } = useDeleteFiles();

  const confirm = () => {
    if (!files) return;
    setFiles(null);
    mutate({ fileIds: files.map((file) => file.id) }, { onSuccess: onDeleted });
  };

  return {
    askToDelete: setFiles,
    deleteDialogs: (
      <>
        {files && (
          <ConfirmDialog
            isOpen
            danger
            title="Delete files"
            message={deleteFilesMessage(files)}
            confirmLabel="Delete"
            onConfirm={confirm}
            onCancel={() => setFiles(null)}
          />
        )}
        <Dialog isOpen={error !== null} onClose={reset} title="Delete files">
          <p role="alert">{error?.message}</p>
          <div className="dialog-buttons">
            <Button onClick={reset}>OK</Button>
          </div>
        </Dialog>
      </>
    ),
  };
}
