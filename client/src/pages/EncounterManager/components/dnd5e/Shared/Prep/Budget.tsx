import { useState } from "react";
import { estimateEncounterBudget } from "shared/domain/encounters/dnd5e/combat/budget.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { usePrepTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import { Button } from "src/components/Button/Button.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { reserveNames, tellApart } from "../turnText.js";
import { DIFFICULTY_WORDS } from "./difficultyWords.js";
import { creatureNames, groupedNames } from "./groupedNames.js";
import styles from "./Budget.module.css";

const exclusions = { ally: "Allies", neutral: "Neutral", reserveParty: "Reserve party",
  nonPcParty: "Non-PC party", grave: "Grave" };
const xpText = (xp: number) => xp.toLocaleString("en-US");

/** The opening party's budget against each part of the fight, and against a temporary mix of enemies. */
export function Budget({ encounter, userId }: { encounter: DnD5eEncounter; userId: number }) {
  const { data, error, refetch } = usePrepTemplates(encounter.campaignId, userId);
  // Left out of the comparison only; it starts again with everyone when the panel is next opened.
  const [omitted, setOmitted] = useState<ReadonlySet<number>>(new Set());
  const failure = error && <p role="alert">{data ? "Budget may be out of date." : "Budget unavailable."} <Button size="sm" onClick={() => refetch()}>Retry</Button></p>;
  if (!data) return failure || <p>Loading budget…</p>;
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const { groups } = board.roster;
  const templates = new Map(data.map(t => [t.templateId, t]));
  const selected = new Set(board.entityStates.map(m => m.instanceId).filter(id => !omitted.has(id)));
  const { partyIds, missingLevelIds, knownBudget, opening, waves, combined, excluded, selected: mix } =
    estimateEncounterBudget(board.entityStates, templates, groups, selected);

  const members = new Map(encounter.entities.map(m => [m.instanceId, m]));
  const creatures = creatureNames(encounter.entities);
  const labels = (ids: number[]) => groupedNames(ids, creatures);
  // A copy number stays only while two enemies would otherwise read the same.
  const enemyIds = combined.enemies.map(enemy => enemy.instanceId);
  const sharing = (names: Map<number, string>, name: string) => enemyIds.filter(id => names.get(id) === name).length;
  const full = new Map(encounter.entities.map(m => [m.instanceId, memberLabel(m, true)]));
  const ownName = (id: number) => {
    const creature = creatures.get(id) ?? `#${id}`;
    if (sharing(creatures, creature) < 2) return creature;
    const label = full.get(id) ?? creature;
    return sharing(full, label) < 2 ? label : `${label} #${members.get(id)?.copyNumber ?? id}`;
  };
  const names = tellApart(enemyIds, ownName, id => `(${members.get(id)?.source})`);
  const enemyName = (id: number) => names.get(id) ?? ownName(id);
  // Two waves can carry one group name. They read as they do in Reserves.
  const waiting = reserveNames(board, encounter.entities);

  const partyLevels = partyIds.flatMap(id => templates.get(members.get(id)?.templateId ?? -1)?.pcLevel ?? []);
  const lowest = Math.min(...partyLevels);
  const highest = Math.max(...partyLevels);
  const party = !partyIds.length ? "No opening PCs" : [
    `${partyIds.length} opening ${partyIds.length === 1 ? "PC" : "PCs"}`,
    missingLevelIds.length ? "Partial budget" : lowest === highest ? `Level ${lowest}` : `Levels ${lowest}–${highest}`,
  ].join(" · ");
  const gaps = [
    combined.unknownXpIds.length > 0 && `Unknown XP: ${labels(combined.unknownXpIds)}`,
    missingLevelIds.length > 0 && `Missing level: ${labels(missingLevelIds)}`,
  ].filter(Boolean);
  const scale = Math.max(knownBudget.high, combined.knownXp, 1);
  const marks = [knownBudget.low, knownBudget.moderate, knownBudget.high].filter(mark => mark < scale);

  function row(label: string, { enemies, knownXp, unknownXpIds, difficulty }: typeof opening, part = false) {
    return <div key={label} role="group" aria-label={label} className={styles.estimate} data-part={part || undefined}>
      <div className={styles.compare}>
        <strong>{label}</strong>
        <span className={styles.value}>
          <span className={styles.xp}>{enemies.length ? `${xpText(knownXp)} XP${unknownXpIds.length ? " known" : ""}` : "No enemies"}</span>
          {enemies.length > 0 && <span className={styles.chip}>
            {difficulty ? <><i aria-hidden="true" />{DIFFICULTY_WORDS[difficulty]}</> : "Unrated"}
          </span>}
        </span>
      </div>
      {difficulty && <div className={styles.meter} aria-hidden="true">
        <em style={{ width: `${Math.min(100, 100 * knownXp / scale)}%` }} />
        {marks.map((mark, i) => <i key={i} style={{ left: `${100 * mark / scale}%` }} />)}
      </div>}
    </div>;
  }

  return <section aria-label="Advisory XP budget">
    {failure}
    <p className={styles.note}>{party} · Hidden enemies count</p>
    {partyIds.length > missingLevelIds.length && <p className={styles.legend}>
      <span>Low ≤ {xpText(knownBudget.low)}</span>
      <span>Moderate ≤ {xpText(knownBudget.moderate)}</span>
      <span>High ≤ {xpText(knownBudget.high)}</span>
    </p>}
    {gaps.length > 0 && <p className={styles.gaps}>{gaps.join(" · ")}</p>}
    {Object.entries(excluded).map(([key, ids]) => ids.length > 0 &&
      <p key={key} className={styles.note}>{exclusions[key as keyof typeof exclusions]} excluded · {labels(ids)}</p>)}
    {row("Opening", opening)}
    {waves.map(wave => row(`Reserve · ${groups.some(g => `group:${g.id}` === wave.slotId) && waiting.get(wave.slotId)
      || enemyName(wave.enemies[0].instanceId)}`, wave, true))}
    {row("Whole fight", combined, true)}
    {enemyIds.length > 0 && <>
      <div aria-live="polite" className={styles.selected}>{row(`Selected · ${mix.enemies.length}`, mix)}</div>
      <div className={styles.between}>
        <strong>Compare a different mix</strong>
        <button type="button" className={styles.link}
          onClick={() => setOmitted(new Set(mix.enemies.length ? enemyIds : []))}>
          {mix.enemies.length ? "Clear" : "Restore all"}
        </button>
      </div>
      {combined.enemies.map(({ instanceId: id, xp }) => {
        const member = members.get(id);
        const cue = [member?.hidden && "Hidden", member?.inReserve && "Reserve"].filter(Boolean).join(" · ");
        return <label key={id} className={styles.choice}>
          <input type="checkbox" checked={!omitted.has(id)} onChange={event => {
            const next = new Set(omitted);
            if (event.target.checked) next.delete(id); else next.add(id);
            setOmitted(next);
          }} />
          <span className={styles.name}>{enemyName(id)}</span>{" "}
          {cue && <><small>{cue}</small>{" "}</>}
          <span className={styles.right}>{xp === null ? "Unknown" : xpText(xp)} XP</span>
        </label>;
      })}
      <p className={styles.note}>Ticking an enemy changes Selected only. CR 0 may award 0 or 10 XP.</p>
    </>}
  </section>;
}
