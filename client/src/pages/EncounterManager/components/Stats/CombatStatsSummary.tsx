import { useState, type CSSProperties, type ReactNode } from "react";
import { FiArrowDown, FiArrowRight, FiArrowUp, FiChevronRight } from "react-icons/fi";
import { LuPawPrint, LuShield, LuUser } from "react-icons/lu";
import type { AttributionSummary, CombatantStatsRow, CombatSide } from "shared/DTO/combatStats.js";
import { Button } from "src/components/Button/Button.js";
import { StatsBlank } from "./StatsFrame.js";
import styles from "./CombatStatsSummary.module.css";

const FAMILIES = [
  ["Offense", "var(--enc-blue)", [
    ["damageDealt", "Damage dealt"], ["biggestHit", "Biggest hit"], ["hitsLanded", "Hits landed"],
    ["overkillDamage", "Overkill"], ["finishingBlows", "Finishing blows"],
  ]],
  ["Survival", "var(--enc-red)", [
    ["damageTaken", "Damage taken"], ["hitsTaken", "Hits taken"], ["tempHpAbsorbed", "Temp HP absorbed"], ["timesDowned", "Times downed"],
    ["deaths", "Deaths"], ["deathSavesPassed", "Death saves passed"], ["deathSavesFailed", "Death saves failed"],
  ]],
  ["Support", "var(--enc-green)", [
    ["healingDone", "Healing done"], ["overhealing", "Overhealing"], ["healingReceived", "Healing received"],
    ["tempHpGranted", "Temp HP granted"], ["revivesGiven", "Revives given"],
  ]],
] as const;

export type Metric = typeof FAMILIES[number][2][number][0];
type Entry = readonly [Metric, string];
const entries = FAMILIES.flatMap(([, , metrics]): readonly Entry[] => metrics);
export const labelFor = (metric: Metric) => entries.find(([field]) => field === metric)?.[1] ?? metric;
const familyOf = (metric: Metric) => FAMILIES.find(([, , metrics]) => metrics.some(([field]) => field === metric)) ?? FAMILIES[0];

const PRIMARY: Metric[] = ["damageDealt", "damageTaken", "healingDone"];
const SECTIONS: readonly (readonly [CombatSide, string])[] =
  [["party", "PCs"], ["ally", "Allies"], ["neutral", "Neutral"], ["enemy", "Enemies"], ["unknown", "Side unknown"]];
const ROLES = { pc: "PC", npc: "NPC", creature: "Creature" };

function Seal({ role }: { role: CombatantStatsRow["role"] }) {
  return <span className={styles.seal}>{role === "pc" ? <LuShield aria-hidden /> : role === "creature" ? <LuPawPrint aria-hidden /> : <LuUser aria-hidden />}</span>;
}

type Trace = (row: CombatantStatsRow, metric: Metric, from: HTMLElement) => void;

type CombatStatsSummaryProps = {
  combatants: readonly CombatantStatsRow[];
  attribution: AttributionSummary;
  /** Opens the log on what made up one figure. Without it the figures are plain. */
  onTrace?: Trace;
  /** How many log entries made up a figure. */
  countEntries?: (row: CombatantStatsRow, metric: Metric) => number;
  /** GM only. */
  onReviewUnattributed?: () => void;
  /** A player is told who is a PC and nothing else about what someone is: a disguised creature's kind is withheld,
   * and it would be the one left without one. */
  playerView?: boolean;
  /** More about the compared measure, such as the campaign's figures by fight. */
  detail?: (row: CombatantStatsRow, metric: Metric) => ReactNode;
};

