import { useState } from "react";
import type { AttributionSummary, CombatantStatsRow } from "shared/DTO/combatStats.js";
import styles from "./CombatStatsSummary.module.css";

const HIGHLIGHTS = [
  { field: "damageDealt", label: "Top Damage" },
  { field: "damageTaken", label: "Most Damage Taken" },
  { field: "healingDone", label: "Top Healer" },
  { field: "timesDowned", label: "Most Downed" },
] as const;

const METRICS = [
  ["damageDealt", "Damage dealt"],
  ["overkillDamage", "Overkill"],
  ["biggestHit", "Biggest hit"],
  ["hitsLanded", "Hits landed"],
  ["finishingBlows", "Finishing blows"],
  ["damageTaken", "Damage taken"],
  ["tempHpAbsorbed", "Temp HP absorbed"],
  ["hitsTaken", "Hits taken"],
  ["healingDone", "Healing done"],
  ["overhealing", "Overhealing"],
  ["healingReceived", "Healing received"],
  ["tempHpGranted", "Temp HP granted"],
  ["revivesGiven", "Revives given"],
  ["timesDowned", "Times downed"],
  ["deathSavesPassed", "Death saves passed"],
  ["deathSavesFailed", "Death saves failed"],
  ["deaths", "Deaths"],
] as const;

type Metric = typeof METRICS[number][0];
type SortField = "name" | "role" | Metric | "encountersParticipated";

type CombatStatsSummaryProps = {
  combatants: readonly CombatantStatsRow[];
  attribution: AttributionSummary;
  onReviewUnattributed?: () => void;
};

function leaders(combatants: readonly CombatantStatsRow[], metric: Metric) {
  return combatants.filter((row) => row[metric] > 0).sort((a, b) => b[metric] - a[metric] || a.name.localeCompare(b.name));
}

function Leaderboard({ combatants, field, label }: {
  combatants: readonly CombatantStatsRow[];
  field: "damageDealt" | "damageTaken" | "healingDone";
  label: string;
}) {
  const rows = leaders(combatants, field).slice(0, 5);
  if (!rows.length) return null;
  return (
    <section className={styles.leaderboard}>
      <h3>{label}</h3>
      <ol className={styles.bars}>
        {rows.map((row) => (
          <li key={row.key}>
            <div className={styles.barLabel}><span>{row.name}</span><strong>{row[field]}</strong></div>
            <div className={styles.barTrack} aria-hidden="true">
              <div className={styles.barFill} data-metric={field} style={{ width: `${row[field] / rows[0][field] * 100}%` }} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function CombatStatsSummary({ combatants, attribution, onReviewUnattributed }: CombatStatsSummaryProps) {
  const [sort, setSort] = useState<{ field: SortField; descending: boolean }>({ field: "damageDealt", descending: true });
  const rows = [...combatants].sort((a, b) => {
    const left = a[sort.field];
    const right = b[sort.field];
    const order = typeof left === "string" && typeof right === "string"
      ? left.localeCompare(right)
      : Number(left ?? 0) - Number(right ?? 0);
    return (sort.descending ? -order : order) || a.name.localeCompare(b.name);
  });
  const showEncounterCount = combatants.some((row) => row.encountersParticipated !== undefined);
  const column = (field: SortField, label: string) => (
    <th
      key={field}
      scope="col"
      aria-sort={sort.field === field ? (sort.descending ? "descending" : "ascending") : undefined}
    >
      <button type="button" onClick={() => setSort({
        field,
        descending: sort.field === field ? !sort.descending : field !== "name" && field !== "role",
      })}>
        {label}{sort.field === field && <span aria-hidden="true">{sort.descending ? " ↓" : " ↑"}</span>}
      </button>
    </th>
  );

  return (
    <div className={styles.summary}>
      {combatants.length > 0 && (
        <>
          <dl className={styles.highlights} aria-label="Combat highlights">
            {HIGHLIGHTS.map(({ field, label }) => {
              const top = leaders(combatants, field)[0];
              return (
                <div className={styles.highlight} key={field}>
                  <dt>{label}</dt>
                  <dd>{top ? <><strong>{top[field]}</strong><span>{top.name}</span></> : "—"}</dd>
                </div>
              );
            })}
          </dl>
          <div className={styles.leaderboards}>
            <Leaderboard combatants={combatants} field="damageDealt" label="Effective damage dealt" />
            <Leaderboard combatants={combatants} field="damageTaken" label="Effective damage taken" />
            <Leaderboard combatants={combatants} field="healingDone" label="Effective healing done" />
          </div>
        </>
      )}
      <section className={styles.attribution} aria-label="Damage attribution">
        <div>
          <h3>Damage attribution</h3>
          {attribution.totalDamageEvents > 0 ? (
            <>
              <p>{Math.round(attribution.coveragePercent)}% covered · {attribution.unattributedDamageEvents} unattributed</p>
              <progress aria-label="Damage attribution coverage" max={100} value={attribution.coveragePercent} />
            </>
          ) : <p>No damage recorded.</p>}
        </div>
        {onReviewUnattributed && attribution.unattributedDamageEvents > 0 && (
          <button type="button" className="btn btn-secondary" onClick={onReviewUnattributed}>Review unattributed</button>
        )}
      </section>
      {rows.length > 0 && (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard-scrollable table
        <div className={styles.tableScroll} role="region" aria-label="Combatant statistics" tabIndex={0}>
          <table className={styles.table} aria-label="Combatant statistics">
            <thead>
              <tr>
                {column("name", "Combatant")}
                {column("role", "Role")}
                {showEncounterCount && column("encountersParticipated", "Encounters")}
                {METRICS.map(([field, label]) => column(field, label))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{row.name}</th>
                  <td>{row.role === "creature" ? "Creature" : row.role.toUpperCase()}</td>
                  {showEncounterCount && <td>{row.encountersParticipated ?? 0}</td>}
                  {METRICS.map(([field]) => <td key={field}>{row[field]}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
