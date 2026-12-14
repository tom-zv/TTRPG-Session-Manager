import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { useDeleteFiles, useDeleteFolder } from "src/pages/SoundManager/api/files/useFileMutations.js";
import { useFolderTree } from "../../context/FolderTreeContext.js";
import { downloadFoldersIn, hasActiveDownloadIn } from "../../utils/downloadMarkers.js";
import { deleteMessage, type DeleteDialog } from "../../utils/deleteMessage.js";

/** Deleting removes rows, memberships and files on disk, so it is always asked first. */
const DeleteConfirmDialog: React.FC<{ dialog: DeleteDialog; onClose: () => void }> = ({ dialog, onClose }) => {
  const { fileSelection, showNotice, folderDownloadProgress, foldersById, cleanupFolderDownloads } = useFolderTree();
  const deleteFiles = useDeleteFiles();
  const deleteFolder = useDeleteFolder();
  const folderDownloading = dialog.kind === "deleteFolder"
    && hasActiveDownloadIn(folderDownloadProgress, foldersById, dialog.folder.id);

  const confirm = async () => {
    onClose();
    try {
      if (dialog.kind === "deleteFiles") {
        await deleteFiles.mutateAsync({ fileIds: dialog.files.map(file => file.id) });
        fileSelection.clearSelection();
      } else {
        // Read before the delete: it drops the subtree from the folder list the walk needs.
        const progressFolders = downloadFoldersIn(folderDownloadProgress, foldersById, dialog.folder.id);
        await deleteFolder.mutateAsync({ id: dialog.folder.id, contents: true });
        cleanupFolderDownloads(progressFolders);
      }
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not delete.", true);
    }
  };

  return (
    <ConfirmDialog
      isOpen
      danger
      title={dialog.kind === "deleteFiles" ? "Delete files" : "Delete folder"}
      message={deleteMessage(dialog, folderDownloading)}
      confirmLabel="Delete"
      onConfirm={confirm}
      onCancel={onClose}
    />
  );
};

export default DeleteConfirmDialog;
