import { createPortal } from "react-dom";
import { FiBook, FiBookOpen, FiChevronRight, FiUsers } from "react-icons/fi";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CompositionDefinition, EncounterComposition } from "shared/DTO/encounterLibrary.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { additionArrived } from "shared/domain/encounters/dnd5e/combat/composition.js";
import { playVersion, SCHEDULE_LIMITS, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { Button } from "src/components/Button/Button.js";
import { readAgain } from "src/api/query/useCampaignQueries.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { LibraryRefusal, useLibrary, useLibraryWrite, usePendingComposition, type LibraryWrite } from "src/pages/EncounterManager/api/dnd5e/encounters/libraryApi.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { usePrepTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import { encounterNameError } from "src/pages/EncounterManager/encounterName.js";
import type { PrepActions } from "src/pages/EncounterManager/services/dnd5e/Actions/PrepActions.js";
import { sameJson } from "src/pages/Compendium/components/pcSheet/features/buildChanges.js";
import { useEntryCheck } from "./CompositionLibraryCheck.js";
import { EntryEditor } from "./CompositionLibraryEditor.js";
import { boardParts, counted, countEntry, countText, EntryPreview, rosterSentence } from "./CompositionLibraryEntry.js";
import { SavePane } from "./CompositionLibrarySave.js";
import styles from "./CompositionLibrary.module.css";

interface Scope {
  campaignId: number;
  userId: number;
}
/** How a host tells what became of a request. */
export interface BoardLink {
  /** The last request got no answer, so it may have been applied. */
  unconfirmed: () => boolean;
  /** Reads the board again. */
  reread: () => Promise<unknown> | undefined;
  readFailed: boolean;
  /** Grows with every state read from the server. */
  syncs: number;
  /** Why the server refused. */
  problem?: string | null;
}
interface Board extends Scope {
  encounter: DnD5eEncounter;
  prep: Pick<PrepActions, "applyComposition">;
  disabled: boolean;
  afterApply?: () => void;
  /** Takes the GM to a combatant that is already here. */
  locate?: (instanceId: number) => void;
  link?: BoardLink;
}
/** The campaign party beside this board, offered only after a library entry made the encounter. */
export interface MissingParty {
  names: string[];
  adding: boolean;
  failed: boolean;
  add: () => void;
  /** The party or the board has to be read before anyone can be added. */
  retry?: () => void;
}
interface Arrival {
  /** The GM comes straight from creating this encounter. The setup is sent once, and this gives up that permission. */
  arrive?: () => void;
  party?: MissingParty;
}

/** Moves focus on to the next step, unless the GM has it on something else in the dialog. */
function focusNext(button: HTMLElement | null | undefined) {
  const dialog = button?.closest("[role=dialog]");
  const active = document.activeElement;
  if (dialog && (active === dialog || !dialog.contains(active) || active?.matches(".close-button"))) button?.focus();
}

// The header stays mounted for one GM and board while a join or template read completes.
export function SetupLibrary({ encounter, ...props }: Omit<Board, "encounter"> & Arrival & {
  encounter: DnD5eEncounter | null;
  /** Where the button goes when the host places it elsewhere; null while that place is not ready. */
  slot?: HTMLElement | null;
}) {
  const [held, setHeld] = useState(encounter);
  if (encounter && encounter !== held) setHeld(encounter);
  const board = encounter ?? held;
  return board && <BoardLibrary {...props} encounter={board} disabled={props.disabled || !encounter} />;
}

/** One press does one thing: a held Enter, or the second half of a double click, never presses what took its place. */
const once = {
  onKeyDownCapture: (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  },
  onClickCapture: (event: SyntheticEvent<HTMLElement, MouseEvent>) => {
    if (event.nativeEvent.detail < 2 || !(event.target as Element).closest("button")) return;
    event.preventDefault();
    event.stopPropagation();
  },
};

export function BoardLibrary({ arrive, party, ...props }: Board & Arrival & { slot?: HTMLElement | null }) {
  const { pending, remember } = usePendingComposition(props.userId, props.campaignId);
  const resume = !props.afterApply && pending?.encounterId === props.encounter.id ? pending : null;
  const [open, setOpen] = useState(!!resume);
  const [finished, setFinished] = useState(false);

  // In the roster strip the study calls it Library, and on an empty board Open library.
  const place = props.slot?.dataset.slot;
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closed) return;
    // A dialog that opened with the page has nothing to give focus back to.
    const timer = window.setTimeout(() => { if (document.activeElement === document.body) trigger.current?.focus(); }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  const button = <Button ref={trigger} disabled={props.disabled} onClick={() => setOpen(true)}
    aria-label={place === "strip" && !resume ? "Encounter library" : undefined}>
    {resume ? "Resume creation" : place ? <><FiBook aria-hidden="true" /> {place === "strip" ? "Library" : "Open library"}</> : "Encounter library"}
  </Button>;

  function close() {
    setOpen(false);
    setFinished(false);
  }
  // Only the button moves: the open dialog and its review stay here.
  return <>
    {props.slot === undefined ? button : props.slot && createPortal(button, props.slot)}
    {open && (resume || finished
      ? <FinishCreation {...props} {...{ arrive, party, resume, close }} finish={() => { if (remember(null)) setFinished(true); }} forget={() => remember(null)} />
      : <CompositionLibrary {...props} board={props} close={close} />)}
  </>;
}

/** The steps after creation: the setup goes onto the empty board, then the GM may add the party. */
function FinishCreation({ resume, arrive, party, close, finish, forget, ...board }: Board & Arrival & {
  /** Null once the setup is on the board. */
  resume: { id: number; revision: number } | null;
  close: () => void;
  finish: () => void;
  forget: () => void;
}) {
  const { encounter, disabled, link } = board;
  const [step, setStep] = useState<"ready" | "sending" | "reading" | "missing" | "refused">("ready");
  const sending = useRef(false);
  const client = useQueryClient();
  const untouched = encounter.version === 0 && !encounter.entities.length;

  async function apply() {
    if (!resume || sending.current || disabled || !untouched) return;
    sending.current = true;
    setStep("sending");
    try {
      const applied = await board.prep.applyComposition(0, { id: resume.id, revision: resume.revision }).catch(() => false);
      if (applied) {
        // Another visit may have settled this receipt meanwhile.
        setStep("ready");
        finish();
        void readAgain(client, { queryKey: ENCOUNTER_KEYS.campaignSummaries(board.userId, board.campaignId) });
      } else if (link && !link.unconfirmed()) setStep("refused");
      else await reread();
    } finally { sending.current = false; }
  }
  async function reread() {
    setStep("reading");
    await link?.reread();
    setStep("missing");
  }
  const arrived = useStableCallback(() => {
    arrive?.();
    void apply();
  });
  const due = !!arrive && !!resume && !disabled;
  useEffect(() => { if (due) arrived(); }, [due, arrived]);

  const busy = step === "sending" || step === "reading";
  const actions = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const added = !resume;
  useEffect(() => {
    if (!added && !busy) focusNext(next.current ?? actions.current?.querySelector("button"));
  }, [added, busy, step]);

  if (!resume) return <Dialog isOpen title="Encounter library" className={styles.dialog} onClose={close}>
    <div {...once}><BoardResult {...board} party={party} lead="Created · " created>
      <Button onClick={close}>Continue in preparation</Button>
    </BoardResult></div>
  </Dialog>;
  return <Dialog isOpen title="Finish encounter setup" className={styles.dialog} initialFocusRef={next} onClose={() => !busy && close()}>
    <div {...once} className={styles.result}>
      <strong>{encounter.name} is created</strong>
      <small>Encounter #{encounter.id} · library entry #{resume.id} · revision {resume.revision}</small>
      <div role="status">{step === "sending" ? <p>Adding the setup…</p>
        : step === "reading" ? <p>No answer came. Reading the board again…</p>
        : !untouched && !encounter.entities.length ? <p>The board changed and is still empty. Add the entry from the library.</p>
        : !untouched ? <p>This board now has {counted(encounter.entities.length, "combatant")}. Check the roster. Nothing will be applied again.</p>
        : step === "missing" && link?.readFailed ? <p>The board could not be read again. <Button onClick={() => void reread()}>Read it again</Button></p>
        : step === "missing" ? <p>No answer came, and the board is still empty. Add the setup when you are ready.</p>
        : step === "refused" ? <p>Nothing was added. {link?.problem ?? "The entry or something it names has changed."}</p>
        : <p>The board is empty. The setup is not on it yet.</p>}</div>
      <div ref={actions} className={styles.action}>
        <Button disabled={busy} onClick={() => { forget(); if (step !== "refused") close(); }}>{step === "refused" ? "Choose from the library" : "Keep current board"}</Button>
        {untouched && !busy && <Button ref={step === "refused" ? undefined : next} variant="primary" disabled={disabled || (step === "missing" && link?.readFailed)} onClick={() => void apply()}>Add the setup</Button>}
      </div>
    </div>
  </Dialog>;
}

/** What the board holds after an addition. */
function BoardResult({ encounter, campaignId, userId, party, lead, created, children }: Board & {
  party?: MissingParty; lead: string; created?: boolean; children: ReactNode;
}) {
  const { parts } = boardParts(encounter);
  const { data: templates } = usePrepTemplates(campaignId, userId);
  const heading = useRef<HTMLHeadingElement>(null);
  const outcome = useId();
  const missing = party && !party.adding ? party.names.length : 0;
  const actions = useRef<HTMLDivElement>(null);
  // The pressed button is gone, also after the party came. After a creation the next step is a button.
  useEffect(() => {
    if (created) focusNext(actions.current?.querySelector(missing ? "button:last-child" : "button"));
    else if (!heading.current?.closest("[role=dialog]")?.contains(document.activeElement)) heading.current?.focus();
  }, [created, missing]);
  return <article className={styles.article}>
    <div className={styles.entryHead}>
      <div className={styles.top}><span className={styles.eyebrow}>{encounter.phase === "setup" ? "In preparation" : "In combat"}</span>
        <small>{counted(parts.members.length, "combatant")}</small></div>
      <h3 ref={heading} tabIndex={-1} aria-describedby={outcome}>{encounter.name}</h3>
    </div>
    <EntryPreview parts={parts} templates={templates} effectName={() => ""} />
    <div className={styles.foot}><div id={outcome} className={styles.result} role="status">
      <strong className={styles.success}>{lead}{parts.members.length > 0 && countText(parts.members)}</strong>
      <small>{party?.adding ? "Adding the party…" : missing ? `Missing party members · ${party!.names.join(", ")}. Add them now or later in prep.`
        : encounter.phase === "setup" ? "The library entry and the players’ current board are unchanged." : "The library entry is unchanged."}</small>
      {party?.failed && !party.adding && <p role="alert">The party addition failed or got no answer. The board was read again: only those still missing are listed.</p>}
    </div>
    <div ref={actions} className={styles.action}>
      {children}
      {party?.retry ? <Button onClick={party.retry}>Read the party again</Button>
        : missing > 0 && <Button variant="primary" onClick={party!.add}>Add missing party ({missing})</Button>}
    </div></div>
  </article>;
}

interface Props extends Scope {
  close: () => void;
  board?: Board;
  /** Creates an encounter from this entry. Resolves to the reason when the server refused. */
  create?: (row: EncounterComposition, name: string) => Promise<string | undefined>;
}

type View = "use" | "save" | "edit" | "duplicate" | "added";
/** An addition that got no answer: who stood on the board when it was sent, and what had been read by then. */
interface LostAdd { id: number; members: EncounterComposition["members"]; before: ReadonlySet<number>; since: number; settled?: true }
/** A save that got no answer: the entries known before it tell whether it was written. */
interface LostSave { name: string; kind: CompositionDefinition["kind"]; campaignId: number | null; before: ReadonlySet<number> }

export function CompositionLibrary({ campaignId, userId, close, board, create }: Props) {
  const [scope, setScope] = useState<number | null>(campaignId);
  const [view, setView] = useState<View>("use");
  const [kind, setKind] = useState<CompositionDefinition["kind"]>(board ? "squad" : "template");
  // The entry as the GM read it. A later revision has to be read before it is used.
  const [chosen, setChosen] = useState<EncounterComposition>();
  const [encounterName, setEncounterName] = useState("");
  const [deleting, setDeleting] = useState<EncounterComposition>();
  const [notice, setNotice] = useState("");
  /** Why the last press used nothing. */
  const [answer, setAnswer] = useState("");
  // The host learns the reason just after the refusal, so it is read when shown.
  const [refused, setRefused] = useState(false);
  const [lost, setLost] = useState<LostSave>();
  /** An edit that got no answer, as the entry would read once it was written. */
  const [lostEdit, setLostEdit] = useState<EncounterComposition>();
  const [lostAdd, setLostAdd] = useState<LostAdd>();
  // A board that was read again without the addition is the one the next Add is for.
  const [unchanged, setUnchanged] = useState(0);
  const [busy, setBusy] = useState(false);
  const list = useLibrary(userId, scope);
  const write = useLibraryWrite();
  const client = useQueryClient();
  const locked = busy || write.isPending;
  // A join or board update can interrupt the library preflight before dispatch.
  const preflight = useRef(0);
  const play = board && playVersion(board.encounter);
  useLayoutEffect(() => () => { preflight.current++; }, [board?.disabled, play]);
  const latest = useRef(board);
  useLayoutEffect(() => { latest.current = board; });

  const rows = list.data?.filter(row => row.kind === kind) ?? [];
  if (!chosen && rows.length) setChosen(rows[0]);
  const current = list.data?.find(row => row.id === chosen?.id);
  const written = !!lostEdit && !!current && sameJson({ ...current, changed: false }, { ...lostEdit, changed: false });
  const stale = !!chosen && !written && !list.isFetching && !list.error
    && (!current || current.revision !== chosen.revision || (view !== "edit" && current.changed !== chosen.changed));
  const held = locked || !!board?.disabled || list.isFetching || !!list.error;

  function show(next: View, message = "") {
    setView(next);
    setNotice(message);
    setAnswer("");
    setRefused(false);
    setLost(undefined);
    setLostEdit(undefined);
    write.reset();
  }
  function choose(row: EncounterComposition | undefined) {
    setChosen(row);
    show("use");
  }

  const link = board?.link;
  const boardRead = !!lostAdd && (!link || link.syncs > lostAdd.since);
  const arrived = boardRead ? additionArrived(lostAdd.members, lostAdd.before, board!.encounter.entities) : undefined;
  if (boardRead && !lostAdd.settled) {
    setLostAdd({ ...lostAdd, settled: true });
    if (arrived === false) setUnchanged(unchanged + 1);
  }
  function added() {
    setLostAdd(undefined);
    void readAgain(client, { queryKey: ENCOUNTER_KEYS.campaignSummaries(userId, campaignId) });
    const afterApply = latest.current?.afterApply;
    if (!afterApply) return setView("added");
    close();
    afterApply();
  }
  const foundAdded = useStableCallback(added);
  const addNotice = useRef<HTMLDivElement>(null);
  const settled = !!lostAdd && (!!lostAdd.settled || !!link?.readFailed);
  useEffect(() => {
    if (arrived && view === "use") foundAdded();
    // The pressed button closed while the board was read.
    else if (settled) addNotice.current?.focus();
  }, [arrived, settled, view, foundAdded]);

  const working = useRef(false);
  async function use(row: EncounterComposition) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice("");
    setAnswer("");
    setRefused(false);
    setLostAdd(undefined);
    try {
      const opening = preflight.current;
      const refreshed = await list.refetch();
      if (opening !== preflight.current) return setAnswer("Board interrupted. Review the current board before adding.");
      if (refreshed.isError) return setAnswer("The library could not be read. Your choice is kept.");
      if (!refreshed.data?.some(other => other.id === row.id && other.revision === row.revision && !other.changed)) {
        return setAnswer("Unavailable or changed. Review the current entry before use.");
      }
      if (create) return setAnswer(await create(row, encounterName.trim()) ?? "");
      const target = latest.current;
      if (!target) return;
      const { entities, version } = target.encounter;
      const before = new Set(entities.map(({ instanceId }) => instanceId));
      // The server takes the setup only at exactly this version of the board.
      if (await target.prep.applyComposition(version, { id: row.id, revision: row.revision }).catch(() => false)) added();
      else if (target.link && !target.link.unconfirmed()) {
        setAnswer("Nothing was added. Review the entry and the board.");
        setRefused(true);
      } else {
        setLostAdd({ id: row.id, members: row.members, before, since: latest.current?.link?.syncs ?? 0 });
        await target.link?.reread();
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function save(command: LibraryWrite) {
    const before = new Set(list.data?.map(row => row.id));
    setLost(undefined);
    setLostEdit(undefined);
    try {
      const saved = await write.mutateAsync(command);
      if (!saved) return;
      setScope(saved.campaignId ?? scope);
      setKind(saved.kind);
      setChosen(saved);
      show("use", `Saved ${saved.name} · revision ${saved.revision}`);
    } catch (error) {
      if (!(error instanceof LibraryRefusal) && (command.action === "create" || command.action === "duplicate")) {
        write.reset();
        setLost({ before, name: command.action === "create" ? command.input.name : command.input.name ?? "",
          kind: command.action === "create" ? command.input.kind : chosen!.kind,
          campaignId: command.action === "create" ? command.campaignId : command.input.destinationCampaignId });
      }
      if (!(error instanceof LibraryRefusal) && command.action === "edit" && chosen) {
        setLostEdit({ ...chosen, ...command.input.patch, revision: chosen.revision + 1 });
      }
      throw error;
    }
  }
  const found = lost && list.data?.find(row => !lost.before.has(row.id) && row.name === lost.name && row.kind === lost.kind && row.campaignId === lost.campaignId);
  const kept = written ? current : found;
  const outcome = kept ? <p role="alert"><strong className={styles.success}>It was saved after all.</strong>{" "}
    <Button onClick={() => { setKind(kept.kind); setChosen(kept); show("use"); }}>Show the saved entry</Button></p>
    : lost && <p role="alert">{list.isFetching ? "No answer came. Reading the library again…"
    : list.error ? "No answer came, and the library could not be read. Retry before saving again."
      : "No answer came, and the library has no new entry. Your draft is still here to save again."}</p>;

  const newcomers = lostAdd && board ? board.encounter.entities.filter(({ instanceId }) => !lostAdd.before.has(instanceId)).length : 0;
  // Until the board is read again it holds back every entry, so it says why on each of them.
  const addOutcome = lostAdd && board && (!boardRead || lostAdd.id === chosen?.id) && <div ref={addNotice} role="alert" tabIndex={-1}>
    {!boardRead ? link?.readFailed ? <>No answer came, and the board could not be read again. <Button onClick={() => void link.reread()}>Read it again</Button></>
      : "No answer came. Reading the board again…"
      : arrived === false ? `No answer came. The board was read again and nothing was added. It has ${rosterSentence(boardParts(board.encounter).parts.members, board.encounter.phase === "setup")}.`
        : <>No answer came, and the app cannot tell whether this entry arrived. {counted(newcomers, "combatant")} {newcomers === 1 ? "is" : "are"} new since then.
          {" "}{board.encounter.name} now has {rosterSentence(boardParts(board.encounter).parts.members, board.encounter.phase === "setup")}. <Button onClick={close}>Look at the board</Button></>}
  </div>;

  // What stopped the last press or holds the next one. It stands with the button wherever a long roster can scroll.
  const said = <>
    {board?.disabled && <p role="status">Waiting for the board. Your draft is still here.</p>}
    {answer && <p role="alert">{answer}{refused && board?.link?.problem && ` ${board.link.problem}`}</p>}
    {view === "use" && addOutcome}
    {write.error && !written && <p role="alert">{write.error.message}</p>}
    {list.error && <p role="alert">{list.error.message} <Button onClick={() => void list.refetch()}>Retry</Button></p>}
    {stale && view !== "save" && view !== "added" && <p role="alert">{current
      ? `This entry changed. Current revision ${current.revision}. ${view === "use" ? "" : "Review it before continuing."} `
      : "This entry is no longer available. "}
      {view === "use" && <Button onClick={() => choose(current ?? rows[0])}>{current ? "Review the current entry" : "Choose another entry"}</Button>}</p>}
  </>;

  // The entry list takes focus once it is read, from whatever the dialog gave it to on opening.
  const listRead = !!list.data;
  const entered = useRef(false);
  useEffect(() => {
    if (entered.current || !listRead) return;
    // After the dialog's own opening focus, which is queued first.
    const frame = window.requestAnimationFrame(() => {
      entered.current = true;
      const dialog = root.current?.closest("[role=dialog]");
      const active = document.activeElement;
      if (active !== dialog && dialog?.contains(active) && !active?.matches("select, .close-button")) return;
      // With no entries, the kind switch above the empty list.
      const list = root.current;
      (list?.querySelector<HTMLElement>("[data-pane-focus]") ?? list?.querySelector<HTMLElement>("[aria-pressed=true]"))?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [listRead, chosen]);

  // What the open Edit, Duplicate or Save view holds that nothing has saved.
  const unsaved = useRef(false);
  // Where the GM was going when asked about the draft.
  const [asking, setAsking] = useState<"close" | "list">();
  const drafted = () => unsaved.current && !written && !found;
  function leave() {
    if (locked && !create) return;
    if (drafted()) setAsking("close");
    else close();
  }
  function back() {
    if (drafted()) setAsking("list");
    else show("use");
  }

  // The control that had focus can leave with its pane.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // What the last step said stands at the top.
    const scroller = root.current?.parentElement;
    if (scroller) scroller.scrollTop = 0;
    if (document.activeElement && document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>("[data-pane-focus]")?.focus({ preventScroll: true });
  }, [view]);

  // A creation that is out can be left: its receipt stays with the list.
  return <Dialog isOpen title="Encounter library" className={styles.dialog} onClose={leave}>
    <div ref={root} className={styles.library} {...once}>
      {view !== "use" && view !== "added" && <div className={styles.row}><Button data-pane-focus disabled={locked} onClick={back}>Back to library</Button></div>}
      {notice && <p role="status">{notice}</p>}
      {!(view === "save" || (view === "use" && chosen)) && said}
      {view === "save" && board ? <SavePane {...{ campaignId, userId, save, unsaved }} outcome={<>{said}{outcome}</>} encounter={board.encounter} disabled={held || !!found} />
        : view === "added" && board ? <BoardResult {...board} lead="Added · the board now has ">
          <Button onClick={() => show("use")}>Back to library</Button>
        </BoardResult>
        : (view === "edit" || view === "duplicate") && chosen ? <>
          <EntryEditor key={view + chosen.id} mode={view} row={chosen} {...{ campaignId, userId, save, unsaved }}
            disabled={held || !!kept || (stale && (!current || view !== "edit"))} fork={stale && !!current && view === "edit"} />
          {outcome}
        </>
        : <div className={styles.panes}>
          <aside className={styles.aside}>
            <h3><FiBook aria-hidden="true" /> Library</h3>
            <p className={styles.line}>{board ? `Adding to ${board.encounter.name}` : "Creating a new encounter"}</p>
            <div className={styles.seg} role="group" aria-label="Library entry type">
              {(["squad", "template"] as const).map(option => <button key={option} type="button" aria-pressed={kind === option} disabled={locked}
                onClick={() => { if (option !== kind) { setKind(option); choose(undefined); } }}>{option === "squad" ? "Squads" : "Templates"}</button>)}
            </div>
            <div className={styles.entries} aria-busy={list.isFetching}>
              {list.isPending && <p role="status">Loading library…</p>}
              {list.data && !rows.length && <p className={styles.line}>{kind === "squad" ? "No saved squads." : "No saved templates."} Open a board and save its roster here.</p>}
              {rows.map(row => <button key={row.id} type="button" className={styles.item} aria-pressed={row.id === chosen?.id} disabled={locked}
                data-pane-focus={row.id === chosen?.id || undefined} onClick={() => choose(row)}>
                {row.kind === "squad" ? <FiUsers aria-hidden="true" /> : <FiBookOpen aria-hidden="true" />}
                <span><strong>{row.name}</strong><small>{countText(row.members)}{row.campaignId === null && " · Global"}
                  {rows.some(other => other !== row && other.name === row.name) && ` · #${row.id}`}{row.changed && " · References changed"}</small></span>
                <FiChevronRight aria-hidden="true" />
              </button>)}
            </div>
            <label className={styles.field}>Browse<select value={scope ?? ""} disabled={locked} onChange={event => {
                setScope(Number(event.target.value) || null);
                choose(undefined);
              }}>
                <option value={campaignId}>Campaign and global</option><option value="">Global only</option>
              </select></label>
            <div className={styles.action}>
              {board && <Button disabled={board.disabled || locked} onClick={() => {
                // A lost answer is looked up in this list, so it has to hold where the entry goes.
                setScope(campaignId);
                show("save");
              }}>Save from roster</Button>}
              <Button variant="ghost" size="sm" disabled={locked || list.isFetching} onClick={() => void list.refetch()}>Refresh</Button>
            </div>
          </aside>
          {chosen && <UsePane key={`${chosen.id}/${chosen.revision}/${unchanged}`} row={chosen} {...{ board, campaignId, userId, encounterName, setEncounterName }}
            said={said} creating={!!create && busy} disabled={held || stale || (!!lostAdd && !boardRead)} use={() => void use(chosen)} close={close}
            tools={<>
              <Button size="sm" variant={chosen.changed ? "primary" : "ghost"} disabled={locked} onClick={() => show("edit")}>{chosen.changed ? "Review references" : "Edit"}</Button>
              <Button size="sm" variant="ghost" disabled={locked || chosen.changed} onClick={() => {
                setScope(campaignId);
                show("duplicate");
              }}>Duplicate</Button>
              <Button size="sm" variant="danger-ghost" disabled={locked || board?.disabled} onClick={() => setDeleting(chosen)}>Delete</Button>
            </>} />}
        </div>}
      <ConfirmDialog isOpen={!!asking} title="Discard unsaved changes?" danger message="Your changes to this library entry will be lost."
        confirmLabel="Discard changes" cancelLabel="Keep editing" onCancel={() => setAsking(undefined)} onConfirm={() => {
          if (asking === "close") return close();
          setAsking(undefined);
          show("use");
        }} />
      {deleting && !board?.disabled && <ConfirmDialog isOpen title="Delete library entry?" message={deleting.name} danger confirmLabel="Delete"
        onCancel={() => setDeleting(undefined)} onConfirm={() => {
          setDeleting(undefined);
          write.mutate({ action: "delete", campaignId: deleting.campaignId, id: deleting.id,
            input: { revision: deleting.revision } }, { onSuccess: () => {
            setChosen(undefined);
            show("use", `Deleted ${deleting.name}.`);
          } });
        }} />}
    </div>
  </Dialog>;
}

/** One entry before it is used, with everything that has to be clear before the GM writes. */
function UsePane({ row, board, campaignId, userId, encounterName, setEncounterName, said, creating, disabled, use, close, tools }: Scope & {
  row: EncounterComposition;
  board?: Board;
  encounterName: string;
  setEncounterName: (name: string) => void;
  said: ReactNode;
  creating: boolean;
  disabled: boolean;
  use: () => void;
  close: () => void;
  tools: ReactNode;
}) {
  const encounter = board?.encounter;
  const check = useEntryCheck({ campaignId, userId, destination: row.campaignId, members: row.members, groups: row.groups ?? [], effects: row.effects ?? [] });
  const play = encounter && playVersion(encounter);
  const [reviewed, setReviewed] = useState(play);
  const stale = reviewed !== play;
  const commit = useRef<HTMLButtonElement>(null);
  // The pressed button is gone, so focus goes on to the one it made ready.
  const accepted = useRef(false);
  useEffect(() => {
    if (accepted.current) commit.current?.focus();
    accepted.current = false;
  }, [reviewed]);
  const { opening, reserve } = countEntry(row.members);
  const total = row.members.length;
  const reminders = row.reminders?.length ?? 0;
  const setup = encounter?.phase === "setup";
  const present = encounter ? row.members.flatMap(member => {
    const here = member.role === "pc" ? encounter.entities.find(entity => entity.templateId === member.templateId) : undefined;
    return here ? [{ key: member.key, name: here.privateLabel || here.displayName || here.name, instanceId: here.instanceId,
      where: here.inGrave ? "in the Grave" : `${here.hidden ? "hidden, " : ""}${here.inReserve ? "in Reserves" : setup ? "in the opening roster" : "in the turn order"}` }] : [];
  }) : [];
  const overfull = !!encounter && setup && reminders > 0 && scheduleOf(encounter).reminders.length + reminders > SCHEDULE_LIMITS.reminders;
  const nameError = encounter ? "" : encounterNameError(encounterName);
  const blocked = disabled || stale || row.changed || !check.ready || present.length > 0 || overfull || !!nameError;
  const here = encounter?.entities.filter(entity => !entity.inGrave) ?? [];
  const waiting = here.filter(entity => entity.inReserve).length;
  const change = [opening.members && `${setup ? "Opening roster" : "Active roster"} ${here.length - waiting} → ${here.length - waiting + opening.members}`,
    reserve.members && `Reserves ${waiting} → ${waiting + reserve.members}`].filter(Boolean).join(" · ");

  return <form className={styles.use} onSubmit={event => {
    event.preventDefault();
    if (!blocked) use();
  }}><article className={styles.article}>
    <div className={styles.entryHead}>
      <div className={styles.top}><span className={styles.eyebrow}>{row.kind === "template" ? "Encounter template" : "Squad"}</span><small>{counted(total, "combatant")}</small></div>
      <h3>{row.name}</h3>
      {!!row.tags?.length && <small>{row.tags.join(" · ")}</small>}
    </div>
    <EntryPreview parts={row} templates={check.templates} effectName={check.effectName} />
    <div className={styles.foot}><div className={styles.result}>
      {said}
      {!encounter && <label className={styles.field}>New encounter name
        <input autoComplete="off" placeholder="Name for the players" aria-describedby="library-shared-name" value={encounterName} readOnly={creating}
          onChange={event => setEncounterName(event.target.value)} />
        <small id="library-shared-name">Players see this name when combat starts.</small></label>}
      {!!encounterName && nameError && <p role="alert">{nameError}</p>}
      {check.loading && <p>Checking references…</p>}
      {check.failed && <p role="alert">Could not check references. <Button onClick={check.retry}>Retry</Button></p>}
      {row.changed || check.drift ? <p className={styles.warn}>References changed. Review and save the entry before use.</p>
        : check.issues.map(issue => <p key={issue} role="alert">{issue}</p>)}
      {encounter && (present.length ? <div role="alert">
        <strong className={styles.warn}>Already in {encounter.name} · {present.map(({ name }) => name).join(", ")}</strong>
        {present.map(({ key, name, where, instanceId }) => <p key={key} className={styles.present}><span>{name} is {where}.</span>
          {board.locate && <Button size="sm" disabled={creating} aria-label={`Find ${name}`} onClick={() => {
            close();
            board.locate!(instanceId);
          }}>Find</Button>}</p>)}
        <small>Nothing is added. Remove {present.length === 1 ? "this PC" : "these PCs"} from the board, or edit the entry to leave them out.</small>
      </div> : <div><strong>Add to {encounter.name}</strong><small>{change}. Existing combatants stay in place.</small></div>)}
      {encounter && !setup && reminders > 0 && <p className={styles.warn}>This fight is running, so the {counted(reminders, "planned reminder")} of this template {reminders === 1 ? "stays" : "stay"} out.</p>}
      {overfull && <p role="alert">This encounter holds up to {SCHEDULE_LIMITS.reminders} reminders. Stop some first, or save the template without them.</p>}
      {creating && <p role="status">Creating encounter…</p>}
    </div>
    <div className={styles.action}>
      {tools}
      {stale && <Button onClick={() => {
        accepted.current = true;
        setReviewed(play);
      }}>Board changed · review current version</Button>}
      <Button ref={commit} variant="primary" type="submit" disabled={blocked}>{encounter ? `Add ${counted(total, "combatant")}` : "Create & prepare"}</Button>
    </div></div>
  </article></form>;
}
