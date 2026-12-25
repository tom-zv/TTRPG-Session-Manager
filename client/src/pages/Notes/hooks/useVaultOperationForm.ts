import { useEffect, useRef, useState, type RefObject } from "react";
import type { NoteChangeDTO, NoteMovePreviewDTO, NoteOperationPreviewDTO, NoteTrashPreviewDTO } from "shared/DTO/notes/types.js";
import { NotesApiError } from "../api/notesApi.js";
import { usePreviewOperation } from "../api/query/useNoteQueries.js";

/** What every form that changes the vault's structure is given. */
export interface VaultFormProps {
  vaultId: string;
  /** Notes with unsaved changes in this window, asked when it matters. */
  unsavedPaths: () => string[];
  onStart: (preview: NoteOperationPreviewDTO) => Promise<unknown>;
  /** Gets the element to start with. */
  fieldRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

type PlanOf<Change extends NoteChangeDTO> = Change extends { kind: "move" } ? NoteMovePreviewDTO : NoteTrashPreviewDTO;

/** An answer for another kind of change or another destination says nothing about this one. */
const isAbout = <Change extends NoteChangeDTO>(answer: NoteOperationPreviewDTO, change: Change): answer is PlanOf<Change> =>
  answer.kind === change.kind && (answer.kind !== "move" || (change.kind === "move" && answer.destination === change.destination));

/** The check of a change to the vault's structure, and its start once the GM has seen the answer. */
export function useVaultOperationForm<Change extends NoteChangeDTO>(
  { vaultId, unsavedPaths, onStart, fieldRef }: VaultFormProps,
  change: Change,
  /** Nothing is left to ask, so the check is made at once. */
  checkOnOpen: boolean,
) {
  const preview = usePreviewOperation();
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const plan = preview.data && isAbout(preview.data, change) ? preview.data : null;
  const blockers = [
    ...plan?.blockers ?? [],
    ...unsaved.map(path => ({ message: `${path} has unsaved changes here. Save or discard them, then check again`, links: [] })),
  ];
  const isReady = plan !== null && blockers.length === 0;

  const unsavedOf = ({ affected }: NoteOperationPreviewDTO) => {
    // What comes back overwrites no draft.
    if (change.kind === "restore") return [];
    const found = new Set(unsavedPaths());
    return affected.filter(path => found.has(path));
  };
  /** Drops what was said about the change as it was. */
  const forget = () => {
    setUnsaved([]);
    setRefusal(null);
  };
  const look = () => {
    setRefusal(null);
    preview.mutate({ vaultId, ...change }, { onSuccess: answer => setUnsaved(unsavedOf(answer)) });
  };
  const start = async (seen: NoteOperationPreviewDTO) => {
    const open = unsavedOf(seen);
    setUnsaved(open);
    if (open.length > 0) return;
    setRefusal(null);
    setStarting(true);
    try {
      await onStart(seen);
    } catch (error) {
      // Nothing was changed. What was shown may be out of date.
      const fallback = change.kind === "move" ? "The move could not be started" : "It could not be started";
      setRefusal(error instanceof Error ? error.message : fallback);
      if (error instanceof NotesApiError && error.code === "look-again") preview.reset();
    } finally {
      setStarting(false);
    }
  };

  const lookNow = useRef(checkOnOpen ? look : null);
  useEffect(() => {
    lookNow.current?.();
    lookNow.current = null;
    const field = fieldRef.current;
    // A dialog that opens with the form focuses the field itself, after noting where the focus goes
    // back to. One that was open before the form came has done so already.
    if (field?.closest('[role="dialog"]')?.contains(document.activeElement)) field.focus();
  }, [fieldRef]);

  return {
    plan,
    blockers,
    isReady,
    isChecking: preview.isPending,
    isBusy: preview.isPending || starting,
    error: refusal ?? preview.error?.message,
    forget,
    /** Starts what the GM has seen, or checks when there is nothing of the kind. */
    submit: () => {
      if (plan && isReady) void start(plan);
      else look();
    },
    recheck: look,
  };
}
