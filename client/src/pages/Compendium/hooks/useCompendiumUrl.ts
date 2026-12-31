import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate, useNavigationType, useSearchParams, type NavigationType } from "react-router-dom";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { PC_SHEET_TABS, type PcSheetTab, type PcSheetTabChange } from "../components/pcSheet/adapter.js";

export type CompendiumSection = "spells" | "entities" | "items" | "options" | "effects";
export type PlayerEntitiesView = "mine" | "browse";

/**
 * A record open in edit mode: an existing one (`?entity=<id>&edit=1`), or a new one that is not
 * saved yet (`?entity=new`), optionally duplicated from another (`&from=<id>`). Items, spells and
 * options use the same forms with `item`, `spell` and `option`.
 */
export type EditLocation = { target: number | "new"; from: number | null };

type SheetLocation = { tab?: PcSheetTab; feature?: PcFeatureId; view?: PlayerEntitiesView };
type CompendiumLocation = SheetLocation & { section: CompendiumSection; id: number | null; edit?: EditLocation };

type CompendiumState = {
  section: CompendiumSection;
  sheet: SheetLocation;
  playerView: PlayerEntitiesView;
  /** Each tab's last selection, kept while the other tab or another page is shown. */
  selection: Record<CompendiumSection, number | null>;
  /** Each section's record in edit mode, kept like a selection. A new one keeps the previous selection for Cancel. */
  edits: Record<CompendiumSection, EditLocation | null>;
  /** A followed URL held back until the leave guard answers; see useCompendiumUrl. */
  held: CompendiumLocation | null;
  /** The URL last followed was declined: while it stays the last one seen, following it again must ask again. */
  declined: boolean;
};

const SECTION_PARAM = "section";
const EDIT_PARAM = "edit";
const FROM_PARAM = "from";
const NEW_RECORD = "new";
const ID_PARAMS: Record<CompendiumSection, string> = { spells: "spell", entities: "entity", items: "item", options: "option", effects: "effect" };
const OWNED_PARAMS = [SECTION_PARAM, ...Object.values(ID_PARAMS), EDIT_PARAM, FROM_PARAM, "tab", "feature", "view"];
const SECTIONS: readonly string[] = ["spells", "entities", "items", "options", "effects"];

const INITIAL_STATE: CompendiumState = {
  section: "spells",
  sheet: {},
  playerView: "mine",
  selection: { spells: null, entities: null, items: null, options: null, effects: null },
  edits: { entities: null, items: null, spells: null, options: null, effects: null },
  held: null,
  declined: false,
};

