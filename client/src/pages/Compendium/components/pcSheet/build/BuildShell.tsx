import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { FiCheck, FiChevronRight, FiEdit2, FiSliders, FiZap } from "react-icons/fi";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { PromisedContext } from "./heldPicks.js";
import styles from "./BuildShell.module.css";

/** One thing the open stop changes, for the bar under the header ("Level 2 → 3"). */
export type StopEffect = { label: string; was?: string; now: string };

/** The Build view's layout, for the stops it hosts. Outside the view (a stop on its own) it is `medium`. */
export const BuildLayoutContext = createContext<PcSheetLayout>("medium");

/** What the view shows under every stop's decisions: the loose ends (D8). */
export const StopFootnoteContext = createContext<ReactNode>(null);

/** A replacement marks the affected levels until closed, and names any lost preparation or uses after saving. */
export type ChangeHost = { touch: (levels: number[]) => void; report: (message: string) => void };

/** Where the open stop says what it changes; the view shows the current values without one. */
export const StopEffectsContext = createContext<((effects: StopEffect[] | undefined) => void) | null>(null);

/** Tells the view what Confirm of this stop changes, while the stop is mounted. */
export function useStopEffects(effects: StopEffect[], active = true) {
  const report = useContext(StopEffectsContext);
  const key = JSON.stringify(effects);
  useEffect(() => {
    if (active) report?.(JSON.parse(key) as StopEffect[]);
  }, [report, key, active]);
  useEffect(() => () => report?.(undefined), [report]);
}

