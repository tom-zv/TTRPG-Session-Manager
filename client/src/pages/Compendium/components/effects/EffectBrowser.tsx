import { Link } from "react-router-dom";
import { useMemo, useState } from "react";
import { isProtectedEffectField, sourceProjection, type LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectRules, EffectTiming, EffectValue } from "shared/DTO/effects/types.js";
import { useCampaignList } from "src/app/contexts/CampaignSelectionContext.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { EffectConflict, EffectUnavailable, type EffectWrite } from "../../api/effectApi.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useEffectDetail, useEffects, useEffectWrite } from "../../api/query/useEffectQueries.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import { BrowserList } from "../browser/BrowserList.js";
import { ActionMenu } from "../ActionMenu/ActionMenu.js";
import { CampaignsDialog } from "../sheetEditor/CampaignsDialog.js";
import { campaignVisibilityActions } from "../sheetEditor/visibilityActions.js";
import { EffectEditor, EffectIcon } from "./EffectEditor.js";
import { changedFields, type EffectDraft } from "./effectDraft.js";
import editor from "./EffectEditor.module.css";
import browser from "../browser/Browser.module.css";
import styles from "./EffectBrowser.module.css";

const origins = { personal: "Personal", shared: "Shared", catalog: "Catalog", builtIn: "Built-in" };
const tracking = ["Concentration", "Conditions", "Saving throws", "Timed", "Manual"];

function matches(rules: EffectRules, filter: string, search: string) {
  const tracks = !filter || (filter === "Concentration" && rules.concentration)
    || (filter === "Conditions" && rules.conditions?.length)
    || (filter === "Saving throws" && rules.saves?.length)
    || ((rules.duration?.kind ?? "manual") === "manual" ? "Manual" : "Timed") === filter;
  return tracks && (!search || rules.conditions?.some(condition => condition.name.includes(search)));
}

const getId = (effect: LibraryEffect) => effect.id;
const row = ({ preset, origin }: LibraryEffect) => (
  <>
    <span className={browser.rowName}><EffectIcon {...preset} />{preset.name}</span>
    <span className={browser.rowMeta}>
      <span className={styles.badge}>{origins[origin]}</span> {preset.category}
      {preset.concentration && " · Concentration"}
    </span>
  </>
);

type CampaignDraft = Extract<EffectWrite, { action: "campaigns" }>;
type Props = { viewer: ItemViewer; selectedId: number | null; onSelect: (id: number | null) => void };

