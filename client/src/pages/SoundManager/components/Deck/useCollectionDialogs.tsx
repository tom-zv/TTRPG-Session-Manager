import { useState, type ReactNode } from "react";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useDeleteCollections } from "../../api/collections/index.js";
import { useAmbienceAudio, useAudioItemControls } from "../../services/AudioService/AudioContext.js";
import type { AudioCollection } from "../../types/AudioItem.js";
import AudioItemEditDialog from "../AudioItemEditDialog/AudioItemEditDialog.js";
import type { DeckType } from "./useDeckCollections.js";

/** Editing a deck's collection, and deleting it after a confirm. Render `dialogs` once. */
export function useCollectionDialogs(type: DeckType): {
  edit: (collection: AudioCollection) => void;
  askToDelete: (collection: AudioCollection) => void;
  dialogs: ReactNode;
} {
  const [editing, setEditing] = useState<AudioCollection | null>(null);
  const [deleting, setDeleting] = useState<AudioCollection | null>(null);
  const { mutate: deleteCollections } = useDeleteCollections(type);
  const { playingCollectionId } = useAmbienceAudio();
  const { toggleAudioItem } = useAudioItemControls();

  const confirmDelete = (collection: AudioCollection) => {
    setDeleting(null);
    // A deleted scene leaves no control to stop it, so stop it first (toggling the running scene
    // stops it).
    if (type === "ambience" && playingCollectionId === collection.id) toggleAudioItem(collection);
    deleteCollections({ ids: [collection.id] });
  };

  return {
    edit: setEditing,
    askToDelete: setDeleting,
    dialogs: (
      <>
        {editing && (
          <AudioItemEditDialog
            isOpen
            onClose={() => setEditing(null)}
            item={editing}
            parentCollectionId={-1}
            parentCollectionType={type}
          />
        )}

        {deleting && (
          <Dialog isOpen onClose={() => setDeleting(null)} title={`Delete “${deleting.name}”?`}>
            <p>
              The collection and its layout are deleted. The sound files stay in the library and in other
              collections.
            </p>
            <div className="dialog-footer">
              <Button variant="danger" onClick={() => confirmDelete(deleting)}>
                Delete
              </Button>
              <Button onClick={() => setDeleting(null)}>Cancel</Button>
            </div>
          </Dialog>
        )}
      </>
    ),
  };
}