const parseId = (value: string | null): number | null => {
  if (value === null || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
};

// A section's record from the URL: "new" (a draft), an ID, optionally in edit mode, or null.
function readRecord(params: URLSearchParams, section: CompendiumSection): CompendiumLocation | null {
  if (params.get(ID_PARAMS[section]) === NEW_RECORD) {
    return { section, id: null, edit: { target: "new", from: parseId(params.get(FROM_PARAM)) } };
  }
  const id = parseId(params.get(ID_PARAMS[section]));
  if (id === null) return null;
  const editing = params.get(EDIT_PARAM) === "1";
  return { section, id, ...(editing ? { edit: { target: id, from: null } } : {}) };
}

// What the URL asks for, or null when it names nothing (a bare /compendium): then remembered state applies.
// A valid entity ID (or "new") wins over a spell ID (or "new"), and a spell over an item; an ID implies its section.
function readLocation(params: URLSearchParams): CompendiumLocation | null {
  const entity = readRecord(params, "entities");
  const requestedView = params.get("view");
  const view = requestedView === "mine" || requestedView === "browse" ? requestedView : undefined;
  if (entity) {
    const value = params.get("tab");
    const tab = PC_SHEET_TABS.find(entry => entry === value);
    const feature = tab === "features" ? params.get("feature") as PcFeatureId | null : null;
    return { ...entity, view, tab: entity.id === null ? undefined : tab, feature: feature || undefined };
  }
  const spell = readRecord(params, "spells");
  if (spell) return spell;
  const item = readRecord(params, "items");
  if (item) return item;
  const option = readRecord(params, "options");
  if (option) return option;
  const effect = parseId(params.get(ID_PARAMS.effects));
  if (effect !== null) return { section: "effects", id: effect };
  const section = params.get(SECTION_PARAM);
  if (section !== null && SECTIONS.includes(section)) {
    return { section: section as CompendiumSection, id: null, view: section === "entities" ? view : undefined };
  }
  if (view) return { section: "entities", id: null, view };
  return null;
}

// One canonical form per location: ?entity=17, ?entity=17&edit=1, ?entity=new(&from=17), the same
// for ?spell= and ?item=, or ?section=<tab> without a selection. Parameters
// the Compendium does not own are kept.
function writeLocation(params: URLSearchParams, location: CompendiumLocation): URLSearchParams {
  const next = new URLSearchParams(params);
  OWNED_PARAMS.forEach(name => {
    // The same key has been used in unrelated links. Only the two supported values are ours.
    if (name !== "view" || location.view || ["mine", "browse"].includes(params.get("view") ?? "")) next.delete(name);
  });
  const { edit } = location;
  if (edit?.target === NEW_RECORD) {
    next.set(ID_PARAMS[location.section], NEW_RECORD);
    if (edit.from !== null) next.set(FROM_PARAM, String(edit.from));
  } else if (location.id === null) {
    next.set(SECTION_PARAM, location.section);
  } else {
    next.set(ID_PARAMS[location.section], String(location.id));
    if (edit && edit.target === location.id) next.set(EDIT_PARAM, "1");
  }
  if (location.section === "entities") {
    if (location.view) next.set("view", location.view);
    if (location.id !== null && location.tab) {
      next.set("tab", location.tab);
      if (location.tab === "features" && location.feature) next.set("feature", location.feature);
    }
  }
  return next;
}

/**
 * The search string of a link to a Compendium selection, e.g. from an inventory row to its item.
 * Following it switches tab and selection as a new history entry; unrelated parameters stay.
 * A player's link to a creature names the "browse" view, since "mine" holds only their characters.
 */
export function compendiumLinkSearch(params: URLSearchParams, section: CompendiumSection, id: number, view?: PlayerEntitiesView): string {
  return `?${writeLocation(params, { section, id, view }).toString()}`;
}

const ownedParamsKey = (params: URLSearchParams) =>
  JSON.stringify(OWNED_PARAMS.map(name => params.getAll(name)));

const currentLocation = (state: CompendiumState): CompendiumLocation => {
  const edit = state.edits[state.section];
  return {
    section: state.section,
    id: state.selection[state.section],
    ...(state.section === "entities" ? state.sheet : {}),
    ...(edit ? { edit } : {}),
  };
};

const adopt = (state: CompendiumState, location: CompendiumLocation): CompendiumState => {
  const { section } = location;
  // A new record is not a selection: the previous one stays for when the draft closes.
  const id = location.edit?.target === NEW_RECORD ? state.selection[section] : location.id;
  return {
    ...state,
    section,
    ...(section === "entities" ? {
      sheet: { tab: location.tab, feature: location.feature, view: location.view },
      playerView: location.view ?? state.playerView,
    } : {}),
    selection: { ...state.selection, [section]: id },
    edits: { ...state.edits, [section]: location.edit ?? null },
  };
};

const sameEdit = (a: EditLocation | null, b: EditLocation | null) =>
  a === b || (a !== null && b !== null && a.target === b.target && a.from === b.from);

// Whether adopting `location` changes what the Entities reader shows: another section, entity, edit or view.
const leavesEntitySheet = (state: CompendiumState, location: CompendiumLocation) => {
  const next = adopt(state, location);
  return (state.section === "entities" && next.section !== "entities") || replacesEntitySheet(state, location);
};

// Whether adopting `location` changes the entity, edit or view itself. Work kept while the reader is
// hidden survives a move to another section, not this.
const replacesEntitySheet = (state: CompendiumState, location: CompendiumLocation) => {
  const next = adopt(state, location);
  return next.selection.entities !== state.selection.entities
    || !sameEdit(next.edits.entities, state.edits.entities)
    || next.playerView !== state.playerView;
};

// Whether adopting `location` changes what the Effects reader shows: another section or effect.
const leavesEffect = (state: CompendiumState, location: CompendiumLocation) => state.section === "effects"
  && (location.section !== "effects" || location.id !== state.selection.effects);

/** A history entry by its location key, and its index in the history when that is known. */
type HistoryEntry = { key: string; index: number | null };

/**
 * The index BrowserRouter keeps for the current entry in `history.state.idx`, if that state is the
 * entry's (its `key`, or none for the first entry, which the router calls "default").
 */
export const routerIndex = (key: string): number | null => {
  const state: unknown = window.history.state;
  if (typeof state !== "object" || state === null) return null;
  const { key: stateKey, idx } = state as { key?: unknown; idx?: unknown };
  return (typeof stateKey === "string" && stateKey !== "" ? stateKey : "default") === key && typeof idx === "number" ? idx : null;
};

/**
 * The index of each history entry this hook has shown: the router's own where it keeps one, or else
 * counted from how each was reached (a push is one after the entry before it, a replace takes its
 * place). An entry reached by Back or Forward that was never seen has no index.
 * Counting is a fallback only MemoryRouter (tests) reaches: the app's BrowserRouter keeps
 * `history.state.idx` on every entry, so a Compendium mounted after earlier links still gets the true
 * index (tested), where counting would call its first entry 0.
 */
function useHistoryEntries(key: string) {
  const navigationType = useNavigationType();
  const seen = useRef<{ indices: Map<string, number>; current: HistoryEntry | null }>({ indices: new Map(), current: null });
  useEffect(() => {
    const { indices, current } = seen.current;
    if (current?.key === key) return;
    seen.current.current = { key, index: routerIndex(key) ?? countedIndex(indices, current, key, navigationType) };
    const { index } = seen.current.current;
    if (index !== null) indices.set(key, index);
  }, [key, navigationType]);
  return seen;
}

const countedIndex = (indices: Map<string, number>, previous: HistoryEntry | null, key: string, type: NavigationType) => {
  if (!previous) return 0;
  if (type === "PUSH") return previous.index === null ? null : previous.index + 1;
  if (type === "REPLACE") return previous.index;
  return indices.get(key) ?? null;
};

/**
 * Runs `onLeave` once leaving is allowed: at once when nothing is unsaved, after the user's yes
 * otherwise. `onStay` runs on a no, or at once when leaving cannot happen now (a save in flight).
 * A second request while one waits replaces it, and the first one's `onStay` runs.
 * While a request waits, the returned function withdraws it: neither callback runs, and a question
 * asked only for it closes. It does nothing once the request was answered or replaced.
 */
export type LeaveGuard = (onLeave: () => void, onStay?: () => void) => (() => void) | void;

/** Asks the guard the ref holds now (an open build editor), or `otherwise`, or leaves at once when there is neither. */
export const leaveThrough = (guard: RefObject<LeaveGuard | null> | undefined, otherwise?: LeaveGuard): LeaveGuard => (onLeave, onStay) => {
  const ask = guard?.current ?? otherwise;
  if (ask) return ask(onLeave, onStay);
  onLeave();
};

/** Asks `first` and, on its yes, `then`. */
export const bothLeave = (first: LeaveGuard, then: LeaveGuard): LeaveGuard => (onLeave, onStay) => {
  let withdrawThen: ReturnType<LeaveGuard>;
  const withdrawFirst = first(() => { withdrawThen = then(onLeave, onStay); }, onStay);
  return () => {
    withdrawFirst?.();
    withdrawThen?.();
  };
};

/**
 * Asked before a URL change leaves unsaved work in the Entities reader (an open build editor).
 * `guarded` says there is such work now; `mayLeave` asks the user, who answers later. `kept` says a
 * hidden reader's unsaved work is stored (another page or section is shown): it is lost only when the
 * entity, edit or view changes, so only that asks. `effect` asks the same for an effect being edited,
 * which stays under another page but goes with its section. An address that would drop both asks about
 * the effect first.
 */
export type CompendiumLeaveGuard = {
  guarded: boolean; kept?: boolean; mayLeave: LeaveGuard;
  effect?: { guarded: boolean; mayLeave: LeaveGuard };
};

/** The history state of the Compendium's own URL writes; a link from anywhere else does not carry it. */
const OWN_WRITE = { compendiumWrite: true } as const;

const isOwnWrite = (state: unknown) => typeof state === "object" && state !== null && "compendiumWrite" in state;

/** Whether this history entry was made by a link to a record, not by the Compendium itself. */
export const isRecordLink = (search: string, state: unknown) =>
  !isOwnWrite(state) && (readLocation(new URLSearchParams(search))?.id ?? null) !== null;

/** Whether such a link was followed just now, rather than returned to. */
export const isFollowedRecordLink = (search: string, state: unknown, type: NavigationType) =>
  type === "PUSH" && isRecordLink(search, state);

/**
 * The history entry of the last link followed to a character's sheet while `isActive`, or null. It
 * changes on every such link, even to the character already selected, and not on the Compendium's
 * own writes (a tab, section or selection change).
 */
export function useFollowedEntityLink(isActive: boolean): string | null {
  const { key, state, search } = useLocation();
  const location = isActive && !isOwnWrite(state) ? readLocation(new URLSearchParams(search)) : null;
  const followed = location?.section === "entities" && location.id !== null && location.view !== "browse";
  const [link, setLink] = useState(followed ? key : null);
  if (followed && link !== key) setLink(key);
  return followed ? key : link;
}

/**
 * The Compendium's section and selections, mirrored in the URL. Only this hook reads or writes the
 * Compendium's parameters, and only while the page is shown: a hidden page or tab never touches the URL.
 * Links and Back/Forward take precedence over remembered state; a bare /compendium restores it.
 * While `guard.guarded`, a URL change that would leave the Entities reader (or, by `guard.effect`, the
 * effect being edited) is held until the user
 * answers `guard.mayLeave`; on a no the state stays and the URL is put back to it: by a step through
 * history to the entry that was left (after Back, Forward or a followed link), so the history is as
 * it was, or by writing it in place (after a replace, when that entry was pushed over or replaced
 * while the leave waited, or when the entry's position is not known).
 * A later URL replaces a held one, and only the last one's answer applies. A held URL that stops
 * being held without its answer (Back to the editor's own address, a later URL) is withdrawn from
 * the guard. So is one whose page is left while it waits. One whose editor goes while the work is
 * kept is asked again.
 */
export function useCompendiumUrl(isActive: boolean, guard?: CompendiumLeaveGuard) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { key: locationKey, state: locationState } = useLocation();
  const navigationType = useNavigationType();
  const entries = useHistoryEntries(locationKey);
  const urlKey = isActive ? ownedParamsKey(searchParams) : null;
  const [state, setState] = useState<CompendiumState>(() => {
    const location = isActive ? readLocation(searchParams) : null;
    return location ? adopt(INITIAL_STATE, location) : INITIAL_STATE;
  });
  // The URL last seen. Adopt only when the URL changes, never by comparing it with state: a
  // selection updates state at once, and the effect below writes it to the URL afterwards.
  // The router shows an address in a transition, so one written here can arrive after state has moved
  // on (edit mode opened and saved meanwhile). It is not adopted, or it would undo that; the effect
  // below replaces it. Back, Forward and a reload to the same entry are followed like any link.
  const [seenKey, setSeenKey] = useState<string | null>(urlKey);
  // The entry last seen while shown, null after the page was left. A link can arrive before the address
  // written here has been shown, so that it names the address last seen: only its new entry tells.
  const entry = isActive ? locationKey : null;
  const [seenEntry, setSeenEntry] = useState(entry);
  if (entry !== seenEntry) setSeenEntry(entry);
  const linkedAgain = seenEntry !== null && entry !== seenEntry && !state.held
    && navigationType !== "POP" && !isOwnWrite(locationState);
  if (urlKey !== null && (urlKey !== seenKey || linkedAgain)) {
    setSeenKey(urlKey);
    const ownWrite = navigationType !== "POP" && isOwnWrite(locationState);
    const location = ownWrite ? null : readLocation(searchParams);
    // Leaving unsaved work waits for the guard, which asks the user: in the effect, never in render.
    const hold = location !== null && ((guard?.effect?.guarded === true && leavesEffect(state, location))
      || (guard?.guarded === true && leavesEntitySheet(state, location))
      || (guard?.kept === true && replacesEntitySheet(state, location)));
    if (hold) setState(previous => ({ ...previous, held: location, declined: false }));
    else if (location) setState(previous => ({ ...adopt(previous, location), held: null, declined: false }));
    else if (state.held || state.declined) setState(previous => ({ ...previous, held: null, declined: false }));
  } else if (urlKey === null && (state.held || state.declined)) {
    // The page was left with that URL waiting or declined, not adopted: the same link asks again.
    setSeenKey(null);
    setState(previous => ({ ...previous, held: null, declined: false }));
  }

  const { held } = state;
  const editing = guard?.guarded === true;
  // From Effects, a kept draft of the Entities reader is lost only to an address that replaces it.
  const askEffect = held !== null && guard?.effect?.guarded === true && leavesEffect(state, held) ? guard.effect.mayLeave : undefined;
  const sheetHeld = held !== null && (editing || guard?.kept === true) && (state.section !== "effects" || replacesEntitySheet(state, held));
  const guarded = askEffect !== undefined || sheetHeld;
  const mayLeave = guard && askEffect && sheetHeld ? bothLeave(askEffect, guard.mayLeave) : askEffect ?? guard?.mayLeave;
  // The held location the guard was last asked about, so each one is asked once, how to withdraw it, and
  // whether an editor with unsaved work was open meanwhile, which takes the question with it when it goes.
  const asked = useRef<{ location: CompendiumLocation; editing: boolean; withdraw?: () => void } | null>(null);
  // The entry the state is on, which a declined leave returns to. It is gone (null) once a newer entry
  // is pushed over it or replaces it while a leave waits; a decline then writes the address in place.
  // While the browser steps back to it, `leftKey` is the entry being left: it is not written over,
  // and the next entry shown ends the step.
  const stay = useRef<HistoryEntry | null>(null);
  const leftKey = useRef<string | null>(null);
  useEffect(() => {
    if (leftKey.current === locationKey) return;
    leftKey.current = null;
    const at = entries.current.current;
    if (!held) stay.current = at;
    else if (stay.current?.index != null && at && at.key !== stay.current.key && at.index !== null
      && ((navigationType === "PUSH" && at.index <= stay.current.index)
        || (navigationType === "REPLACE" && at.index === stay.current.index))) stay.current = null;
  }, [locationKey, held, entries, navigationType]);
  useEffect(() => {
    // No longer held, answered or not: a question still waiting on it asks about nothing. It is
    // withdrawn after a newer held location is asked, so a question replaced in place keeps focus.
    const stale = asked.current && asked.current.location !== held ? asked.current : null;
    if (stale) asked.current = null;
    if (!isActive) {
      stale?.withdraw?.();
      return;
    }
    if (held) {
      // Applies only while `held` is still the location asked about. Declined: the state stays, and
      // the browser steps back to the entry that was left, or else the next run writes the state's
      // canonical URL over the one that was followed.
      const answer = (leave: boolean) => setState(previous => previous.held !== held
        ? previous
        : { ...(leave ? adopt(previous, held) : previous), held: null, declined: !leave });
      const decline = () => {
        const from = stay.current;
        const at = entries.current.current;
        const delta = asked.current?.location === held && from?.index != null && at?.index != null ? from.index - at.index : 0;
        answer(false);
        if (delta === 0 || !at) return;
        leftKey.current = at.key;
        navigate(delta);
      };
      if (!guarded || !mayLeave) {
        // Nothing is left to protect (the editor closed without an answer): follow the URL.
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the held URL is settled after render
        answer(true);
      } else if (!asked.current || (asked.current.editing && !editing)) {
        // Asked for the first time, or again: the editor went without an answer (the window crossed the
        // narrow width, the sheet became unavailable) and its work is kept.
        asked.current?.withdraw?.();
        const entry: NonNullable<typeof asked.current> = { location: held, editing };
        asked.current = entry;
        entry.withdraw = mayLeave(() => answer(true), decline) ?? undefined;
      } else if (editing) {
        asked.current.editing = true;
      }
      stale?.withdraw?.();
      return;
    }
    stale?.withdraw?.();
    if (leftKey.current !== null) return;
    const canonical = writeLocation(searchParams, currentLocation(state));
    if (ownedParamsKey(canonical) !== ownedParamsKey(searchParams)) {
      setSearchParams(canonical, { replace: true, state: OWN_WRITE });
    }
  }, [isActive, searchParams, setSearchParams, state, held, mayLeave, guarded, editing, navigate, entries]);

  /**
   * Moves to `next` as a new history entry, so Back returns to where this was. A followed link still
   * waiting for the leave guard, or declined, is dropped: this is what was asked for last.
   */
  const push = (next: CompendiumState) => {
    setState({ ...next, held: null, declined: false });
    if (isActive) setSearchParams(params => writeLocation(params, currentLocation(next)), { state: OWN_WRITE });
  };

  /** Switch tabs as a new history entry, so Back returns to the previous tab. */
  const showSection = (section: CompendiumSection) => {
    if (section === state.section) return;
    push({ ...state, section });
  };

  /**
   * Select in one tab (null clears). The URL follows only for the visible tab. Selecting another
   * record leaves edit mode; the editor keeps an unsaved draft aside.
   * With `asStep`, going from one record to another is a new history entry, so Back returns to the
   * record that was read. The first record and one chosen over an editor take the entry's place.
   */
  const select = (section: CompendiumSection, id: number | null, { asStep = false } = {}) => {
    const selected = (previous: CompendiumState): CompendiumState => ({
      ...previous,
      sheet: section === "entities" && previous.selection.entities !== id ? { view: previous.sheet.view } : previous.sheet,
      selection: { ...previous.selection, [section]: id },
      edits: previous.edits[section]?.target === id ? previous.edits : { ...previous.edits, [section]: null },
    });
    const from = state.selection[section];
    if (asStep && section === state.section && !state.edits[section] && from !== null && id !== null && id !== from) push(selected(state));
    else setState(selected);
  };

  const changeEntityView = (view: PlayerEntitiesView) => {
    if (view === state.playerView) return;
    push({
      ...state,
      section: "entities",
      sheet: { view },
      playerView: view,
      selection: { ...state.selection, entities: null },
      edits: { ...state.edits, entities: null },
    });
  };

  // The canonicalizing effect writes these changes with history replacement.
  const changeSheetTab: PcSheetTabChange = (tab, focus) => {
    setState(previous => ({
      ...previous, sheet: {
        ...previous.sheet,
        tab,
        feature: tab === "features" && focus && "featureId" in focus ? focus.featureId : undefined,
      },
    }));
  };

  /** Open a record in edit mode (or a new one) as a new history entry, so Back leaves it. */
  const editRecord = (section: CompendiumSection, edit: EditLocation) => {
    push({
      ...state,
      section,
      sheet: section === "entities" && state.selection.entities !== edit.target ? { view: state.sheet.view } : state.sheet,
      selection: edit.target === NEW_RECORD ? state.selection : { ...state.selection, [section]: edit.target },
      edits: { ...state.edits, [section]: edit },
    });
  };

  /**
   * Leave edit mode in place (the URL entry is replaced): after a save, with the saved record
   * selected, or after Cancel, with the selection as it was (`undefined`) or cleared (null).
   */
  const endEdit = (section: CompendiumSection, selected?: number | null) => {
    setState(previous => ({
      ...previous,
      sheet: section === "entities" && selected !== undefined && selected !== previous.selection.entities
        ? { view: previous.sheet.view } : previous.sheet,
      selection: selected === undefined ? previous.selection : { ...previous.selection, [section]: selected },
      edits: { ...previous.edits, [section]: null },
    }));
  };

  return {
    /** The shown address names the state; false while one is still to be written, or a link is held. */
    addressed: urlKey !== null && ownedParamsKey(writeLocation(searchParams, currentLocation(state))) === urlKey,
    section: state.section, selection: state.selection, edits: state.edits, showSection, select, editRecord, endEdit,
    playerView: state.playerView, changeEntityView,
    sheetTab: state.sheet.tab ?? ("play" as const), sheetFeature: state.sheet.feature, changeSheetTab,
  };
}

/**
 * The option in edit mode (`?option=<id>&edit=1`, `?option=new`), read and written through the URL,
 * which the Compendium above follows as it does a link. The Options section mounts only while its
 * tab is shown, so these never touch another tab's parameters.
 */
export function useOptionEditUrl() {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = readLocation(searchParams);
  return {
    editing: location?.section === "options" ? location.edit?.target ?? null : null,
    /** Opens an option, or a new one, in edit mode as a new history entry. */
    edit: (target: number | "new") =>
      setSearchParams(params => writeLocation(params, { section: "options", id: target === "new" ? null : target, edit: { target, from: null } })),
    /** Leaves edit mode in place, with this option selected (null: none). */
    end: (id: number | null) => setSearchParams(params => writeLocation(params, { section: "options", id }), { replace: true }),
  };
}
