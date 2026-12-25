import { useMemo, useState, type RefObject } from "react";
import { FiEyeOff } from "react-icons/fi";
import type { PastEncounterDTO } from "shared/DTO/campaigns/types.js";
import { recapDate, recapRounds, writeFightRecap, type FightRecap } from "shared/domain/notes/fightRecap.js";
import { findRecap, insertRecap, replaceRecap, type Fight, type PlacedRecap } from "shared/domain/notes/recapBlock.js";
import type { ParseResult } from "shared/domain/notes/types.js";
import { useEncounterHistory } from "src/api/query/useCampaignQueries.js";
import { useCampaignLoadFailure, useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useCampaignStats } from "src/pages/EncounterManager/api/dnd5e/stats/hooks/useCampaignStats.js";
import { useEncounterStats } from "src/pages/EncounterManager/api/dnd5e/stats/hooks/useEncounterStats.js";
import { CompareView } from "../NoteHistory/CompareView.js";
import { EmbedScopeContext } from "../NoteMarkdown/NoteEmbed.js";
import { NoteMarkdown } from "../NoteMarkdown/NoteMarkdown.js";
import { NoteLinkContext } from "../NoteMarkdown/NotePreview.js";
import styles from "./RecapDialog.module.css";

/** The text the dialog was opened on. */
export interface RecapPlace {
  source: string;
  /** Where the caret is in it. */
  offset: number;
  /** Why nothing new can go to the caret. */
  blocked: string | null;
}

interface RecapDialogProps {
  place: RecapPlace;
  notePath: string;
  returnFocusRef: RefObject<HTMLElement | null>;
  /** Puts the result into the note. Answers with the reason when it could not. */
  onWrite: (placed: ParseResult<PlacedRecap>) => string | null;
  onClose: () => void;
}

const keyOf = (fight: PastEncounterDTO) => `${fight.id}:${fight.runId}`;

/** What an ended fight of the campaign left behind, to be put into the note as text. */
export function RecapDialog(props: RecapDialogProps) {
  const { ready, campaignId } = useCampaignScope();
  const failure = useCampaignLoadFailure();
  return (
    <Dialog isOpen onClose={props.onClose} title="Recap of a fight" className={styles.dialog} returnFocusRef={props.returnFocusRef} keepScrollOnReturn>
      {failure ? (
        <div className={styles.state} role="alert">
          <p>Your campaigns could not be loaded: {failure.message}</p>
          <Button size="sm" loading={failure.isRetrying} onClick={failure.retry}>Try again</Button>
        </div>
      ) : !ready ? <p className={styles.state} role="status">Loading your campaigns…</p>
        : campaignId === null ? <p className={styles.state}>Select a campaign first. Its ended fights are listed here.</p>
          : <Fights key={campaignId} campaignId={campaignId} {...props} />}
    </Dialog>
  );
}

