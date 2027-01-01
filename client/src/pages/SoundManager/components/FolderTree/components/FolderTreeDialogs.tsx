import React from "react";
import { useFolderTree } from "../context/FolderTreeContext.js";
import CreateFolderDialog from "./dialogs/CreateFolderDialog.js";
import CreateFileDialog from "./dialogs/CreateFileDialog.js";
import EditFileDialog from "./dialogs/EditFileDialog.js";
import RenameFolderDialog from "./dialogs/RenameFolderDialog.js";
import { MissingFilesDialog } from "./FileScanButton.js";
import DeleteConfirmDialog from "./dialogs/DeleteConfirmDialog.js";

/** Mounts the tree's one open dialog. Living outside the rows, it needs no event workarounds,
 *  and mounting it on open gives every opening fresh form state. */
const FolderTreeDialogs: React.FC = () => {
  const {
    dialog,
    closeDialog,
    reload,
    startDownloads,
    handleFolderCreated,
  } = useFolderTree();

  if (!dialog) return null;

  switch (dialog.kind) {
    case "createFolder":
      return (
        <CreateFolderDialog
          isOpen
          onClose={() => closeDialog(dialog.id)}
          parentFolderId={dialog.folder.id}
          folderType={dialog.folder.type}
          onFolderCreated={dialog.onCreated ?? handleFolderCreated}
        />
      );
    case "createFile":
      return (
        <CreateFileDialog
          isOpen
          onClose={() => closeDialog(dialog.id)}
          folderId={dialog.folder.id}
          type={dialog.folder.type === "root" ? "any" : dialog.folder.type}
          reloadFolder={reload}
          startDownloads={startDownloads}
        />
      );
    case "editFile":
      return (
        <EditFileDialog
          id={dialog.file.id}
          isOpen
          onClose={() => closeDialog(dialog.id)}
          initialData={{
            name: dialog.file.name,
            path: dialog.file.path || "",
            url: dialog.file.url || "",
          }}
        />
      );
    case "renameFolder":
      return <RenameFolderDialog folder={dialog.folder} onClose={() => closeDialog(dialog.id)} />;
    case "missingFiles":
      return <MissingFilesDialog missing={dialog.missing} remove={dialog.remove} onClose={() => closeDialog(dialog.id)} />;
    case "deleteFiles":
    case "deleteFolder":
      return <DeleteConfirmDialog dialog={dialog} onClose={() => closeDialog(dialog.id)} />;
  }
};

export default FolderTreeDialogs;