/** Where the sheet has its tabs: "Build" drawn as the selected tab, then what the open stop changes. */
export function ModeBar({ effects, label }: { effects: StopEffect[]; label: string }) {
  return (
    <div className={styles.modebar}>
      <span className={styles.mode}><FiSliders aria-hidden="true" />Build</span>
      <dl className={styles.effects} aria-label={label}>
        {effects.map(effect => (
          <div key={effect.label} className={styles.effect} data-changed={effect.was !== undefined || undefined}>
            <dt>{effect.label}</dt>
            <dd>
              {effect.was !== undefined && <><span className={styles.was}>{effect.was}</span><span className={styles.arrow}> → </span></>}
              {effect.now}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export type DecisionState = "done" | "open" | "auto";

/** One decision of a stop: a row with its answer and buttons; its chooser or editor is the decision's panel. */
export type StopDecision = {
  key: string;
  label: string;
  state: DecisionState;
  /** Spoken status when a decision stays open for a reason other than a missing answer. */
  stateLabel?: string;
  heading?: string;
  answer?: ReactNode;
  note?: ReactNode;
  /** What the answer falls short of, in words. Read out with the answer. */
  unmet?: string;
  /** The row's buttons (Choose…, Change…). */
  actions?: ReactNode;
  /** Drawn in the decision's panel while this decision is in focus (`workspace` is the code name). A row with only a status to say has none: its row says it. */
  workspace?: ReactNode;
  /** The exchange lines of the row's choice (what may be replaced), as its panel says them. */
  promises?: readonly string[];
  /** False: the panel beside the rows has no heading of its own, where it would only repeat the row's label (P6-N4); it is still named by that label. */
  panelHeading?: false;
};

/**
 * Which decision of a stop is in focus. Unset, the first open decision is. `returnTo` puts the
 * keyboard focus back on a decision's row once the next render has it (a chooser closed).
 */
export function useDecisionFocus(initial?: string) {
  const prefix = useId();
  const [key, setKey] = useState<string | undefined>(initial);
  const [returning, setReturning] = useState<string | null>(null);
  return {
    prefix,
    key,
    set: setKey,
    returnTo: (next: string) => {
      setKey(next);
      setReturning(next);
    },
    returning,
    returned: () => setReturning(null),
  };
}
export type DecisionFocus = ReturnType<typeof useDecisionFocus>;

const rowId = (focus: DecisionFocus, key: string) => `${focus.prefix}-row-${key}`;

/** The focused decision: the one chosen, else the first open one, else `fallback`, else the first. */
function focusedDecision(decisions: StopDecision[], focus: DecisionFocus, fallback?: string): StopDecision | undefined {
  return decisions.find(decision => decision.key === focus.key)
    ?? decisions.find(decision => decision.state === "open")
    ?? decisions.find(decision => decision.key === fallback)
    ?? decisions[0];
}

/** A row's state as a mark in its tone and a word for assistive technology (the answer says it in full). */
const STATES: Record<DecisionState, { icon: ReactNode; word: string }> = {
  open: { icon: <FiEdit2 />, word: "To choose" },
  done: { icon: <FiCheck />, word: "Done" },
  auto: { icon: <FiZap />, word: "Automatic" },
};

/** The summary a stop keeps under its decisions: a label for the disclosure and its read-only content. */
export type StopSummarySlot = { label: string; content: ReactNode };

type StopShellProps = {
  /** The form's name ("Level 4", "Origin"). */
  label: string;
  heading: string;
  headingNote?: string;
  decisions: StopDecision[];
  focus: DecisionFocus;
  /** In focus when nothing is chosen and nothing is open. */
  fallback?: string;
  /** While a change is open, other answers stay visible for reference. */
  changing?: string;
  /** What the stop adds, read-only, as a disclosure closed by default under the rows (above `after`). */
  summary?: StopSummarySlot;
  /** Alerts and notes under the rows. */
  after?: ReactNode;
  hint?: ReactNode;
  hintId?: string;
  /** Clear answers and the primary button, at the end of the foot bar. */
  actions: ReactNode;
  onSubmit: () => void;
  /** Modal choosers, outside the columns. */
  children?: ReactNode;
};

/**
 * A stop's form (design §7): its decisions as rows, the panel of the one in focus beside them at the
 * wide layout (under its row otherwise), and one foot bar with Confirm. Beside the rows the panel has
 * a quiet heading naming its decision, and the focused row points at it.
 */
export function StopShell({ label, heading, headingNote, decisions, focus, fallback, changing, summary, after, hint, hintId, actions, onSubmit, children }: StopShellProps) {
  const layout = useContext(BuildLayoutContext);
  const footnote = useContext(StopFootnoteContext);
  const focused = focusedDecision(decisions, changing ? { ...focus, key: changing } : focus, fallback);
  const workspaceId = `${focus.prefix}-workspace`;
  const beside = layout === "wide";
  const { returning, returned } = focus;
  const foot = useRef<HTMLDivElement>(null);
  const activeRow = focused && rowId(focus, focused.key);
  useEffect(() => {
    if (layout !== "compact" || !activeRow) return;
    const row = document.getElementById(activeRow)?.closest("li");
    const bottom = foot.current?.getBoundingClientRect().top ?? window.innerHeight;
    if (row && (focus.key || row.getBoundingClientRect().bottom + row.offsetHeight > bottom)) {
      row.scrollIntoView({ block: "start" });
    }
  }, [layout, activeRow, focus.key]);
  // A hint can wrap to several lines: a focused field scrolls clear of the foot as tall as it is.
  useEffect(() => {
    const bar = foot.current;
    if (layout !== "compact" || !bar || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => bar.closest("form")?.style.setProperty("--stop-foot", `${bar.offsetHeight}px`));
    observer.observe(bar);
    return () => observer.disconnect();
  }, [layout]);
  useEffect(() => {
    if (returning === null) return;
    document.getElementById(rowId(focus, returning))?.focus();
    returned();
  });

  // Working in the decision's panel keeps its decision in focus, even once another one is open.
  const hold = () => {
    if (focus.key === undefined && focused) focus.set(focused.key);
  };
  const panelHeadingId = `${workspaceId}-heading`;
  const headed = beside && focused?.panelHeading !== false;
  const workspace = focused && focused.workspace != null && (
    <section
      id={workspaceId}
      className={styles.workspace}
      aria-label={headed ? undefined : focused.label}
      aria-labelledby={headed ? panelHeadingId : undefined}
      onFocusCapture={hold}
    >
      {headed && <h4 id={panelHeadingId} className={styles.panelHeading}>{focused.label}</h4>}
      {focused.workspace}
    </section>
  );
  return (
    <form
      noValidate
      className={styles.stop}
      data-layout={layout}
      aria-label={label}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className={styles.decisionsColumn}>
        <h3 className={styles.sectionHeading} tabIndex={-1} data-stop-heading="">
          {heading}
          {headingNote && <span className={styles.headingNote}>{headingNote}</span>}
        </h3>
        <ol className={styles.decisions}>
          {decisions.map(decision => {
            const isFocused = decision === focused;
            const labelId = `${rowId(focus, decision.key)}-label`;
            const answerId = `${rowId(focus, decision.key)}-answer`;
            const stateId = `${rowId(focus, decision.key)}-state`;
            const unmetId = `${rowId(focus, decision.key)}-unmet`;
            return [
              decision.heading && <li key={`${decision.key}:heading`}><h4 className={styles.sectionHeading}>{decision.heading}</h4></li>,
              <li key={decision.key} className={styles.decision} data-state={decision.state} data-focus={isFocused || undefined} aria-labelledby={labelId}>
                <span className={styles.decisionState} aria-hidden="true">{STATES[decision.state].icon}</span>
                <button
                  id={rowId(focus, decision.key)}
                  type="button"
                  className={styles.decisionMain}
                  aria-labelledby={labelId}
                  aria-describedby={[stateId, decision.answer !== undefined && answerId, decision.unmet !== undefined && unmetId].filter(Boolean).join(" ")}
                  disabled={changing !== undefined && !isFocused}
                  aria-current={isFocused || undefined}
                  aria-controls={isFocused && beside && decision.workspace != null ? workspaceId : undefined}
                  onClick={() => focus.set(decision.key)}
                >
                  <span id={labelId} className={styles.decisionLabel}>{decision.label}</span>
                  <span id={stateId} className="visually-hidden">{decision.stateLabel ?? STATES[decision.state].word}</span>
                  {decision.answer !== undefined && <span id={answerId} className={styles.decisionAnswer}>{decision.answer}</span>}
                  {decision.note !== undefined && <span className={styles.decisionNote}>{decision.note}</span>}
                  {decision.unmet !== undefined && <span id={unmetId} className={styles.decisionNote}>{decision.unmet}</span>}
                </button>
                {decision.actions && <span className={styles.decisionActions}>{decision.actions}</span>}
                {isFocused && beside && <FiChevronRight className={styles.decisionPointer} aria-hidden="true" />}
              </li>,
              !beside && isFocused && <li key={`${decision.key}:workspace`} className={styles.inlineWorkspace}>{workspace}</li>,
            ];
          })}
        </ol>
        {summary && (
          <details className={styles.summaryBox}>
            <summary className={styles.summaryHead}>
              <FiChevronRight className={styles.summaryIcon} aria-hidden="true" />
              {summary.label}
            </summary>
            <div className={styles.summaryBody}>{summary.content}</div>
          </details>
        )}
        {after}
        <PromisedContext.Provider value={decisions.flatMap(decision => decision.promises ?? [])}>{footnote}</PromisedContext.Provider>
      </div>
      {beside && <div className={styles.workspaceColumn}>{workspace}</div>}
      <div ref={foot} className={styles.foot}>
        {hint !== undefined && <p id={hintId} className={styles.hint}>{hint}</p>}
        <span className={styles.footActions}>{actions}</span>
      </div>
      {children}
    </form>
  );
}

/** A Details entry in the rail: the section's key and its title. */
export type DetailsEntry<K extends string> = { key: K; title: string };

/**
 * Details at the foot of the rail (design §7): editing by hand beside the path, as a native disclosure
 * (Modern Web Guidance, accordion) that starts collapsed. It opens by itself when one of its sections
 * is shown or an entry gets marked (an unsaved change or a field error). Collapsing it while a section
 * is shown also hides the section (`onCollapse`, as a stop chosen on the track does): the draft and its
 * marks stay, and focus stays on the summary. Without `onCollapse` (a stop's save in flight) it stays
 * open while a section is shown. Collapsed, the summary keeps the mark.
 */
export function DetailsNav<K extends string>({ entries, current, marked, onOpen, onCollapse }: {
  entries: readonly DetailsEntry<K>[];
  current: K | null;
  marked: Partial<Record<K, boolean>>;
  onOpen: (key: K) => void;
  /** Hides the shown section; unset while that is refused. */
  onCollapse?: () => void;
}) {
  const headingId = useId();
  const layout = useContext(BuildLayoutContext);
  const anyMarked = entries.some(entry => marked[entry.key]);
  const held = current !== null;
  const [open, setOpen] = useState(false);
  // Opens on the change to shown or marked; after that it stays as the viewer leaves it.
  const [wanted, setWanted] = useState(false);
  const wants = held || anyMarked;
  if (wants !== wanted) {
    setWanted(wants);
    if (wants) setOpen(true);
  }
  return (
    <details
      className={styles.detailsBox}
      data-layout={layout}
      open={open}
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary
        className={styles.detailsSummary}
        aria-disabled={(held && !onCollapse) || undefined}
        onClick={event => {
          if (!held) return;
          event.preventDefault();
          if (!onCollapse) return;
          setOpen(false);
          onCollapse();
        }}
      >
        <FiChevronRight className={styles.detailsIcon} aria-hidden="true" />
        <span id={headingId} className={styles.detailsTitle}>Details</span>
        <span className={styles.detailsHint}>Edit by hand</span>
        {anyMarked && <span className={styles.unsaved}><span className="visually-hidden">Unsaved changes or a problem to fix</span></span>}
      </summary>
      <nav className={styles.detailsNav} aria-labelledby={headingId}>
        {entries.map(entry => (
          <button
            key={entry.key}
            type="button"
            className={styles.detailsEntry}
            aria-current={current === entry.key || undefined}
            aria-describedby={marked[entry.key] ? `${headingId}-unsaved` : undefined}
            onClick={() => onOpen(entry.key)}
          >
            {entry.title}
            {marked[entry.key] && <span className={styles.unsaved} aria-hidden="true" />}
          </button>
        ))}
        <span id={`${headingId}-unsaved`} hidden>Unsaved changes or a problem to fix</span>
      </nav>
    </details>
  );
}
