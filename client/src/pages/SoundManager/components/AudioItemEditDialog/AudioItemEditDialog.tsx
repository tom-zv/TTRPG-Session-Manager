// AudioItemEditDialog.tsx
import React, { useCallback, useMemo, useRef, useState } from "react";
import { useUpdateCollection } from "../../api/collections/mutations/useCollectionBaseMutations.js";
import { useUpdateCollectionFile } from "../../api/collections/mutations/useCollectionItemMutations.js";
import { useOptionalFolderTree } from "../FolderTree/context/FolderTreeContext.js";
import Dialog from "../../../../components/Dialog/Dialog.js";
import MacroEditView from "../CollectionItemsDisplay/components/MacroEditView.js";
import { CollectionType } from "shared/audio/types.js";
import {
  AudioItem,
  AudioMacro,
  isAudioFile,
  isAudioCollection,
  isAudioMacro,
  hasCollectionImage,
} from "../../types/AudioItem.js";
import { SoundIconField } from "../SoundIcon/SoundIconField.js";
import styles from "./AudioItemEditDialog.module.css";
import { Button } from "src/components/Button/Button.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";

interface AudioItemEditDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onEditClick?: (itemId: number) => void;
  item: AudioItem;
  parentCollectionId: number;
  parentCollectionType: string;
}

type AudioItemFormData = Record<string, string | undefined>;

type AudioItemFormDraft = {
  key: string;
  formData: AudioItemFormData;
  dirtyFields: Set<string>;
};

const EMPTY_DIRTY_FIELDS = new Set<string>();

const getAudioItemFormKey = (
  item: AudioItem,
  parentCollectionId: number,
  parentCollectionType: string
) => `${parentCollectionType}:${parentCollectionId}:${item.type}:${item.id}`;

const buildInitialFormData = (item: AudioItem): AudioItemFormData => {
  const initial: AudioItemFormData = { name: item.name };
  if (isAudioFile(item)) {
    initial.url = item.url;
    initial.path = item.path;
    initial.icon = item.icon;
  }
  if (isAudioCollection(item)) {
    initial.description = item.description;
  }
  if (hasCollectionImage(item)) {
    initial.imageUrl = item.imageUrl || "";
  }
  return initial;
};

