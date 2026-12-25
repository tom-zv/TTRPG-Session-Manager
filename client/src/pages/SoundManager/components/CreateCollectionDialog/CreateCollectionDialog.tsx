import React, { useState } from "react";
import { CollectionType } from "shared/audio/types.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { Button } from "src/components/Button/Button.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import styles from "../FolderTree/components/dialogs/dialogForm.module.css";

type NamedCollectionType = Exclude<CollectionType, "macro">;

const COLLECTION_NOUNS: Record<NamedCollectionType, string> = {
  playlist: 'Playlist',
  sfx: 'Soundboard Collection',
  ambience: 'Ambience Scene',
};

interface CreateCollectionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  collectionType: NamedCollectionType;
  createCollection: (name: string, description?: string) => void | Promise<void>;
}

const CreateCollectionDialog: React.FC<CreateCollectionDialogProps> = ({
  isOpen,
  onClose,
  collectionType,
  createCollection,
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Name cannot be empty");
      return;
    }

    setIsCreating(true);
    setError(null);

    try {
      await createCollection(name, description || undefined);
      setName("");
      setDescription("");
      onClose();
    } catch (error) {
      console.error("Error creating collection:", error);
      setError(`Failed to create ${COLLECTION_NOUNS[collectionType].toLowerCase()}. Please try again.`);
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={`Create New ${COLLECTION_NOUNS[collectionType]}`}
    >
      <form className={styles.form} onSubmit={handleSubmit}>
        <FormErrorAlert error={error} />

        <FormField label="Name" name="collectionName">
          <input
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            placeholder={`Enter ${collectionType} name`}
            autoComplete="off"
            disabled={isCreating}
          />
        </FormField>

        <FormField label="Description" name="collectionDescription">
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Enter description (optional)"
            rows={3}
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
            disabled={!name.trim()}
          >
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
};

export default CreateCollectionDialog;
