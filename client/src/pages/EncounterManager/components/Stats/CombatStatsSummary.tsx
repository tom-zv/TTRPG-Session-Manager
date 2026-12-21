import { useState, type ReactNode } from "react";
import type { AttributionSummary, CombatantStatsRow } from "shared/DTO/combatStats.js";
import styles from "./CombatStatsSummary.module.css";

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

export type Metric = typeof METRICS[number][0];
const PRIMARY: Metric[] = ["damageDealt", "damageTaken", "healingDone"];
const SECTIONS = [["party", "PCs"], ["ally", "Allies"], ["neutral", "Neutral"], ["enemy", "Enemies"], ["unknown", "Side unknown"]] as const;
export const labelFor = (metric: Metric) => METRICS.find(([field]) => metric === field)?.[1];
const options = () => METRICS.map(([field, label]) => <option key={field} value={field}>{label}</option>);

type CombatStatsSummaryProps = {
  combatants: readonly CombatantStatsRow[];
  attribution: AttributionSummary;
  onReviewUnattributed?: () => void;
  detail?: (row: CombatantStatsRow, metric: Metric) => ReactNode;
};

function ComparisonRow({ row, fields, maxima, metric, detail, hidden }: {
  row: CombatantStatsRow;
  fields: Metric[];
  maxima: number[];
  metric: Metric;
  detail: CombatStatsSummaryProps["detail"];
  hidden: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <tr hidden={hidden}>
      <th scope="row">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {row.name} <small>{row.role?.toUpperCase() ?? "—"}</small>
          {row.encountersParticipated !== undefined && <small> · {row.encountersParticipated} fights</small>}
        </button>
      </th>
      {fields.map((field, i) => <td key={field} className={metric === field ? styles.selected : undefined}>
        {row[field]}
        <span aria-hidden="true" className={styles.bar} style={{ width: (100 * row[field] / (maxima[i] || 1)) + "%" }} />
      </td>)}
    </tr>
    {open && <tr hidden={hidden}><td colSpan={fields.length + 1}>
      {detail?.(row, metric)}
      <dl className={styles.metrics}>{METRICS.map(([field, label]) =>
        <div key={field}><dt>{label}</dt><dd>{row[field]}</dd></div>)}</dl>
      {row.members?.map(member => <div key={member.key}>
        <strong>{member.name}</strong> · {labelFor(metric)} {member[metric]} {detail?.(member, metric)}
      </div>)}
    </td></tr>}
  </>;
}

export function CombatStatsSummary({ combatants, attribution, onReviewUnattributed, detail }: CombatStatsSummaryProps) {
  const [metric, setMetric] = useState<Metric>("damageDealt");
  const [sort, setSort] = useState<Metric | "name">("damageDealt");
  const [ascending, setAscending] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const fields = PRIMARY.includes(metric) ? PRIMARY : [...PRIMARY, metric];
  const maxima = fields.map(field => combatants.reduce((max, row) => Math.max(max, row[field]), 0));
  const order = (a: CombatantStatsRow, b: CombatantStatsRow) =>
    (ascending ? 1 : -1) * (sort === "name" ? a.name.localeCompare(b.name) : a[sort] - b[sort]) || a.name.localeCompare(b.name);

  return (
    <div className={styles.summary}>
      {!!combatants.length && <>
        <div className={styles.controls}>
          <label>Compare <select value={metric} onChange={event => {
            const field = event.target.value as Metric;
            setMetric(field);
            setSort(field);
            setAscending(false);
          }}>{options()}</select></label>
          <label>Sort by <select value={sort} onChange={event => {
            setSort(event.target.value as Metric | "name");
            setAscending(event.target.value === "name");
          }}><option value="name">Name</option>{options()}</select></label>
          <button type="button" className="btn btn-secondary" onClick={() => setAscending(!ascending)}>
            {ascending ? "Ascending ↑" : "Descending ↓"}
          </button>
        </div>
        <table className={styles.table} aria-label="Combatant statistics">
          <thead><tr><th scope="col">Combatant</th>
            {fields.map(field => <th key={field} scope="col" className={field === metric ? styles.selected : undefined}>{labelFor(field)}</th>)}
          </tr></thead>
          {SECTIONS.map(([side, label]) => {
            const rows = combatants.filter(row => row.side === side).sort(order);
            if (!rows.length) return null;
            return <tbody key={side}>
              <tr><th scope="rowgroup" colSpan={fields.length + 1}>
                <button type="button" aria-expanded={!closed.has(side)} onClick={() => {
                  const next = new Set(closed);
                  if (!next.delete(side)) next.add(side);
                  setClosed(next);
                }}>{closed.has(side) ? "▸" : "▾"} {label} · {rows.length}</button>
              </th></tr>
              {rows.map(row => <ComparisonRow key={row.key} row={row} fields={fields} maxima={maxima}
                metric={metric} detail={detail} hidden={closed.has(side)} />)}
            </tbody>;
          })}
        </table>
      </>}
      {!combatants.length && <p>No combatant results recorded.</p>}
      {attribution.totalDamageEvents ? <div>
        {Math.round(attribution.coveragePercent)}% attributed · {attribution.unattributedDamageEvents} unattributed
        {onReviewUnattributed && attribution.unattributedDamageEvents > 0 &&
          <button type="button" className="btn btn-secondary" onClick={onReviewUnattributed}>Review unattributed</button>}
      </div> : <p>No damage recorded.</p>}
    </div>
  );
}
