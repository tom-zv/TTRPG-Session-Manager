import { LifecycleDialog } from "../dnd5e/Lifecycle/LifecycleDialog.js";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from "@tanstack/react-query";
import type { EncounterComposition } from "shared/DTO/encounterLibrary.js";
import { Button } from "src/components/Button/Button.js";
import { CompositionLibrary } from "../dnd5e/Shared/Prep/CompositionLibrary.js";
import { usePendingCreation } from "../../api/dnd5e/encounters/query/usePendingCreation.js";
import { EncounterApiError } from "../../api/encounterApi.js";
import { usePendingComposition } from "../../api/dnd5e/encounters/libraryApi.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { useDnD5eEncounterSummaries } from "../../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { useCreateDnD5eEncounter } from "../../api/dnd5e/encounters/query/useDnD5eEncounterMutations.js";
import type { PlayerSelectionState, useEncounterListState } from "../../api/dnd5e/encounters/query/useEncounterListState.js";
import { Link, useNavigate } from 'react-router-dom';
import styles from './EncounterListView.module.css';
import { useKeyboardShortcuts } from 'src/app/contexts/KeyboardShortcutsContext.js';
import { KeyHint } from 'src/components/KeyboardShortcuts/KeyHint.js';
import { useDeleteDnD5eEncounter} from '../../api/dnd5e/encounters/query/useDnD5eEncounterMutations.js';
import { type AnySystemEncounterSummary, type EncounterPhase, isEncounterPhase, isSupportedSystem, supportedSystems, SystemType } from 'shared/domain/encounters/coreEncounter.js';
import Dialog from 'src/components/Dialog/Dialog.js';
import { ConfirmDialog } from 'src/components/ConfirmDialog/ConfirmDialog.js';
import { GiCrossedSwords } from 'react-icons/gi';
import { MdArrowForward, MdBarChart, MdContentCopy, MdFormatListBulleted, MdLibraryBooks, MdSearch, MdVisibility } from 'react-icons/md';
import { CreateButton } from 'src/components/CreateButton/CreateButton.js';
import { EmptyState } from 'src/components/EmptyState/EmptyState.js';
import { HeaderArt } from '../dnd5e/LiveEncounter/HeaderArt.js';
import CreateEncounterForm, { CREATION_DIALOG_CLASS } from '../dnd5e/EncounterEditor/CreateEncounter/CreateEncounterForm.js';
import type { CampaignDTO } from 'shared/DTO/campaigns/types.js';
import { encounterPaths } from 'src/app/campaignSelection.js';
import type { ActionMenuHandle } from 'src/pages/Compendium/components/ActionMenu/ActionMenu.js';
import { hasOpenModalDialog } from 'src/services/keyboard/shortcuts.js';
import { CampaignStatsView } from '../Stats/CampaignStatsView.js';
import { DuplicateDialog } from './DuplicateDialog.js';
import { usePendingDuplicate } from '../../api/dnd5e/encounters/query/usePendingDuplicate.js';
import { EncounterGroups, EncounterMenu, openFocus, type EncounterGroup } from './EncounterGroups.js';

const PHASES: Record<EncounterPhase, string> = { setup: 'In prep', running: 'Running', ended: 'Ended' };

type ListFilters = {
  query: string;
  phase: EncounterPhase | '';
  /** The groups the GM keeps closed. */
  closed: readonly EncounterGroup[];
  /** The groups closed since the last filter change, or null without a filter. Every change opens the matches. */
  filteredClosed: readonly EncounterGroup[] | null;
};

const NO_FILTERS: ListFilters = { query: '', phase: '', closed: ['ended'], filteredClosed: null };

/**
 * The GM's place in one campaign's list: its filters, its open groups and the `data-list-focus` of
 * the control that last had focus. The caller keeps it while a board replaces the list.
 */
export function useEncounterListPlace() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const focus = useRef<string | null>(null);
  return { filters, setFilters, focus };
}

