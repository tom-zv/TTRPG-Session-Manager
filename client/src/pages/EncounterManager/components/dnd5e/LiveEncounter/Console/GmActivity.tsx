import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { HistoryEntry, HistoryRefusal, RewindPreview } from "shared/DTO/encounterHistory.js";
import { FiCheck } from "react-icons/fi";
import { reopenInput, type ReopenedInput } from "../../Shared/reopenDraft.js";
import { getGroupPreview } from "../../../../api/dnd5e/encounters/historyApi.js";
import { useHistoryAction, type HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { EffectsIcon, ReactionIcon } from "../../Shared/toolIcons.js";
import { creditOf, entryAmount, entryDetail, entryTitle, hpResults, isAdvance, outcomeLine, refusalText, resultText, settledText, turnOutcome, type HpResult } from "./activityText.js";
import { isImmediate, lineText, lineWarns, type CorrectionKind, type Corrections, type OpenReview } from "./useCorrections.js";
import styles from "./GmActivity.module.css";

type Props = {
  scope: HistoryScope;
  corrections: Corrections;
  /** The turn on the board now. */
  now?: string;
  /** Loading, a failure or nothing yet, in place of the rows. */
  notice?: ReactNode;
  entries: HistoryEntry[];
  /** The way back from a search, under the title. */
  finding?: ReactNode;
  /** The version of the action the GM was brought here to see. */
  found?: number;
  undone: { shown: boolean; count: number | undefined; toggle: () => void };
  /** Brings another action into view, wherever it is listed. */
  find: (entry: HistoryEntry) => void;
  older?: ReactNode;
  /** One press on a row. With `input` it opens as a draft once it is undone. */
  press: (entry: HistoryEntry, input?: ReopenedInput) => void;
  /** The Redo of the result line. */
  restore: (entry: HistoryEntry) => void;
  /** Sends what a review showed. */
  send: Corrections["send"];
  /** Why a draft could not be opened now. Absent while the board takes none. */
  noRoom?: (input: ReopenedInput) => string | undefined;
  /** Leaves the review for where it was opened. */
  back: () => void;
};

const verbOf = (entry: HistoryEntry) => entry.isEffective ? "Undo" : "Redo";
/** A hit that was prevented in full has no event of its own. */
const isDamage = ({ event }: HpResult) => (event?.eventType ?? "damage") === "damage";
/** The first click of a double-click has done it all. */
const once = (act: () => void) => (event: { detail: number }) => { if (event.detail < 2) act(); };

/** The GM's log: what happened, latest first, and one press to take one thing back. */
export function GmActivity(props: Props) {
  const { corrections, now, notice, entries, finding, found, undone, older } = props;
  const [expanded, setExpanded] = useState<string>();
  // Whoever is brought to an action sees what can be done with it.
  const [opened, setOpened] = useState<number>();
  const target = found === undefined ? undefined : entries.find(({ version }) => version === found);
  if (opened !== found && (found === undefined || target)) {
    setOpened(found);
    if (target) setExpanded(target.operationId);
  }
  if (corrections.review) {
    return <Review key={`${corrections.review.kind}/${corrections.review.entry.operationId}`} {...props} review={corrections.review} />;
  }
  const { count } = undone;
  return <div className={styles.root}>
    <header className={styles.title}>
      <h2>Activity</h2>
      {now && <span className={styles.sub}>{now}</span>}
      {(undone.shown || !!count) && <button type="button" className={styles.filter} aria-pressed={undone.shown} onClick={undone.toggle}>
        {undone.shown ? "Hide" : "Show"} undone{count === undefined ? "" : ` (${count})`}
      </button>}
    </header>
    {finding}
    <ResultLine corrections={corrections} restore={props.restore} />
    {notice ?? <>
      {entries.length ? entries.map((entry, index) => <Fragment key={entry.operationId}>
        {headingOf(entries[index - 1]) !== headingOf(entry) && <h3 className={styles.turn}>{headingOf(entry).split("/")[0]}</h3>}
        <Row {...props} entry={entry} expanded={expanded === entry.operationId}
          toggle={() => setExpanded(open => open === entry.operationId ? undefined : entry.operationId)} />
      </Fragment>) : <p className={styles.empty}>{count ? "No active actions. Show undone to restore one." : "No activity yet"}</p>}
      {older}
    </>}
  </div>;
}

/** Two turns of one combatant are two headings. Only the part before the slash is read. */
const headingOf = (entry: HistoryEntry | undefined) => entry
  ? `Round ${entry.round}${entry.turn ? ` · ${entry.turn.name}’s turn/${entry.turn.id}` : ""}` : "";

function ResultLine({ corrections, restore }: Pick<Props, "corrections" | "restore">) {
  const { line, redo, ready, recheck } = corrections;
  return <div role="status" className={styles.live}>{line && <div className={styles.note} data-warn={lineWarns(line) || undefined}>
    <span tabIndex={-1} data-line>{lineText(line)}</span>
    {redo && <button type="button" data-line-redo disabled={!ready} onClick={once(() => restore(redo))}>{isImmediate(redo) ? "Redo" : "Review redo"}</button>}
    {line.status === "unread" && <button type="button" onClick={once(recheck)}>Check again</button>}
  </div>}</div>;
}

function Row({ entry, expanded, toggle, found, ...props }: Props & { entry: HistoryEntry; expanded: boolean; toggle: () => void }) {
  const { kind, text } = entryAmount(entry);
  const detail = entryDetail(entry);
  const off = !entry.isEffective;
  // The rows of a reversal have nothing to open.
  const opens = !entry.reversal;
  const inside = <>
    <span className={styles.mark} data-kind={kind} aria-hidden="true">{kind === "damage" ? "−" : kind === "heal" ? "+" : kind === "effect" ? <EffectsIcon /> : kind === "reaction" ? <ReactionIcon /> : <FiCheck />}</span>
    <span className={styles.text}><b>{entryTitle(entry)}</b>
      {(off || detail) && <small>{off && <span className={styles.tag}>Undone</span>}{detail}</small>}</span>
    {text && <span className={styles.amount} data-kind={kind}>{text}</span>}
  </>;
  return <article className={styles.article} data-off={off || undefined} {...(entry.version === found && { "data-found": true, tabIndex: -1 })}>
    {opens ? <button type="button" className={styles.entry} aria-expanded={expanded} data-row={entry.operationId} onClick={toggle}>
      {inside}<span className={styles.arrow} aria-hidden="true">›</span>
    </button> : <div className={styles.entry}>{inside}</div>}
    {expanded && opens && <Options {...props} entry={entry} />}
  </article>;
}

function Options({ entry, scope, corrections, entries, find, press, noRoom }: Omit<Props, "found"> & { entry: HistoryEntry }) {
  const { ready, gone } = corrections;
  const correction: HistoryEntry["correction"] = entry.operationId === gone ? { ok: false, reason: "unavailable" } : entry.correction;
  const results = hpResults(entry);
  const refused = correction && !correction.ok ? correction : undefined;
  // A rewind keeps a counter that changed since. Of one action alone it would be the undo that was just refused.
  const rewinds = !refused || refused.reason === "dependency"
    || refused.reason === "resource" && entries.some(row => row.version > entry.version && row.isEffective && !row.reversal);
  // What was entered is read for this action alone, and only when the GM looks at it.
  const editable = !!noRoom && entry.isEffective && !!correction?.ok;
  const read = useHistoryAction(scope, editable ? entry.operationId : undefined);
  const current = editable && read.data?.version === correction.preview.version ? read.data : undefined;
  const input = useMemo(() => current?.input ? reopenInput(current.input) : undefined, [current]);
  const full = input && noRoom?.(input);
  const reason = useId();
  return <div className={styles.options}>
    {results.some(({ event }) => event) && <ul className={styles.credits} aria-label="Result and credit by target">
      {results.map((result, index) => <li key={result.event?.id ?? `none-${index}`}><b>{result.name}</b><small>{resultText(result)}</small>
        {result.event && <span>Credit <b>{creditOf(result.event)}</b>{result.event.isVoided && " · Excluded"}</span>}</li>)}
    </ul>}
    {refused && <Refusal scope={scope} refusal={refused} kind={entry.isEffective ? "undo" : "redo"} entries={entries} find={find} />}
    {correction && <div className={styles.buttons}>
      {correction.ok && <button type="button" className={styles.primary} data-act disabled={!ready} onClick={once(() => press(entry))}>
        {isImmediate(entry) ? verbOf(entry) : `Review ${verbOf(entry).toLowerCase()}`}</button>}
      {input && <button type="button" data-edit disabled={!ready || !!full} aria-describedby={full ? reason : undefined} onClick={once(() => press(entry, input))}>Undo and edit</button>}
      {entry.isEffective && rewinds && <button type="button" className={styles.danger} disabled={!ready}
        onClick={once(() => void corrections.press(entry, "rewind", "row"))}>Rewind to before this…</button>}
    </div>}
    {full && <p id={reason} className={styles.gold}>{full} Undo and edit needs a place for its draft.</p>}
    {editable && read.isError && !read.isFetching && <p className={styles.gold}>What was entered could not be read.{" "}
      <button type="button" onClick={() => void read.refetch()}>Read again</button></p>}
  </div>;
}

/** The action in the way is asked for by its ID. One that is not on the loaded pages is not gone. */
function Refusal({ scope, refusal, kind, entries, find }: Pick<Props, "scope" | "entries" | "find"> & { refusal: HistoryRefusal; kind: CorrectionKind }) {
  const loaded = entries.find(row => row.operationId === refusal.blockerId);
  const read = useHistoryAction(scope, refusal.reason === "dependency" && !loaded ? refusal.blockerId : undefined);
  const blocker = refusal.reason === "dependency" ? loaded ?? read.data?.entry : undefined;
  return <div className={styles.refusal}>
    <p>{refusalText(refusal, blocker, kind)}</p>
    {blocker && !blocker.reversal && <button type="button" onClick={() => find(blocker)}>Show {hpResults(blocker).some(isDamage) ? "hit" : "action"}</button>}
  </div>;
}

/** Everything that would change, before it does. It holds for the board it was opened on alone. */
function Review({ scope, corrections, entries, send, back: leave, review: { entry, kind, version, input } }: Props & { review: OpenReview }) {
  const { ready, sending } = corrections;
  const back = useRef<HTMLButtonElement>(null);
  const correction = entry.correction?.ok ? entry.correction : undefined;
  const grouped = kind === "rewind" || !correction || correction.preview.targets.length > 1;
  const [group, setGroup] = useState<RewindPreview>();
  const { encounterId } = scope;
  useEffect(() => {
    if (!grouped) return;
    const controller = new AbortController();
    const { signal } = controller;
    getGroupPreview(encounterId, entry.operationId, kind === "redo" ? "redo" : "rewind", signal).then(
      result => { if (!signal.aborted) setGroup(result); },
      () => { if (!signal.aborted) setGroup({ ok: false, reason: "unavailable" }); });
    return () => controller.abort();
  }, [grouped, encounterId, entry.operationId, kind]);
  useEffect(() => { back.current?.focus({ preventScroll: true }); }, []);

  const plan = !grouped ? correction : group?.ok ? group : undefined;
  const actions = group?.ok ? group.actions : undefined;
  const verb = kind === "rewind" ? "Rewind" : verbOf(entry);
  const noun = isAdvance(entry) ? "turn" : !entry.actionLabel && hpResults(entry).some(isDamage) ? "hit" : "action";
  const label = plan && plan.preview.targets.length > 1 ? `${verb} ${plan.preview.targets.length} actions` : input ? "Undo and edit" : `${verb === "Redo" ? "Redo" : "Undo"} ${noun}`;
  const settled = plan?.outcomes && settledText(plan.outcomes);
  // A turn stands above its own review, by who acts and when. Anything else has it among its lines.
  const turn = isAdvance(entry) && kind !== "rewind" && !actions ? turnOutcome(plan?.outcomes) : undefined;
  const lines = plan?.outcomes?.filter(outcome => outcome.kind !== "settledCheck" && outcome !== turn).map(outcome => outcomeLine(outcome, kind));
  return <div className={styles.root}>
    <header className={styles.title}>
      <h2>Review {verb.toLowerCase()}</h2>
      <button ref={back} type="button" className={styles.back} disabled={sending} onClick={once(leave)}>Back</button>
    </header>
    <div className={styles.review}>
      <h3>{kind === "rewind" ? `Rewind to before ${entryTitle(entry)}?` : actions ? `Restore ${actions.length} actions` : turn?.subject && turn.turn ? `${turn.subject} → ${turn.turn}` : entryTitle(entry)}</h3>
      {turn && <p className={styles.sub}>{outcomeLine(turn).value}</p>}
      {group && !group.ok ? <p role="alert" className={styles.gold}>{refusalText(group, entries.find(row => row.operationId === group.blockerId), kind)}</p>
        : !plan ? <p role="status">Loading what this changes…</p> : <>
        {(!turn || !!lines?.length) && <dl className={styles.box} data-turn={!!turn} aria-label="What changes">
          {lines?.length ? lines.map(({ label: name, value, players }, index) => <div key={index} data-players={players}><dt>{name}</dt><dd>{value}</dd></div>)
            : <div><dt>{lines ? "Nothing on the board changes." : "The changes could not be read for this action."}</dt></div>}
        </dl>}
        {actions && <ol className={styles.timeline} aria-label="Actions">{actions.map(action => <li key={action.operationId}>
          <b>{entryTitle(action)}</b><small>Round {action.round}</small><span>{entryAmount(action).text}</span></li>)}</ol>}
        <p className={styles.sub}>{kind === "rewind" ? "Includes this action and everything after it that still stands."
          : verb === "Redo" ? "Restores the recorded results. Nothing is rolled or calculated again." : `Other actions stay in place.${input ? " It opens as a draft with what was entered." : ""}`}</p>
      </>}
      <div className={styles.end}>
        {settled && <p>{settled}</p>}
        <button type="button" disabled={sending} onClick={once(leave)}>Cancel</button>
        {plan && <button type="button" className={kind === "rewind" ? styles.dangerFill : styles.primary} data-confirm disabled={!ready || plan.preview.version !== version}
          onClick={once(() => void send(entry, plan, input))}>{sending ? "Applying…" : label}</button>}
      </div>
    </div>
  </div>;
}
