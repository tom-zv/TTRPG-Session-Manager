import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FiArrowRight, FiEye, FiEyeOff, FiX } from "react-icons/fi";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { PrepPick } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { Glyph } from "src/pages/Compendium/components/entities/art/Glyph.js";
import { collectEntityFilterOptions } from "src/pages/Compendium/components/entities/entityFilters.js";
import { usePrepTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import type { PrepActions } from "src/pages/EncounterManager/services/dnd5e/Actions/PrepActions.js";
import { labelIn } from "../../LiveEncounter/Console/placement.js";
import { readBoard } from "../Menus/sharedTurns.js";
import { countOf } from "../turnText.js";
import { useBoardDraft } from "../useBoardDraft.js";
import { BoardLibrary, type BoardLink } from "./CompositionLibrary.js";
import { browse, FRESH_SEARCH, sourceText } from "./Picker/browse.js";
import { COPY_LIMIT, EMPTY_DRAFT, entriesOf, methodOf, pick, setCount, total, turnsText, type Draft } from "./Picker/draft.js";
import type { Tool } from "./Picker/PickEntry.js";
import { PickerOptions } from "./Picker/PickerOptions.js";
import { PickerPreview } from "./Picker/PickerPreview.js";
import { PickerResults, type Picked } from "./Picker/PickerResults.js";
import { PickerSearch } from "./Picker/PickerSearch.js";
import { additionHolds, differences, readDraft, standing, turnPassed, type Addition, type PickerBoard, type Standing, type Templates } from "./Picker/reading.js";
import { readRecents, rememberRecents } from "./Picker/recents.js";
import styles from "./Picker/Picker.module.css";

interface Props {
  /** For the encounter library, which a running fight opens from here. */
  prep?: PrepActions;
  campaignId: number;
  userId: number;
  encounter: DnD5eEncounter;
  /** Closed for a look at the board, with the search and the picks kept. */
  parked?: boolean;
  add: (version: number, picks: PrepPick[]) => Promise<boolean>;
  close: () => void;
  park: () => void;
  /** Shows a combatant where it already is. */
  locate: (instanceId: number) => void;
  /** How the library learns what became of its request. */
  library?: BoardLink;
  /** The party is being added. The GM searches and picks meanwhile. */
  settlingParty?: boolean;
  disabled: boolean;
}

const NONE: Templates = new Map();
const READY = "Add when ready.";

/**
 * One picker for preparation and a running fight. Searching, previewing and choosing change nothing on the
 * board. Add sends every pick at once, against the version whose outcome the GM has seen.
 */
export function Builder({ prep, campaignId, userId, encounter, parked = false, add, close, park, locate, library, disabled, settlingParty = false }: Props) {
  const { data, error, refetch, isFetching } = usePrepTemplates(campaignId, userId);
  const templates = useMemo(() => data ? new Map(data.map(template => [template.templateId, template])) : NONE, [data]);
  const live = encounter.phase === "running";
  const board = useMemo((): PickerBoard => ({ ...readBoard(encounter, live ? undefined : templates), templates }), [encounter, live, templates]);

  const [search, setSearch] = useState(FRESH_SEARCH);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [recents] = useState(() => readRecents(userId, campaignId));
  const [active, setActive] = useState<number>();
  // Whether the GM went to the row since the text changed. Enter never picks one of several by itself.
  const [chosen, setChosen] = useState(false);
  const [page, setPage] = useState<"preview" | "options" | "discard">("preview");
  const [expanded, setExpanded] = useState<number>();
  const [tool, setTool] = useState<Tool>();
  const [kept, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [hint, setHint] = useState<string>();
  // The last request got no answer and the board does not show it.
  const [doubt, setDoubt] = useState(false);
  // The priority was dropped with the board it was chosen on, and the GM has not looked at the new one yet.
  const [cleared, setCleared] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const draft = useMemo(() => onTemplates(kept, templates), [kept, templates]);
  const picked = total(draft);
  const results = useMemo(() => browse(data ?? [], search, recents), [data, search, recents]);
  const options = useMemo(() => collectEntityFilterOptions(data ?? []), [data]);
  const current = results.rows.find(row => row.templateId === active) ?? results.rows[0];
  // The row the GM went to, as long as it is offered. Another one in its place is not their choice.
  const went = chosen && current?.templateId === active;
  const reading = useMemo(() => readDraft(board, draft), [board, draft]);
  const byTemplate = useMemo(() => {
    const counts = new Map<number, Picked>();
    for (const { template, count } of draft.entries) {
      const before = counts.get(template.templateId);
      counts.set(template.templateId, { count: (before?.count ?? 0) + count, entries: (before?.entries ?? 0) + 1 });
    }
    return counts;
  }, [draft]);
  const places = useMemo(() => new Map((data ?? []).filter(template => template.role === "pc").flatMap(({ templateId }): [number, Standing["place"]][] => {
    const here = standing(board, templateId);
    return here ? [[templateId, here.place]] : [];
  })), [board, data]);

  const request = useBoardDraft<PickerBoard, Addition>({
    board, offline: disabled, moved: false,
    outcome: at => picked ? (at === board ? reading : readDraft(at, onTemplates(kept, at.templates))).consequence : null,
    holds: (at, additions) => additions.every(addition => additionHolds(at, addition)),
    startOver: why => {
      // A board that was away is compared like any other: the turn being taken tells one fight from the next.
      if (why === "unanswered") {
        setDoubt(true);
        clearInsert();
      }
      request.restart(request.seen);
    },
    done: () => {
      rememberRecents(userId, campaignId, draft.entries.map(entry => entry.template.templateId));
      close();
    },
    apply: (version, [{ picks }]) => add(version, picks),
  });
  const { changed } = request;
  const before = changed ? readDraft(request.seen, onTemplates(kept, request.seen.templates)) : undefined;
  const passed = !!before && live && turnPassed(before.consequence, reading.consequence);
  // Act next was chosen for one turn, after another. Neither is to be taken for the next one.
  if (before && kept.insert !== undefined && (passed || before.consequence.follows !== reading.consequence.follows)) clearInsert();

  const locked = disabled || request.out;
  // What is read again may change what a pick brings, so Add waits until that read succeeds. Searching and editing go on.
  const refreshing = !!data && isFetching;
  const unconfirmed = !!data && (isFetching || !!error);
  const stale = picked > 0 && !settlingParty && (changed || cleared || doubt);
  const invalid = reading.problems.size > 0 || reading.refused !== undefined;
  const blocked = locked || request.paused || stale || unconfirmed || settlingParty || invalid || !picked;

  function clearInsert() {
    if (kept.insert === undefined) return;
    setDraft({ ...kept, insert: undefined });
    setCleared(true);
  }
  function change(next: Draft) {
    if (locked) return;
    setDraft(next);
    setHint(undefined);
    request.edited();
    // Taking the last pick off leaves nothing to review.
    if (!next.entries.length) {
      setDoubt(false);
      setCleared(false);
      if (page === "options") setPage("preview");
    }
  }
  function show(templateId: number) {
    setActive(templateId);
    setChosen(true);
    setPage("preview");
    setHint(undefined);
  }
  function openEntries(templateId: number) {
    setExpanded(entriesOf(draft, templateId)[0]?.id);
    setTool(undefined);
    setPage("options");
    setHint("Choose the entry to adjust. Quantity stays unchanged until you edit it.");
  }
  function setPicked(template: EncounterPrepTemplate, count: number) {
    const [entry, second] = entriesOf(draft, template.templateId);
    if (second) return openEntries(template.templateId);
    if (!entry) {
      if (picked >= COPY_LIMIT) return setHint(`Choose up to ${COPY_LIMIT} copies per addition.`);
      setExpanded(draft.nextId);
      setTool(undefined);
    }
    if (page === "preview") setActive(template.templateId);
    change(entry ? setCount(draft, entry.id, count) : pick(draft, template));
  }
  function move(delta: number) {
    if (!current) return;
    const at = results.rows.indexOf(current) + delta;
    show(results.rows[Math.max(0, Math.min(results.rows.length - 1, at))].templateId);
  }
  function enter() {
    if (!current) return;
    if (results.rows.length > 1 && !went) return setHint("Several match. Go to one with ↑ ↓, then press Enter.");
    const { templateId } = current;
    if (places.has(templateId) || current.role === "pc" && byTemplate.has(templateId)) {
      show(templateId);
      return setHint(`${current.name} is already ${byTemplate.has(templateId) ? "picked" : "in this encounter"}.`);
    }
    if (!locked) setPicked(current, (byTemplate.get(templateId)?.count ?? 0) + 1);
  }
  function requestClose() {
    if (request.out && !request.unanswered) return;
    if (picked) setPage("discard");
    else close();
  }
  /** One step back: the open tool, the picks, the text, then the picker. */
  function escape() {
    if (page === "discard") return setPage("options");
    if (page === "options") {
      if (!tool) return setPage("preview");
      setTool(undefined);
      return root.current?.querySelector<HTMLElement>(`[data-tool="${tool}"]`)?.focus();
    }
    if (document.activeElement === field.current && search.search) return changeText("");
    requestClose();
  }
  function changeText(text: string) {
    setSearch({ ...search, search: text });
    setActive(undefined);
    setChosen(false);
    setPage("preview");
    setHint(undefined);
  }
  function find(instanceId: number) {
    if (request.out) return;
    if (picked) park();
    else close();
    locate(instanceId);
  }
  function review() {
    request.accept();
    setDoubt(false);
    setCleared(false);
    setPage("options");
    setHint(`${live ? "Timing updated" : "Roster change reviewed"}. ${READY}`);
    root.current?.querySelector<HTMLElement>("[data-commit]")?.focus();
  }
  function press() {
    if (!stale) submit();
    else if (page === "options") review();
    else setPage("options");
  }
  function submit() {
    if (!blocked) void request.send([{ picks: reading.picks, reviewed: board }]);
  }

  const paper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (paper.current) paper.current.scrollTop = 0; }, [current?.templateId]);
  // What changed stands above the picks, and is read before it is accepted.
  const unread = page === "options" && stale;
  const turn = reading.consequence.acting?.occurrence;
  useEffect(() => { if (unread && paper.current) paper.current.scrollTop = 0; }, [unread, turn]);

  // The discard question takes focus to its safe answer, and Escape gives it back to the picks.
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (page === "discard") keep.current?.focus(); }, [page]);

  const slot = currentSlot(board.state);
  const actor = slot && labelIn(board, board.state, slot);
  const context = live && <div className={styles.turnContext}>
    <span><b>Round {board.state.currentRound} · {actor ? `${actor}’s turn` : "Nobody is acting"}</b></span>
    {slot && <small>Initiative {countOf(board.state, slot)}</small>}
  </div>;
  const held = draft.entries.reduce((sum, entry) => sum + (entry.reserve ? entry.count : 0), 0);
  const rolls = live && draft.entries.some(entry => methodOf(entry, live) === "roll");
  const verb = rolls ? "Roll & add" : "Add";
  const caption = !picked ? live ? "Add to combat" : "Add to roster"
    : `${verb} ${picked}${held === picked ? " to reserves" : held ? " combatants" : live ? " to combat" : " to roster"}`;
  const names = [...byTemplate].map(([id, { count }]) => ({ template: draft.entries.find(entry => entry.template.templateId === id)!.template, count }));
  const waiting = settlingParty ? "The party is being added. Search and pick now, then add when the roster is ready."
    : refreshing && picked ? "Reading the combatants again. Add follows."
    : unconfirmed && picked ? "The combatants could not be read again. Retry before adding." : invalid && picked ? "Check Picks & options before adding." : undefined;
  // "Add when ready" holds only while Add is open: whatever blocks it since is said instead.
  const status = blocked && hint?.endsWith(READY) ? waiting : hint ?? waiting;

  const details = !doubt && !cleared && !passed && request.seen.version === board.version;
  const news = before ? differences({ ...before, board: request.seen }, { ...reading, board }, draft) : [];
  const notices = <>
    {page === "options" && stale && <div className={styles.warn} role="alert">
      <strong>{doubt ? "Check the board before adding" : passed ? actor ? `The turn passed to ${actor}` : "The turn changed"
        : cleared && !news.length ? "The turn order changed" : details ? "The details of your picks changed" : "The roster changed"}</strong>
      <p>{doubt ? "No answer came, and the board does not show this addition. Your picks are kept." : "Your picks are kept."}{cleared && " Act next was cleared."}{live && !details && " Check the updated order below."}</p>
      {news.map(line => <p key={line}>{line}</p>)}
    </div>}
    {request.failed && <p role="alert" className={styles.warn}>Nothing was added. Check the board and your choices, then add again.</p>}
    {request.unanswered && <div role="alert" className={styles.warn}><strong>No answer</strong>
      <p>It may have been added. {request.readFailed ? "The board could not be read." : "Reading the board again…"}</p>
      {request.readFailed && <button type="button" className={styles.quiet} onClick={request.readAgain}>Read the board again</button>}</div>}
    {request.offline && !request.out && !settlingParty && <p role="status" className={styles.warn}>The board cannot be changed right now. You can search, and your picks are kept.</p>}
    {reading.refused && !stale && <p role="alert" className={styles.warn}>{reading.refused}</p>}
    {error && data && <p role="alert" className={styles.warn}>{error.message}{" "}
      <button type="button" className={styles.quiet} onClick={() => void refetch()}>Retry</button></p>}
  </>;

  return <Dialog isOpen={!parked} hideHeader title="Add combatants" className={styles.picker} initialFocusRef={field} onClose={requestClose}>
    <div ref={root} className={styles.panes} onKeyDown={event => {
      // A dialog opened from here brings its own keys.
      if (!event.currentTarget.contains(event.target as Node) || event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        escape();
      } else if (event.key.toLowerCase() === "f" && page !== "discard" && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !(event.target as Element).matches('select, textarea, input:not([type="checkbox"])')) {
        event.preventDefault();
        setFiltersOpen(!filtersOpen);
      }
    }}>
      <section aria-label="Find combatants" inert={page === "discard"}>
        <header className={styles.head}>
          <h1>Add combatants</h1><span title={encounter.name}>{encounter.name}</span>
          {live && prep && <span><BoardLibrary campaignId={campaignId} userId={userId} encounter={encounter} prep={prep}
            disabled={locked || request.paused || settlingParty} link={library} locate={find} afterApply={() => { if (!picked) close(); }} /></span>}
        </header>
        <PickerSearch search={search} options={options} open={filtersOpen} setOpen={setFiltersOpen} field={field}
          setSearch={next => {
            if (next.search !== search.search) return changeText(next.search);
            setSearch(next);
            setChosen(false);
            setHint(undefined);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              move(event.key === "ArrowDown" ? 1 : -1);
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!event.repeat) enter();
            }
          }} />
        {!data ? <div className={styles.empty}>{error ? <>
          <p role="alert">{error.message}</p><button type="button" className={styles.quiet} onClick={() => void refetch()}>Retry</button>
        </> : <p role="status">Loading combatants…</p>}</div>
          : <PickerResults results={results} current={current?.templateId} match={search.tactic} picked={byTemplate} places={places}
            room={COPY_LIMIT - picked} disabled={locked} move={move} show={show} setCount={setPicked} openEntries={openEntries}
            empty={<div className={styles.empty}><h2>{data.length ? "No matches" : "Nothing to add yet"}</h2>
              <p>{data.length ? "Try a shorter name or clear the filters." : "Creatures, NPCs and characters from the Compendium appear here."}</p>
              {data.length > 0 && <button type="button" className={styles.quiet} onClick={() => {
                setSearch(FRESH_SEARCH);
                field.current?.focus();
              }}>Clear search and filters</button>}</div>} />}
        <footer className={styles.foot}>
          {picked ? <>
            <div className={styles.tags}>
              {names.slice(0, 2).map(({ template, count }) => <span key={template.templateId} title={`${template.name} · ${sourceText(template)}`}>
                <span className={styles.glyph} aria-hidden="true"><Glyph iconKey={template.iconKey} /></span><b>{template.name}</b>×{count}</span>)}
              {names.length > 2 && ` +${names.length - 2}`}
            </div>
            <span className={styles.muted}>{turnsText(draft, live, true)}</span>
          </> : <span className={styles.muted}>↑ ↓ Preview &nbsp; · &nbsp; Enter picks one &nbsp; · &nbsp; + adds a copy</span>}
        </footer>
      </section>
      <section aria-label="Preview and picks" className={styles.side}>
        <header className={styles.head}>
          <button type="button" className={styles.tab} aria-pressed={page === "preview"} disabled={page === "discard"} onClick={() => setPage("preview")}>Preview</button>
          <button type="button" className={styles.tab} aria-pressed={page === "options"} disabled={page === "discard"} onClick={() => setPage("options")}>
            Picks &amp; options{picked > 0 && ` · ${picked}`}</button>
          <button type="button" className={styles.close} aria-label="Close picker" title="Close picker" disabled={page === "discard"} onClick={requestClose}><FiX aria-hidden="true" /></button>
        </header>
        {page === "discard" ? <div className={styles.question} role="alertdialog" aria-label={`Discard ${picked} picked?`}>
          <h2>Discard {picked} picked?</h2>
          <p>{request.unanswered ? "The last request got no answer, so check the roster." : "The roster is unchanged."}</p>
          <div>
            <button ref={keep} type="button" className={styles.quiet} onClick={() => setPage("options")}>Keep editing</button>
            <button type="button" onClick={close}>Discard picks</button>
          </div>
        </div> : <>
          <div key={page} ref={paper} className={`${styles.scroll} ${styles.paper}`} data-live={live || undefined}>
            {context}
            {notices}
            {page === "options" ? <PickerOptions {...{ board, draft, reading, expanded, tool, setExpanded, setTool, change }} disabled={locked} unread={stale} busy={request.out} locate={find} />
              : current ? <PickerPreview template={current} place={current.role === "pc" ? standing(board, current.templateId) : undefined} live={live} busy={request.out} locate={find} />
                : <div className={styles.empty}><h2>No preview</h2>{picked > 0 && <small>Your picks are still available.</small>}</div>}
          </div>
          <p role="status" className="visually-hidden">{status}</p>
          <footer className={styles.foot}>
            {picked ? <Summary {...{ draft, live, held, picked, status }}
              title={names.length === 1 && draft.entries.length === 1 ? reading.arrivals.get(draft.entries[0].id)?.title : undefined}
              open={() => {
                setPage("options");
                setExpanded(expanded ?? draft.entries[0].id);
              }} /> : <span className={styles.muted} aria-hidden={!!status || undefined}>{status ?? "Choose a combatant"}</span>}
            {/* One button whose meaning changes, so a held key or a double click never goes on to the next one. */}
            <button type="button" data-commit className={stale ? `${styles.quiet} ${styles.end}` : styles.primary} disabled={stale ? page === "options" && locked : blocked}
              onKeyDown={event => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); }}
              onClick={event => { if (event.detail <= 1) press(); }}>
              {request.out && !stale ? "Adding…" : !stale ? caption
                : page === "options" ? details ? "Use updated details" : live ? "Use updated order" : "Keep picks with updated roster"
                  : doubt ? "Review the board" : passed ? "Review turn change" : details ? "Review updated details" : live ? "Review updated order" : "Review roster change"}</button>
          </footer>
        </>}
      </section>
    </div>
  </Dialog>;
}