interface EncounterListViewProps {
  system: SystemType;
  /** The campaign whose encounters are listed and in which new ones are created. */
  campaign: CampaignDTO;
  setSystem: (sys: SystemType) => void;
  /** Open an encounter. What can be done there follows its phase and the user's role. */
  onOpen: (encounterId: number) => void;
  onCreated?: (id: number, includeParty: boolean) => void;
  /** Opens an encounter just created from the library, which receives its setup there. */
  onLibraryCreated?: (id: number) => void;
  list: ReturnType<typeof useEncounterListState>;
  place: ReturnType<typeof useEncounterListPlace>;
  isGm: boolean;
  showStats: boolean;
  isShown?: boolean;
  /** A return to the section still waits for its reads, so what is listed can be from before it. */
  isRefreshing?: boolean;
  userId?: number;
}

/**
 * Keeps keyboard focus on the same control while refreshes move an encounter between the pinned
 * entry and its group, and puts it back when the GM returns from a board or another section.
 */
function useListFocus(place: EncounterListViewProps['place'], isShown: boolean, settled: boolean) {
  const { focus } = place;
  const root = useRef<HTMLDivElement>(null);
  // A list that replaces a board takes focus back, since the control that had it is gone.
  const holding = useRef(focus.current !== null);
  /** The control outside the list, such as a navigation link, whose focus a return still has to take. */
  const returningFrom = useRef<HTMLElement | null>(null);
  const restore = useRef(() => {});
  // Not a layout effect: a closing dialog makes the page focusable again only in its effect cleanup.
  useEffect(() => {
    restore.current = () => {
      const target = root.current?.querySelector<HTMLElement>(`[data-list-focus="${focus.current}"]`);
      if (target && !target.closest('[hidden]')) target.focus();
      else if (settled) {
        holding.current = false;
        const heading = root.current?.querySelector('h1');
        if (heading) heading.tabIndex = -1;
        heading?.focus();
      }
    };
    const active = document.activeElement;
    const lost = !active || active === document.body;
    if (isShown && holding.current && (lost || active === returningFrom.current)) restore.current();
  });

  const wasShown = useRef(isShown);
  useEffect(() => {
    const returned = isShown && !wasShown.current;
    wasShown.current = isShown;
    if (!returned || focus.current === null) return;
    // Focus that moves on by itself ends the return, also when it comes back to the same control.
    const stop = () => {
      if (!returningFrom.current || document.activeElement === returningFrom.current) return;
      returningFrom.current.removeEventListener('blur', stop);
      returningFrom.current = null;
      holding.current = false;
    };
    // The page stops being inert only after this commit.
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (root.current?.contains(active) || hasOpenModalDialog()) return;
      holding.current = true;
      if (active instanceof HTMLElement && active !== document.body) {
        returningFrom.current = active;
        active.addEventListener('blur', stop);
      }
      // The reads can settle before this frame or after it. Whichever is last uses the heading.
      restore.current();
    });
    return () => {
      cancelAnimationFrame(frame);
      returningFrom.current?.removeEventListener('blur', stop);
      returningFrom.current = null;
    };
  }, [focus, isShown]);

  return {
    ref: root,
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      // An open menu or dialog is a React child outside the list. Should it close without the
      // control it came from, focus belongs to that encounter's successor.
      if (!root.current?.contains(event.target)) {
        holding.current = focus.current !== null;
        return;
      }
      // A row's menu leads back to the row, which may move or go after a choice in it.
      const control = event.target.closest<HTMLElement>('[data-list-focus]')
        ?? event.target.closest('[data-list-item]')?.querySelector<HTMLElement>('[data-list-focus]') ?? null;
      focus.current = control?.dataset.listFocus ?? null;
      holding.current = control !== null;
    },
    // Not called for a control that React removes, so `holding` then still asks for its successor.
    onBlur: () => { holding.current = false; },
  };
}