function Fights({ campaignId, ...props }: RecapDialogProps & { campaignId: number }) {
  const history = useEncounterHistory(campaignId);
  // Only the rounds in the list come from it, so nothing waits for it.
  const timeline = useCampaignStats(campaignId).data?.encounterTimeline;
  const [chosen, setChosen] = useState<string | null>(null);
  const fights = history.data ?? [];
  const fight = fights.find(entry => entry.runId !== null && keyOf(entry) === chosen) ?? fights.find(entry => entry.runId !== null);

  if (history.isError) {
    return (
      <div className={styles.state} role="alert">
        <p>The fights could not be loaded: {history.error.message}</p>
        <Button size="sm" loading={history.isFetching} onClick={() => void history.refetch()}>Try again</Button>
      </div>
    );
  }
  if (!history.isFetchedAfterMount) return <p className={styles.state} role="status">Loading the fights…</p>;
  if (fights.length === 0) return <p className={styles.state}>No fight of this campaign has ended yet.</p>;

  return (
    <div className={styles.columns}>
      <ul className={styles.list} aria-label="Ended fights">
        {fights.map(entry => {
          const rounds = timeline?.find(({ encounterId, runId }) => encounterId === entry.id && runId === entry.runId)?.totalRounds;
          return (
            <li key={keyOf(entry)}>
              <button
                type="button"
                className={styles.fight}
                disabled={entry.runId === null}
                aria-current={entry === fight ? "true" : undefined}
                onClick={() => setChosen(keyOf(entry))}
              >
                <span className={styles.name}>{entry.name}</span>
                <span className={styles.detail}>
                  {entry.runId === null ? "Nothing was recorded" : [
                    entry.endedAt ? recapDate(entry.endedAt) : "End date not recorded",
                    ...(rounds === undefined ? [] : [recapRounds(rounds)]),
                  ].join(", ")}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {fight ? <Preview key={keyOf(fight)} fight={fight} runId={fight.runId!} {...props} />
        : <p className={styles.state}>Nothing was recorded for these fights.</p>}
    </div>
  );
}

function Preview({ fight, runId, place, notePath, onWrite, onClose }: RecapDialogProps & { fight: PastEncounterDTO; runId: string }) {
  const stats = useEncounterStats(fight.system, fight.id, fight.campaignId);
  const [problem, setProblem] = useState<string | null>(null);
  const { data } = stats;
  const isCurrent = data?.runId === runId && data.phase === "ended";
  const recap = useMemo(() => (data && isCurrent ? writeFightRecap(data, fight.endedAt) : null), [data, fight.endedAt, isCurrent]);

  if (stats.isError) {
    return (
      <div className={styles.state} role="alert">
        <p>The results of this fight could not be loaded: {stats.error.message}</p>
        <Button size="sm" loading={stats.isFetching} onClick={() => void stats.refetch()}>Try again</Button>
      </div>
    );
  }
  if (!stats.isFetchedAfterMount || !data) return <p className={styles.state} role="status">Loading the results…</p>;
  if (!recap) return <p className={styles.state} role="alert">This fight was reset or started again. Close this box and open it again for the list as it is now.</p>;

  const target: Fight = { encounterId: fight.id, runId };
  const found = findRecap(place.source, target);
  const isSame = found.kind === "found" && !found.isEdited && found.text === recap.text;
  const isEdited = found.kind === "found" && found.isEdited;
  const refused = found.kind === "broken" ? found.reason : found.kind === "none" && place.blocked ? place.blocked : null;
  const write = () => setProblem(onWrite(found.kind === "found"
    ? replaceRecap(place.source, target, recap.text)
    : insertRecap(place.source, place.offset, target, recap.text)));

  return (
    <div className={styles.preview}>
      {recap.hiddenNames.length > 0 && (
        <p className={styles.hidden} role="status">
          <FiEyeOff aria-hidden="true" />
          <span>Hidden from players: {recap.hiddenNames.join(", ")}. The note does not say so.</span>
        </p>
      )}
      {isEdited ? (
        <>
          <p className={styles.edited}>You changed this recap in the note. Nothing is replaced unless you say so.</p>
          <CompareView left={found.text} right={recap.text} leftLabel="In your note" rightLabel="New recap" />
        </>
      ) : <Texts recap={recap} notePath={notePath} />}
      {(refused ?? problem) && <p className={styles.problem} role="alert">{refused ?? problem}. Nothing was changed.</p>}
      <div className={styles.footer}>
        {isEdited ? (
          <>
            <Button size="sm" variant="primary" onClick={onClose}>Keep mine</Button>
            <Button size="sm" onClick={write}>Replace</Button>
          </>
        ) : (
          <>
            {isSame && <span className={styles.same} role="status">Already up to date</span>}
            <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={isSame || refused !== null} onClick={write}>
              {found.kind === "found" ? "Update the recap" : "Insert"}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

const NO_PATHS: string[] = [];

/** Exactly what is written, beside what it will look like. */
function Texts({ recap, notePath }: { recap: FightRecap; notePath: string }) {
  return (
    <div className={styles.texts}>
      <section aria-label="Markdown">
        <h3>Markdown</h3>
        {/* Scrolled by keyboard. */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <pre className={styles.markdown} tabIndex={0}>
          {recap.pieces.map((piece, index) => (typeof piece === "string" ? piece : piece.hidden
            ? <mark key={index}>{piece.name}<span className={styles.badge}>hidden from players</span></mark> : piece.name))}
        </pre>
      </section>
      <section aria-label="In the note">
        <h3>In the note</h3>
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <div className={styles.rendered} tabIndex={0}>
          <EmbedScopeContext.Provider value={null}>
            <NoteLinkContext.Provider value={{ inPreview: true }}>
              <NoteMarkdown path={notePath} content={recap.text} notePaths={NO_PATHS} assetPaths={NO_PATHS} passage={{ range: null }} />
            </NoteLinkContext.Provider>
          </EmbedScopeContext.Provider>
        </div>
      </section>
    </div>
  );
}
