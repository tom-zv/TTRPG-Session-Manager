import { useState } from "react";
import type { EffectChoice, EffectChoiceInput, LibraryEffect } from "shared/DTO/effects/library.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import type { ItemViewer } from "src/pages/Compendium/api/query/itemKeys.js";
import { EffectUnavailable } from "src/pages/Compendium/api/effectApi.js";
import { useEffectChoice } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { TrackingFields } from "src/pages/Compendium/components/effects/TrackingFields.js";
import styles from "./StatusPicker.module.css";

type Props = { confirmed: boolean; viewer: ItemViewer; entityId: number; effect: LibraryEffect };

export function CustomizeEffects({ confirmed, viewer, entityId, effect }: Props) {
  const { read, write } = useEffectChoice(viewer, entityId, effect.id);
  const [savedRevision, setSavedRevision] = useState(0);
  const checking = !read.isFetchedAfterMount || read.fetchStatus !== "idle";
  return <>
    {confirmed && (read.isError ? <p role="alert">Character defaults unavailable.
      <button type="button" onClick={() => void read.refetch()}>Retry</button></p> : checking && <p>Checking defaults…</p>)}
    {read.data !== undefined && !(read.error instanceof EffectUnavailable) && <Defaults key={JSON.stringify([effect, read.data, savedRevision])}
      visible={confirmed && !checking && read.isSuccess} effect={effect} saved={read.data}
      pending={write.isPending} edited={write.reset}
      save={input => write.mutate(input, { onSuccess: () => setSavedRevision(previous => previous + 1) })} />}
    {confirmed && write.isSuccess && <p role="status">Character preferences saved.</p>}
    {confirmed && write.isError && <p role="alert">{write.error.message}</p>}
  </>;
}

function Defaults({ visible, effect: { preset }, saved, pending, save, edited }: {
  visible: boolean; effect: LibraryEffect; saved: EffectChoice | null; pending: boolean;
  save: (input: EffectChoiceInput) => void; edited: () => void;
}) {
  const [choice, setChoice] = useState<EffectChoice>(saved ?? {});
  if (!visible) return null;
  const change = (patch: EffectChoice) => { edited(); setChoice({ ...choice, ...patch }); };
  const { variantKey, overrides = {} } = choice;
  const base = { ...preset, ...preset.variants?.find(v => v.key === variantKey)?.rules };
  const valid = resolveEffectSnapshot(preset, { variantKey, overrides }).ok;
  return <fieldset disabled={pending} className={styles.details}>
    <legend>{preset.name} · Character defaults</legend>
    <div className={styles.line}>
      <label><input type="checkbox" checked={!!choice.added}
        onChange={e => change({ added: e.target.checked })} /> Add to suggestions</label>
      <label><input type="checkbox" checked={!!choice.pinned}
        onChange={e => change({ pinned: e.target.checked })} /> Pin</label>
      <label><input type="checkbox" checked={!!choice.hidden}
        onChange={e => change({ hidden: e.target.checked })} /> Hide from suggestions</label>
    </div>
    {choice.hidden && <p>Hidden even when pinned or added.</p>}
    {!!preset.variants?.length && <label>Default variant <select value={variantKey ?? ""}
      onChange={e => change({ variantKey: e.target.value || undefined })}>
      <option value="">Base</option>
      {preset.variants.map(v => <option key={v.key} value={v.key}>{v.name}</option>)}
    </select></label>}
    <TrackingFields base={base} rules={{ ...overrides, reference: overrides.reference ?? undefined }}
      change={patch => change({ overrides: { ...overrides, ...patch } })} />
    {(base.reference || overrides.reference === null) && <label><input type="checkbox"
      checked={overrides.reference === null}
      onChange={e => change({ overrides: { ...overrides, reference: e.target.checked ? null : undefined } })} />
      Clear reference</label>}
    {!valid && <p role="alert">Review the variant and tracking fields or reset these defaults.</p>}
    <div className={styles.line}>
      <button type="button" disabled={!valid} onClick={() => save({ choice })}>Save for character</button>
      <button type="button" onClick={() => change({ variantKey: undefined, overrides: undefined })}>Use preset defaults</button>
      <button type="button" disabled={!saved} onClick={() => save({ choice: null })}>Reset character preferences</button>
    </div>
  </fieldset>;
}
