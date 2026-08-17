import { useState } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import { Button } from "src/components/Button/Button.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import { createFolder } from "src/pages/SoundManager/api/folderApi.js";
import { Folder } from "../../types.js";
import styles from "./dialogForm.module.css";

type CreateFolderDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  parentFolderId: number;
  folderType: Folder["type"];
  onFolderCreated?: (folder: Folder) => void;
};

const CreateFolderDialog: React.FC<CreateFolderDialogProps> = ({
  isOpen,
  onClose,
  parentFolderId,
  folderType,
  onFolderCreated,
}) => {
  const [folderName, setFolderName] = useState<string>("");
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderName.trim()) {
      setError("Folder name cannot be empty");
      return;
    }

    setIsCreating(true);
    setError(null);

    try {
      const createdFolder = await createFolder(
        folderName,
        parentFolderId,
        folderType
      );
      onFolderCreated?.(createdFolder);
      onClose();
    } catch (error) {
      console.error("Error creating folder:", error);
      setError("Failed to create folder. Please try again.");
      setIsCreating(false);
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Create Folder">
      <form className={styles.form} onSubmit={handleCreateFolder}>
        <FormErrorAlert error={error} />

        <FormField label="Folder name" name="folderName">
          <input
            type="text"
            value={folderName}
            onChange={(e) => {
              setFolderName(e.target.value);
              setError(null);
            }}
            placeholder="Enter folder name"
            autoComplete="off"
            disabled={isCreating}
          />
        </FormField>

        <div className="dialog-buttons">
          <Button variant="ghost" onClick={onClose} disabled={isCreating}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={isCreating}
            disabled={!folderName.trim()}
          >
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
};

export default CreateFolderDialog;