export function EffectBrowser({ viewer, selectedId, onSelect }: Props) {
  const [search, setSearch] = useState("");
  const [origin, setOrigin] = useState("");
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useState<EffectDraft>();
  const [dialog, setDialog] = useState<"delete" | "reset" | CampaignDraft>();
  const [discarding, setDiscarding] = useState<"cancel" | "leave">();
  const campaignList = useCampaignList();
  const write = useEffectWrite(viewer);
  const detailState = useBrowserDetail({ selectedId, keepOpen: !!draft });
  const list = useEffects(viewer);
  const detailId = draft?.original?.id ?? selectedId;
  const detail = useEffectDetail(viewer, detailId);
  // A refresh after the viewer's own write keeps the rows on screen. Only the mount check must finish first.
  const loaded = list.isFetchedAfterMount && list.isSuccess;
  const listed = loaded && list.data.some(item => item.id === detailId);
  const selected = listed && detail.isFetchedAfterMount && detail.isSuccess && !detail.isFetching ? detail.data : undefined;
  const unavailable = detailId !== null && (detail.isError || list.isError || (loaded && !listed));
  const campaigns = typeof dialog === "object" ? dialog : undefined;
  // A transient refresh error offers retry. A different record or revoked access ends this selection.
  if (campaigns && (campaigns.id !== selectedId || detail.error instanceof EffectUnavailable
    || (loaded && !listed) || (selected && !selected.gm))) {
    setDialog(undefined);
  }
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return list.data?.filter(({ id, preset, origin: source }) => {
      if ((origin && source !== origin) || (id === selectedId && unavailable)) return false;
      const term = [preset.name, preset.category].some(value => value?.toLowerCase().includes(query)) ? "" : query;
      return matches(preset, filter, term) || preset.variants?.some(variant =>
        matches({ ...preset, ...variant.rules }, filter, variant.name.toLowerCase().includes(term) ? "" : term));
    }) ?? [];
  }, [list.data, origin, search, filter, selectedId, unavailable]);

  const edit = (next?: EffectDraft) => {
    write.reset();
    setDraft(next);
    setDialog(undefined);
  };
  const discard = (leave: boolean) => {
    setDiscarding(undefined);
    edit();
    if (leave) onSelect(null);
  };
  const cancel = (leave = false) => {
    if (write.isPending) return;
    if (campaigns || (draft && Object.keys(changedFields(draft.original?.preset ?? { name: "" }, draft.preset)).length)) {
      setDiscarding(leave ? "leave" : "cancel");
    } else discard(leave);
  };
  const submit = (command: EffectWrite) => {
    write.mutate(command, {
      onSuccess: result => {
        setDialog(undefined);
        setDraft(undefined);
        if (command.action === "create" || command.action === "duplicate") {
          setOrigin("");
          setFilter("");
          setSearch("");
          onSelect(result?.id ?? null);
        } else if (!result) onSelect(null);
      },
    });
  };
  const save = ({ original, preset }: EffectDraft) => {
    if (!original) return submit({ action: "create", input: preset });
    const patch = changedFields(original.preset, preset);
    if (!Object.keys(patch).length) return edit();
    submit({ action: "edit", id: original.id, input: {
      revision: original.revision, patch,
      ...(Object.keys(patch).some(isProtectedEffectField) && { sourceProjection: sourceProjection(original.preset) }),
    } });
  };
  const retry = () => {
    void list.refetch();
    if (detailId !== null) void detail.refetch();
  };
  const recovery = (
    <div role="alert" className={browser.status}>
      <p>{list.isError ? "Could not load effects." : "This effect is unavailable."}</p>
      <button type="button" className="btn" onClick={retry}>Try again</button>
      {detailId !== null && <button type="button" className="btn" disabled={write.isPending} onClick={() => cancel(true)}>Back to effects</button>}
    </div>
  );

  return (
    <>
      <BrowserLayout
        detailState={draft ? { ...detailState, close: () => cancel() } : detailState}
        detailLabel="Effect details"
        dialogTitle={draft ? "Effect editor" : selected?.preset.name ?? "Effect details"}
        hasSelection={!!draft || selectedId !== null}
        toolbar={
          <search className={styles.filters}>
            <input type="search" aria-label="Search effects" placeholder="Name, variant or condition"
              value={search} onChange={event => setSearch(event.target.value)} />
            <select aria-label="Tracking" value={filter} onChange={event => setFilter(event.target.value)}>
              <option value="">All tracking</option>
              {tracking.map(label => <option key={label}>{label}</option>)}
            </select>
            <select aria-label="Origin" value={origin} onChange={event => setOrigin(event.target.value)}>
              <option value="">All origins</option>
              {Object.entries(origins).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <Button className={editor.create} variant="primary" disabled={!!draft || write.isPending}
              onClick={() => edit({ preset: { name: "" } })}>New effect</Button>
          </search>
        }
        list={draft ? <p className={browser.status}>Save or cancel to return to the list.</p>
          : list.isError ? recovery : !loaded ? <p role="status">Loading effects…</p>
          : !rows.length ? <p className={browser.status}>{list.data.length ? "No matching effects." : "No effects yet."}</p>
            : <BrowserList items={rows} getId={getId} renderRow={row} label="Effects" idPrefix="effect-option"
                selectedId={selectedId} onSelect={(id, via) => { detailState.onRowSelected(id, via); onSelect(id); }}
                onActivate={detailState.open} />}
        detail={draft && (!draft.original || !unavailable) ? (
          <EffectEditor viewer={viewer} draft={draft} latest={selected} pending={write.isPending} error={write.error}
            update={setDraft} onCancel={() => cancel()} onSave={() => save(draft)} onResolve={edit} />
        ) : unavailable ? recovery
          : selectedId === null ? <p className={browser.status}>Select an effect to read its rules.</p>
          : selected ? <>
            <EffectActions effect={selected} viewer={viewer} pending={write.isPending} submit={submit}
              onEdit={() => edit({ original: selected, preset: selected.preset })}
              open={action => {
                write.reset();
                setDialog(action === "campaigns" ? {
                  action, id: selected.id,
                  input: { revision: selected.revision, campaignIds: selected.gm?.campaignIds ?? null },
                } : action);
              }} />
            {write.error && !campaigns && write.variables?.action !== "create" && write.variables?.id === selected.id
              && <p role="alert">{write.error.message}</p>}
            <EffectReader key={selected.id} effect={selected} />
          </> : <p role="status">Loading effect…</p>}
      />
      <ConfirmDialog isOpen={!!discarding} title="Discard changes?" message="Your unsaved effect changes will be lost."
        confirmLabel="Discard changes" danger onConfirm={() => discard(discarding === "leave")}
        onCancel={() => setDiscarding(undefined)} />
      {selected && (dialog === "delete" || dialog === "reset") && <ConfirmDialog isOpen danger
        title={dialog === "delete" ? "Delete effect?" : "Restore built-in?"}
        message={dialog === "delete" ? `Remove ${selected.preset.name} from your library and shares?`
          : `Replace all local changes to ${selected.preset.name} with the official version?`}
        confirmLabel={dialog === "delete" ? "Delete" : "Restore"}
        onConfirm={() => {
          setDialog(undefined);
          submit({ action: dialog, id: selected.id, input: { revision: selected.revision } });
        }} onCancel={() => setDialog(undefined)} />}
      {selected?.gm && campaigns && (
        selected.revision !== campaigns.input.revision || write.error instanceof EffectConflict
          ? <ConfirmDialog isOpen title="Campaign availability changed"
              message={<>
                Revision {selected.revision} is available in {selected.gm.campaignIds?.map(id =>
                  campaignList.find(campaign => campaign.id === id)?.name ?? `#${id}`).join(", ") ?? "every campaign"}.
                {" "}Reapply your selection for review before saving?
              </>}
              confirmLabel="Reapply my selection" cancelLabel="Discard selection"
              onConfirm={() => {
                write.reset();
                setDialog({ ...campaigns, input: { ...campaigns.input, revision: selected.revision } });
              }} onCancel={() => edit()} />
          : <CampaignsDialog name={selected.preset.name} initial={campaigns.input.campaignIds}
              pending={write.isPending} error={write.error}
              onSave={campaignIds => {
                const command = { ...campaigns, input: { ...campaigns.input, campaignIds } };
                setDialog(command);
                submit(command);
              }} onClose={() => { if (!write.isPending) edit(); }} />
      )}
    </>
  );
}

