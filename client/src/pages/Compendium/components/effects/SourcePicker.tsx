import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FiX } from "react-icons/fi";
import { localEffectCandidate, type EffectSourceKind } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { Button } from "src/components/Button/Button.js";
import { useDebouncedValue } from "src/hooks/useDebouncedValue.js";
import DnD5eEntityApi from "src/pages/EncounterManager/api/dnd5e/entities/dnd5eEntityApi.js";
import { ItemApi } from "../../api/itemApi.js";
import { PcCatalogApi } from "../../api/pcCatalogApi.js";
import { SpellApi } from "../../api/spellApi.js";
import { canReadItems, type ItemViewer } from "../../api/query/itemKeys.js";
import { EFFECT_KEYS } from "../../api/query/useEffectQueries.js";
import { replaceAt } from "./effectDraft.js";
import { describeSource } from "./effectText.js";
import styles from "./EffectEditor.module.css";

const kinds = { spell: "Spell", item: "Item", option: "Character option", entity: "Entity" };
type Candidate = { id: number; name: string; source: string; concentration?: boolean };

async function searchSources(kind: EffectSourceKind, q: string, campaignId: number | null, signal: AbortSignal): Promise<Candidate[]> {
  const matches = (entry: Candidate) => entry.name.toLowerCase().includes(q.toLowerCase());
  switch (kind) {
    case "spell": return (await SpellApi.getIndex(campaignId, signal)).filter(matches).slice(0, 20);
    case "entity": return (await DnD5eEntityApi.getEntitySummaries(campaignId, signal))
      .map(({ templateId, name, source }) => ({ id: templateId, name, source })).filter(matches).slice(0, 20);
    case "item": return (await ItemApi.list({ q, limit: 20 }, campaignId, signal)).items;
    case "option": return (await PcCatalogApi.list({
      campaignId: campaignId ?? undefined, q, match: "name", limit: 20,
    }, signal))?.rows ?? [];
  }
}

/** A weapon mastery links a couple of hundred items. */
const FIRST_SOURCES = 6;

type Props = { viewer: ItemViewer; preset: EffectPreset; change: (patch: Partial<EffectPreset>) => void };

export function SourcePicker({ viewer, preset: { sources = [] }, change }: Props) {
  const [kind, setKind] = useState<EffectSourceKind>("spell");
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(false);
  const q = useDebouncedValue(search.trim(), 200);
  const results = useQuery({
    queryKey: [...EFFECT_KEYS.scope(viewer), "sources", kind, q],
    queryFn: ({ signal }) => searchSources(kind, q, viewer.campaignId, signal),
    enabled: canReadItems(viewer) && !!q && q === search.trim(),
    refetchOnMount: "always", staleTime: 0, retry: false,
  });

  const shown = all ? sources : sources.slice(0, FIRST_SOURCES);

  return <section className={styles.card}>
    <header>
      <h3>Linked sources</h3>
      <p>Records this effect belongs to. Whoever has a linked item, option or creature is offered it. A spell offers its own effect.</p>
    </header>
    {shown.length > 0 && <ul className={styles.entries}>
      {shown.map((link, i) => {
        const known = describeSource(link);
        const [, type, id] = link.candidateId.split(":");
        const local = link.candidateId.startsWith("local:") && Object.hasOwn(kinds, type)
          ? `${kinds[type as EffectSourceKind]} #${id}` : undefined;
        return <li key={i} className={styles.source}>
          <span title={link.candidateId}>
            {known?.name ?? local ?? link.candidateId}
            <small>{[known?.detail, link.disambiguator].filter(Boolean).join(" · ")}</small>
          </span>
          <label><span className="visually-hidden">Source reference</span>
            <input placeholder="Shown as (optional)" value={link.reference ?? ""} onChange={e => change({
              sources: replaceAt(sources, i, { ...link, reference: e.target.value || undefined }),
            })} /></label>
          <Button iconOnly size="sm" variant="danger-ghost" aria-label="Unlink source" title="Unlink source" icon={<FiX aria-hidden="true" />}
            onClick={() => change({ sources: sources.filter((_, index) => index !== i) })} />
        </li>;
      })}
    </ul>}
    {shown.length < sources.length && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {sources.length}</Button>}
    {!canReadItems(viewer) ? <p>Select a campaign to link Compendium records.</p> : <>
      <div className={styles.finder}>
        <label className={styles.field}>Source type<select value={kind} onChange={e => setKind(e.target.value as EffectSourceKind)}>
          {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className={styles.field}>Find source<input type="search" placeholder="Search by name" value={search}
          // Enter here looks for a source. It must not save the effect.
          onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}
          onChange={e => setSearch(e.target.value)} /></label>
      </div>
      {search.trim() && (q !== search.trim() || results.isFetching ? <p role="status">Finding sources…</p>
        : results.isError ? <p role="alert" className={styles.error}>{results.error.message}</p>
        : !results.data?.length ? <p>No matching sources.</p> : <ul className={styles.results}>{results.data.map(entry => {
          const candidateId = localEffectCandidate(kind, entry.id);
          if (sources.some(link => link.candidateId === candidateId)) return null;
          const reference = `${entry.name} (${entry.source})`;
          const link = (defaults: boolean) => {
            change({ sources: [...sources, { candidateId, reference }],
              ...(defaults && { concentration: entry.concentration }) });
            setSearch("");
          };
          return <li key={candidateId}>
            <strong>{reference}</strong>
            <Button size="sm" onClick={() => link(false)}>Link source</Button>
            {entry.concentration !== undefined && <Button size="sm" variant="ghost" onClick={() => link(true)}>
              Link and set concentration {entry.concentration ? "on" : "off"}
            </Button>}
          </li>;
        })}</ul>)}
    </>}
  </section>;
}
