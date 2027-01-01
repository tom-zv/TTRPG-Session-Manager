import type { ReactNode, Ref } from "react";
import { FiAlertTriangle, FiBookOpen, FiChevronDown, FiEye, FiFileText, FiFlag, FiList, FiRotateCcw, FiTrash2 } from "react-icons/fi";
import type { LifecycleAction, LifecycleReview, LifecycleVitals } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { Button } from "src/components/Button/Button.js";
import styles from "./LifecycleQuestion.module.css";

/** `notes`: the GM notes that go with a deleted encounter have changed. */
export type LifecycleProblem = "refused" | "changed" | "notes" | "unknown";

const phases: Record<LifecycleReview["phase"], string> = {
  setup: "In prep", running: "Running", ended: "Ended",
};

const actions: Record<LifecycleAction, {
  icon: ReactNode; label: string; verb: string; title: (name: string) => string; sheets: (count: number) => string; carry: string;
}> = {
  endCombat: {
    icon: <FiFlag aria-hidden />, label: "End combat", verb: "end", title: name => `End ${name}?`,
    sheets: count => `Save final vitals to ${count} PC ${count === 1 ? "sheet" : "sheets"}`,
    carry: "Only lasting conditions carry over. Temporary effects stay with the fight.",
  },
  resetEncounter: {
    icon: <FiRotateCcw aria-hidden />, label: "Reset to setup", verb: "reset", title: name => `Reset ${name} to setup?`,
    sheets: count => count === 1 ? "1 PC returns to stored vitals" : `${count} PCs return to stored vitals`,
    carry: "Live vitals are discarded. Choose Full HP again at initiative if needed. Spent resources stay spent.",
  },
  deleteEncounter: {
    icon: <FiTrash2 aria-hidden />, label: "Delete encounter", verb: "delete", title: name => `Delete ${name}?`,
    sheets: count => `Save current vitals to ${count} PC ${count === 1 ? "sheet" : "sheets"}`,
    carry: "Only lasting conditions carry over. Spent resources stay spent.",
  },
};

function vitals({ currentHp, maxHp, tempHp, exhaustion, conditions }: LifecycleVitals) {
  return [`${currentHp} / ${maxHp} HP`, tempHp > 0 && `${tempHp} temporary HP`, exhaustion > 0 && `Exhaustion\u00a0${exhaustion}`,
    ...conditions.map(condition => condition.name)].filter(Boolean).join(" · ");
}

