import { useRef, useState, type RefObject } from "react";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import type { LineEnding } from "../../hooks/useNoteDraft.js";
import { CompareView } from "./CompareView.js";
import styles from "./NoteHistory.module.css";

/** A draft and the file that changed under it, as they were when the comparison opened. */
export interface Conflict {
  /** Belongs to this edit. */
  sessionId: symbol;
  /** The file as read just now. */
  disk: NoteDTO;
  draft: string;
  /** The text the draft was started from. */
  saved: string;
  eol: LineEnding;
}

interface ConflictDialogProps {
  conflict: Conflict;
  /** Puts the result into the draft, which then starts from `conflict.disk`. False when it could not. */
  onUse: (text: string) => boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/** The text on disk beside the draft, to make one text of both. Nothing is saved here. */
export function ConflictDialog({ conflict, onUse, returnFocusRef, onClose }: ConflictDialogProps) {
  const { disk, draft, saved, eol } = conflict;
  const result = useRef(draft);
  const [showsDisk, setShowsDisk] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const [refused, setRefused] = useState(false);

  const cancel = () => {
    if (result.current === draft) onClose();
    else setIsAsking(true);
  };

  return (
    <Dialog isOpen onClose={cancel} title="Compare with the file on disk" className={styles.dialog} returnFocusRef={returnFocusRef} keepScrollOnReturn>
      <div className={styles.body}>
        <div className={styles.detail}>
          <CompareView
            key={String(showsDisk)}
            {...showsDisk
              ? { left: saved, right: disk.content, leftLabel: "When you started", rightLabel: "On disk now" }
              : {
                left: disk.content,
                right: result.current,
                leftLabel: "On disk now",
                rightLabel: "Your text",
                edit: { eol, takeLabel: "Take the text on disk", onEdit: (source: string) => { result.current = source; } },
              }}
          >
            <Button size="sm" aria-pressed={showsDisk} onClick={() => setShowsDisk(!showsDisk)}>
              What changed on disk
            </Button>
          </CompareView>
          {refused && (
            <p role="alert" className={styles.problem}>
              The editor could not take this text. Nothing was changed. Try again in a moment.
            </p>
          )}
          <div className={styles.footer}>
            <p className={styles.hint}>Your text can be edited here. It goes back into the editor and is saved only when you save it.</p>
            <Button onClick={cancel}>Cancel</Button>
            <Button variant="primary" disabled={showsDisk} title={showsDisk ? "Go back to your text first" : undefined} onClick={() => { if (onUse(result.current)) onClose(); else setRefused(true); }}>
              Use this text
            </Button>
          </div>
        </div>
      </div>
      <ConfirmDialog
        isOpen={isAsking}
        title="Leave the comparison?"
        message="What you changed in this comparison will be lost. Your text in the editor stays as it is."
        confirmLabel="Leave"
        onCancel={() => setIsAsking(false)}
        onConfirm={onClose}
      />
    </Dialog>
  );
}