/** A figure that opens its log entries. A zero has none, so it stays text. */
function Figure({ row, metric, onTrace }: { row: CombatantStatsRow; metric: Metric; onTrace?: Trace }) {
  // Nobody was named, so nothing can be said about what an unknown member took.
  if (row.key.endsWith(":unknown") && row.instanceId === null && ["damageTaken", "healingReceived"].includes(metric)) return "—";
  if (!onTrace || !row[metric]) return row[metric];
  return <button type="button" className={styles.figure} aria-label={`View ${row.name} · ${labelFor(metric)} in log`}
    title="View in log" onClick={event => onTrace(row, metric, event.currentTarget)}>{row[metric]}</button>;
}

function Detail({ row, metric, onTrace, countEntries, detail }: Pick<CombatStatsSummaryProps, "onTrace" | "countEntries" | "detail"> & {
  row: CombatantStatsRow; metric: Metric;
}) {
  const count = countEntries?.(row, metric);
  return <div className={styles.detail}>
    <div className={styles.score}>
      <div><strong>{row.name} · {labelFor(metric)} · {row[metric]}</strong>
        {count !== undefined && <small>{!count ? "No contributing entries" : metric === "biggestHit" && count > 1 ? "Tied for the biggest hit"
          : `${count} contributing ${count === 1 ? "entry" : "entries"}`}</small>}</div>
      {onTrace && row[metric] > 0 && <Button size="sm" className={styles.trace} aria-label={`View all ${row.name} · ${labelFor(metric)} in log`}
        onClick={event => onTrace(row, metric, event.currentTarget)}>View in log<FiArrowRight aria-hidden /></Button>}
    </div>
    {detail?.(row, metric)}
    <div className={styles.families}>{FAMILIES.map(([family, , metrics]) => <section key={family}>
      <h4>{family}</h4>
      <dl>{metrics.map(([field, label]) => <div key={field} data-compared={field === metric || undefined} data-zero={!row[field] || undefined}>
        <dt>{label}</dt><dd><Figure row={row} metric={field} onTrace={onTrace} /></dd>
      </div>)}</dl>
    </section>)}</div>
  </div>;
}

/** One comparison in place of leaderboards: PCs first, sorted inside each side, a figure away from its log entries. */
export function CombatStatsSummary({ combatants, attribution, onReviewUnattributed, playerView, ...rest }: CombatStatsSummaryProps) {
  const [metric, setMetric] = useState<Metric>("damageDealt");
  const [byName, setByName] = useState(false);
  const [ascending, setAscending] = useState(false);
  const [closed, setClosed] = useState<ReadonlySet<CombatSide>>(new Set(["ally", "neutral", "enemy", "unknown"]));
  const [open, setOpen] = useState<string>();
  if (!combatants.length) return <StatsBlank title="No statistics recorded">No combat events were recorded for this fight.</StatsBlank>;

  const primary = PRIMARY.includes(metric);
  const fields = primary ? PRIMARY : [metric, "damageTaken" as const, "healingDone" as const];
  const highest = fields.map(field => combatants.reduce((max, row) => Math.max(max, row[field]), 0));
  // The three main measures are all HP, so their bars share a scale.
  const scale = fields.map((_, i) => (primary ? Math.max(...highest) : highest[i]) || 1);
  const order = (a: CombatantStatsRow, b: CombatantStatsRow) =>
    (ascending ? 1 : -1) * (byName ? a.name.localeCompare(b.name) : a[metric] - b[metric]) || a.name.localeCompare(b.name);
  const sort = (field: Metric | "name") => {
    const same = field === "name" ? byName : !byName && field === metric;
    setAscending(same ? !ascending : field === "name");
    setByName(field === "name");
    if (field !== "name") setMetric(field);
  };
  const head = (field: Metric | "name") => {
    const active = field === "name" ? byName : !byName && field === metric;
    return <th key={field} scope="col" data-compared={field === metric || undefined} aria-sort={active ? ascending ? "ascending" : "descending" : undefined}>
      <button type="button" onClick={() => sort(field)}>{field === "name" ? "Combatant" : labelFor(field)}
        {active && (ascending ? <FiArrowUp aria-hidden /> : <FiArrowDown aria-hidden />)}</button></th>;
  };
  const missing = attribution.unattributedDamageEvents;

  return <div className={styles.summary}>
    <div className={styles.tools}>
      {onReviewUnattributed && missing > 0
        ? <button type="button" className={styles.missing} onClick={onReviewUnattributed}>{missing} unattributed {missing === 1 ? "hit" : "hits"}<FiChevronRight aria-hidden /></button>
        : <span className={styles.hint}>Sorted within each group</span>}
      <label>Compare<select value={metric} onChange={event => {
        setMetric(event.target.value as Metric);
        setByName(false);
        setAscending(false);
      }}>{FAMILIES.map(([family, , metrics]) => <optgroup key={family} label={family}>
        {metrics.map(([field, label]) => <option key={field} value={field}>{label}</option>)}</optgroup>)}</select></label>
    </div>
    <table className={styles.table} aria-label="Combatant statistics">
      <colgroup><col /><col /><col /><col /></colgroup>
      <thead><tr>{head("name")}{fields.map(head)}</tr></thead>
      {SECTIONS.map(([side, label]) => {
        const rows = combatants.filter(row => row.side === side).sort(order);
        if (!rows.length) return null;
        const shown = !closed.has(side);
        return <tbody key={side} data-side={side}>
          <tr className={styles.band}><th scope="rowgroup" colSpan={4}>
            <button type="button" aria-expanded={shown} onClick={() => {
              const next = new Set(closed);
              if (!next.delete(side)) next.add(side);
              setClosed(next);
            }}><Seal role={side === "party" ? "pc" : side === "enemy" ? "creature" : "npc"} />{label}<small>{rows.length}</small><FiChevronRight aria-hidden /></button>
          </th></tr>
          {shown && rows.map(row => <Rows key={row.key} row={row} {...{ fields, scale, metric, playerView }} open={open === row.key}
            toggle={() => setOpen(open === row.key ? undefined : row.key)} {...rest} />)}
        </tbody>;
      })}
    </table>
    <p className={styles.foot}>Damage and healing count actual HP lost or restored.</p>
  </div>;
}

