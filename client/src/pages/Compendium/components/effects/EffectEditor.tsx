import { useRef, useState } from "react";
import {
  GiAngelWings, GiCrossedSwords, GiDeathSkull, GiDrop, GiFire, GiHeartBeats, GiHourglass, GiLightningStorm,
  GiMoon, GiPoisonBottle, GiShield, GiSnowflake1, GiSparkles, GiSun, GiVineWhip, GiWarlockEye,
} from "react-icons/gi";
import type { LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { validateEffectPreset } from "shared/domain/dnd5e/effects/spec.js";
import { Button } from "src/components/Button/Button.js";
import { EffectConflict } from "../../api/effectApi.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { changedFields, protectedConflict, reapplyChanges, replaceAt, type EffectDraft } from "./effectDraft.js";
import { SourcePicker } from "./SourcePicker.js";
import { TrackingFields } from "./TrackingFields.js";
import styles from "./EffectEditor.module.css";

const icons = {
  sparkles: GiSparkles, shield: GiShield, fire: GiFire, frost: GiSnowflake1, lightning: GiLightningStorm,
  skull: GiDeathSkull, heart: GiHeartBeats, drop: GiDrop, sun: GiSun, moon: GiMoon, eye: GiWarlockEye,
  swords: GiCrossedSwords, poison: GiPoisonBottle, wings: GiAngelWings, hourglass: GiHourglass, vines: GiVineWhip,
};
const tints = { blue: "--accent-text", green: "--success", gold: "--warning", red: "--danger-text", white: "--text-primary" };

export function EffectIcon({ glyph, tint }: Pick<EffectPreset, "glyph" | "tint">) {
  const Icon = glyph && Object.hasOwn(icons, glyph) ? icons[glyph as keyof typeof icons] : GiSparkles;
  const color = tint && Object.hasOwn(tints, tint) ? tints[tint as keyof typeof tints] : tints.blue;
  return <span className={styles.icon} style={{ color: `var(${color})` }} aria-hidden="true"><Icon /></span>;
}

type Props = {
  viewer: ItemViewer;
  draft: EffectDraft;
  latest?: LibraryEffect;
  pending: boolean;
  error: Error | null;
  update: (draft: EffectDraft) => void;
  onCancel: () => void;
  onSave: () => void;
  onResolve: (draft: EffectDraft) => void;
};

export function EffectEditor({ viewer, draft, latest, pending, error, update, onCancel, onSave, onResolve }: Props) {
  const { original, preset } = draft;
  const { variants = [] } = preset;
  const [search, setSearch] = useState("");
  const [issue, setIssue] = useState("");
  const notice = useRef<HTMLDivElement>(null);
  const change = (patch: Partial<EffectPreset>) => {
    setIssue("");
    update({ original, preset: { ...preset, ...patch } });
  };
  const conflict = error instanceof EffectConflict;
  const revision = conflict ? error.currentRevision ?? latest?.revision : undefined;
  const matches = Object.keys(icons).filter(name => name.includes(search.trim().toLowerCase()));
  if (original && latest && protectedConflict(original, preset, latest)) {
    return <div className={styles.group}>
      <p role="alert">Linked sources or protected fields changed. Reload revision {latest.revision} to continue.
        Changes to sources, description, references and variants will be discarded.</p>
      <Button onClick={() => onResolve(reapplyChanges(original, preset, latest))}>Keep other changes and reload</Button>
      <Button onClick={onCancel}>Cancel</Button>
    </div>;
  }
  return <form className={styles.editor} onSubmit={e => {
    e.preventDefault();
    if (pending || conflict) return;
    const result = validateEffectPreset(preset);
    if (!result.ok) {
      const { path, message } = result.issues[0];
      setIssue(`${path} · ${message}`);
      notice.current?.focus();
    } else onSave();
  }}>
    <div className={styles.bar} ref={notice} tabIndex={-1}>
      <div className={styles.actions}>
        <EffectIcon {...preset} />
        <strong>{original ? "Edit effect" : "New personal effect"}</strong>
        <Button onClick={onCancel} disabled={pending}>Cancel</Button>
        <Button type="submit" variant="primary" loading={pending} disabled={conflict}>Save effect</Button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {conflict && original ? <>
        <p role="alert">The effect changed{revision !== undefined && ` (revision ${revision})`}. Your draft is still here.</p>
        {latest && latest.revision >= (revision ?? original.revision) && <>
          <p>Reapplying replaces these fields in revision {latest.revision} for review before saving:{" "}
            {Object.keys(changedFields(original.preset, preset)).join(", ") || "none"}.</p>
          <div className={styles.actions}>
            <Button onClick={() => onResolve(reapplyChanges(original, preset, latest))}>Reapply my changes</Button>
            <Button onClick={() => onResolve({ original: latest, preset: latest.preset })}>Discard and reload</Button>
          </div>
        </>}
      </> : error && <p role="alert">{error.message}</p>}
    </div>
    <fieldset disabled={pending} className={styles.body}>
      <div className={styles.grid}>
        <label>Name<input required value={preset.name} onChange={e => change({ name: e.target.value })} /></label>
        <label>Category<input value={preset.category ?? ""} onChange={e => change({ category: e.target.value || undefined })} /></label>
      </div>
      <label>Description<textarea rows={3} value={preset.description ?? ""}
        onChange={e => change({ description: e.target.value || undefined })} /></label>
      <details>
        <summary>Icon and tint</summary>
        <div className={styles.group}>
          <div className={styles.grid}>
            <label>Find icon<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
            <label>Tint<select value={preset.tint ?? ""} onChange={e => change({ tint: e.target.value || undefined })}>
              <option value="">Default</option>
              {Object.keys(tints).map(key => <option key={key}>{key}</option>)}
            </select></label>
          </div>
          <div className={styles.actions}>
            {matches.map(glyph => <Button key={glyph} aria-pressed={preset.glyph === glyph}
              icon={<EffectIcon glyph={glyph} tint={preset.tint} />} onClick={() => change({ glyph })}>{glyph}</Button>)}
            {!matches.length && <span>No matching icons.</span>}
            <Button onClick={() => change({ glyph: undefined, tint: undefined })}>Default icon</Button>
          </div>
        </div>
      </details>
      <SourcePicker viewer={viewer} preset={preset} change={change} />
      <h3>Base tracking</h3>
      <TrackingFields rules={preset} change={change} />
      <h3>Variants</h3>
      {variants.map((variant, i) => {
        const edit = (patch: Partial<typeof variant>) => change({ variants: replaceAt(variants, i, { ...variant, ...patch }) });
        return <fieldset key={variant.key}>
          <legend>Variant {i + 1}</legend>
          <label>Variant name<input required value={variant.name} onChange={e => edit({ name: e.target.value })} /></label>
          <TrackingFields rules={variant.rules} base={preset} change={patch => edit({ rules: { ...variant.rules, ...patch } })} />
          <Button onClick={() => change({ variants: variants.filter(entry => entry.key !== variant.key) })}>Remove variant</Button>
        </fieldset>;
      })}
      <Button onClick={() => change({ variants: [...variants, {
        key: crypto.randomUUID?.() ?? `variant-${Date.now()}`, name: "", rules: {},
      }] })}>Add variant</Button>
    </fieldset>
  </form>;
}
