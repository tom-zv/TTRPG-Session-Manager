import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { FiArrowDown, FiArrowUp, FiTrash2 } from "react-icons/fi";
import { MAX_EFFECTS_PER_ACTION, MAX_LABEL_LENGTH, validateAction } from "shared/domain/notes/actionMarker.js";
import type { NoteAction, NoteEffect } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ActionBrowser, type EffectSelection } from "./ActionBrowser.js";
import { effectNames, targetName, useActionCatalog } from "./actionCatalog.js";
import { CollectionChoice } from "./CollectionOptions.js";
import styles from "./ActionDialog.module.css";

interface ActionDialogProps {
  isOpen: boolean;
  initial?: NoteAction;
  labelOptional?: boolean;
  anchor?: { left: number; top: number; bottom: number };
  returnFocusRef?: RefObject<HTMLElement | null>;
  onSave: (action: NoteAction) => void;
  onClose: () => void;
}

interface EffectRow {
  key: number;
  effect: NoteEffect;
}

interface EffectChange {
  key: number;
  selection?: EffectSelection;
}

function Effects({
  rows,
  onEdit,
  onMove,
  onRemove,
}: {
  rows: EffectRow[];
  onEdit: (edit: EffectChange) => void;
  onMove: (index: number, to: number) => void;
  onRemove: (key: number) => void;
}) {
  const { catalogs } = useActionCatalog(new Set(rows.map(row => row.effect.type)));
  const description = useId();
  return (
    <ol className={styles.effects} aria-label="Effects">
      {rows.map(({ key, effect }, index) => {
        const name = targetName(effect, catalogs);
        const collection = effect.type === "playlist" || effect.type === "ambience" ? effect : null;
        const descriptionId = collection ? `${description}-${key}` : undefined;
        return (
          <li key={key} className={styles.effect}>
            <button
              type="button"
              className={styles.effectTarget}
              onClick={() => onEdit({ key, selection: { effect, name } })}
              aria-label={`Edit effect ${index + 1}: ${effectNames[effect.type]}, ${name}`}
              aria-describedby={descriptionId}
            >
              <span className={styles.detail}>{effectNames[effect.type]}</span>
              <strong>{name}</strong>
              {collection && (
                <span id={descriptionId} className={styles.detail}><CollectionChoice effect={collection} /></span>
              )}
            </button>
            <div className={styles.effectControls}>
              {rows.length > 1 && (
                <>
                  <Button variant="ghost" size="sm" iconOnly icon={<FiArrowUp aria-hidden="true" />}
                    aria-label={`Move effect ${index + 1} up`} disabled={index === 0} onClick={() => onMove(index, index - 1)} />
                  <Button variant="ghost" size="sm" iconOnly icon={<FiArrowDown aria-hidden="true" />}
                    aria-label={`Move effect ${index + 1} down`} disabled={index === rows.length - 1} onClick={() => onMove(index, index + 1)} />
                </>
              )}
              <Button variant="danger-ghost" size="sm" iconOnly icon={<FiTrash2 aria-hidden="true" />}
                aria-label={`Remove effect ${index + 1}`} onClick={() => onRemove(key)} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const suggestedLabel = (name: string) =>
  name.replace(/\s+/g, " ").replace(/:{2,}/g, ":").replace(/%{2,}/g, "%").trim().slice(0, MAX_LABEL_LENGTH);

function ActionForm({
  initial, labelOptional = false, focusField, onSave, onClose,
}: Omit<ActionDialogProps, "isOpen" | "anchor" | "returnFocusRef"> & { focusField: RefObject<HTMLInputElement | null> }) {
  const labelId = useId();
  const [label, setLabel] = useState(initial?.label ?? "");
  const [rows, setRows] = useState<EffectRow[]>(() => initial?.effects.map((effect, key) => ({ effect, key })) ?? []);
  const [change, setChange] = useState<EffectChange | null>(initial?.effects.length ? null : { key: 0 });
  const nextKey = useRef(initial?.effects.length || 1);

  const previousChange = useRef(change);
  useLayoutEffect(() => {
    if (previousChange.current !== change) focusField.current?.focus({ preventScroll: true });
    previousChange.current = change;
  }, [change, focusField]);

  const pick = ({ name, effect }: EffectSelection) => {
    if (!change) return;
    if (!initial?.effects.length && rows.length === 0) setLabel(current => current || suggestedLabel(name));
    const row = { key: change.key, effect };
    setRows(current => change.selection
      ? current.map(previous => previous.key === row.key ? row : previous)
      : [...current, row]);
    setChange(null);
  };

  const move = (index: number, to: number) => setRows(current => {
    const next = [...current];
    [next[index], next[to]] = [next[to], next[index]];
    return next;
  });

  const action: NoteAction = { label: label.trim(), effects: rows.map(row => row.effect) };
  const errors = validateAction(action, { labelOptional });

  if (change) {
    return (
      <div className={styles.form}>
        <ActionBrowser focusField={focusField} editing={change.selection} onChoose={pick} onCancel={rows.length ? () => setChange(null) : undefined} />
        {rows.length === 0 && <div className={styles.buttons}><Button size="sm" onClick={onClose}>Cancel</Button></div>}
      </div>
    );
  }

  return (
    <form className={styles.form} onSubmit={event => {
      event.preventDefault();
      if (errors.length === 0) onSave(action);
    }}>
      <div className={styles.field}>
        <label htmlFor={labelId}>Label</label>
        <input ref={focusField} id={labelId} type="text" value={label} onChange={event => setLabel(event.target.value)} />
        {labelOptional && <p className={styles.status}>Leave empty to use the linked text.</p>}
      </div>
      <Effects rows={rows} onEdit={setChange} onMove={move} onRemove={key => setRows(current => current.filter(row => row.key !== key))} />
      <Button size="sm" onClick={() => setChange({ key: nextKey.current++ })} disabled={rows.length >= MAX_EFFECTS_PER_ACTION}>
        Add another effect
      </Button>
      {errors.length > 0 && (
        <ul className={styles.errors} aria-label="Problems">
          {errors.map(error => <li key={error}>{error}</li>)}
        </ul>
      )}
      <div className={styles.buttons}>
        <Button size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" type="submit" variant="primary" disabled={errors.length > 0}>Save</Button>
      </div>
    </form>
  );
}

function anchorStyle(anchor: NonNullable<ActionDialogProps["anchor"]>): CSSProperties {
  const margin = 12;
  const gap = 6;
  const below = window.innerHeight - anchor.bottom - gap - margin;
  const above = anchor.top - gap - margin;
  const opensAbove = below < 400 && above > below;
  const width = Math.min(480, window.innerWidth - margin * 2);
  return {
    left: Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin)),
    ...(opensAbove ? { bottom: window.innerHeight - anchor.top + gap } : { top: anchor.bottom + gap }),
    width,
    maxHeight: Math.max(128, opensAbove ? above : below),
  };
}

export function ActionDialog({ isOpen, onClose, anchor, returnFocusRef, ...form }: ActionDialogProps) {
  const focusField = useRef<HTMLInputElement>(null);
  // The next keystroke after %% belongs to search, even before the dialog's usual focus frame.
  useLayoutEffect(() => {
    if (isOpen && anchor) focusField.current?.focus({ preventScroll: true });
  }, [isOpen, anchor]);
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={form.initial ? "Edit action" : "Add action"}
      className={anchor ? `${styles.dialog} ${styles.anchored}` : styles.dialog}
      style={anchor && anchorStyle(anchor)}
      initialFocusRef={focusField}
      returnFocusRef={returnFocusRef}
    >
      <ActionForm {...form} focusField={focusField} onClose={onClose} />
    </Dialog>
  );
}