function Rows({ row, fields, scale, metric, open, toggle, playerView, onTrace, countEntries, detail }: Omit<CombatStatsSummaryProps, "combatants" | "attribution" | "onReviewUnattributed"> & {
  row: CombatantStatsRow; fields: readonly Metric[]; scale: readonly number[]; metric: Metric; open: boolean; toggle: () => void;
}) {
  const fights = row.encountersParticipated;
  const role = playerView && !row.members && row.role !== "pc" ? null : row.role;
  const about = [row.members ? "Group" : role ? ROLES[role] : playerView ? "" : "—",
    fights !== undefined && `${fights} ${fights === 1 ? "fight" : "fights"}`].filter(Boolean).join(" · ");
  return <>
    <tr className={styles.row} data-open={open || undefined}>
      <th scope="row"><button type="button" aria-expanded={open} onClick={toggle}>
        <FiChevronRight aria-hidden /><Seal role={role} />
        <span>{row.name} <small>{about}</small></span>
      </button></th>
      {fields.map((field, i) => <td key={field} data-compared={field === metric || undefined} data-zero={!row[field] || undefined}>
        <div style={{ "--tone": familyOf(field)[1] } as CSSProperties}>
          <span className={styles.track} aria-hidden><i style={{ width: `${100 * row[field] / (scale[i] ?? 1)}%` }} /></span><b>{row[field]}</b>
        </div></td>)}
    </tr>
    {open && row.members?.map(member => <tr key={member.key} className={styles.member}>
      <th scope="row">{member.name}</th>
      {fields.map(field => <td key={field} data-compared={field === metric || undefined}><Figure row={member} metric={field} onTrace={onTrace} /></td>)}
    </tr>)}
    {open && <tr><td colSpan={4} className={styles.open}><Detail {...{ row, metric, onTrace, countEntries, detail }} /></td></tr>}
  </>;
}
