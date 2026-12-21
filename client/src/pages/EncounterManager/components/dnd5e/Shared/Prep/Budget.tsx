import { useState } from "react";
import { estimateEncounterBudget } from "shared/domain/encounters/dnd5e/combat/budget.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { usePrepTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import { Button } from "src/components/Button/Button.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { groupedNames } from "./groupedNames.js";
import styles from "./Prep.module.css";

const exclusions = { ally: "Allies", neutral: "Neutral", reserveParty: "Reserve party",
  nonPcParty: "Non-PC party", grave: "Grave" };

export function Budget({ encounter, userId }: { encounter: DnD5eEncounter; userId: number }) {
  const { data, error, refetch } = usePrepTemplates(encounter.campaignId, userId);
  const [omitted, setOmitted] = useState<number[]>([]);
  const failure = error && <p role="alert">{data ? "Budget may be out of date." : "Budget unavailable."} <Button size="sm" onClick={() => refetch()}>Retry</Button></p>;
  if (!data) return failure || <p>Loading budget…</p>;
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const { groups } = board.roster;
  const names = new Map(encounter.entities.map(m => [m.instanceId, memberLabel(m, true)]));
  const labels = (ids: number[]) => groupedNames(ids, names);
  const selected = new Set(board.entityStates.map(m => m.instanceId).filter(id => !omitted.includes(id)));
  const budget = estimateEncounterBudget(board.entityStates, new Map(data.map(t => [t.templateId, t])), groups, selected);
  const { partyIds, missingLevelIds, knownBudget, opening, waves, combined, excluded } = budget;
  function result(title: string, estimate: typeof opening) {
    const { enemies, knownXp, unknownXpIds, difficulty } = estimate;
    return <p><strong>{title}</strong> · {enemies.length ? <>
      {knownXp} XP{unknownXpIds.length > 0 && <> known · Unknown XP for {labels(unknownXpIds)}</>}
      {" · "}{difficulty === "aboveHigh" ? "above high" : difficulty ?? "unrated"}
    </> : "No enemies"}</p>;
  }
  function options(estimate: typeof opening) {
    return <div className={styles.row}>{estimate.enemies.map(({ instanceId: id, xp }) =>
      <label key={id}><input type="checkbox" checked={selected.has(id)} onChange={event =>
        setOmitted(event.target.checked ? omitted.filter(value => value !== id) : [...omitted, id])} />
        {names.get(id)} #{id} · {xp ?? "unknown"} XP</label>)}</div>;
  }
  return <section className={styles.card} aria-label="Advisory XP budget">
    {failure}
    <strong>Advisory XP budget · Opening party</strong>
    {partyIds.length ? <p>{labels(partyIds)} · {missingLevelIds.length > 0 && "Partial budget · "}
      Low {knownBudget.low} · Moderate {knownBudget.moderate} · High {knownBudget.high}</p> : <p>No opening party</p>}
    {!!missingLevelIds.length && <p>Missing levels for {labels(missingLevelIds)}</p>}
    {Object.entries(excluded).map(([key, ids]) => ids.length > 0 &&
      <small key={key}>{exclusions[key as keyof typeof exclusions]} excluded · {labels(ids)}</small>)}
    {result("Whole fight", combined)}
    <div aria-live="polite" className={styles.selected}>{result("Selected", budget.selected)}</div>
    <small>Include enemies in Selected only. Hidden enemies count. CR 0 may award 0 or 10 XP.</small>
    {result("Opening", opening)}
    {options(opening)}
    {waves.map((wave, i) => <div key={wave.slotId}>
      {result(`Wave ${i + 1} · ${groups.find(g => `group:${g.id}` === wave.slotId)?.name ?? labels(wave.enemies.map(e => e.instanceId))}`, wave)}
      {options(wave)}
    </div>)}
  </section>;
}
