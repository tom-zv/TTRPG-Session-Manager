import { useState } from "react";
import { Link } from "react-router-dom";
import { GiCrossedSwords } from "react-icons/gi";
import { encounterPaths } from "src/app/campaignSelection.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useCampaignStats } from "../../api/dnd5e/stats/hooks/useCampaignStats.js";
import { CombatStatsSummary } from "./CombatStatsSummary.js";
import styles from "./CampaignStatsView.module.css";

export function CampaignStatsView({ campaignId, isGm }: { campaignId: number; isGm: boolean }) {
  const [includeRunning, setIncludeRunning] = useState(false);
  const { data, isError, isFetching, refetch } = useCampaignStats(campaignId, isGm && includeRunning);

  return (
    <div className={styles.view}>
      {isGm && (
        <label className={styles.toggle}>
          <input type="checkbox" checked={includeRunning} onChange={(event) => setIncludeRunning(event.target.checked)} />
          Include active encounter
        </label>
      )}
      {isError ? (
        <div role="alert">
          <p>Could not load campaign statistics.</p>
          <button type="button" className="btn btn-secondary btn-sm" disabled={isFetching} onClick={() => void refetch()}>
            Try again
          </button>
        </div>
      ) : !data ? (
        <p role="status">Loading campaign statistics…</p>
      ) : data.encounterTimeline.length === 0 ? (
        <EmptyState icon={<GiCrossedSwords />} title="No completed encounters yet">
          <p>Campaign statistics appear after an encounter ends.</p>
        </EmptyState>
      ) : (
        <>
          <dl className={styles.totals}>
            <div><dt>Encounters completed</dt><dd>{data.encountersCompleted}</dd></div>
            <div><dt>Combat rounds</dt><dd>{data.totalRounds}</dd></div>
          </dl>
          <section className={styles.section}>
            <h2>Party statistics</h2>
            <CombatStatsSummary combatants={data.partyStats} attribution={data.attribution} />
          </section>
          <section className={styles.section}>
            <h2>Enemy summary</h2>
            <dl className={styles.totals}>
              <div><dt>Damage dealt</dt><dd>{data.enemySummary.totalDamageDealt}</dd></div>
              <div><dt>Damage taken</dt><dd>{data.enemySummary.totalDamageTaken}</dd></div>
              <div><dt>Enemies defeated</dt><dd>{data.enemySummary.totalKilled}</dd></div>
            </dl>
            {data.enemySummary.topThreats.length > 0 && (
              <>
                <h3>Top threats by damage dealt</h3>
                <ol className={styles.threats}>
                  {data.enemySummary.topThreats.map((row) => (
                    <li key={row.key}><span>{row.name}</span> <strong>{row.damageDealt}</strong></li>
                  ))}
                </ol>
              </>
            )}
          </section>
          <section className={styles.section}>
            <h2>Encounter timeline</h2>
            <div className={styles.tableScroll}>
              <table className={styles.timeline}>
                <caption className="visually-hidden">Campaign encounter statistics</caption>
                <thead>
                  <tr>
                    <th scope="col">Encounter</th>
                    <th scope="col">Created</th>
                    <th scope="col">Rounds</th>
                    <th scope="col">Party damage dealt</th>
                    <th scope="col">Party damage taken</th>
                    <th scope="col">Party downs</th>
                  </tr>
                </thead>
                <tbody>
                  {data.encounterTimeline.map((row) => (
                    <tr key={row.encounterId}>
                      <th scope="row">{isGm
                        ? <Link to={encounterPaths.encounter(campaignId, row.encounterId)}>{row.encounterName}</Link>
                        : row.encounterName}</th>
                      <td><time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleDateString()}</time></td>
                      <td>{row.totalRounds}</td>
                      <td>{row.partyDamageDealt}</td>
                      <td>{row.partyDamageTaken}</td>
                      <td>{row.partyDowns}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