export const EncounterListView: React.FC<EncounterListViewProps> = ({ system, campaign, setSystem, onOpen, onCreated, onLibraryCreated, list, place, isGm, showStats, isShown = true, isRefreshing = false, userId }) => {
  const navigate = useNavigate();
  const { summaries, selection, retry } = list;
  const { filters, setFilters } = place;
  const { query, phase } = filters;
  const filtering = query.trim() !== '' || phase !== '';
  const closed = filters.filteredClosed ?? filters.closed;
  const setFilter = (change: Partial<Pick<ListFilters, 'query' | 'phase'>>) => setFilters(last => {
    const next = { ...last, ...change };
    return { ...next, filteredClosed: next.query.trim() || next.phase ? [] : null };
  });
  const toggleGroup = (group: EncounterGroup) => setFilters(last => {
    const key = last.filteredClosed ? 'filteredClosed' : 'closed';
    const groups = last[key] ?? [];
    return { ...last, [key]: groups.includes(group) ? groups.filter(other => other !== group) : [...groups, group] };
  });

  const creation = usePendingCreation(userId ?? 0, campaign.id);
  const createNameRef = useRef<HTMLInputElement>(null);
  const [isCreateEncounterDialogOpen, setIsCreateEncounterDialogOpen] = useState(false);
  if (isCreateEncounterDialogOpen && (!isShown || showStats)) setIsCreateEncounterDialogOpen(false);
  const createTrigger = useRef<HTMLElement>(null);
  function openCreation() {
    const trigger = document.activeElement;
    if (trigger instanceof HTMLElement) {
      createTrigger.current = trigger;
      trigger.blur();
    }
    setIsCreateEncounterDialogOpen(true);
  }
  const searchInputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  // The campaign, the GM role or the session is gone, so there is nothing to retry or show.
  const lost = summaries.status === 'unavailable' ? summaries : selection.status === 'unavailable' ? selection : null;
  const encounters = summaries.status === 'unavailable' ? undefined : summaries.encounters;
  const settled = !isRefreshing && summaries.status !== 'pending' && selection.status !== 'pending';
  const listFocus = useListFocus(place, isShown, settled);

  // Only a confirmed selection leaves its group. Until then every encounter stays reachable there.
  const selectedId = selection.status === 'selected' ? selection.encounter.id : null;
  const { others, selectedMatches } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (encounters ?? []).filter(row =>
      [row.name, row.description, row.location].some(text => text?.toLowerCase().includes(q))
      && (!phase || row.phase === phase));
    return {
      others: matches.filter(row => row.id !== selectedId),
      selectedMatches: matches.some(row => row.id === selectedId),
    };
  }, [encounters, query, phase, selectedId]);

  const deleteMutation = useDeleteDnD5eEncounter();

  /** The encounter the GM is being asked about; the answer acts on it only while it is still listed. */
  const [deleting, setDeleting] = useState<number | null>(null);
  const deleteTarget = isGm && isShown && !showStats && encounters?.find(e => e.id === deleting);
  if (deleting !== null && !deleteTarget) setDeleting(null);

  /** The ended fight the GM is copying. Not bound to the list: a lost answer is settled without it. */
  const duplicate = usePendingDuplicate(userId ?? 0, campaign.id);
  const [duplicating, setDuplicating] = useState<Pick<AnySystemEncounterSummary, 'id' | 'name'> | null>(null);
  if (duplicating && (!isGm || !isShown || showStats || lost)) setDuplicating(null);

  /** Moves focus through the shown encounters, the pinned one first. */
  const moveFocus = (delta: 1 | -1) => {
    const rows = [...listFocus.ref.current?.querySelectorAll<HTMLElement>('[data-list-open]') ?? []]
      .filter(row => !row.closest('[hidden]'));
    if (rows.length === 0) return false;
    const current = rows.findIndex(row => row === document.activeElement);
    const next = current === -1 ? (delta > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, current + delta));
    rows[next].focus();
  };

  // The Retry button goes away while it reads, so focus waits on the part it belongs to.
  const retryFrom = (part: HTMLElement | null) => {
    part?.focus();
    void retry();
  };

  useKeyboardShortcuts({
    id: 'encounter-list-view',
    title: 'Encounters',
    priority: 10,
    enabled: isShown,
    shortcuts: [
      ...(isGm
        ? [
            {
              id: 'enc-tab-list',
              bindings: [{ key: '1' }],
              label: 'Show Encounters tab',
              section: 'view' as const,
              action: () => {
                if (!showStats) return false;
                navigate(encounterPaths.campaign(campaign.id));
              },
            },
            {
              id: 'enc-tab-stats',
              bindings: [{ key: '2' }],
              label: 'Show Statistics tab',
              section: 'view' as const,
              action: () => {
                if (showStats) return false;
                navigate(encounterPaths.campaignStats(campaign.id));
              },
            },
          ]
        : []),
      ...(!showStats
        ? [
            {
              id: 'enc-search',
              bindings: [{ key: '/' }],
              label: 'Search encounters',
              section: 'view' as const,
              action: () => {
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
              },
            },
            ...(isGm
              ? [
                  {
                    id: 'enc-new',
                    bindings: [{ key: 'n' }],
                    label: 'New encounter',
                    section: 'view' as const,
                    action: openCreation,
                  },
                ]
              : []),
            {
              id: 'enc-next',
              bindings: [{ key: 'j' }],
              label: 'Go to next encounter',
              section: 'view' as const,
              action: () => moveFocus(1),
            },
            {
              id: 'enc-prev',
              bindings: [{ key: 'k' }],
              label: 'Go to previous encounter',
              section: 'view' as const,
              action: () => moveFocus(-1),
            },
            {
              // The focused row is a button and answers Enter itself. Listed here for the shortcuts help.
              id: 'enc-open',
              bindings: [{ key: 'Enter' }],
              label: 'Open focused encounter',
              section: 'view' as const,
              action: () => false,
            },
          ]
        : []),
    ],
  });

  const header = (
    <header className={styles.heading}>
      <div className={styles.headingTitle}>
        <h1>{showStats ? "Statistics" : "Encounters"}</h1>
        {showStats ? null : (
          <select
            className={styles.system}
            aria-label="Game system"
            value={system}
            onChange={(e) => {
              const next = e.target.value;
              if (isSupportedSystem(next)) {
                setSystem(next);
              } else {
                console.warn(`Unsupported system selected: ${next}`);
              }
            }}
          >
            {supportedSystems.map((s) => (
              <option key={s} value={s}>{s === 'dnd5e' ? 'D&D 5e' : s}</option>
            ))}
          </select>
        )}
      </div>
      {isGm && (
        <div className={styles.tools}>
          <nav aria-label="Campaign encounter views">
            {showStats
              ? <Link className={styles.quiet} to={encounterPaths.campaign(campaign.id)} title="Encounters (1)" aria-keyshortcuts="1">
                  <MdFormatListBulleted aria-hidden="true" />Encounters
                </Link>
              : <Link className={styles.quiet} to={encounterPaths.campaignStats(campaign.id)} title="Statistics (2)" aria-keyshortcuts="2">
                  <MdBarChart aria-hidden="true" />Statistics
                </Link>}
          </nav>
          {!showStats && (
            <>
              {system === "dnd5e" && userId && <ListLibrary key={userId + "/" + campaign.id}
                userId={userId} campaignId={campaign.id} onOpen={onOpen} onCreated={onLibraryCreated} />}
              {duplicate.pending && <Button className={styles.library} icon={<MdContentCopy />}
                onClick={() => setDuplicating({ id: duplicate.pending!.sourceId, name: duplicate.pending!.sourceName })}>Review duplicate</Button>}
              <CreateButton className={styles.create} onClick={openCreation} title="New Encounter (n)" aria-keyshortcuts="n">
                {creation.pending ? "Review new encounter" : "New Encounter"}
              </CreateButton>
            </>
          )}
        </div>
      )}
    </header>
  );

  if (showStats) {
    return (
      <div className="page-container page-container--narrow" {...listFocus}>
        {header}
        <CampaignStatsView campaignId={campaign.id} isGm={isGm} />
      </div>
    );
  }

  return (
    <div className="page-container page-container--narrow" {...listFocus}>
      {header}
      {lost ? (
        <p role="alert" className={styles.notice}>
          {lost.reason === 'session'
            ? 'Your sign-in changed. Reload the page to see the encounters.'
            : `${campaign.name} is no longer available to you.`}
        </p>
      ) : (
        <>
          {selection.status !== 'unavailable' && (
            <PlayersSee selection={selection} onOpen={onOpen} onRetry={retryFrom}
              onDuplicate={setDuplicating} onDelete={setDeleting} deletePending={deleteMutation.isPending} />
          )}

          <div className={styles.encounterToolbar} role="search" aria-label="Filter encounters">
            <div className={styles.searchWrap}>
              <MdSearch className={styles.searchIcon} aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                data-list-focus="search"
                className={styles.search}
                aria-label="Search encounters"
                placeholder="Search name, description, location…"
                value={query}
                onChange={(e) => setFilter({ query: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    if (query) setFilter({ query: '' });
                    else e.currentTarget.blur();
                  }
                }}
              />
              {!query && <KeyHint keys={['/']} variant="inline" className={styles.searchHint} />}
            </div>
            <select className={styles.phaseFilter} aria-label="Phase" data-list-focus="phase" value={phase}
              onChange={(e) => setFilter({ phase: isEncounterPhase(e.target.value) ? e.target.value : '' })}>
              <option value="">All phases</option>
              {Object.entries(PHASES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>

          <div ref={resultsRef} role="group" aria-label={`Encounters in ${campaign.name}`} tabIndex={-1} className={styles.results}>
            {summaries.status === 'error' && (
              <div role="alert" className={styles.notice}>
                <span>{encounters?.length ? 'Could not refresh the encounters. This list may be out of date.' : 'Could not load the encounters.'}</span>
                <Button size="sm" onClick={() => retryFrom(resultsRef.current)}>Retry</Button>
              </div>
            )}
            {summaries.status === 'pending' && !encounters?.length && <p role="status" className={styles.encounterEmpty}>Loading encounters…</p>}
            {summaries.status === 'ready' && summaries.encounters.length === 0 && (
              <EmptyState
                icon={<GiCrossedSwords />}
                title="No encounters yet"
                action={isGm && (
                  <button type="button" className="btn btn-primary" onClick={openCreation}>
                    Create an encounter
                  </button>
                )}
              >
                <p>{isGm ? `Plan a fight for ${campaign.name}, then run it from here.` : 'The GM has not prepared any encounters yet.'}</p>
              </EmptyState>
            )}
            <EncounterGroups
              encounters={others}
              selectedPhase={selection.status === 'selected' ? selection.phase : null}
              closed={closed}
              onToggle={toggleGroup}
              onOpen={onOpen}
              onDuplicate={setDuplicating}
              onDelete={setDeleting}
              deletePending={deleteMutation.isPending}
            />
            {isGm && !filtering && selectedMatches && others.length === 0 && (
              <p className={styles.encounterEmpty}>No other encounters.</p>
            )}
            {filtering && others.length === 0 && encounters !== undefined && encounters.length > 0 && (
              <div className={styles.encounterEmpty}>
                <p role="status">
                  {selectedMatches && selection.status === 'selected'
                    ? `Find ${selection.encounter.name} above under Players see.`
                    : 'No encounters match your filters.'}
                </p>
                <Button onClick={() => {
                  setFilter({ query: '', phase: '' });
                  searchInputRef.current?.focus();
                }}>Clear filters</Button>
              </div>
            )}
          </div>
        </>
      )}

      <Dialog
        isOpen={isShown && isCreateEncounterDialogOpen}
        returnFocusRef={createTrigger}
        initialFocusRef={createNameRef}
        onClose={() => { if (!creation.isSubmitting()) setIsCreateEncounterDialogOpen(false); }}
        title={`New encounter in ${campaign.name}`}
        hideHeader
        className={CREATION_DIALOG_CLASS}
      >
        <CreateEncounterForm
          creation={creation}
          onCreated={onCreated ?? onOpen}
          onOpen={onOpen}
          nameRef={createNameRef}
          system={system}
          campaignId={campaign.id}
          campaignName={campaign.name}
          onCancel={() => setIsCreateEncounterDialogOpen(false)}
        />
      </Dialog>

      {deleteTarget && <LifecycleDialog key={`${userId}/${campaign.id}/${deleteTarget.id}`}
        name={deleteTarget.name} action="deleteEncounter" campaign={campaign.name} campaignId={campaign.id} encounterId={deleteTarget.id}
        close={() => setDeleting(null)}
        commit={async review => await deleteMutation.mutateAsync({ id: deleteTarget.id, campaignId: campaign.id, review })
          ? "accepted" : "refused"} />}

      {duplicating && <DuplicateDialog key={`${userId}/${campaign.id}/${duplicating.id}`} source={duplicating} campaignId={campaign.id}
        duplicate={duplicate} close={() => setDuplicating(null)} onOpen={onOpen} />}
    </div>
  );
};

interface PlayersSeeProps {
  selection: Exclude<PlayerSelectionState, { status: 'unavailable' }>;
  onOpen: (encounterId: number) => void;
  onRetry: (part: HTMLElement | null) => void;
  onDuplicate: (encounter: AnySystemEncounterSummary) => void;
  onDelete: (encounterId: number) => void;
  deletePending: boolean;
}

/** What the campaign's players see, whatever the filters hide. Opening it as GM changes nobody's board. */
function PlayersSee({ selection, onOpen, onRetry, onDuplicate, onDelete, deletePending }: PlayersSeeProps) {
  const ref = useRef<HTMLElement>(null);
  const selected = selection.status === 'selected' ? selection : null;
  const menu = useRef<ActionMenuHandle>(null);
  return (
    <section ref={ref} className={styles.playersSee} onContextMenu={event => menu.current?.openAt(event)} data-list-item data-status={selection.status} aria-label="Players see" tabIndex={-1}>
      {(selected || selection.status === 'waiting') && <HeaderArt className={styles.art} />}
      <div className={styles.playersSeeText}>
        <p className={styles.eyebrow}><MdVisibility aria-hidden="true" /> {selected ? 'Players see' : 'Player board'}</p>
        {selected ? (
          <div className={styles.playersSeeName}>
            <h2>{selected.encounter.name}</h2>
            <span className={styles.phase} data-phase={selected.phase ?? 'unknown'}>
              {selected.phase ? PHASES[selected.phase] : 'Phase unknown'}
            </span>
          </div>
        ) : selection.status === 'error'
          ? <p role="alert">Could not check which encounter players see.</p>
          : <p role="status">{selection.status === 'waiting' ? 'Players are waiting' : 'Checking which encounter players see…'}</p>}
      </div>
      {selection.status === 'error' && <Button onClick={() => onRetry(ref.current)}>Retry</Button>}
      {/* Keyed: focus or an open menu on one encounter must never carry over to its replacement. */}
      {selected && (
        <React.Fragment key={selected.encounter.id}>
          <button type="button" className={styles.openGm} data-list-open data-list-focus={openFocus(selected.encounter.id)}
            aria-label={`Open ${selected.encounter.name} as GM`} onClick={() => onOpen(selected.encounter.id)}>
            Open as GM <MdArrowForward aria-hidden="true" />
          </button>
          {selected.summary && <EncounterMenu ref={menu} encounter={selected.summary} openLabel="Open as GM" onOpen={onOpen} onDuplicate={onDuplicate} onDelete={onDelete} deletePending={deletePending} />}
        </React.Fragment>
      )}
    </section>
  );
}

export default EncounterListView;

interface ListLibraryProps {
  userId: number;
  campaignId: number;
  onOpen: (id: number) => void;
  /** Opens an encounter this press created, whose setup may now be sent once. */
  onCreated?: (id: number) => void;
}

function ListLibrary({ userId, campaignId, onOpen, onCreated = onOpen }: ListLibraryProps) {
  const client = useQueryClient();
  const { pending, remember } = usePendingComposition(userId, campaignId);
  const create = useCreateDnD5eEncounter();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  // The library stays open behind its own creation, so a refusal finds the entry and the name still there.
  const [creating, setCreating] = useState(false);
  const autoOpen = useRef(false);
  React.useLayoutEffect(() => () => { autoOpen.current = false; }, []);

  async function start({ id, revision }: EncounterComposition, name: string): Promise<string | undefined> {
    const attempt = { id, revision, name, creating: true };
    if (pending || !remember(attempt)) return "Another creation is waiting. Close the library and review it first.";
    autoOpen.current = true;
    setCreating(true);
    setChecking(false);
    try {
      const encounterId = await create.mutateAsync({ campaignId, encounter: {
        name, system: "dnd5e", status: "planned", description: "", location: "",
        gmNotes: { text: "", timestamp: new Date().toISOString() },
      } });
      if (!Number.isSafeInteger(encounterId) || encounterId < 1) throw new Error("Missing encounter ID");
      if (remember({ id, revision, name, encounterId }, attempt) && autoOpen.current) onCreated(encounterId);
    } catch (reason) {
      if (reason instanceof EncounterApiError && (reason.status === 400 || reason.status === 404)) {
        remember(null, attempt);
        return "No encounter was created. " + reason.message;
      }
      // Even a failed response can represent a committed create. Never repeat it here.
      // A read started before the request cannot establish whether it committed.
      const queryKey = ENCOUNTER_KEYS.campaignSummaries(userId, campaignId);
      await client.cancelQueries({ queryKey });
      remember({ id, revision, name }, attempt);
      void client.invalidateQueries({ queryKey });
    } finally {
      setCreating(false);
    }
  }
  function close() {
    autoOpen.current = false;
    setCreating(false);
    setOpen(false);
  }

  return <>
    <Button className={styles.library} icon={<MdLibraryBooks />} onClick={() => setOpen(true)}
      aria-label={pending ? undefined : "Encounter library"}>{pending ? "Resume creation" : "Library"}</Button>
    {open && (pending && !creating
      ? <Dialog isOpen title="Resume creation" onClose={close}>
        {pending.creating && <p role="status">Creating encounter…</p>}
        {pending.creating && !checking
          ? <Button onClick={() => { autoOpen.current = false; setChecking(true); }}>Check campaign list</Button>
          : <Recovery campaignId={campaignId} userId={userId} onOpen={onOpen} />}
      </Dialog>
      : <CompositionLibrary userId={userId} campaignId={campaignId} create={start} close={close} />)}
  </>;
}

function Recovery({ campaignId, userId, onOpen }: ListLibraryProps) {
  const { pending, remember } = usePendingComposition(userId, campaignId);
  const list = useDnD5eEncounterSummaries(campaignId);
  const [discard, setDiscard] = useState(false);
  if (!pending) return null;
  const { encounterId } = pending;
  return <>
    <p>{pending.name ? `${pending.name} · library entry` : "Library entry"} #{pending.id} · revision {pending.revision}</p>
    {encounterId !== undefined
      ? <><p>The encounter is saved. Open it to add the setup.</p><Button onClick={() => onOpen(encounterId)}>Rejoin encounter #{encounterId}</Button></>
      : <>
        <p role="alert">No answer came for this creation. Check the refreshed campaign list before creating again.
          Choose the encounter you created. Only an untouched board can receive this setup.</p>
        {list.isFetching ? <p>Refreshing encounters…</p> : list.isError ? <p role="alert">{list.error.message}</p>
          : !list.data?.length ? <p>No encounters found.</p>
          : list.data.map(row => <p key={row.id}>
            <Button onClick={() => {
              if (remember({ id: pending.id, revision: pending.revision, name: pending.name, encounterId: row.id })) onOpen(row.id);
            }}>Check #{row.id} · {row.name} · {new Date(row.createdAt).toLocaleString()} · {row.entityCount} members</Button>
          </p>)}
        <Button disabled={list.isFetching} onClick={() => void list.refetch()}>Refresh list</Button>
      </>}
    <Button variant="ghost" disabled={!encounterId && (list.isFetching || list.isError)}
      onClick={() => setDiscard(true)}>Forget this attempt</Button>
    <ConfirmDialog isOpen={discard} title="Stop recovering this encounter?"
      message="This leaves any created encounter in the campaign. Starting again could create a duplicate."
      confirmLabel="Forget attempt" onCancel={() => setDiscard(false)} onConfirm={() => remember(null)} />
  </>;
}
