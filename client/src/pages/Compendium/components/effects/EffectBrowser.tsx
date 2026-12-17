import { useMemo, useState } from "react";
import type { LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectRules, EffectTiming, EffectValue } from "shared/DTO/effects/types.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useEffectDetail, useEffects } from "../../api/query/useEffectQueries.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import { BrowserList } from "../browser/BrowserList.js";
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
    <span className={browser.rowName}>{preset.name}</span>
    <span className={browser.rowMeta}>
      <span className={styles.badge}>{origins[origin]}</span> {preset.category}
      {preset.concentration && " · Concentration"}
    </span>
  </>
);

type Props = { viewer: ItemViewer; selectedId: number | null; onSelect: (id: number | null) => void };

export function EffectBrowser({ viewer, selectedId, onSelect }: Props) {
  const [search, setSearch] = useState("");
  const [origin, setOrigin] = useState("");
  const [filter, setFilter] = useState("");
  const detailState = useBrowserDetail({ selectedId });
  const list = useEffects(viewer);
  const detail = useEffectDetail(viewer, selectedId);
  const loaded = list.isFetchedAfterMount && list.isSuccess && !list.isFetching;
  const selected = loaded && detail.isFetchedAfterMount && detail.isSuccess && !detail.isFetching
    && list.data.some(item => item.id === selectedId) ? detail.data : undefined;
  const unavailable = selectedId !== null && (detail.isError || list.isError
    || (loaded && !list.data.some(item => item.id === selectedId)));
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return list.data?.filter(({ id, preset, origin: source }) => {
      if ((origin && source !== origin) || (id === selectedId && unavailable)) return false;
      const term = [preset.name, preset.category].some(value => value?.toLowerCase().includes(query)) ? "" : query;
      return matches(preset, filter, term) || preset.variants?.some(variant =>
        matches({ ...preset, ...variant.rules }, filter, variant.name.toLowerCase().includes(term) ? "" : term));
    }) ?? [];
  }, [list.data, origin, search, filter, selectedId, unavailable]);

  const retry = () => {
    void list.refetch();
    if (selectedId !== null) void detail.refetch();
  };
  const recovery = (
    <div role="alert" className={browser.status}>
      <p>{list.isError ? "Could not load effects." : "This effect is unavailable."}</p>
      <button type="button" className="btn" onClick={retry}>Try again</button>
      {selectedId !== null && <button type="button" className="btn" onClick={() => onSelect(null)}>Back to effects</button>}
    </div>
  );

  return (
    <BrowserLayout
      detailState={detailState}
      detailLabel="Effect details"
      dialogTitle={selected?.preset.name ?? "Effect details"}
      hasSelection={selectedId !== null}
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
        </search>
      }
      list={list.isError ? recovery : !loaded ? <p role="status">Loading effects…</p>
        : !rows.length ? <p className={browser.status}>{list.data.length ? "No matching effects." : "No effects yet."}</p>
          : <BrowserList items={rows} getId={getId} renderRow={row} label="Effects" idPrefix="effect-option"
              selectedId={selectedId} onSelect={(id, via) => { detailState.onRowSelected(id, via); onSelect(id); }}
              onActivate={detailState.open} />}
      detail={selectedId === null ? <p className={browser.status}>Select an effect to read its rules.</p>
        : unavailable ? recovery : selected ? <EffectReader key={selected.id} effect={selected} />
          : <p role="status">Loading effect…</p>}
    />
  );
}

const timing = ({ boundary, anchor }: EffectTiming) =>
  `${boundary} of ${typeof anchor === "string" ? anchor : `combatant #${anchor.instanceId}`} turn`;

function dc(value: EffectValue) {
  if (value.kind === "fixed") return value.value;
  if (value.kind === "manual") return "manual";
  const label = value.kind === "feature" ? value.key : value.kind === "sourceDC" ? "source DC" : "proficiency";
  return `${label} (fallback: ${value.fallback ?? "manual"})`;
}

function EffectReader({ effect: { preset, origin } }: { effect: LibraryEffect }) {
  const [key, setKey] = useState("");
  const variant = preset.variants?.find(entry => entry.key === key);
  const rules = { ...preset, ...variant?.rules };
  const duration = rules.duration;
  return (
    <article className={styles.reader}>
      <header>
        <span className={styles.badge}>{origins[origin]}</span> {preset.category}
        <h2>{preset.name}</h2>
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
      {preset.sources?.map((source, index) => source.reference && <p key={index}>{source.reference}</p>)}
    </article>
  );
}
