import { createContext, useContext, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { FiCheck, FiSliders } from "react-icons/fi";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import styles from "./BuildShell.module.css";

/** One thing the open stop changes, for the bar under the header ("Level 2 → 3"). */
export type StopEffect = { label: string; was?: string; now: string };

/** The Build view's layout, for the stops it hosts. Outside the view (a stop on its own) it is `medium`. */
export const BuildLayoutContext = createContext<PcSheetLayout>("medium");

/** Where the open stop says what it changes; the view shows the current values without one. */
export const StopEffectsContext = createContext<((effects: StopEffect[] | undefined) => void) | null>(null);

/** Tells the view what Confirm of this stop changes, while the stop is mounted. */
export function useStopEffects(effects: StopEffect[]) {
  const report = useContext(StopEffectsContext);
  const key = JSON.stringify(effects);
  useEffect(() => {
    report?.(JSON.parse(key) as StopEffect[]);
  }, [report, key]);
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

export type DecisionState = "done" | "open" | "skipped" | "auto";

/** One decision of a stop: a row with its answer and buttons; its chooser or editor is the workspace. */
export type StopDecision = {
  key: string;
  label: string;
  state: DecisionState;
  answer?: ReactNode;
  note?: ReactNode;
  /** The row's buttons (Choose…, Skip for now). */
  actions?: ReactNode;
  /** Drawn in the workspace while this decision is in focus. */
  workspace: ReactNode;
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
export function focusedDecision(decisions: StopDecision[], focus: DecisionFocus, fallback?: string): StopDecision | undefined {
  return decisions.find(decision => decision.key === focus.key)
    ?? decisions.find(decision => decision.state === "open")
    ?? decisions.find(decision => decision.key === fallback)
    ?? decisions[0];
}

const MARKERS: Record<DecisionState, ReactNode> = {
  done: <FiCheck />, open: "○", skipped: "–", auto: "·",
};

type StopShellProps = {
  /** The form's name ("Level 4", "Origin"). */
  label: string;
  heading: string;
  headingNote?: string;
  decisions: StopDecision[];
  focus: DecisionFocus;
  /** In focus when nothing is chosen and nothing is open. */
  fallback?: string;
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
 * A stop's form (design §7): its decisions as rows, the workspace of the one in focus beside them at
 * the wide layout (under its row otherwise), and one foot bar with Confirm.
 */
export function StopShell({ label, heading, headingNote, decisions, focus, fallback, after, hint, hintId, actions, onSubmit, children }: StopShellProps) {
  const layout = useContext(BuildLayoutContext);
  const focused = focusedDecision(decisions, focus, fallback);
  const workspaceId = `${focus.prefix}-workspace`;
  const beside = layout === "wide";
  const { returning, returned } = focus;
  useEffect(() => {
    if (returning === null) return;
    document.getElementById(rowId(focus, returning))?.focus();
    returned();
  });

  // Working in the workspace keeps its decision in focus, even once another one is open.
  const hold = () => {
    if (focus.key === undefined && focused) focus.set(focused.key);
  };
  const workspace = focused && (
    <section id={workspaceId} className={styles.workspace} aria-label={focused.label} onFocusCapture={hold}>{focused.workspace}</section>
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
        <h3 className={styles.sectionHeading}>
          {heading}
          {headingNote && <span className={styles.headingNote}>{headingNote}</span>}
        </h3>
        <ol className={styles.decisions}>
          {decisions.map(decision => {
            const isFocused = decision === focused;
            const labelId = `${rowId(focus, decision.key)}-label`;
            const answerId = `${rowId(focus, decision.key)}-answer`;
            return [
              <li key={decision.key} className={styles.decision} data-state={decision.state} data-focus={isFocused || undefined} aria-labelledby={labelId}>
                <span className={styles.decisionState} aria-hidden="true">{MARKERS[decision.state]}</span>
                <button
                  id={rowId(focus, decision.key)}
                  type="button"
                  className={styles.decisionMain}
                  aria-labelledby={labelId}
                  aria-describedby={decision.answer !== undefined ? answerId : undefined}
                  aria-current={isFocused || undefined}
                  aria-controls={isFocused && beside ? workspaceId : undefined}
                  onClick={() => focus.set(decision.key)}
                >
                  <span id={labelId} className={styles.decisionLabel}>{decision.label}</span>
                  {decision.answer !== undefined && <span id={answerId} className={styles.decisionAnswer}>{decision.answer}</span>}
                  {decision.note !== undefined && <span className={styles.decisionNote}>{decision.note}</span>}
                </button>
                {decision.actions && <span className={styles.decisionActions}>{decision.actions}</span>}
              </li>,
              !beside && isFocused && <li key={`${decision.key}:workspace`} className={styles.inlineWorkspace}>{workspace}</li>,
            ];
          })}
        </ol>
        {after}
      </div>
      {beside && <div className={styles.workspaceColumn}>{workspace}</div>}
      <div className={styles.foot}>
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
 * Details under the track (design §7): its sections as entries. Choosing one shows it in the main
 * area; an entry whose section holds an unsaved change or a field error is marked.
 */
export function DetailsNav<K extends string>({ entries, current, marked, onOpen }: {
  entries: readonly DetailsEntry<K>[];
  current: K | null;
  marked: Partial<Record<K, boolean>>;
  onOpen: (key: K) => void;
}) {
  const headingId = useId();
  const layout = useContext(BuildLayoutContext);
  return (
    <div className={styles.detailsBox} data-layout={layout}>
      <h3 id={headingId} className={styles.subheading}>Details</h3>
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
    </div>
  );
}
