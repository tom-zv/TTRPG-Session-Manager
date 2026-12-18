import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { localEffectCandidate, type EffectSourceKind } from "shared/DTO/effects/library.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ITEM_KEYS, canReadItems, type ItemViewer } from "../../api/query/itemKeys.js";
import { useEffects, useEffectWrite } from "../../api/query/useEffectQueries.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { EffectReader } from "./EffectBrowser.js";
import { EffectEditor } from "./EffectEditor.js";
import type { EffectDraft } from "./effectDraft.js";
import styles from "./EffectEditor.module.css";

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
      sources: [{ candidateId: localEffectCandidate(source.kind, source.id) }],
      ...(source.concentration && { concentration: true }),
    } });
  };
  return <>
    <button className="btn" ref={trigger} type="button" onClick={() => setOpen(true)}>Related effects</button>
    {open && <Dialog isOpen title={draft ? "Review new effect" : "Related effects"} onClose={close} returnFocusRef={trigger}>
      {draft ? <EffectEditor viewer={viewer} draft={draft} pending={write.isPending} error={write.error}
        update={setDraft} onCancel={close} onResolve={setDraft}
        onSave={() => write.mutate({ action: "create", input: draft.preset }, { onSuccess: () => setDraft(undefined) })} />
        : <div className={styles.group}>
          <button type="button" className="btn" onClick={create}>Create effect from {source.name}</button>
          <Matches viewer={viewer} source={source} close={close} />
        </div>}
      <ConfirmDialog isOpen={discard} title="Discard changes?" message="Your unsaved effect changes will be lost."
        confirmLabel="Discard changes" danger onCancel={() => setDiscard(false)}
        onConfirm={() => { setDiscard(false); setDraft(undefined); }} />
    </Dialog>}
  </>;
}

function Matches({ viewer, source, close }: { viewer: ItemViewer; source: Source; close: () => void }) {
  const list = useEffects(viewer);
  if (list.isError) return <button type="button" className="btn" onClick={() => void list.refetch()}>Retry loading effects</button>;
  if (!list.isFetchedAfterMount || !list.isSuccess || list.isFetching) return <p role="status">Loading effects…</p>;
  const related = list.data.filter(effect => effect.sourceLinks?.some(link =>
    link?.kind === source.kind && link.id === source.id));
  if (!related.length) return <p>No linked effects.</p>;
  return related.map(effect => <div key={effect.id}>
    <Link to={`/compendium?effect=${effect.id}`} onClick={close}>{effect.preset.name}</Link>
    <details>
      <summary>Preview rules and variants</summary>
      <EffectReader effect={effect} onNavigate={close} />
    </details>
  </div>);
}
