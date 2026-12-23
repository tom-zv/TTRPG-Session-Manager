import { useEffect, useRef, useState, type ReactNode } from "react";
import { hasOpenModalDialog } from "src/services/keyboard/shortcuts.js";
import type { HistoryEntry, HistoryPreview } from "shared/DTO/encounterHistory.js";
import { useHistory, type HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { Activity, describeEntry, type Review } from "./Activity.js";
import { entryTitle } from "./activityText.js";
import { GmActivity } from "./GmActivity.js";
import type { Reopened } from "../../../../hooks/useCombatTargets.js";
import type { ReopenedInput } from "../../Shared/reopenDraft.js";
import { ReversalPanel } from "./ReversalPanel.js";
import { lineText, lineWarns, movesTurn, useCorrections, type OpenReview, type Reopening } from "./useCorrections.js";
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

function toolLabel(name: Tab, count?: number, due?: boolean) {
  if (name === "Effects") return `Effects overview${count ? ` · ${count}` : ""}${due ? " · Damage due" : ""}`;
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
  /** Whether it never left, for want of a connection. */
  unsent?: () => boolean;
  /** The round and turn on the board, for the GM's log. */
  now?: string;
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
  /** An effect waits for the GM to enter its damage. */
  damageDue?: boolean;
  /** A tool to bring to the front, once per count. */
  show?: { tab: Tab; count: number };
  /** An action to bring up in Activity, by its version, once per count. The way back leads to the Grave. */
  find?: { version: number; count: number };
  /** An action to undo from where it was made, once per count. It follows the rule of the bar. */
  undoing?: { entry: HistoryEntry; count: number };
  /** Where an action that is undone to be edited opens as a draft. */
  reopening?: Reopening;
  /** A reopened draft that was canceled, once per count. Its action is still undone. */
  abandoned?: Reopened & { count: number };
  /** Opens the turn review, for a save that only the end of this turn asks for. */
  reviewTurn?: () => void;
};

const EFFECTS_START: EffectsPlace = { by: "target", scroll: 0 };

export function Console({ slots = {}, pendingCount, isGm = true, toolbarEnd, counts, drafts, version, confirm, unanswered, unsent, now, reveal = 0, show, find, undoing, reopening, abandoned, reviewTurn, review: turnReview, cue, pendingSeen, marks, damageDue, ...scope }: ConsoleProps) {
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
  // The action to bring into view. One that the Grave asked for leads back there.
  const [finding, setFinding] = useState<{ version: number; grave?: true }>();
  const [showUndone, setShowUndone] = useState(false);
  const [searched, setSearched] = useState(find?.count);
  if (find && searched !== find.count) {
    setSearched(find.count);
    setFinding({ version: find.version, grave: true });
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
    if (!fresh) corrections.clear();
    setFromEffects(undefined);
    setEffectsPlace(EFFECTS_START);
    saveGoal.current = undefined;
    setPrefs({ ...prefs, expanded: true, tab: name });
  };

  const [review, setReview] = useState<(Review & { version: number }) | null>(null);
  if (review && !confirm) setReview(null);
  // An action that is looked up is found whether or not it still stands. The GM's own choice comes back after it.
  const listed = !isGm ? undefined : showUndone || finding !== undefined ? "show" : "hide";
  const { first, entries: rows, failed, retry, hasOlder, busy, loadOlder, refresh, refreshing } = useHistory(scope, isGm || expanded, version, listed);
  // Any change can alter whom a player may see, so their rows wait for the new page.
  const entries = !isGm && refreshing ? undefined : rows;
  // The rows after the board on screen wait, so an action is missing only once the pages reach past it.
  const sought = finding?.version;
  const target = sought === undefined ? undefined : rows?.find(row => row.version === sought);
  const searching = sought !== undefined && !failed && !target && (!first || !rows || busy || first.version < sought || version !== undefined && version < sought || !!hasOlder && !rows.some(row => row.version < sought));
  const older = searching && !busy && !!rows && !!first && first.version >= sought && !!hasOlder && (version === undefined || version >= sought);
  useEffect(() => { if (older) loadOlder(); });
  const writable = confirm && first?.phase === "running" && first.version === version;
  const openReview = (choice: Review) => {
    if (writable && !busy) setReview({ ...choice, version });
  };
  // The control that was pressed goes or names another action now, so the keyboard moves on to what takes it back.
  // `row` is the action it was about, for when the line cannot take it.
  const moving = useRef<{ to: "redo" | "undo" | "review" | "line"; row?: string } | undefined>(undefined);
  const corrections = useCorrections({ scope, version, writable: isGm && !!writable, busy, confirm, unanswered, unsent, refresh, rows: entries,
    reopening: reopening && { ...reopening, open: (input, about) => {
      const problem = reopening.open(input, about);
      // The draft is on the board, which the tool covers. Without one the keyboard goes to what restores the action.
      if (problem) moving.current = { to: "redo", row: about.operationId };
      else setPrefs(value => ({ ...value, expanded: false }));
      return problem;
    } } });
  const answered = async (kind: HistoryPreview["kind"], row: string, result: ReturnType<typeof corrections.send>) => {
    const answer = await result;
    if (answer === "done") moving.current = { to: kind === "redo" ? "undo" : "redo", row };
    return answer;
  };
  const correct = (entry: HistoryEntry, from: OpenReview["from"], input?: ReopenedInput) => {
    const kind = entry.isEffective ? "undo" : "redo";
    const pressed = corrections.press(entry, kind, from, input);
    if (pressed === "review") setPrefs({ ...prefs, expanded: true, tab: "Activity" });
    else if (pressed) void answered(kind, entry.operationId, pressed);
  };
  const heard = useRef(abandoned?.count);
  useEffect(() => {
    if (!abandoned || heard.current === abandoned.count) return;
    heard.current = abandoned.count;
    setPrefs(value => ({ ...value, expanded: true, tab: "Activity" }));
    corrections.say(`${abandoned.title} · Left undone`, { operationId: abandoned.operationId });
    // The line of the tool, which opens with the next render. The bar's own Redo goes then.
    moving.current = { to: "line", row: abandoned.operationId };
  }, [abandoned, corrections]);
  if (corrections.review && !corrections.sending && !(expanded && active === "Activity")) corrections.closeReview();
  const asked = useRef(undoing?.count);
  useEffect(() => {
    if (!undoing || asked.current === undoing.count) return;
    if (corrections.running) asked.current = undoing.count;
    // It waits for these rows to be read too. By then its board can be gone, and nothing is sent for another one.
    if (!corrections.ready) return;
    asked.current = undoing.count;
    const { entry } = undoing;
    if (entry.isEffective && entry.correction?.ok && entry.correction.preview.version === version) correct(entry, "bar");
  });
  // Recovery of a turn belongs only in Activity. The server names the newest Undo that stands, and nothing older is offered for it.
  const last = first?.undone?.last;
  const undo = writable ? entries?.find(row => row.isEffective && row.correction?.ok && !movesTurn(row)) : undefined;
  const redo = writable && last?.correction?.ok && last.correction.preview.targets.length === 1 && !movesTurn(last) ? last : undefined;
  const latest = entries?.[0];
  const { line } = corrections;
  const fresh = line && (line.status === "sending" || line.status === "checking" || line.status === "unread" || version === undefined || version <= line.at);
  const summary = isGm && fresh ? lineText(line) : latest ? isGm ? entryTitle(latest) : describeEntry(latest)
    : failed ? "Activity unavailable" : entries ? "No activity yet" : "Loading activity…";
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
    if (corrections.review) {
      const { from, entry } = corrections.review;
      corrections.closeReview();
      if (from !== "bar") {
        moving.current = { to: from === "row" ? "review" : "line", row: entry.operationId };
        return;
      }
    }
    // The Grave puts the keyboard back on the link that led here.
    if (finding?.grave && slots.Grave) return openTool("Grave");
    bar.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
    focusLink.current = linked?.from;
    setLinked(undefined);
    setPrefs({ ...prefs, ...(linked?.tab ? { tab: linked.tab } : { expanded: false }) });
  }
  const root = useRef<HTMLElement>(null);
  const hadReview = useRef(false);
  const reviewed = useRef<string>(undefined);
  const search = target && finding;
  const begun = useRef<object>(undefined);
  const reached = useRef<object>(undefined);
  // The keyboard is on the action that was found, which is drawn again whenever the pages are read from the start.
  const onFound = useRef(false);
  useEffect(() => {
    // The link that led here is gone with its tool.
    if (finding !== undefined && begun.current !== finding) {
      begun.current = finding;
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
    } else if (onFound.current && document.activeElement === document.body) {
      root.current?.querySelector<HTMLElement>("[data-found]")?.focus({ preventScroll: true });
    }
    // A review that closed by itself took its buttons along.
    const open = corrections.review?.entry.operationId;
    if (reviewed.current !== undefined && open === undefined && expanded && active === "Activity") moving.current ??= { to: "line", row: reviewed.current };
    reviewed.current = open;
    const goal = moving.current;
    if (goal) {
      const focused = document.activeElement;
      const pick = (selector: string) => root.current?.querySelector<HTMLElement>(selector);
      const { to } = goal;
      const row = goal.row === undefined ? null : pick(`[data-row="${CSS.escape(goal.row)}"]`);
      // Whatever restores the action, else the line about it, else the action, else the tool. The line comes once it is known what it offers.
      const rest = () => pick("[data-line-redo]:enabled") ?? (corrections.settled ? pick("[data-line]") ?? row ?? pick('[data-tab="Activity"]') : null);
      // The second click of a pair lands on the disabled control, which gives the keyboard to the tool around it.
      if (focused && focused !== document.body && !(root.current?.contains(focused) && focused.matches(':disabled, [role="region"]'))) moving.current = undefined;
      else {
        const spot = !expanded ? to === "line" ? null : pick(`[data-bar="${to}"]:enabled`) ?? (corrections.ready ? pick("[data-bar]:enabled") ?? pick("[data-tab-button]") : null)
          : to === "review" ? row?.closest("article")?.querySelector<HTMLElement>("[data-act]") ?? rest()
          : to === "undo" ? corrections.ready ? row ?? rest() : null
          : rest();
        if (spot) {
          moving.current = undefined;
          spot.focus({ preventScroll: true });
        }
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
      onFocus={event => { onFound.current = !!event.target.closest("[data-found]"); }}
      // A row that is taken away while it has the keyboard sends no blur that React passes on.
      onBlur={event => { if (!event.relatedTarget) onFound.current = false; }}
      onKeyDownCapture={event => {
        // A press gives a control another meaning, or moves the keyboard. A key still held from it does nothing more.
        if (isGm && event.repeat && (event.key === "Enter" || event.key === " ") && event.target instanceof HTMLButtonElement) event.preventDefault();
      }}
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
              return <button key={name} type="button" aria-expanded={open} data-tab-button={name === "Activity" || undefined}
                aria-label={toolLabel(name, count, damageDue)} data-warn={(name === "Pending" && !!count) || undefined}
                onClick={() => open ? dismiss() : openTool(name)}>
                <span className={styles.icon} aria-hidden="true">{TOOL_ICONS[name]}</span>
                {name}{!!count && <strong data-warn={name === "Pending" || undefined}>{count}</strong>}{marks?.[name]}{name === "Effects" && damageDue && <span className={styles.due} title="Damage due" />}
                {name === "Activity" && !expanded && <span className={styles.summary} title={summary}
                  {...(fresh && { role: "status", "data-warn": lineWarns(line) || undefined })}>{summary}</span>}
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
              <button key={entry.operationId} type="button" title={entryTitle(entry)} disabled={!corrections.ready} data-bar={entry.isEffective ? "undo" : "redo"}
                onClick={event => { if (event.detail < 2) correct(entry, "bar"); }}>{entry.isEffective ? "Undo" : "Redo"}</button>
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
        {isGm && active === "Notes" && <h2>{active}</h2>}
        {active !== "Activity" ? <ToolClose value={dismiss}><ReserveLinkContext value={isGm ? link : undefined}>
          <EffectsLinkContext value={isGm ? effectsLink : undefined}>{slots[active]}</EffectsLinkContext></ReserveLinkContext></ToolClose> : isGm ? (
          <GmActivity scope={scope} corrections={corrections} back={dismiss} press={(entry, input) => correct(entry, "row", input)}
            restore={entry => correct(entry, "line")}
            send={(entry, preview, input) => answered(preview.kind, entry.operationId, corrections.send(entry, preview, input))} noRoom={reopening?.ready ? reopening.noRoom : undefined} now={now} entries={entries ?? []} found={sought}
            undone={{ shown: listed === "show", count: first?.undone?.count, toggle: () => { setFinding(undefined); setShowUndone(listed !== "show"); } }}
            find={entry => setFinding({ version: entry.version })}
            notice={failed ? <p>Activity unavailable. <button type="button" onClick={retry}>Retry</button></p> : !entries ? <p>Loading activity…</p> : undefined}
            finding={finding && <p className={styles.finding}>
              {finding.grave && <button type="button" className="btn btn-sm btn-secondary" ref={backButton} onClick={dismiss}>Back to Grave</button>}
              <span role="status">{target ? "" : failed ? "The original action could not be looked up." : searching ? "Looking for the original action…"
                : "The original action is no longer in Activity."}</span>
            </p>}
            older={hasOlder && <button type="button" className={styles.older} disabled={busy} onClick={loadOlder}>Load older</button>} />
        ) : failed ? (
          <p>Activity unavailable. <button type="button" onClick={retry}>Retry</button></p>
        ) : !entries ? <p>Loading activity…</p> : (
          <>
            <Activity entries={entries} review={writable ? openReview : undefined} busy={busy} />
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