const AudioItemEditDialog: React.FC<AudioItemEditDialogProps> = ({
  isOpen,
  onClose,
  item,
  parentCollectionType,
  parentCollectionId,
}) => {
  const initialFormData = useMemo(() => buildInitialFormData(item), [item]);
  const formKey = useMemo(
    () => getAudioItemFormKey(item, parentCollectionId, parentCollectionType),
    [item, parentCollectionId, parentCollectionType]
  );
  const [formDraft, setFormDraft] = useState<AudioItemFormDraft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dialogContentRef = useRef<HTMLDivElement>(null);

  const activeDraft = formDraft?.key === formKey ? formDraft : null;
  const formData = activeDraft?.formData ?? initialFormData;
  const dirtyFields = activeDraft?.dirtyFields ?? EMPTY_DIRTY_FIELDS;

  const handleClose = useCallback(() => {
    setFormDraft(null);
    setError(null);
    onClose();
  }, [onClose]);

  const handleFieldChange = (name: string, value: string | undefined) => {
    setFormDraft((currentDraft) => {
      const baseDraft =
        currentDraft?.key === formKey
          ? currentDraft
          : {
              key: formKey,
              formData: initialFormData,
              dirtyFields: EMPTY_DIRTY_FIELDS,
            };
      const nextDirtyFields = new Set(baseDraft.dirtyFields);
      nextDirtyFields.add(name);
      return {
        key: formKey,
        formData: { ...baseDraft.formData, [name]: value },
        dirtyFields: nextDirtyFields,
      };
    });
  };

  const folderTree = useOptionalFolderTree();
  const updateCollection = useUpdateCollection(parentCollectionType as CollectionType);
  const updateAudioFile = useUpdateCollectionFile(parentCollectionType as CollectionType, {
    onGlobalFileUpdated: folderTree?.handleFileUpdated,
  });

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Nothing was edited, so there is nothing to send.
    if (dirtyFields.size === 0) {
      handleClose();
      return;
    }

    // Build payload based on dirty fields
    const payload: Record<string, string | number | boolean | null | {type: CollectionType, id: number} | undefined> = { id: item.id, collectionId: parentCollectionId };

    // Only include fields that were edited
    Array.from(dirtyFields).forEach(field => {
      // An icon left undefined follows the name again, which is stored as null.
      payload[field] = field === "icon" ? formData.icon ?? null : formData[field];
    });

    const callbacks = {
      onSuccess: handleClose,
      onError: (err: unknown) => {
        setError(err instanceof Error ? err.message : "Failed to save");
      },
    };

    // Submit based on item type
    if (isAudioCollection(item)) {
      updateCollection.mutate(payload as { id: number; name?: string; description?: string; imageUrl?: string }, callbacks);
    } else if (isAudioFile(item)) {
      updateAudioFile.mutate(payload as { id: number; collectionId: number; name?: string; url?: string; icon?: string | null; active?: boolean; volume?: number; delay?: number; parentInfo?: {type: CollectionType, id: number} }, callbacks);
    }
  };

  const isSaving = updateCollection.isPending || updateAudioFile.isPending;

  const getTitle = () => {
    if (isAudioFile(item)) return "Edit Audio File";
    if (isAudioMacro(item)) return "Edit Macro";
    if (isAudioCollection(item)) {
      switch (item.audioType) {
        case "playlist":
          return "Edit Playlist";
        case "sfx":
          return "Edit SFX Collection";
        case "ambience":
          return "Edit Ambience Collection";
        default:
          return "Edit Collection";
      }
    }
    return "Edit Item";
  };

  const showMacroEditor = isAudioMacro(item);

  const parentInfo = useMemo(
    () => ({
      type: parentCollectionType as CollectionType,
      id: parentCollectionId,
    }),
    [parentCollectionType, parentCollectionId]
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title={getTitle()}
      contentRef={dialogContentRef}
      noOverlay={item.type === "macro"}
      className="modern-dialog"
    >
      {showMacroEditor ? (
        <MacroEditView
          macro={item as AudioMacro}
          parentCollectionInfo={parentInfo}
          dialogContentRef={dialogContentRef}
        />
      ) : (
        <form className={styles.audioItemEditForm} onSubmit={handleSave}>
          <FormErrorAlert error={error} />

          <FormField label="Name" name="name">
            <input
              type="text"
              value={formData.name || ""}
              onChange={(e) => handleFieldChange("name", e.target.value)}
              autoComplete="off"
            />
          </FormField>

          {isAudioCollection(item) && (
            <FormField label="Description" name="description">
              <textarea
                value={formData.description || ""}
                onChange={(e) => handleFieldChange("description", e.target.value)}
                rows={3}
              />
            </FormField>
          )}

          {isAudioFile(item) && parentCollectionType === "sfx" && (
            <SoundIconField
              name={formData.name ?? ""}
              value={formData.icon ?? null}
              onChange={(icon) => handleFieldChange("icon", icon ?? undefined)}
            />
          )}

          {isAudioFile(item) && (
            <fieldset className={styles.section}>
              <legend>Audio source</legend>

              <FormField label="File URL" name="url">
                <input
                  type="url"
                  value={formData.url || ""}
                  onChange={(e) => handleFieldChange("url", e.target.value)}
                  autoComplete="off"
                />
              </FormField>

              <FormField label="File path (relative)" name="path">
                <input
                  type="text"
                  value={formData.path || ""}
                  readOnly
                  title="The path follows the file name"
                />
              </FormField>
            </fieldset>
          )}

          {hasCollectionImage(item) && (
            <FormField label="Image path" name="imageUrl">
              <input
                type="text"
                value={formData.imageUrl || ""}
                onChange={(e) => handleFieldChange("imageUrl", e.target.value)}
                autoComplete="off"
              />
            </FormField>
          )}

          <div className="dialog-buttons">
            <Button variant="ghost" onClick={handleClose} disabled={isSaving}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={isSaving}>
              Save changes
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
};

export default AudioItemEditDialog;
