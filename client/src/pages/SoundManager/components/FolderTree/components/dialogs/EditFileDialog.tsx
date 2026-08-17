import React, { useCallback, useMemo, useState } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import { useUpdateFile } from "src/pages/SoundManager/api/files/useFileMutations.js";
import { Button } from "src/components/Button/Button.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import styles from "./dialogForm.module.css";
import { AudioFileUI } from "../../types.js";

type EditProps = {
  isOpen: boolean;
  id: number;
  onEdit: (updatedFile?: AudioFileUI) => void;
  initialData?: {
    name: string;
    path: string;
    url: string;
  };
  onClose?: () => void;
};

type EditFileFormData = {
  name: string;
  path: string;
  url: string;
};

type EditFileFormDraft = {
  key: string;
  formData: EditFileFormData;
};

const EditFileDialog: React.FC<EditProps> = ({
  isOpen,
  id,
  onEdit,
  initialData = { name: "", path: "", url: "" },
  onClose = () => null,
}) => {
  const updateFile = useUpdateFile();
  const initialFormData = useMemo(
    () => ({
      name: initialData.name || "",
      path: initialData.path || "",
      url: initialData.url || "",
    }),
    [initialData]
  );
  const formKey = useMemo(
    () => `${id}:${initialFormData.name}:${initialFormData.path}:${initialFormData.url}`,
    [id, initialFormData]
  );
  const [formDraft, setFormDraft] = useState<EditFileFormDraft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeDraft = formDraft?.key === formKey ? formDraft : null;
  const formData = activeDraft?.formData ?? initialFormData;

  const handleClose = useCallback(() => {
    setFormDraft(null);
    setError(null);
    onClose();
  }, [onClose]);

  const handleChange = (name: string, value: string) => {
    setFormDraft((currentDraft) => {
      const baseFormData =
        currentDraft?.key === formKey
          ? currentDraft.formData
          : initialFormData;

      return {
        key: formKey,
        formData: { ...baseFormData, [name]: value },
      };
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setError(null);

      if (!formData.name.trim()) {
        setError("File name is required");
        return;
      }

      const payload = {
        id,
        name: formData.name,
        path: formData.path,
        url: formData.url,
      };

      updateFile.mutate(payload, {
        onSuccess: (updatedFile) => {
          onEdit(updatedFile);
          handleClose();
        },
        onError: (err: unknown) => {
          setError(err instanceof Error ? err.message : "Failed to save file");
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save file");
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title="Edit File"
      className="modern-dialog"
    >
      <form className={styles.form} onSubmit={handleSave}>
        <FormErrorAlert error={error} />

        <FormField label="Name" name="name">
          <input
            type="text"
            value={formData.name || ""}
            onChange={(e) => handleChange("name", e.target.value)}
            autoComplete="off"
            required
          />
        </FormField>

        <fieldset className={styles.section}>
          <legend>File source</legend>

          <FormField label="File URL" name="url">
            <input
              type="url"
              value={formData.url || ""}
              onChange={(e) => handleChange("url", e.target.value)}
              autoComplete="off"
            />
          </FormField>

          <FormField label="File path" name="path">
            <input
              type="text"
              value={formData.path || ""}
              onChange={(e) => handleChange("path", e.target.value)}
              autoComplete="off"
            />
          </FormField>
        </fieldset>

        <div className="dialog-buttons">
          <Button variant="ghost" onClick={handleClose} disabled={updateFile.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={updateFile.isPending}>
            Save changes
          </Button>
        </div>
      </form>
    </Dialog>
  );
};

export default EditFileDialog;
