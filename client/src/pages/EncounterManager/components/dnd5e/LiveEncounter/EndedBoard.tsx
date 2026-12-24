import type { ReactNode } from "react";
import { FiLock } from "react-icons/fi";
import { useEncounterHistory } from "src/api/query/useCampaignQueries.js";
import { formatEndDate } from "../../shared/endDate.js";
import styles from "./EndedBoard.module.css";
import type { LiveEncounterController } from "./useLiveEncounterController.js";

/** What a player is looking at: a fight they went back to, or the board the campaign still shows after End. */
export function BoardLabel({ past }: { past: boolean }) {
  return <span className={styles.label}>{past ? "Past fight" : "Final board"}</span>;
}

export function FinalRosterLabel() {
  return <span className={styles.rosterLabel}>Final roster</span>;
}

/** The line under an ended board's header. It is a status, so the End is announced with it. */
function EndedStrip({ gm = false, note, children }: { gm?: boolean; note?: string; children: ReactNode }) {
  return (
    <div role="status" className={styles.strip} data-gm={gm || undefined}>
      <div className={styles.line}>
        <span>{children}</span>
        <span className={styles.lock}><FiLock aria-hidden="true" />{gm ? "Final board" : "Read-only"}</span>
      </div>
      {note && <p className={styles.note}>{note}</p>}
    </div>
  );
}

export function GmEndedStrip({ round }: { round: number | undefined }) {
  return <EndedStrip gm note="Activity, GM notes and statistics stay open.">Ended · Round {round}</EndedStrip>;
}

/** Without a known End date the line gives the round only, and says the End unseen. */
function PlayerStrip({ endedAt, round }: { endedAt: string | null | undefined; round: number | undefined }) {
  const date = formatEndDate(endedAt);
  return (
    <EndedStrip>
      {date ? <>Ended <time dateTime={endedAt!}>{date}</time> · </> : <span className="visually-hidden">Combat has ended. </span>}
      Round {round}
    </EndedStrip>
  );
}

/** The board the campaign still shows after End has no End date of its own: it is the campaign history's. */
function FinalBoardStrip({ campaignId, encounterId, round }: { campaignId: number; encounterId: number; round: number | undefined }) {
  const history = useEncounterHistory(campaignId);
  // An answer from before this board may be of an earlier run of the same encounter, also while the next one is read.
  const endedAt = history.isFetchedAfterMount && !history.isError && !history.isFetching
    ? history.data?.find(fight => fight.id === encounterId)?.endedAt : undefined;
  return <PlayerStrip endedAt={endedAt} round={round} />;
}

/** A past fight came from the history with its date. Reading that again here could close the fight if the read failed. */
export function PlayerEndedStrip({ controller }: {
  controller: Pick<LiveEncounterController, "isHistory" | "pastEndedAt" | "campaignId" | "encounterId" | "encounter">;
}) {
  const round = controller.encounter?.currentRound;
  return controller.isHistory ? <PlayerStrip endedAt={controller.pastEndedAt} round={round} />
    : <FinalBoardStrip campaignId={controller.campaignId} encounterId={controller.encounterId} round={round} />;
}
