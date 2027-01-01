import { useId, useRef, useState, type RefObject } from "react";
import type { LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { Button } from "src/components/Button/Button.js";
import { capitalize } from "src/utils/text.js";
import { EffectConflict } from "../../api/effectApi.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { changedFields, protectedConflict, reapplyChanges, type EffectDraft } from "./effectDraft.js";
import { EFFECT_GLYPHS, EFFECT_TINTS, EffectEmblem, tintColor } from "./EffectIcon.js";
import { SourcePicker } from "./SourcePicker.js";
import { VariantRules } from "./VariantRules.js";
import { findIssue } from "./effectIssue.js";
import styles from "./EffectEditor.module.css";

type Props = {
  viewer: ItemViewer;
  draft: EffectDraft;
  latest?: LibraryEffect;
  pending: boolean;
  error: Error | null;
  /** The control last used in the editor, where the focus returns after a leave is declined. */
  focusRef?: RefObject<HTMLElement | null>;
  /** The rules on screen and how to show others, held by a caller that mounts the editor again for the same draft. */
  shown?: [key: string, show: (key: string) => void];
  update: (draft: EffectDraft) => void;
  onCancel: () => void;
  onSave: () => void;
  onResolve: (draft: EffectDraft) => void;
};

const CATEGORIES = ["Feature", "Item", "Monster", "Spell"];

export function EffectEditor({ viewer, draft, latest, pending, error, focusRef, shown, update, onCancel, onSave, onResolve }: Props) {
  const { original, preset } = draft;
  const [issue, setIssue] = useState("");
  const [iconOpen, setIconOpen] = useState(false);
  // The rules on screen: a variant's, or the base's.
  const own = useState("");
  const [shownKey, setShownKey] = shown ?? own;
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
        {/* Another revision starts closed: what an open field remembers belongs to the one before. */}
        <VariantRules key={original?.revision} rules={preset} change={change} shownKey={shownKey} show={setShownKey} />
      </section>

      <SourcePicker viewer={viewer} preset={preset} change={change} />
    </fieldset>
  </form>;
}