function EffectActions({ effect, viewer, pending, submit, onEdit, open }: {
  effect: LibraryEffect;
  viewer: ItemViewer;
  pending: boolean;
  submit: (command: EffectWrite) => void;
  onEdit: () => void;
  open: (action: "delete" | "reset" | "campaigns") => void;
}) {
  const { id, revision, origin, sharedHere } = effect;
  const personal = origin === "personal";
  const gm = viewer.isGm && (origin === "builtIn" || origin === "catalog") ? effect.gm : undefined;
  return <div className={editor.actions}>
    {(personal || gm) && <Button disabled={pending} variant="primary" onClick={onEdit}>Edit effect</Button>}
    <Button disabled={pending} onClick={() => submit({ action: "duplicate", id, input: { revision } })}>Make private copy</Button>
    {personal && viewer.campaignId !== null && <Button disabled={pending}
      onClick={() => submit({ action: "share", id, input: { revision, shared: !sharedHere } })}>
      {sharedHere ? "Stop sharing here" : "Share with campaign"}
    </Button>}
    {personal && <Button disabled={pending} onClick={() => open("delete")}>Delete</Button>}
    {gm && !pending && <>
      <ActionMenu floating label="Effect visibility" items={campaignVisibilityActions({
        gm, campaignId: viewer.campaignId, onCampaigns: () => open("campaigns"),
        change: change => submit({ action: "visibility", id, input: { revision, ...change } }),
      })} />
      {origin === "builtIn" && gm.locallyEdited && <Button onClick={() => open("reset")}>Restore built-in</Button>}
    </>}
  </div>;
}

const timing = ({ boundary, anchor }: EffectTiming) =>
  `${boundary} of ${typeof anchor === "string" ? anchor : `combatant #${anchor.instanceId}`} turn`;

function dc(value: EffectValue) {
  if (value.kind === "fixed") return value.value;
  if (value.kind === "manual") return "manual";
  const label = value.kind === "feature" ? value.key : value.kind === "sourceDC" ? "source DC" : "proficiency";
  return `${label} (fallback: ${value.fallback ?? "manual"})`;
}

export function EffectReader({ effect: { preset, origin, sourceLinks }, onNavigate }: { effect: LibraryEffect; onNavigate?: () => void }) {
  const [key, setKey] = useState("");
  const variant = preset.variants?.find(entry => entry.key === key);
  const rules = { ...preset, ...variant?.rules };
  const duration = rules.duration;
  return (
    <article className={styles.reader}>
      <header>
        <span className={styles.badge}>{origins[origin]}</span> {preset.category}
        <h2><EffectIcon {...preset} /> {preset.name}</h2>
      </header>
      {preset.description && <p>{preset.description}</p>}
      {!!preset.variants?.length && (
        <label>Variant <select value={key} onChange={event => setKey(event.target.value)}>
          <option value="">Base rules</option>
          {preset.variants.map(entry => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
        </select></label>
      )}
      <h3>Tracking</h3>
      <p>{!duration || duration.kind === "manual" ? "Manual duration"
        : `${duration.kind === "nextTurn" ? "Next turn" : `${duration.count} ${duration.kind}`} · ${timing(duration)}`}
        {rules.concentration && " · Concentration"}</p>
      {rules.conditions?.map(condition => <p key={condition.name}>{condition.name}
        {condition.dependsOn && ` while ${condition.dependsOn}`}</p>)}
      {rules.saves?.map((save, index) => (
        <p key={index}>{save.ability.toUpperCase()} save · DC {dc(save.dc)} · {timing(save)}.
          Success: {{ endRecipient: "end for target", endApplication: "end for everyone", manual: "manual" }[save.onSuccess]}.
          Failure: {save.onFailure}.</p>
      ))}
      {rules.reminders?.map(({ context, text }, index) => <p key={index}><strong>{context}</strong> · {text}</p>)}
      {rules.reference && <p>{rules.reference}</p>}
      {preset.sources?.map((source, index) => {
        const link = sourceLinks?.[index];
        const label = source.reference ?? source.candidateId;
        if (!link) return <p key={index}>{label}</p>;
        const view = link.kind === "entity" ? "&view=browse" : "";
        return <p key={index}><Link to={`/compendium?${link.kind}=${link.id}${view}`} onClick={onNavigate}>
          {source.reference ?? `Open ${link.kind} #${link.id}`}
        </Link></p>;
      })}
    </article>
  );
}
