import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { FiArrowDown, FiArrowUp, FiPlay, FiPlus, FiTrash2 } from "react-icons/fi";
import { MAX_EFFECTS_PER_ACTION, MAX_LABEL_LENGTH, validateAction } from "shared/domain/notes/actionMarker.js";
import type { NoteAction, NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { keepInView, kindIcon, kindProps, modifierKeyLabel, PickerFooter } from "src/components/Picker/pickerParts.js";
import { PickerPopup } from "src/components/Picker/PickerPopup.js";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import pickerStyles from "src/components/Picker/Picker.module.css";
import { ActionBrowser, type EffectSelection } from "./ActionBrowser.js";
import { effectNames, targetName, useActionCatalog } from "./actionCatalog.js";
import { CollectionChoice } from "./CollectionOptions.js";
import { SINGLETON_TYPES } from "./pickerMeta.js";
import styles from "./ActionDialog.module.css";

export interface ActionDialogProps {
  isOpen: boolean;
  initial?: NoteAction;
  mode?: "add" | "edit" | "link";
  subtitle?: string;
  linkText?: string;
  labelOptional?: boolean;
  /** What the picker opens beside: the clicked control, or the caret after `%%`. */
  anchor: PopoverAnchor | null;
  /** Typed in the text with `%%`: no header, so the search is right at the caret. */
  inline?: boolean;
  /** Takes focus on close when the anchor has left the page. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  onSave: (action: NoteAction) => void;
  onClose: () => void;
}

const popupTitles = { add: "Insert action", edit: "Edit action", link: "Make action link" };

interface EffectRow {
  key: number;
  effect: NoteEffect;
}

interface EffectChange {
  key: number;
  selection?: EffectSelection;
}

const suggestedLabel = (name: string) =>
  name.replace(/\s+/g, " ").replace(/:{2,}/g, ":").replace(/%{2,}/g, "%").trim().slice(0, MAX_LABEL_LENGTH);

/** Whether saving would change nothing, label spacing aside. */
const isUnchanged = (label: string, rows: EffectRow[], initial?: NoteAction) =>
  label.trim() === (initial?.label ?? "")
  && JSON.stringify(rows.map(row => row.effect)) === JSON.stringify(initial?.effects ?? []);

function ActionForm({
  initial,
  mode = initial ? "edit" : "add",
  subtitle,
  linkText,
  labelOptional = false,
  anchor,
  inline = false,
  returnFocusRef,
  onSave,
  onClose,
}: Omit<ActionDialogProps, "isOpen">) {
  const focusField = useRef<HTMLInputElement>(null);
  const anchorRef = useRef(anchor);
  const labelId = useId();
  const labelHintId = useId();
  const effectDescriptionPrefix = useId();
  const [label, setLabel] = useState(initial?.label ?? "");
  const [rows, setRows] = useState<EffectRow[]>(() => initial?.effects.map((effect, key) => ({ effect, key })) ?? []);
  const [change, setChange] = useState<EffectChange | null>(initial?.effects.length ? null : { key: 0 });
  const nextKey = useRef(initial?.effects.length || 1);
  const [announcement, setAnnouncement] = useState("");
  const [focusedEffectKey, setFocusedEffectKey] = useState<number | null>(null);
  const composerBodyRef = useRef<HTMLDivElement>(null);
  const effectButtonRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const pendingFocusKey = useRef<number | null>(null);
  const mod = modifierKeyLabel();
  const [mixUnsaved, setMixUnsaved] = useState(false);

  const catalogTypes = useMemo(
    () => new Set<NoteEffectType>(change ? [] : rows.map(row => row.effect.type)),
    [change, rows],
  );
  const { catalogs } = useActionCatalog(catalogTypes);

  const occupiedTypes = useMemo(() => {
    const occupied = new Set<NoteEffectType>();
    for (const row of rows) {
      if (change?.selection && row.key === change.key) continue;
      if (SINGLETON_TYPES.has(row.effect.type)) occupied.add(row.effect.type);
    }
    return occupied;
  }, [change, rows]);

  const previousChange = useRef(change);
  useLayoutEffect(() => {
    const targetKey = pendingFocusKey.current;
    if (change === null && targetKey !== null) {
      pendingFocusKey.current = null;
      const targetButton = effectButtonRefs.current.get(targetKey) ?? null;
      targetButton?.focus({ preventScroll: true });
      keepInView(composerBodyRef.current, targetButton);
      previousChange.current = change;
      return;
    }
    if (previousChange.current !== change) {
      focusField.current?.focus({ preventScroll: true });
      if (change === null) keepInView(composerBodyRef.current, focusField.current);
    }
    previousChange.current = change;
  }, [change, rows, focusField]);

  const pick = ({ name, effect }: EffectSelection) => {
    if (!change) return;
    const isFirstNewEffect = !initial?.effects.length && rows.length === 0;
    if (isFirstNewEffect) {
      setLabel(current => current || suggestedLabel(name));
      pendingFocusKey.current = null;
    } else {
      pendingFocusKey.current = change.key;
    }
    const row = { key: change.key, effect };
    setRows(current => change.selection
      ? current.map(previous => previous.key === row.key ? row : previous)
      : [...current, row]);
    setChange(null);
  };

  const move = (index: number, to: number, name: string) => {
    const movedRow = rows[index];
    if (!movedRow || to < 0 || to >= rows.length || index === to) return;
    pendingFocusKey.current = movedRow.key;
    setRows(current => {
      if (index < 0 || index >= current.length || to < 0 || to >= current.length) return current;
      const next = [...current];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
    setAnnouncement(`Moved ${name} to position ${to + 1} of ${rows.length}`);
  };

  const removeRow = (key: number) => {
    setFocusedEffectKey(current => current === key ? null : current);
    setRows(current => current.filter(row => row.key !== key));
  };

  const action: NoteAction = { label: label.trim(), effects: rows.map(row => row.effect) };
  const errors = validateAction(action, { labelOptional });

  const cancelChange = change && rows.length > 0
    ? () => {
      pendingFocusKey.current = change.selection ? change.key : null;
      setChange(null);
    }
    : undefined;

  const popup = {
    title: popupTitles[mode],
    subtitle,
    hideHeader: inline,
    anchorRef,
    returnFocusRef,
    initialFocusRef: focusField,
    unsaved: mixUnsaved || !isUnchanged(label, rows, initial) ? "This action is not saved yet." : null,
    // From the effect browser back to the composer. A half-picked mix is asked about instead.
    onEscape: () => {
      if (!cancelChange || mixUnsaved) return false;
      cancelChange();
      return true;
    },
    onClose,
  };

  if (change) {
    return (
      <PickerPopup {...popup}>
        <ActionBrowser
          focusField={focusField}
          editing={change.selection}
          occupiedTypes={occupiedTypes}
          onChoose={pick}
          onCancel={cancelChange}
          onUnsavedChange={setMixUnsaved}
          footerAction={rows.length === 0 ? <Button size="sm" onClick={onClose}>Cancel</Button> : undefined}
        />
      </PickerPopup>
    );
  }

  const primaryType: NoteEffectType = rows[0]?.effect.type ?? "encounter";
  const uniqueTypes = [...new Set(rows.map(row => row.effect.type))];
  const previewText = label.trim() || (labelOptional && linkText?.trim() ? linkText.trim() : "");

  return (
    <PickerPopup {...popup}>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <form
        className={pickerStyles.shell}
        onSubmit={event => {
          event.preventDefault();
          if (errors.length === 0) onSave(action);
        }}
        onKeyDown={event => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && errors.length === 0) {
            event.preventDefault();
            onSave(action);
          }
        }}
      >
        <div ref={composerBodyRef} className={styles.composerBody}>
          <div className={styles.previewStage} aria-hidden="true">
            <div {...kindProps(primaryType, styles.previewCard)}>
              <span className={styles.previewPlayIcon}>
                <FiPlay />
              </span>
              <span className={previewText ? styles.previewLabel : `${styles.previewLabel} ${styles.previewPlaceholder}`}>
                {previewText || "Untitled action"}
              </span>
              {labelOptional && <span className={styles.previewLinkTag}>Link</span>}
              {uniqueTypes.length > 0 && (
                <span className={styles.previewPips}>
                  {uniqueTypes.map(type => (
                    <span key={type} {...kindProps(type, styles.previewPip)}>
                      {kindIcon(type)}
                    </span>
                  ))}
                </span>
              )}
            </div>
          </div>

          <div className={styles.field}>
            <div className={styles.fieldHeader}>
              <label htmlFor={labelId}>
                Label
                {labelOptional && <span className={styles.fieldOptional} aria-hidden="true">Optional</span>}
              </label>
              {label.length >= 60 && (
                <span className={styles.charCount}>
                  {label.length}/{MAX_LABEL_LENGTH}
                </span>
              )}
            </div>
            <input
              ref={focusField}
              id={labelId}
              className={styles.labelInput}
              type="text"
              value={label}
              aria-describedby={labelOptional ? labelHintId : undefined}
              onChange={event => setLabel(event.target.value)}
            />
            {labelOptional && (
              <p id={labelHintId} className={styles.fieldHint}>
                Leave empty to use the linked text.
              </p>
            )}
          </div>

          <div className={styles.effectsSection}>
            <div className={styles.effectsHeader}>
              <span>Effects</span>
              <span className={styles.effectsCount}>
                {rows.length} / {MAX_EFFECTS_PER_ACTION}
              </span>
            </div>
            <ol className={styles.effects} aria-label="Effects">
              {rows.map(({ key, effect }, index) => {
                const name = targetName(effect, catalogs);
                const catalog = catalogs[effect.type];
                const isMissing = Boolean(catalog.targets && !catalog.targets.some(item => item.id === effect.id));
                const collection = effect.type === "playlist" || effect.type === "ambience" ? effect : null;
                const descriptionId = `${effectDescriptionPrefix}-${key}`;
                return (
                  // The listener handles Alt+Arrow reordering for focusable controls inside the row.
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
                  <li
                    key={key}
                    {...kindProps(effect.type, styles.effect)}
                    data-missing={isMissing ? "true" : undefined}
                    onFocus={() => setFocusedEffectKey(key)}
                    onBlur={event => {
                      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                        setFocusedEffectKey(current => current === key ? null : current);
                      }
                    }}
                    onKeyDown={event => {
                      if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                        const to = event.key === "ArrowUp" ? index - 1 : index + 1;
                        if (to >= 0 && to < rows.length) {
                          event.preventDefault();
                          move(index, to, name);
                        }
                      }
                    }}
                  >
                    <button
                      ref={node => {
                        if (node) effectButtonRefs.current.set(key, node);
                        else effectButtonRefs.current.delete(key);
                      }}
                      type="button"
                      className={styles.effectTarget}
                      onClick={() => {
                        setFocusedEffectKey(null);
                        setChange({ key, selection: { effect, name } });
                      }}
                      aria-label={`Edit effect ${index + 1}: ${effectNames[effect.type]}, ${name}`}
                      aria-describedby={descriptionId}
                    >
                      <span {...kindProps(effect.type, styles.effectIcon)}>
                        {kindIcon(effect.type)}
                      </span>
                      <span className={styles.effectTargetMain}>
                        <span className={styles.effectName}>{name}</span>
                        <span id={descriptionId} className={styles.effectDetail}>
                          {effectNames[effect.type]}
                          {collection && (
                            <>
                              {" · "}
                              <span><CollectionChoice effect={collection} /></span>
                            </>
                          )}
                        </span>
                      </span>
                      {isMissing && (
                        <>
                          <span className={styles.effectMissingBadge}>Unavailable</span>
                          <span className={styles.effectReplaceHint}>Choose replacement</span>
                        </>
                      )}
                    </button>
                    <div className={styles.effectControls}>
                      {rows.length > 1 && (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            icon={<FiArrowUp aria-hidden="true" />}
                            aria-label={`Move effect ${index + 1} up`}
                            title={`Move ${name} up`}
                            disabled={index === 0}
                            onClick={() => move(index, index - 1, name)}
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            icon={<FiArrowDown aria-hidden="true" />}
                            aria-label={`Move effect ${index + 1} down`}
                            title={`Move ${name} down`}
                            disabled={index === rows.length - 1}
                            onClick={() => move(index, index + 1, name)}
                          />
                        </>
                      )}
                      <Button
                        variant="danger-ghost"
                        size="sm"
                        iconOnly
                        icon={<FiTrash2 aria-hidden="true" />}
                        aria-label={`Remove effect ${index + 1}`}
                        title={`Remove ${name}`}
                        onClick={() => removeRow(key)}
                      />
                    </div>
                  </li>
                );
              })}
            </ol>
            <button
              type="button"
              className={styles.addEffectButton}
              disabled={rows.length >= MAX_EFFECTS_PER_ACTION}
              onClick={() => {
                setFocusedEffectKey(null);
                setChange({ key: nextKey.current++ });
              }}
            >
              <FiPlus aria-hidden="true" />
              <span>Add another effect</span>
              <span className={styles.addEffectCount} aria-hidden="true">
                {rows.length} / {MAX_EFFECTS_PER_ACTION}
              </span>
            </button>
          </div>

          {errors.length > 0 && (
            <ul className={styles.errors} aria-label="Problems">
              {errors.map(error => <li key={error}>{error}</li>)}
            </ul>
          )}
          <p className="visually-hidden" role="status">{announcement}</p>
        </div>

        <PickerFooter
          hints={focusedEffectKey !== null && rows.length > 1
            ? [{ keys: ["Alt", "↑", "↓"], label: "Move" }, { keys: [mod, "↵"], label: "Save" }]
            : [{ keys: [mod, "↵"], label: "Save" }, { keys: ["Esc"], label: "Close" }]}
        >
          <Button size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" type="submit" variant="primary" disabled={errors.length > 0}>Save</Button>
        </PickerFooter>
      </form>
    </PickerPopup>
  );
}

/** Builds one action cue: choose its effects, then name it. */
export function ActionDialog({ isOpen, ...form }: ActionDialogProps) {
  return isOpen && <ActionForm {...form} />;
}
