import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import { MacroRefusedError, useSaveMacro } from "../../api/collections/useSfxMutations.js";
import { useSoundPreview } from "../../services/AudioService/index.js";
import type { AudioFile, AudioMacro } from "../../types/AudioItem.js";
import { RangeSlider } from "../RangeSlider/RangeSlider.js";
import { SoundIconField } from "../SoundIcon/SoundIconField.js";
import {
  changesOf,
  createOf,
  draftLayer,
  emptyDraft,
  isComplete,
  layerFile,
  mixLength,
  nameError,
  type DraftLayer,
  type MacroDraft,
} from "./macroDraft.js";
import { layerKey, MacroMix, MIX_KEY } from "./MacroMix.js";
import { MacroSoundLibrary } from "./MacroSoundLibrary.js";
import styles from "./MacroEditor.module.css";

export interface MacroEditorProps {
  /** Absent for a macro that does not exist yet. */
  macroId?: number;
  /** What is stored now; for a new macro, the draft it starts from. */
  initial: MacroDraft;
  nameRef: RefObject<HTMLInputElement | null>;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onCancel: () => void;
  onSaved: () => void;
}

/** One local draft of a macro. Nothing is written until Save or Create. */
export function MacroEditor({
  macroId,
  initial,
  nameRef,
  onDirtyChange,
  onSavingChange,
  onCancel,
  onSaved,
}: MacroEditorProps) {
  const isNew = macroId === undefined;
  const [saved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A create without an answer may have happened, so sending it again is asked first.
  const [mayExist, setMayExist] = useState(false);
  const [askingAgain, setAskingAgain] = useState(false);
  // Set at once, before a render can disable the button.
  const savePending = useRef(false);
  const saveRef = useRef<HTMLButtonElement>(null);
  // Saving makes the focused control inert or disabled, which drops focus.
  const refocus = useRef<Element | null>(null);
  const preview = useSoundPreview();
  const { mutateAsync: saveMacro } = useSaveMacro();

  // A copy is unsaved work from the start.
  const changes = changesOf(draft, isNew ? emptyDraft : saved);
  const dirty = Object.keys(changes).length > 0;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => nameRef.current?.focus(), [nameRef]);
  useEffect(() => {
    const before = refocus.current;
    if (saving || !before) return;
    refocus.current = null;
    (before instanceof HTMLElement && before !== document.body && before.isConnected ? before : saveRef.current)?.focus();
  }, [saving]);

  /** Every edit stops the preview, which would no longer be of this draft. */
  const edit = (change: (current: MacroDraft) => Partial<MacroDraft>) => {
    preview.stop();
    setDraft((current) => ({ ...current, ...change(current) }));
  };
  const changeLayer = (file: AudioFile, change: Partial<DraftLayer>) =>
    edit(({ layers }) => ({
      layers: layers.map((layer) => (layer.file.id === file.id ? { ...layer, ...change } : layer)),
    }));

  const asMacro = (layers: DraftLayer[], delayed: boolean): AudioMacro => ({
    id: macroId ?? 0,
    type: "macro",
    audioType: "sfx",
    name: draft.name,
    volume: draft.volume,
    duration: mixLength(layers),
    items: layers.map((layer) => (delayed ? layerFile(layer) : { ...layerFile(layer), delay: 0 })),
  });

  const canSave = isComplete(draft);
  const save = async (createAgain = false) => {
    if (savePending.current || !canSave) return;
    preview.stop();
    if (!isNew && !dirty) {
      onSaved();
      return;
    }
    if (mayExist && !createAgain) {
      setAskingAgain(true);
      return;
    }
    savePending.current = true;
    // Answering the question about a second create leaves no control of the editor focused.
    refocus.current = createAgain ? saveRef.current : document.activeElement;
    setSaving(true);
    onSavingChange(true);
    setError(null);
    try {
      await saveMacro({ id: macroId, write: isNew ? createOf(draft) : changes });
      onSaved();
    } catch (failure) {
      if (isNew && !(failure instanceof MacroRefusedError)) {
        setMayExist(true);
        setError(
          "The server did not confirm, so the macro may already have been created. Check the library before creating it again."
        );
      } else {
        setError(failure instanceof Error ? failure.message : "The macro was not saved");
      }
    } finally {
      savePending.current = false;
      setSaving(false);
      onSavingChange(false);
    }
  };

  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the save shortcut of the whole editor */}
      <div
        className={styles.editor}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void save();
          }
        }}
      >
        <div className={styles.body} inert={saving}>
          <div className={styles.details}>
            <div className={styles.column}>
              {/* Silent until something is typed: an empty new macro is not yet a mistake. */}
              <FormField label="Name" name="name" error={dirty || !isNew ? nameError(draft) : undefined}>
                <input
                  ref={nameRef}
                  type="text"
                  autoComplete="off"
                  value={draft.name}
                  onChange={(event) => edit(() => ({ name: event.target.value }))}
                />
              </FormField>
              <FormField label="Description" name="description">
                <textarea
                  rows={2}
                  value={draft.description}
                  onChange={(event) => edit(() => ({ description: event.target.value }))}
                />
              </FormField>
            </div>
            <div className={styles.column}>
              <SoundIconField name={draft.name} value={draft.icon} onChange={(icon) => edit(() => ({ icon }))} />
              <div className={styles.overall}>
                <span aria-hidden="true">Overall volume</span>
                <RangeSlider
                  thumb="always"
                  aria-label="Overall volume"
                  value={draft.volume}
                  onChange={(event) => edit(() => ({ volume: Number(event.target.value) }))}
                />
                <span className={styles.percent}>{Math.round(draft.volume * 100)}%</span>
              </div>
            </div>
          </div>

          <div className={styles.columns}>
            <MacroSoundLibrary
              addedIds={new Set(draft.layers.map((layer) => layer.file.id))}
              onAdd={(file) => edit(({ layers }) => ({ layers: [...layers, draftLayer(file)] }))}
              preview={preview}
            />
            <MacroMix
              layers={draft.layers}
              preview={preview}
              onPreviewMix={() => preview.toggle(MIX_KEY, asMacro(draft.layers, true), "sfx")}
              onPreviewLayer={(layer) =>
                preview.toggle(layerKey(layer.file.id), asMacro([layer], false), "sfx")
              }
              onChange={changeLayer}
              onRemove={(file) => {
                edit(({ layers }) => ({ layers: layers.filter((layer) => layer.file.id !== file.id) }));
                // The button that had focus is gone.
                nameRef.current?.focus();
              }}
            />
          </div>
        </div>

        <footer className={styles.footer}>
          <FormErrorAlert error={error} />
          <Button variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
          <Button ref={saveRef} variant="primary" title="Ctrl+Enter" loading={saving} disabled={!canSave} onClick={() => void save()}>
            {isNew ? "Create macro" : "Save changes"}
          </Button>
        </footer>
      </div>
      <ConfirmDialog
        isOpen={askingAgain}
        title="Create it again?"
        message="The first attempt may have worked. Creating again can leave two macros in the library."
        confirmLabel="Create again"
        cancelLabel="Keep editing"
        returnFocusRef={saveRef}
        onConfirm={() => {
          setAskingAgain(false);
          void save(true);
        }}
        onCancel={() => setAskingAgain(false)}
      />
    </>
  );
}
