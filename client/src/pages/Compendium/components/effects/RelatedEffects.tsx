import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { localEffectCandidate, type EffectSourceKind } from "shared/DTO/effects/library.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ITEM_KEYS, canReadItems, type ItemViewer } from "../../api/query/itemKeys.js";
import { useEffectWrite, useLinkedEffects } from "../../api/query/useEffectQueries.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { EffectReader } from "./EffectReader.js";
import { EffectEditor } from "./EffectEditor.js";
import { EffectEmblem } from "./EffectIcon.js";
import type { EffectDraft } from "./effectDraft.js";
import { makerText } from "./effectText.js";
import styles from "./RelatedEffects.module.css";

type Source = { kind: EffectSourceKind; id: number; name: string; concentration?: boolean };

export function RelatedEffects(source: Source) {
  const viewer = useItemViewer();
  if (!viewer || !canReadItems(viewer) || source.id <= 0) return null;
  return <Lookup key={`${ITEM_KEYS.scopeSegment(viewer)}:${source.kind}:${source.id}`} viewer={viewer} source={source} />;
}

function Lookup({ viewer, source }: { viewer: ItemViewer; source: Source }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<EffectDraft>();
  const [discard, setDiscard] = useState(false);
  const write = useEffectWrite(viewer);
  const close = () => {
    if (write.isPending) return;
    if (draft) setDiscard(true);
    else setOpen(false);
  };
  const create = () => {
    write.reset();
    setDraft({ preset: {
      name: source.name,
      sources: [{ candidateId: localEffectCandidate(source.kind, source.id), reference: source.name }],
      ...(source.concentration && { concentration: true }),
    } });
  };
  return <>
    <button className="btn" ref={trigger} type="button" onClick={() => setOpen(true)}>Related effects</button>
    {open && <Dialog isOpen title={draft ? "Review new effect" : "Related effects"} onClose={close} returnFocusRef={trigger}>
      {draft ? <EffectEditor viewer={viewer} draft={draft} pending={write.isPending} error={write.error}
        update={setDraft} onCancel={close} onResolve={setDraft}
        onSave={() => write.mutate({ action: "create", input: draft.preset }, { onSuccess: () => setDraft(undefined) })} />
        : <div className={styles.related}>
          <Matches viewer={viewer} source={source} close={close} />
          <button type="button" className="btn" onClick={create}>Create effect from {source.name}</button>
        </div>}
      <ConfirmDialog isOpen={discard} title="Discard changes?" message="Your unsaved effect changes will be lost."
        confirmLabel="Discard changes" danger onCancel={() => setDiscard(false)}
        onConfirm={() => { setDiscard(false); setDraft(undefined); }} />
    </Dialog>}
  </>;
}

function Matches({ viewer, source, close }: { viewer: ItemViewer; source: Source; close: () => void }) {
  const list = useLinkedEffects(viewer, source.kind, source.id);
  if (list.isError) return <button type="button" className="btn" onClick={() => void list.refetch()}>Retry loading effects</button>;
  if (!list.isFetchedAfterMount || !list.isSuccess) return <p role="status">Loading effects…</p>;
  if (!list.data.length) return <p>No linked effects.</p>;
  return <ul className={styles.list}>{list.data.map(effect => <li key={effect.id}>
    <EffectEmblem {...effect.preset} condition={effect.preset.conditions?.[0]?.name} />
    <span className={styles.title}>
      <Link to={`/compendium?effect=${effect.id}`} onClick={close}>{effect.preset.name}</Link>
      {effect.maker && <span className={styles.maker}>{makerText(effect, viewer.userId)}</span>}
    </span>
    <details>
      <summary>Preview rules and variants</summary>
      <EffectReader compact effect={effect} onNavigate={close} />
    </details>
  </li>)}</ul>;
}
