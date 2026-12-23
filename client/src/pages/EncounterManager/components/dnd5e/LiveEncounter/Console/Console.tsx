import { useEffect, useRef, useState, type ReactNode } from "react";
import { hasOpenModalDialog } from "src/services/keyboard/shortcuts.js";
import type { HistoryPreview } from "shared/DTO/encounterHistory.js";
import { useHistory, type HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { Activity, describeEntry, type Review } from "./Activity.js";
import { ReversalPanel } from "./ReversalPanel.js";
import { FiActivity, FiBell, FiUserPlus } from "react-icons/fi";
import { EffectsIcon, GraveIcon, NotesIcon, ScheduleIcon } from "../../Shared/toolIcons.js";
import { ToolClose } from "../../Shared/toolClose.js";
import { EffectsLinkContext, type EffectsPlace } from "./effectsLink.js";
import { ReserveLinkContext } from "./reserveLink.js";
import styles from "./Console.module.css";

const TOOL_ICONS: Record<Tab, ReactNode> = {
  Activity: <FiActivity />, Pending: <FiBell />, Effects: <EffectsIcon />, Reserves: <FiUserPlus />,
  Schedule: <ScheduleIcon />, Notes: <NotesIcon />, Grave: <GraveIcon />,
};

type Tab = "Activity" | "Pending" | "Effects" | "Reserves" | "Schedule" | "Notes" | "Grave";
type Slots = Partial<Record<Exclude<Tab, "Activity">, ReactNode>>;
const tabs: Tab[] = ["Activity", "Pending", "Effects", "Reserves", "Schedule", "Notes", "Grave"];

function toolLabel(name: Tab, count?: number) {
  if (name === "Effects") return count ? `Effects overview · ${count}` : "Effects overview";
  if (!count) return undefined;
  if (name === "Pending") return `${count} pending`;
  if (name === "Grave") return `${count} ${count === 1 ? "combatant" : "combatants"} in the grave`;
  return `${name} ${count}`;
}

function preferences(key: string) {
  try {
    const [expanded, height, tab] = localStorage.getItem(key)?.split("/") ?? [];
    return {
      expanded: expanded === "open",
      height: height === "320" ? 320 : 200,
      tab: tabs.find(name => name === tab) ?? tabs[0],
    };
  } catch {
    return { expanded: false, height: 200, tab: tabs[0] };
  }
}

type ConsoleProps = HistoryScope & {
  slots?: Slots;
  pendingCount?: number;
  isGm?: boolean;
  toolbarEnd?: ReactNode;
  counts?: Partial<Record<Tab, number>>;
  drafts?: (string | undefined)[];
  version?: number;
  confirm?: (preview: HistoryPreview) => Promise<boolean>;
  unanswered?: () => boolean;
  /** Counts the requests to bring Activity to the front, as a send without an answer asks for. */
  reveal?: number;
  /** The GM's turn review stands where a tool does. A tool opened over it returns to it. */
  review?: { node: ReactNode; close: () => void };
  /** A notice over the bar while nothing is open there. */
  cue?: (openPending: () => void) => ReactNode;
  /** Called while Pending is in view. */
  pendingSeen?: () => void;
  /** Marks a tool that holds a draft. */
  marks?: Partial<Record<Tab, ReactNode>>;
  /** A tool to bring to the front, once per count. */
  show?: { tab: Tab; count: number };
  /** An action to bring up in Activity, by its version, once per count. The way back leads to the Grave. */
  find?: { version: number; count: number };
  /** An action to review for Undo from where it was made, by its version, once per count. */
  undoing?: { version: number; count: number };
  /** Opens the turn review, for a save that only the end of this turn asks for. */
  reviewTurn?: () => void;
};

const EFFECTS_START: EffectsPlace = { by: "target", scroll: 0 };

export function Console({ slots = {}, pendingCount, isGm = true, toolbarEnd, counts, drafts, version, confirm, unanswered, reveal = 0, show, find, undoing, reviewTurn, review: turnReview, cue, pendingSeen, marks, ...scope }: ConsoleProps) {
  const key = `ttrpg.console.${scope.userId}`;
  const [prefs, setPrefs] = useState(() => isGm ? { expanded: false, height: 200, tab: tabs[0] } : preferences(key));
  const { expanded, height, tab } = prefs;
  const [revealed, setRevealed] = useState(reveal);
  if (revealed !== reveal) {
    setRevealed(reveal);
    setPrefs({ ...prefs, expanded: true, tab: "Activity" });
  }
  const [shown, setShown] = useState(show?.count);
  if (show && shown !== show.count) {
    setShown(show.count);
    setPrefs({ ...prefs, expanded: true, tab: show.tab });
  }
  const [finding, setFinding] = useState<number>();
  const [searched, setSearched] = useState(find?.count);
  if (find && searched !== find.count) {
    setSearched(find.count);
    setFinding(find.version);
    setPrefs({ ...prefs, expanded: true, tab: "Activity" });
  }
  const available = tabs.filter(name => name === "Activity" || slots[name]);
  const active = available.includes(tab) ? tab : "Activity";
  if (active !== tab) setPrefs({ ...prefs, tab: active });
  if (finding !== undefined && (!expanded || active !== "Activity")) setFinding(undefined);
  useEffect(() => {
    if (isGm) return;
    try {
      localStorage.setItem(key, [expanded ? "open" : "closed", height, active].join("/"));
    } catch {
      // Preferences remain usable for this session when storage is blocked.
    }
  }, [key, expanded, height, active, isGm]);

  // Reserves opened from a reminder, and where that reminder was read.
  const [linked, setLinked] = useState<{ memberIds: number[]; from: string; tab?: Tab }>();
  // Where the GM reads the effects, and the link that led from there to a save.
  const [effectsPlace, setEffectsPlace] = useState(EFFECTS_START);
  const [fromEffects, setFromEffects] = useState<string>();
  const [reviewShown, setReviewShown] = useState(!!turnReview);
  if (reviewShown !== !!turnReview) {
    setReviewShown(!!turnReview);
    setLinked(undefined);
    if (turnReview) setPrefs({ ...prefs, expanded: false });
    else setFromEffects(undefined);
  }
  const saveGoal = useRef<string>(undefined);
  const reviewing = !!turnReview && !expanded;
  const popup = expanded || reviewing;
  const pendingOpen = expanded && active === "Pending";
  useEffect(() => { if (pendingOpen) pendingSeen?.(); });
  const openTool = (name: Tab) => {
    setLinked(undefined);
    setFinding(undefined);
    setFromEffects(undefined);
    setEffectsPlace(EFFECTS_START);
    saveGoal.current = undefined;
    setPrefs({ ...prefs, expanded: true, tab: name });
  };

  const [review, setReview] = useState<(Review & { version: number }) | null>(null);
  if (review && !confirm) setReview(null);
  const { first, entries: rows, failed, retry, hasOlder, busy, loadOlder, refresh, refreshing } = useHistory(scope, isGm || expanded, version);
  // Any change can alter whom a player may see, so their rows wait for the new page.
  const entries = !isGm && refreshing ? undefined : rows;
  // The rows after the board on screen wait, so an action is missing only once the pages reach past it.
  const target = finding === undefined ? undefined : rows?.find(row => row.version === finding);
  const searching = finding !== undefined && !failed && !target && (!first || !rows || busy || first.version < finding || version !== undefined && version < finding || !!hasOlder && !rows.some(row => row.version < finding));
  const older = searching && !busy && !!rows && !!first && first.version >= finding && !!hasOlder && (version === undefined || version >= finding);
  useEffect(() => { if (older) loadOlder(); });
  const writable = confirm && first?.phase === "running" && first.version === version;
  const openReview = (choice: Review) => {
    if (writable && !busy) setReview({ ...choice, version });
  };
  const [asked, setAsked] = useState(undoing?.count);
  if (undoing && asked !== undoing.count) {
    setAsked(undoing.count);
    const entry = entries?.find(row => row.version === undoing.version);
    if (entry?.isEffective && entry.correction?.ok) openReview({ entry, rewind: false });
  }
  const eligible = writable ? entries?.filter(row => row.correction?.ok) : undefined;
  // Recovery of a turn (including a compound reversal) belongs only in Activity.
  const actions = new Set(entries?.filter(entry => !entry.summary.split(", ").includes("Turn advanced"))
    .map(entry => entry.operationId));
  const ordinary = eligible?.filter(row => row.correction?.ok &&
    row.correction.preview.targets.every(target => actions.has(target.operationId)));
  const undo = ordinary?.find(row => row.isEffective);
  // An older hit may have been undone more recently than a newer one.
  const redoByReversal = new Map(ordinary?.flatMap(row => !row.isEffective && row.correction?.ok
    ? [[row.correction.preview.targets[0]?.expectedLastReversalId, row] as const] : []));
  const lastUndo = entries?.find(row => redoByReversal.has(row.operationId));
  const redo = lastUndo ? redoByReversal.get(lastUndo.operationId) : ordinary?.find(row => !row.isEffective);
  const latest = entries?.[0];
  const summary = latest ? describeEntry(latest) : failed ? "Activity unavailable" : entries ? "No activity yet" : "Loading activity…";
  const bar = useRef<HTMLDivElement>(null);
  const focusLink = useRef<string>(undefined);
  const backButton = useRef<HTMLButtonElement>(null);
  const leadsBack = fromEffects !== undefined && !!slots.Effects && (reviewing || pendingOpen);
  function dismiss() {
    if (reviewing) turnReview.close();
    if (leadsBack) {
      focusLink.current = fromEffects;
      setFromEffects(undefined);
      return setPrefs({ ...prefs, expanded: true, tab: "Effects" });
    }
    if (reviewing) return;
    // The Grave puts the keyboard back on the link that led here.
    if (finding !== undefined && slots.Grave) return openTool("Grave");
    bar.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
    focusLink.current = linked?.from;
    setLinked(undefined);
    setPrefs({ ...prefs, ...(linked?.tab ? { tab: linked.tab } : { expanded: false }) });
  }
  const root = useRef<HTMLElement>(null);
  const hadReview = useRef(false);
  const search = target && searched;
  const begun = useRef<number>(undefined);
  const reached = useRef<number>(undefined);
  useEffect(() => {
    // The link that led here is gone with its tool.
    if (finding !== undefined && begun.current !== searched) {
      begun.current = searched;
      backButton.current?.focus({ preventScroll: true });
    }
    // Once per search. A new version reads the pages again, and the row that comes back never moves the GM a second time.
    if (search !== undefined && reached.current !== search) {
      reached.current = search;
      const focused = document.activeElement;
      if (!focused || focused === document.body || focused === backButton.current) {
        const row = root.current?.querySelector<HTMLElement>("[data-found]");
        row?.scrollIntoView?.({ block: "center" });
        row?.focus({ preventScroll: true });
      }
    }
    const from = focusLink.current;
    if (from !== undefined && !linked) {
      focusLink.current = undefined;
      const buttons = [...root.current?.querySelectorAll<HTMLElement>("[data-reserve-link], [data-return]") ?? []];
      // The save it led to may be settled by now, and the link gone with it.
      (buttons.find(button => (button.dataset.reserveLink ?? button.dataset.return) === from)
        ?? root.current?.querySelector<HTMLElement>("[data-tab]"))?.focus({ preventScroll: true });
    }
    const save = saveGoal.current;
    if (save !== undefined && (reviewing || pendingOpen)) {
      saveGoal.current = undefined;
      const line = [...root.current?.querySelectorAll<HTMLElement>("[data-save]") ?? []].find(({ dataset }) => dataset.save === save)
        ?? root.current?.querySelector<HTMLElement>("[data-tab]");
      line?.focus({ preventScroll: true });
      line?.scrollIntoView?.({ block: "nearest" });
    }
    // Leaving the review, or the advance it sent, gives focus back to the turn bar.
    const left = hadReview.current && !turnReview;
    hadReview.current = !!turnReview;
    if (left && (!document.activeElement || document.activeElement === document.body)) {
      document.querySelector<HTMLElement>("[data-next-turn]")?.focus({ preventScroll: true });
    }
  });
  const link = {
    open: (memberIds: number[], from: string) => {
      setLinked({ memberIds, from, tab: reviewing ? undefined : active });
      setPrefs({ ...prefs, expanded: true, tab: "Reserves" });
    },
    opened: linked && { memberIds: linked.memberIds, back: linked.tab ? `Back to ${linked.tab}` : "Back to review" },
  };
  const effectsLink = {
    place: effectsPlace, move: setEffectsPlace, leadsBack,
    openSave: ({ key: save, projected }: { key: string; projected: boolean }, from: string) => {
      setFromEffects(from);
      saveGoal.current = save;
      if (!projected) setPrefs({ ...prefs, expanded: true, tab: "Pending" });
      else if (turnReview) setPrefs({ ...prefs, expanded: false });
      else reviewTurn?.();
    },
  };
  useEffect(() => {
    if (!isGm || !popup) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || hasOpenModalDialog() ||
          bar.current?.closest("[inert]") || document.querySelector('[role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) dismiss();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  });

  return (
    <section ref={root} aria-label="Encounter console" className={styles.console} data-tools={isGm || undefined} data-draft={!!drafts?.[0] || undefined}
      onKeyDown={event => {
        if (isGm && popup && event.key !== "Escape" && event.currentTarget.contains(event.target as Node)) event.stopPropagation();
      }}
      style={{ height: !isGm && expanded ? height : undefined }}>
      {isGm ? <>
        {cue && <div role="status">{!popup && cue(() => openTool("Pending"))}</div>}
        {popup && <button type="button" tabIndex={-1} aria-label={reviewing ? "Dismiss turn review" : "Dismiss encounter tool"}
          className={styles.backdrop} onClick={dismiss} />}
        <div ref={bar} className={styles.bar}>
          {(() => {
            const toolButton = (name: Tab) => {
              const open = expanded && active === name;
              const count = name === "Pending" ? pendingCount : counts?.[name];
              return <button key={name} type="button" aria-expanded={open}
                aria-label={toolLabel(name, count)} data-warn={(name === "Pending" && !!count) || undefined}
                onClick={() => open ? dismiss() : openTool(name)}>
                <span className={styles.icon} aria-hidden="true">{TOOL_ICONS[name]}</span>
                {name}{!!count && <strong data-warn={name === "Pending" || undefined}>{count}</strong>}{marks?.[name]}
                {name === "Activity" && !expanded && <span className={styles.summary} title={summary}>{summary}</span>}
              </button>;
            };
            return <>
              <div className={styles.barStart}>{toolButton("Activity")}</div>
              <div className={styles.toolGroup}>{available.filter(name => name !== "Activity").map(toolButton)}</div>
            </>;
          })()}
          <div className={styles.barEnd}>
            {/* With nothing to undo the button stays, disabled, so the bar does not shift when a first entry arrives. */}
            {!expanded && !undo && confirm && first?.phase === "running" && <button type="button" disabled>Undo</button>}
            {!expanded && [undo, redo].map(entry => entry && (
              <button key={entry.operationId} type="button" title={describeEntry(entry)} disabled={busy}
                onClick={() => openReview({ entry, rewind: false })}>{entry.isEffective ? "Undo" : "Redo"}</button>
            ))}
            {drafts?.map((action, index) => action && <span key={index} className={styles.draftName}>{index ? "Held" : "Draft"} · {action}</span>)}
            {toolbarEnd}
          </div>
        </div>
      </> : (
        <div className={styles.bar}>
          <button type="button" className={styles.toggle} aria-expanded={expanded}
            onClick={() => setPrefs({ ...prefs, expanded: !expanded })}>
            {!expanded && <span className={styles.icon} aria-hidden="true">{TOOL_ICONS.Activity}</span>}
            {expanded ? "Collapse" : "Activity"}
          </button>
          {expanded && available.map(name => (
            <button key={name} type="button" aria-pressed={name === active}
              onClick={() => setPrefs({ ...prefs, tab: name })}>{name}</button>
          ))}
          {!!pendingCount && slots.Pending && <button type="button"
            onClick={() => setPrefs({ ...prefs, expanded: true, tab: "Pending" })}>{pendingCount} pending</button>}
          {expanded && <button type="button" className={styles.size}
            onClick={() => setPrefs({ ...prefs, height: height === 200 ? 320 : 200 })}>
            {height === 200 ? "Taller" : "Shorter"}
          </button>}
        </div>
      )}
      {reviewing && <div key="review" className={styles.body} role="region" aria-label="Before advancing" data-tab="Review">
        <ToolClose value={dismiss}><ReserveLinkContext value={link}>{turnReview.node}</ReserveLinkContext></ToolClose>
      </div>}
      {expanded && <div key={active} className={styles.body} role="region" aria-label={active} data-tab={active} tabIndex={0}>
        {/* These bring their own header. */}
        {isGm && !["Reserves", "Schedule", "Pending", "Effects", "Grave"].includes(active) && <h2>{active}</h2>}
        {finding !== undefined && active === "Activity" && <p className={styles.finding}>
          <button type="button" className="btn btn-sm btn-secondary" ref={backButton} onClick={dismiss}>Back to Grave</button>
          <span role="status">{target ? "" : failed ? "The original action could not be looked up." : searching ? "Looking for the original action…"
            : "The original action is no longer in Activity."}</span>
        </p>}
        {active !== "Activity" ? <ToolClose value={dismiss}><ReserveLinkContext value={isGm ? link : undefined}>
          <EffectsLinkContext value={isGm ? effectsLink : undefined}>{slots[active]}</EffectsLinkContext></ReserveLinkContext></ToolClose> : failed ? (
          <p>Activity unavailable. <button type="button" onClick={retry}>Retry</button></p>
        ) : !entries ? <p>Loading activity…</p> : (
          <>
            <Activity entries={entries} review={writable ? openReview : undefined} isGm={isGm} busy={busy} found={finding} />
            {hasOlder && <button type="button" className="btn btn-secondary" disabled={busy} onClick={loadOlder}>
              Load older
            </button>}
          </>
        )}
      </div>}
      {review && confirm && version !== undefined && (
        <ReversalPanel review={review} entries={writable && review.version === version && entries ? entries : []} runId={first?.runId ?? null}
          version={version} encounterId={scope.encounterId} busy={busy} refresh={refresh}
          confirm={confirm} unanswered={unanswered} close={() => setReview(null)} />
      )}
    </section>
  );
}
