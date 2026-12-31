import { useId, useRef, useState, type RefObject } from "react";
import { FiPlus } from "react-icons/fi";
import type { LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { validateEffectPreset } from "shared/domain/dnd5e/effects/spec.js";
import { Button } from "src/components/Button/Button.js";
import { capitalize } from "src/utils/text.js";
import { EffectConflict } from "../../api/effectApi.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { changedFields, protectedConflict, reapplyChanges, replaceAt, type EffectDraft } from "./effectDraft.js";
import { EFFECT_GLYPHS, EFFECT_TINTS, EffectEmblem, tintColor } from "./EffectIcon.js";
import { RuleFields } from "./RuleFields.js";
import { SourcePicker } from "./SourcePicker.js";
import browser from "../browser/Browser.module.css";
import styles from "./EffectEditor.module.css";

type Props = {
  viewer: ItemViewer;
  draft: EffectDraft;
  latest?: LibraryEffect;
  pending: boolean;
  error: Error | null;
  /** The control last used in the editor, where the focus returns after a leave is declined. */
  focusRef?: RefObject<HTMLElement | null>;
  update: (draft: EffectDraft) => void;
  onCancel: () => void;
  onSave: () => void;
  onResolve: (draft: EffectDraft) => void;
};

const CATEGORIES = ["Feature", "Item", "Monster", "Spell"];

const ISSUES: Record<string, string> = {
  name: "Enter a name.",
  duration: "Enter how long it lasts, as a whole number.",
  reminders: "Write each reminder's text, or remove the reminder.",
  saves: "Give each save a whole-number DC, or another source for it.",
};

/** The first thing wrong with the preset, and whose rules hold it: a variant's key, or "" for the base. */
function findIssue(preset: EffectPreset): { key: string; message: string } | null {
  const { variants = [], ...base } = preset;
  const parts = [{ key: "", place: "", rules: base }, ...variants.map(({ key, name, rules }) =>
    ({ key, place: `Variant ${name.trim() || "without a name"}: `, rules: { ...rules, name } }))];
  for (const { key, place, rules } of parts) {
    const result = validateEffectPreset(rules);
    if (!result.ok) return { key, message: place + (ISSUES[result.issues[0].path] ?? result.issues[0].message) };
  }
  const result = validateEffectPreset(preset);
  return result.ok ? null : { key: "", message: result.issues[0].message };
}

export function EffectEditor({ viewer, draft, latest, pending, error, focusRef, update, onCancel, onSave, onResolve }: Props) {
  const { original, preset } = draft;
  const { variants = [] } = preset;
  const [issue, setIssue] = useState("");
  const [iconOpen, setIconOpen] = useState(false);
  // The rules on screen: a variant's, or the base's.
  const [shownKey, setShownKey] = useState("");
  const notice = useRef<HTMLDivElement>(null);
  const id = useId();
  const change = (patch: Partial<EffectPreset>) => {
    setIssue("");
    update({ original, preset: { ...preset, ...patch } });
  };
  const conflict = error instanceof EffectConflict;
  const revision = conflict ? error.currentRevision ?? latest?.revision : undefined;
  if (original && latest && protectedConflict(original, preset, latest)) {
    return <div className={styles.alert}>
      <p role="alert">Linked sources or protected fields changed. Reload revision {latest.revision} to continue.
        Changes to sources, description, references and variants will be discarded.</p>
      <div className={styles.actions}>
        <Button variant="primary" onClick={() => onResolve(reapplyChanges(original, preset, latest))}>Keep other changes and reload</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>;
  }
  const dirty = Object.keys(changedFields(original?.preset ?? { name: "" }, preset)).length > 0;
  const shown = variants.findIndex(variant => variant.key === shownKey);
  const variant = shown < 0 ? undefined : variants[shown];
  const editVariant = (patch: Partial<NonNullable<typeof variant>>) =>
    variant && change({ variants: replaceAt(variants, shown, { ...variant, ...patch }) });
  const addVariant = () => {
    const key = crypto.randomUUID?.() ?? `variant-${Date.now()}`;
    change({ variants: [...variants, { key, name: "", rules: {} }] });
    setShownKey(key);
  };

  return <form className={styles.editor} onFocus={e => { if (focusRef) focusRef.current = e.target; }} onSubmit={e => {
    e.preventDefault();
    if (pending || conflict) return;
    const found = findIssue(preset);
    if (!found) return onSave();
    setIssue(found.message);
    setShownKey(found.key);
    notice.current?.focus();
  }}>
    <div className={styles.bar} ref={notice} tabIndex={-1}>
      <div className={styles.barRow}>
        <strong>{original ? "Edit effect" : "New effect"}</strong>
        <span className={styles.status} data-dirty={dirty || undefined}>{dirty ? "Unsaved changes" : "No changes yet"}</span>
        <Button variant="ghost" onClick={onCancel} disabled={pending}>Cancel</Button>
        <Button type="submit" variant="primary" loading={pending} disabled={conflict}>Save effect</Button>
      </div>
      {issue && <p role="alert" className={styles.error}>{issue}</p>}
      {conflict && original ? <div className={styles.alert}>
        <p role="alert">The effect changed{revision !== undefined && ` (revision ${revision})`}. Your draft is still here.</p>
        {latest && latest.revision >= (revision ?? original.revision) && <>
          <p>Reapplying replaces these fields in revision {latest.revision} for review before saving:{" "}
            {Object.keys(changedFields(original.preset, preset)).join(", ") || "none"}.</p>
          <div className={styles.actions}>
            <Button onClick={() => onResolve(reapplyChanges(original, preset, latest))}>Reapply my changes</Button>
            <Button variant="ghost" onClick={() => onResolve({ original: latest, preset: latest.preset })}>Discard and reload</Button>
          </div>
        </>}
      </div> : error && <p role="alert" className={styles.error}>{error.message}</p>}
    </div>

    <fieldset disabled={pending} className={styles.body}>
      <legend className="visually-hidden">Effect</legend>
      <div className={styles.identity}>
        <button type="button" className={styles.emblemButton} aria-label="Icon and colour" title="Icon and colour"
          aria-expanded={iconOpen} aria-controls={`${id}-icon`} onClick={() => setIconOpen(open => !open)}>
          <EffectEmblem {...preset} condition={preset.conditions?.[0]?.name} large />
          <span aria-hidden="true">Icon</span>
        </button>
        <label className={styles.field}>Name<input required className={styles.nameInput} value={preset.name}
          onChange={e => change({ name: e.target.value })} /></label>
        <label className={styles.field}>Category<input list={`${id}-categories`} value={preset.category ?? ""} placeholder="Spell, item…"
          onChange={e => change({ category: e.target.value || undefined })} /></label>
        <datalist id={`${id}-categories`}>{CATEGORIES.map(name => <option key={name} value={name} />)}</datalist>
        {iconOpen && <div id={`${id}-icon`} className={styles.iconPanel}>
          <div className={styles.glyphs} role="group" aria-label="Icon">
            {EFFECT_GLYPHS.map(glyph => <button key={glyph} type="button" className={styles.glyph} aria-label={capitalize(glyph)} title={capitalize(glyph)}
              aria-pressed={preset.glyph === glyph} onClick={() => change({ glyph })}><EffectEmblem glyph={glyph} tint={preset.tint} /></button>)}
          </div>
          <div className={styles.actions} role="group" aria-label="Colour">
            {EFFECT_TINTS.map(tint => <button key={tint} type="button" className={styles.swatch} aria-label={capitalize(tint)} title={capitalize(tint)}
              aria-pressed={(preset.tint ?? "blue") === tint} style={{ "--swatch": tintColor(tint) } as React.CSSProperties}
              onClick={() => change({ tint })} />)}
            <Button size="sm" variant="ghost" onClick={() => change({ glyph: undefined, tint: undefined })}>Choose automatically</Button>
          </div>
        </div>}
        <label className={`${styles.field} ${styles.wide}`}>Description<textarea rows={2} value={preset.description ?? ""}
          onChange={e => change({ description: e.target.value || undefined })} /></label>
      </div>

      <section className={styles.card}>
        <header>
          <h3>Rules</h3>
          <div className={browser.chips} role="group" aria-label="Rules shown">
            {variants.length > 0 && [{ key: "", name: "Base" }, ...variants].map(entry => {
              const active = entry.key === (variant?.key ?? "");
              return <button key={entry.key} type="button" aria-pressed={active} className={`${browser.chip} ${active ? browser.chipActive : ""}`}
                onClick={() => setShownKey(entry.key)}>{entry.name.trim() || "Unnamed"}</button>;
            })}
            <Button size="sm" variant="ghost" icon={<FiPlus aria-hidden="true" />} onClick={addVariant}>Add variant</Button>
          </div>
        </header>
        {variant ? <fieldset key={variant.key} className={styles.variant}>
          <legend className="visually-hidden">Variant {shown + 1}</legend>
          <div className={styles.variantHead}>
            <label className={styles.field}>Variant name<input required value={variant.name} onChange={e => editVariant({ name: e.target.value })} /></label>
            <Button variant="danger-ghost" onClick={() => change({ variants: variants.filter(entry => entry.key !== variant.key) })}>Remove variant</Button>
          </div>
          <RuleFields rules={variant.rules} base={preset} change={patch => editVariant({ rules: { ...variant.rules, ...patch } })} />
        </fieldset> : <RuleFields rules={preset} change={change} />}
      </section>

      <SourcePicker viewer={viewer} preset={preset} change={change} />
    </fieldset>
  </form>;
}
