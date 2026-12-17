import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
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

type Props = { viewer: ItemViewer; preset: EffectPreset; change: (patch: Partial<EffectPreset>) => void };

export function SourcePicker({ viewer, preset: { sources = [] }, change }: Props) {
  const [kind, setKind] = useState<EffectSourceKind>("spell");
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim(), 200);
  const results = useQuery({
    queryKey: [...EFFECT_KEYS.scope(viewer), "sources", kind, q],
    queryFn: ({ signal }) => searchSources(kind, q, viewer.campaignId, signal),
    enabled: canReadItems(viewer) && !!q && q === search.trim(),
    refetchOnMount: "always", staleTime: 0, retry: false,
  });

  return <fieldset>
    <legend>Linked sources</legend>
    {sources.map((link, i) => <div className={styles.group} key={i}>
      <span>{link.candidateId} {link.disambiguator}</span>
      <label>Source reference<input value={link.reference ?? ""} onChange={e => change({
        sources: replaceAt(sources, i, { ...link, reference: e.target.value || undefined }),
      })} /></label>
      <Button onClick={() => change({ sources: sources.filter((_, index) => index !== i) })}>Unlink source</Button>
    </div>)}
    {!canReadItems(viewer) ? <p>Select a campaign to link Compendium records.</p> : <>
      <div className={styles.grid}>
        <label>Source type<select value={kind} onChange={e => setKind(e.target.value as EffectSourceKind)}>
          {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Find source<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
      </div>
      {search.trim() && (q !== search.trim() || results.isFetching ? <p role="status">Finding sources…</p>
        : results.isError ? <p role="alert">{results.error.message}</p>
        : !results.data?.length ? <p>No matching sources.</p> : results.data.map(entry => {
          const candidateId = localEffectCandidate(kind, entry.id);
          if (sources.some(link => link.candidateId === candidateId)) return null;
          const reference = `${entry.name} (${entry.source})`;
          const link = (defaults: boolean) => {
            change({ sources: [...sources, { candidateId, reference }],
              ...(defaults && { concentration: entry.concentration }) });
            setSearch("");
          };
          return <div key={candidateId} className={styles.group}>
            <strong>{reference} · #{entry.id}</strong>
            <div className={styles.actions}>
              <Button onClick={() => link(false)}>Link source</Button>
              {entry.concentration !== undefined && <Button onClick={() => link(true)}>
                Link and set concentration {entry.concentration ? "on" : "off"}
              </Button>}
            </div>
          </div>;
        }))}
    </>}
  </fieldset>;
}
