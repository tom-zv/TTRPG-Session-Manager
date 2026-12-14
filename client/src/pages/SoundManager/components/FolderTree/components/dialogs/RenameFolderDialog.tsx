import { useState } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import { Button } from "src/components/Button/Button.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import { useUpdateFolder } from "src/pages/SoundManager/api/files/useFileMutations.js";
import { useFolderTree } from "../../context/FolderTreeContext.js";
import type { Folder } from "../../types.js";
import styles from "./dialogForm.module.css";

/** The server's reason (a sibling with that name, a path too long) shows here and keeps the tree as it was. */
const RenameFolderDialog: React.FC<{ folder: Folder; onClose: () => void }> = ({ folder, onClose }) => {
  const { showNotice } = useFolderTree();
  const updateFolder = useUpdateFolder();
  const [name, setName] = useState(folder.name);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!trimmed || trimmed === folder.name) return;
    setError(null);
    try {
      const answer = await updateFolder.mutateAsync({ id: folder.id, name: trimmed });
      if (answer.missingDirectory) {
        showNotice(`Renamed “${answer.folder.name}”, but its directory was missing on disk.`);
      }
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Failed to rename folder");
    }
  };

  return (
    <Dialog isOpen onClose={onClose} title="Rename Folder">
      <form className={styles.form} onSubmit={submit}>
        <FormErrorAlert error={error} />
        <FormField label="Folder name" name="folderName">
          <input
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            autoComplete="off"
            disabled={updateFolder.isPending}
          />
        </FormField>
        <div className="dialog-buttons">
          <Button variant="ghost" onClick={onClose} disabled={updateFolder.isPending}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            loading={updateFolder.isPending}
            disabled={!trimmed || trimmed === folder.name}
          >
            Rename
          </Button>
        </div>
      </form>
    </Dialog>
  );
};

export default RenameFolderDialog;
