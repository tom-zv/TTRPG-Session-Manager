import { useState } from "react";
import { Link } from "react-router-dom";
import { encounterPaths } from "src/app/campaignSelection.js";
import { useCampaignStats } from "../../api/dnd5e/stats/hooks/useCampaignStats.js";
import { formatEndDate } from "../shared/endDate.js";
import { CombatStatsSummary, labelFor } from "./CombatStatsSummary.js";
import { EncounterStatsModal, type Trace } from "./EncounterStatsModal.js";
import type { CampaignCombatStats } from "shared/DTO/combatStats.js";
import styles from "./CampaignStatsView.module.css";

type Fight = CampaignCombatStats["encounterTimeline"][number];

function when(fight: Fight) {
  return fight.phase === "running" ? "Running" : formatEndDate(fight.endedAt) ?? "Ended";
}

export function CampaignStatsView({ campaignId, isGm }: { campaignId: number; isGm: boolean }) {
  const [includeRunning, setIncludeRunning] = useState(false);
  const [fights, setFights] = useState(false);
  const [log, setLog] = useState<{ fight: Fight; trace: Trace }>();
  const { data, isError, isFetching, refetch, isFetchedAfterMount } = useCampaignStats(campaignId, isGm && includeRunning);
  const timeline = [...data?.encounterTimeline ?? []].sort((a, b) =>
    (b.endedAt ?? "").localeCompare(a.endedAt ?? "") || b.encounterId - a.encounterId);
  const missing = log && !timeline.some(row => row.encounterId === log.fight.encounterId &&
    row.runId === log.fight.runId && row.phase === log.fight.phase);
  if (missing) setLog(undefined);

  return (
    <div className={styles.view}>
      {isGm && (
        <label className={styles.toggle}>
          <input type="checkbox" checked={includeRunning} onChange={event => setIncludeRunning(event.target.checked)} />
          Include all running fights
        </label>
      )}
      {isError ? (
        <div role="alert">
          <p>Could not load campaign statistics.</p>
          <button type="button" className="btn btn-secondary btn-sm" disabled={isFetching} onClick={() => void refetch()}>
            Try again
          </button>
        </div>
      ) : !data || !isFetchedAfterMount ? (
        <p role="status">Loading campaign statistics…</p>
      ) : !timeline.length ? (
        <p>No completed encounters yet</p>
      ) : (
        <>
          <dl className={styles.totals}>
            <div><dt>Completed fights</dt><dd>{data.encountersCompleted}</dd></div>
            {data.includesRunning && <div><dt>Running</dt><dd>{timeline.length - data.encountersCompleted}</dd></div>}
            <div><dt>Combat rounds</dt><dd>{data.totalRounds}</dd></div>
          </dl>
          <div className={styles.tabs}>
            <button type="button" className="btn btn-secondary" aria-pressed={!fights} onClick={() => setFights(false)}>Totals</button>
            <button type="button" className="btn btn-secondary" aria-pressed={fights} onClick={() => setFights(true)}>Fights</button>
          </div>
          <div hidden={fights}>
            <CombatStatsSummary combatants={data.combatants} attribution={data.attribution} playerView={!isGm} detail={(row, metric) =>
              <div className={styles.breakdown}>
                <strong>{labelFor(metric)} by fight</strong>
                {timeline.map(fight => {
                  const part = fight.combatants.find(entry => entry.key === row.key);
                  if (!part || (metric === "biggestHit" && part[metric] !== row[metric])) return null;
                  const title = `${fight.encounterName} #${fight.encounterId} · ${when(fight)} · ${part[metric]}`;
                  return part[metric] > 0 ? <button key={fight.encounterId} type="button" className="btn btn-secondary"
                    onClick={() => setLog({ fight, trace: { key: row.key, name: row.name, metric, campaignMaximum: row.biggestHit } })}>
                    {title} · View in log
                  </button> : <span key={fight.encounterId}>{title}</span>;
                })}
              </div>} />
          </div>
          {fights && <ul className={styles.fights}>
            {timeline.map(fight => <li key={fight.encounterId}>
              <Link to={encounterPaths.encounter(campaignId, fight.encounterId) +
                (isGm ? "" : "?run=" + encodeURIComponent(fight.runId ?? ""))}>{fight.encounterName}</Link>
              <span>#{fight.encounterId} · {when(fight)} · {fight.totalRounds} rounds</span>
              <span>Party · {fight.partyDamageDealt} dealt · {fight.partyDamageTaken} taken · {fight.partyDowns} downs</span>
            </li>)}
          </ul>}
          {log && !missing && <EncounterStatsModal system="dnd5e" campaignId={campaignId} encounterId={log.fight.encounterId}
            expectedRun={log.fight.runId} initialTrace={log.trace} isGm={isGm} combatants={[]}
            onClose={() => { setLog(undefined); void refetch(); }} />}
        </>
      )}
    </div>
  );
}
