import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PcCatalogSectionInput } from "shared/DTO/pcCatalog/types.js";
import { Button } from "src/components/Button/Button.js";
import styles from "./FeatureEditor.module.css";

/** Ask before discarding the form through its close controls. */
export function useDiscard(dirty: boolean, onClose: () => void) {
  const [asking, setAsking] = useState(false);
  return {
    asking: asking && dirty,
    request: () => (dirty ? setAsking(true) : onClose()),
    keep: () => setAsking(false),
    discard: onClose,
  };
}

export type FeatureIdentity = { name: string; source: string; level: string };

type FeatureEditorProps<Kind extends string> = {
  /** The form's accessible name; also its heading unless a dialog already shows one. */
  title: string;
  showHeading?: boolean;
  /** Where the saved changes take effect. */
  destination: ReactNode;
  identity: FeatureIdentity;
  onIdentityChange: (patch: Partial<FeatureIdentity>) => void;
  classification: { label: string; value: Kind; options: readonly { value: Kind; label: string }[]; onChange: (value: Kind) => void };
  /** The source belongs to the linked catalog entry. */
  sourceLocked?: boolean;
  levelLabel?: string;
  nameRef?: RefObject<HTMLInputElement | null>;
  /** Further basic fields, in the same row as the shared ones. */
  fields?: ReactNode;
  /** Between the basics and the rules text. */
  before?: ReactNode;
  sections: PcCatalogSectionInput[];
  onSectionsChange: (sections: PcCatalogSectionInput[]) => void;
  rulesNote?: ReactNode;
  /** After the rules text: choices, uses, placement. */
  children?: ReactNode;
  feedback?: ReactNode;
  saveLabel: string;
  saveDisabled?: boolean;
  saving: boolean;
  onSubmit: () => void;
  discard: ReturnType<typeof useDiscard>;
};

/**
 * The feature editor shared by the Compendium (catalog options) and the character sheet (acquired
 * features): name, kind, source, level and rules text, with each host's own fields in the slots.
 */
export function FeatureEditor<Kind extends string>({
  title, showHeading = false, destination, identity, onIdentityChange, classification, sourceLocked, levelLabel = "Level", nameRef, fields, before,
  sections, onSectionsChange, rulesNote, children, feedback, saveLabel, saveDisabled, saving, onSubmit, discard,
}: FeatureEditorProps<Kind>) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  // The safe answer takes focus, as in ConfirmPrompt.
  useEffect(() => {
    if (discard.asking) keepRef.current?.focus();
  }, [discard.asking]);
  const ids = { kind: useId(), name: useId(), source: useId(), level: useId() };
  return (
    <form
      noValidate
      className={styles.editor}
      aria-label={title}
      onSubmit={event => {
        event.preventDefault();
        if (!saveDisabled && !saving) onSubmit();
      }}
    >
      {showHeading && <h4 className={styles.heading}>{title}</h4>}
      <p className={styles.destination} role="note">{destination}</p>
      <div className={styles.basics}>
        <div className={`${styles.field} ${styles.name}`}>
          <label htmlFor={ids.name}>Name</label>
          <input ref={nameRef} id={ids.name} required value={identity.name} onChange={event => onIdentityChange({ name: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.kind}>{classification.label}</label>
          <select id={ids.kind} value={classification.value} onChange={event => classification.onChange(event.target.value as Kind)}>
            {classification.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.source}>Source label</label>
          <input id={ids.source} value={identity.source} readOnly={sourceLocked} onChange={event => onIdentityChange({ source: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.level}>{levelLabel}</label>
          <input id={ids.level} type="number" min={1} max={20} step={1} value={identity.level} onChange={event => onIdentityChange({ level: event.target.value })} />
        </div>
        {fields}
      </div>
      {before}
      <TextSections legend="Rules text" itemLabel="Section" entries={sections} onChange={onSectionsChange} withTitle note={rulesNote} />
      {children}
      <footer className={styles.footer}>
        {feedback}
        {discard.asking ? (
          <div className={styles.discard} role="group" aria-label="Discard unsaved changes?">
            <span>Discard your unsaved changes?</span>
            <Button size="sm" variant="danger-ghost" onClick={discard.discard}>Discard changes</Button>
            <Button ref={keepRef} size="sm" onClick={() => {
              discard.keep();
              requestAnimationFrame(() => cancelRef.current?.focus());
            }}>Keep editing</Button>
          </div>
        ) : (
          <div className={styles.actions}>
            <Button size="sm" type="submit" variant="primary" disabled={saveDisabled} loading={saving}>{saveLabel}</Button>
            <Button ref={cancelRef} size="sm" onClick={discard.request}>Cancel</Button>
          </div>
        )}
      </footer>
    </form>
  );
}

/** Editable text entries in order. Guards (`requiresOptionIds`) on existing entries are carried unchanged. */
export function TextSections({ legend, itemLabel, entries, onChange, withTitle, note }: {
  legend: string; itemLabel: string; entries: PcCatalogSectionInput[]; onChange: (entries: PcCatalogSectionInput[]) => void;
  withTitle?: boolean; note?: ReactNode;
}) {
  const baseId = useId();
  const item = itemLabel.toLowerCase();
  const update = (index: number, patch: Partial<PcCatalogSectionInput>) =>
    onChange(entries.map((entry, position) => (position === index ? { ...entry, ...patch } : entry)));
  const moveUp = (index: number) => onChange(entries.map((entry, position) =>
    position === index - 1 ? entries[index] : position === index ? entries[index - 1] : entry));
  return (
    <fieldset className={styles.group}>
      <legend>{legend}</legend>
      {note}
      {entries.map((entry, index) => (
        <div key={index} className={styles.section}>
          <div className={styles.sectionHeader}>
            {withTitle && (
              <div className={styles.field}>
                <label htmlFor={`${baseId}-title-${index}`}>{itemLabel} {index + 1} title</label>
                <input
                  id={`${baseId}-title-${index}`}
                  value={entry.title ?? ""}
                  placeholder="Optional"
                  onChange={event => update(index, { title: event.target.value || undefined })}
                />
              </div>
            )}
            {index > 0 && <Button size="sm" variant="ghost" aria-label={`Move ${item} ${index + 1} up`} onClick={() => moveUp(index)}>Move up</Button>}
            <Button size="sm" variant="danger-ghost" aria-label={`Remove ${item} ${index + 1}`}
              onClick={() => onChange(entries.filter((_, position) => position !== index))}>Remove</Button>
          </div>
          <label className="visually-hidden" htmlFor={`${baseId}-text-${index}`}>{itemLabel} {index + 1}</label>
          <textarea id={`${baseId}-text-${index}`} className={styles.text} rows={3} value={entry.text}
            onChange={event => update(index, { text: event.target.value })} />
          {entry.requiresOptionIds?.length ? <p className={styles.note}>Shown only while its linked options are visible.</p> : null}
        </div>
      ))}
      <div><Button size="sm" onClick={() => onChange([...entries, { text: "" }])}>Add {item}</Button></div>
    </fieldset>
  );
}

/** Entries worth saving. A title without text is kept, so the missing text is reported and not lost. */
export const filledSections = (sections: PcCatalogSectionInput[]) => sections.filter(section => section.text.trim() || section.title?.trim());
