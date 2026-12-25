import { useRef, useState, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { Spinner } from "src/components/Spinner/Spinner.js";
import { macroApi } from "../../api/collections/collectionApi.js";
import { settleMacroWrites } from "../../api/collections/useSfxMutations.js";
import type { AudioMacro } from "../../types/AudioItem.js";
import { draftOf, emptyDraft, MAX_NAME_LENGTH, type MacroDraft } from "./macroDraft.js";
import { MacroEditor, type MacroEditorProps } from "./MacroEditor.js";
import styles from "./MacroEditor.module.css";

interface MacroEditorDialogProps {
  /** The macro to edit; without one the dialog creates a macro. */
  macroId?: number;
  /** A new macro that starts as a copy of this stored one. */
  copyOfId?: number;
  onClose: () => void;
  onSaved?: () => void;
}

const copyDraft = (macro: AudioMacro): MacroDraft => ({
  ...draftOf(macro),
  name: `${[...macro.name].slice(0, MAX_NAME_LENGTH - " copy".length).join("")} copy`,
});

let openings = 0;

type StoredMacroEditorProps = Omit<MacroEditorProps, "initial"> & { sourceId: number };

/**
 * Starts the editor on a stored macro, or on a copy of it, as the server has it now. Each opening
 * reads under its own key, which the volume edits and refreshes of the cached macro do not touch,
 * and only after the macro's own writes have arrived.
 */
function StoredMacroEditor({ sourceId, ...props }: StoredMacroEditorProps) {
  const queryClient = useQueryClient();
  const [opening] = useState(() => ++openings);
  // The client only finds the writes to wait for; it is no part of what is read.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  const { data, isError, refetch } = useQuery({
    queryKey: ["macroEditorRead", sourceId, opening],
    queryFn: async () => {
      await settleMacroWrites(queryClient, sourceId);
      return await (macroApi.getCollectionById(sourceId, true) as Promise<AudioMacro>);
    },
    staleTime: Infinity,
    gcTime: 0,
  });

  // The editor keeps what it started with.
  if (data) {
    return <MacroEditor {...props} initial={props.macroId === undefined ? copyDraft(data) : draftOf(data)} />;
  }
  return (
    <div className={styles.status}>
      {isError ? (
        <div role="alert">
          <p>The macro did not load.</p>
          <Button onClick={() => void refetch()}>Retry</Button>
        </div>
      ) : (
        <Spinner label="Loading macro" />
      )}
    </div>
  );
}

/** The GM's desktop console for a new or an existing macro. */
export function MacroEditorDialog({ macroId, copyOfId, onClose, onSaved }: MacroEditorDialogProps) {
  const nameRef = useRef<HTMLInputElement>(null);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const saving = useRef(false);
  // Read before the editor's own focus on the name, which runs ahead of the dialog's effects.
  const [opener] = useState<RefObject<HTMLElement | null>>(() => ({
    current: document.activeElement instanceof HTMLElement ? document.activeElement : null,
  }));

  const dismiss = () => {
    if (saving.current) return;
    if (dirty) setAsking(true);
    else onClose();
  };

  const sourceId = macroId ?? copyOfId;
  const editorProps = {
    macroId,
    nameRef,
    onDirtyChange: setDirty,
    onSavingChange: (value: boolean) => {
      saving.current = value;
    },
    onCancel: dismiss,
    onSaved: () => {
      onSaved?.();
      onClose();
    },
  };

  return (
    <Dialog
      isOpen
      onClose={dismiss}
      title={macroId === undefined ? "New macro" : "Edit macro"}
      initialFocusRef={nameRef}
      returnFocusRef={opener}
      className={styles.dialog}
    >
      {sourceId === undefined
        ? <MacroEditor {...editorProps} initial={emptyDraft} />
        : <StoredMacroEditor {...editorProps} sourceId={sourceId} />}
      <ConfirmDialog
        isOpen={asking}
        title="Discard changes?"
        message="What you changed in this macro has not been saved."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        danger
        onConfirm={onClose}
        onCancel={() => setAsking(false)}
      />
    </Dialog>
  );
}