/** A template that was read again replaces the one it was picked with. What the GM entered stays. */
const onTemplates = (draft: Draft, templates: Templates): Draft => ({ ...draft, entries: draft.entries.map(entry =>
  ({ ...entry, template: templates.get(entry.template.templateId) ?? entry.template })) });

/** Whom Add brings and what players will see of them, always, with a hint or the first turn below. */
function Summary({ draft, live, held, picked, title, status, open }: {
  draft: Draft; live: boolean; held: number; picked: number; title?: string; status?: string; open: () => void;
}) {
  const arriving = draft.entries.filter(entry => !entry.reserve);
  const now = picked - held;
  const hidden = arriving.reduce((sum, entry) => sum + (entry.hidden ? entry.count : 0), 0);
  const hint = status && <small aria-hidden="true">{status}</small>;
  if (!live) return <button type="button" className={styles.liveSummary} onClick={open}>
    <span className={styles.destination}>{[now && `${now} opening${hidden ? `, ${hidden} hidden` : ""}`, held && `${held} in reserve`].filter(Boolean).join(" · ")}</span>{hint}</button>;
  return <button type="button" className={styles.liveSummary} onClick={open}>
    <span>{now ? <>{hidden === now ? <FiEyeOff aria-hidden="true" /> : <FiEye aria-hidden="true" />}{hidden === now ? `${now} hidden` : hidden ? `${now - hidden} visible · ${hidden} hidden` : `${now} visible to players`}
      {held > 0 && ` · ${held} in reserve`}</> : `${held} in reserve · off the player board`}</span>
    {hint || <small>{title ?? "When they act"} <FiArrowRight aria-hidden="true" /></small>}
  </button>;
}