function Fact({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return <div className={styles.fact}>{icon}<div><strong>{title}</strong>{children && <p>{children}</p>}</div></div>;
}

function Players({ facts: { action, name, selected, encounterId } }: { facts: LifecycleReview }) {
  const end = action === "endCombat";
  const current = selected?.id === encounterId;
  const title = !selected ? "Players keep waiting for the next combat." : !current ? `Players stay on ${selected.name}.`
    : end ? "Players keep this board, read-only." : "Players will wait for the next combat.";
  return <Fact icon={<FiEye aria-hidden />} title={title}>
    {end && (current ? "They can also open it in Past fights." : `${name} will be available in Past fights.`)}
  </Fact>;
}

function Sheets({ facts: { action, phase, sheets } }: { facts: LifecycleReview }) {
  const reset = action === "resetEncounter";
  if (!sheets.length) return <Fact icon={<FiFileText aria-hidden />}
    title={action === "endCombat" ? "Ending this fight won’t change PC sheets."
      : action === "deleteEncounter" && phase === "setup" ? "PC sheets and saved templates stay unchanged." : "PC sheets stay unchanged."}>
    {reset && "PCs return to setup with their stored vitals."}
  </Fact>;
  return <div className={styles.fact}>
    <FiFileText aria-hidden />
    <details open={sheets.length === 1}>
      <summary>{actions[action].sheets(sheets.length)}<FiChevronDown aria-hidden /></summary>
      <div className={styles.sheets}>
        <ul>{sheets.map(sheet => <li key={sheet.entityId}>
          <strong>{sheet.name}</strong>
          <span>{!reset && sheet.board && `${sheet.board.currentHp} / ${sheet.board.fullHp} → `}{vitals(reset ? sheet.stored : sheet.live)}
            {!reset && sheet.stored.maxHp !== sheet.live.maxHp && <b>Maximum {sheet.stored.maxHp} → {sheet.live.maxHp}</b>}
            <small>{reset ? "Live now" : "Sheet now"} · {vitals(reset ? { ...sheet.live, ...(sheet.board && { currentHp: sheet.board.currentHp, maxHp: sheet.board.fullHp }) } : sheet.stored)}</small></span>
        </li>)}</ul>
        <p>{actions[action].carry}</p>
      </div>
    </details>
  </div>;
}

function Lost({ facts: { action, phase } }: { facts: LifecycleReview }) {
  if (action === "endCombat") return <Fact icon={<FiRotateCcw aria-hidden />} title="Undo, redo and rewind stop here.">
    The combat log and statistics stay available.
  </Fact>;
  return <p className={styles.warning}><FiAlertTriangle aria-hidden /><span>
    {action === "resetEncounter" ? "This erases the combat log and statistics for this fight."
      : phase === "setup" ? "This removes the encounter and its GM notes."
      : "This removes the encounter, GM notes, combat log and statistics."}
    {phase === "ended" && " It disappears from Past fights."} <strong>You can’t undo this.</strong>
  </span></p>;
}

function Consequences({ facts, waiting = 0 }: { facts: LifecycleReview; waiting?: number }) {
  const { action, phase } = facts;
  return <>
    {waiting > 0 && <Fact icon={<FiAlertTriangle aria-hidden />} title={waiting === 1 ? "1 request from a player still waits." : `${waiting} requests from players still wait.`}>
      {waiting === 1 ? "It is" : "They are"} dropped with the end of the fight, and nothing is applied.
    </Fact>}
    <Players facts={facts} />
    <Sheets facts={facts} />
    {action === "resetEncounter" && <div className={styles.fact}>
      <FiList aria-hidden />
      <details>
        <summary>Keep the current roster, settings and GM notes<FiChevronDown aria-hidden /></summary>
        <ul className={styles.kept}>
          <li>Deployed creatures stay deployed and reserves stay in reserve. Anyone in Grave returns.</li>
          <li>Groups and extra turns stay. Initiative scores, temporary effects and the turn in progress are cleared.</li>
          <li>NPCs return to full HP. Saved reminders start fresh next fight.</li>
        </ul>
      </details>
    </div>}
    {action === "deleteEncounter" && phase !== "setup" && <Fact icon={<FiBookOpen aria-hidden />} title="Saved templates stay in the Library." />}
    <Lost facts={facts} />
  </>;
}

/** The question itself. The hidden header of the shared Dialog takes its name from here too. */
export const lifecycleTitle = (action: LifecycleAction, name: string) => actions[action].title(name);

/** What ending, resetting or deleting a fight does, from the server's review. Goes inside the shared Dialog with its header hidden. */
export function LifecycleQuestion({
  action, name, facts, waiting, round, campaign, replaced, problem, failure, status, sending, blocked, cancelRef, onCancel, onConfirm, onRetry,
}: {
  action: LifecycleAction;
  name: string;
  /** Absent while the review is being read, or when it could not be. */
  facts?: LifecycleReview;
  /** Requests of players that the GM has not answered. */
  waiting?: number;
  round?: number;
  campaign?: string;
  /** The board behind the question shows another phase or run, so nothing can be confirmed here. */
  replaced?: boolean;
  problem?: LifecycleProblem;
  /** Why the review could not be read. Reading it again takes the place of the answer. */
  failure?: string;
  /** What is being checked. */
  status?: string;
  sending?: boolean;
  /** The answer has to wait: the board is held, or its run is being read again. */
  blocked?: boolean;
  cancelRef?: Ref<HTMLButtonElement>;
  onCancel: () => void;
  onConfirm: () => void;
  onRetry?: () => void;
}) {
  const { icon, label, verb, title } = actions[action];
  const end = action === "endCombat";
  const above = end ? [round !== undefined && `Round ${round}`, label] : [campaign, facts ? phases[facts.phase] : label];
  return <>
    <header className={styles.head} data-action={action}>
      <span className={styles.emblem}>{icon}</span>
      <div>
        <p className={styles.eyebrow}>{above.filter(Boolean).join(" · ")}</p>
        <h2>{title(name)}</h2>
      </div>
    </header>
    {replaced && <p role="alert" className={styles.problem} data-problem="changed">The board has changed. Reopen it to review this fight.</p>}
    {problem && <p role="alert" className={styles.problem} data-problem={problem}>{
      problem === "refused" ? `Couldn’t ${verb} ${name}. ${end && facts ? "Combat is still running. " : ""}No changes were applied.`
      : problem === "changed" ? `The details changed during review. Check them before you ${verb} ${name}.`
      : problem === "notes" ? `The GM notes changed during review. Check them before you ${verb} ${name}.`
      : facts ? "No reply. Check the latest details before trying again."
      : failure ? "No reply. Check again to see what happened." : "No reply. Checking what happened."}</p>}
    {failure && <p role="alert" className={styles.problem} data-problem="refused">{failure}</p>}
    {status && <p role="status" className={styles.status}>{status}</p>}
    {facts && <Consequences facts={facts} waiting={waiting} />}
    <div className={styles.actions}>
      <Button ref={cancelRef} variant="ghost" disabled={sending} onClick={onCancel}>Cancel</Button>
      {failure ? <Button onClick={onRetry}>Check again</Button>
        : <Button variant={end ? "primary" : action === "deleteEncounter" ? "danger" : "secondary"} disabled={!facts || replaced || blocked} loading={sending}
            className={action === "resetEncounter" ? styles.reset : undefined} onClick={onConfirm}>{label}</Button>}
    </div>
  </>;
}
