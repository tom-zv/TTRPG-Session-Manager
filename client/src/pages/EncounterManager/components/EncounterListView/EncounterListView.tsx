import React, { useMemo, useRef, useState } from 'react';
import { useQueryClient } from "@tanstack/react-query";
import type { EncounterComposition } from "shared/DTO/encounterLibrary.js";
import { Button } from "src/components/Button/Button.js";
import { CompositionLibrary } from "../dnd5e/Shared/Prep/CompositionLibrary.js";
import { usePendingComposition } from "../../api/dnd5e/encounters/libraryApi.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { useDnD5eEncounterSummaries } from "../../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { useCreateDnD5eEncounter } from "../../api/dnd5e/encounters/query/useDnD5eEncounterMutations.js";
import { Link, useNavigate } from 'react-router-dom';
import styles from './EncounterListView.module.css';
import { useKeyboardShortcuts } from 'src/app/contexts/KeyboardShortcutsContext.js';
import { KeyHint } from 'src/components/KeyboardShortcuts/KeyHint.js';
import { useDeleteDnD5eEncounter} from '../../api/dnd5e/encounters/query/useDnD5eEncounterMutations.js';
import 
  {AnySystemEncounterSummary, isSupportedSystem, supportedSystems, SystemType} from 'shared/domain/encounters/coreEncounter.js';
import Dialog from 'src/components/Dialog/Dialog.js';
import { ConfirmDialog } from 'src/components/ConfirmDialog/ConfirmDialog.js';
import { GiCrossedSwords } from 'react-icons/gi';
import { CreateButton } from 'src/components/CreateButton/CreateButton.js';
import { Badge, type BadgeTone } from 'src/components/Badge/Badge.js';
import { EmptyState } from 'src/components/EmptyState/EmptyState.js';
import { PageHeader } from 'src/components/PageHeader/PageHeader.js';
import CreateEncounterForm from '../dnd5e/EncounterEditor/CreateEncounter/CreateEncounterForm.js';
import type { CampaignDTO } from 'shared/DTO/campaigns/types.js';
import { encounterPaths } from 'src/app/campaignSelection.js';
import { CampaignStatsView } from '../Stats/CampaignStatsView.js';
import { capitalize } from "src/utils/text.js";

// const systemOptions = supportedSystems.map((value) => ({
//   value,
//   label: getSystemDisplayName(value),
// }));

const STATUS_TONE: Record<AnySystemEncounterSummary['status'], BadgeTone> = {
  planned: 'neutral',
  active: 'success',
  completed: 'accent',
};


function formatDate(iso: string) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString();
  } catch {
    return iso;
  }
}

interface EncounterListViewProps {
  system: SystemType;
  /** The campaign whose encounters are listed and in which new ones are created. */
  campaign: CampaignDTO;
  setSystem: (sys: SystemType) => void;
  /** Open an encounter. What can be done there follows its phase and the user's role. */
  onOpen: (encounterId: number) => void;
  encounterSummaries: AnySystemEncounterSummary[];
  isGm: boolean;
  showStats: boolean;
  isShown?: boolean;
  userId?: number;
}

export const EncounterListView: React.FC<EncounterListViewProps> = ({ system, campaign, setSystem, onOpen, encounterSummaries, isGm, showStats, isShown = true, userId }) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<string>('');
  const [difficulty, setDifficulty] = useState<string>('');
  const [isCreateEncounterDialogOpen, setIsCreateEncounterDialogOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const tableBodyRef = useRef<HTMLTableSectionElement>(null);
  const encounters = useMemo(() => {
    if (!encounterSummaries) return [];
    const q = query.trim().toLowerCase();
    return encounterSummaries.filter((e) => {
      const matchesQuery =
        !q || [e.name, e.description, e.location]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q));
      const matchesStatus = !status || e.status === status;
      const matchesDifficulty = !difficulty || (e.difficulty ?? '') === difficulty;
      return matchesQuery && matchesStatus && matchesDifficulty;
    });
  }, [encounterSummaries, query, status, difficulty]);

  const deleteMutation = useDeleteDnD5eEncounter();

  /** The encounter the GM is being asked about; the answer acts on it only while it is still listed. */
  const [deleting, setDeleting] = useState<number | null>(null);
  const deleteTarget = deleting !== null && encounterSummaries.some((e) => e.id === deleting) ? deleting : null;
  if (deleting !== null && deleteTarget === null) setDeleting(null);

  const onDelete = (id: number) => {
    switch (system) {
      case 'dnd5e':
        setDeleting(id);
        break;
      default:
        console.warn(`Delete encounter not implemented for system: ${system}`);
    }
  };

  const confirmDelete = () => {
    if (deleteTarget === null) return;
    deleteMutation.mutate({ id: deleteTarget, campaignId: campaign.id });
    setDeleting(null);
  };

  const hasEncounters = encounterSummaries.length > 0;
  const filtering = query.trim() !== '' || status !== '' || difficulty !== '';
  const activeSelectedId = selectedId !== null && encounters.some((e) => e.id === selectedId) ? selectedId : null;

  const moveSelection = (delta: 1 | -1) => {
    if (encounters.length === 0) return false;
    const currentIndex = activeSelectedId === null ? -1 : encounters.findIndex((e) => e.id === activeSelectedId);
    const nextIndex = currentIndex === -1
      ? (delta > 0 ? 0 : encounters.length - 1)
      : Math.max(0, Math.min(encounters.length - 1, currentIndex + delta));
    const next = encounters[nextIndex];
    if (!next) return false;
    setSelectedId(next.id);
    tableBodyRef.current?.querySelector<HTMLElement>(`tr[data-encounter-id="${next.id}"]`)?.scrollIntoView({ block: 'nearest' });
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
              bindings: [{ key: '/' }, { key: 'k', ctrlOrMeta: true, allowInInput: true }],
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
                    action: () => {
                      setIsCreateEncounterDialogOpen(true);
                    },
                  },
                ]
              : []),
            {
              id: 'enc-next',
              bindings: [{ key: 'j' }],
              label: 'Select next encounter',
              section: 'view' as const,
              action: () => moveSelection(1),
            },
            {
              id: 'enc-prev',
              bindings: [{ key: 'k' }],
              label: 'Select previous encounter',
              section: 'view' as const,
              action: () => moveSelection(-1),
            },
            {
              id: 'enc-open',
              bindings: [{ key: 'Enter' }],
              label: 'Open selected encounter',
              section: 'view' as const,
              action: () => {
                if (activeSelectedId === null) return false;
                onOpen(activeSelectedId);
              },
            },
          ]
        : []),
    ],
  });

  const header = (
    <>
      <PageHeader
        eyebrow={showStats ? "Campaign statistics" : "Encounters"}
        title={campaign.name}
        actions={isGm && !showStats && (
          <>
          {system === "dnd5e" && userId && <ListLibrary key={userId + "/" + campaign.id}
            userId={userId} campaignId={campaign.id} onOpen={onOpen} />}
          <CreateButton onClick={() => setIsCreateEncounterDialogOpen(true)} title="New Encounter (n)" aria-keyshortcuts="n">
            New Encounter
          </CreateButton>
          </>
        )}
      />
      {isGm && (
        <nav className={styles.modeSwitch} aria-label="Campaign encounter views">
          <Link to={encounterPaths.campaign(campaign.id)} aria-current={!showStats ? "page" : undefined} title="Encounters (1)" aria-keyshortcuts="1">Encounters</Link>
          <Link to={encounterPaths.campaignStats(campaign.id)} aria-current={showStats ? "page" : undefined} title="Statistics (2)" aria-keyshortcuts="2">Statistics</Link>
        </nav>
      )}
    </>
  );

  if (showStats) {
    return (
      <div className="page-container page-container--narrow">
        {header}
        <CampaignStatsView campaignId={campaign.id} isGm={isGm} />
      </div>
    );
  }

  return (
    <div className="page-container page-container--narrow">
      {header}
      <div className={styles.encounterToolbar} role="search" aria-label="Filter encounters">
        <div className={styles.searchWrap}>
          <input
            ref={searchInputRef}
            type="search"
            className={styles.search}
            aria-label="Search encounters"
            placeholder="Search name, description, location…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                if (query) setQuery('');
                else e.currentTarget.blur();
              }
            }}
          />
          {!query && <KeyHint keys={['/']} variant="inline" className={styles.searchHint} />}
        </div>
        <select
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
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          <option value="planned">Planned</option>
          <option value="active">Active</option>
          <option value="completed">Completed</option>
        </select>
        <select aria-label="Difficulty" value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
          <option value="">Any difficulty</option>
          <option value="trivial">Trivial</option>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
          <option value="deadly">Deadly</option>
        </select>
      </div>

      {!hasEncounters ? (
        <EmptyState
          icon={<GiCrossedSwords />}
          title="No encounters yet"
          action={isGm && (
            <button type="button" className="btn btn-primary" onClick={() => setIsCreateEncounterDialogOpen(true)}>
              Create an encounter
            </button>
          )}
        >
          <p>{isGm ? `Plan a fight for ${campaign.name}, then run it from here.` : 'The GM has not prepared any encounters yet.'}</p>
        </EmptyState>
      ) : (
        <div className={styles.encounterTableContainer}>
          <table className={styles.encounterTable}>
            <caption className="visually-hidden">Encounters in {campaign.name}</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Status</th>
                <th scope="col">Difficulty</th>
                <th scope="col">Location</th>
                <th scope="col" className={styles.textRight}>Entities</th>
                <th scope="col">Created</th>
                <th scope="col" className={styles.textRight}><span className="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody ref={tableBodyRef}>
              {encounters.map((enc) => (
                <tr
                  key={enc.id}
                  data-encounter-id={enc.id}
                  data-selected={enc.id === activeSelectedId || undefined}
                  className={enc.id === activeSelectedId ? styles.selectedRow : undefined}
                  onClick={() => setSelectedId(enc.id)}
                >
                  <td>
                    <div className={styles.encounterName}>{enc.name}</div>
                    {enc.description && (
                      <div className={styles.encounterDescription}>
                        {enc.description}
                      </div>
                    )}
                  </td>
                  <td><Badge tone={STATUS_TONE[enc.status]}>{capitalize(enc.status)}</Badge></td>
                  <td className={styles.secondary}>{enc.difficulty ? capitalize(enc.difficulty) : '—'}</td>
                  <td className={styles.secondary}>{enc.location || '—'}</td>
                  <td className={`${styles.textRight} ${styles.numeric}`}>{enc.entityCount ?? 0}</td>
                  <td className={`${styles.secondary} ${styles.numeric}`}>{formatDate(enc.createdAt)}</td>
                  <td className={styles.encounterActions}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpen(enc.id)}>Open</button>
                    {isGm && (
                      <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => onDelete(enc.id)} disabled={deleteMutation.isPending}>Delete</button>
                    )}
                  </td>
                </tr>
              ))}
              {encounters.length === 0 && (
                <tr>
                  <td colSpan={7} className={styles.encounterEmpty}>
                    {filtering ? 'No encounters match your filters.' : 'No encounters.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        isOpen={isCreateEncounterDialogOpen}
        onClose={() => setIsCreateEncounterDialogOpen(false)}
        title={`New encounter in ${campaign.name}`}
      >
        <CreateEncounterForm
          system={system}
          campaignId={campaign.id}
          onCancel={() => setIsCreateEncounterDialogOpen(false)}
        />
      </Dialog>

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title="Delete encounter?"
        message="Delete this encounter? This cannot be undone."
        confirmLabel="Delete"
        danger
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
};

export default EncounterListView;

interface ListLibraryProps {
  userId: number;
  campaignId: number;
  onOpen: (id: number) => void;
}

function ListLibrary({ userId, campaignId, onOpen }: ListLibraryProps) {
  const client = useQueryClient();
  const { pending, remember } = usePendingComposition(userId, campaignId);
  const create = useCreateDnD5eEncounter();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const autoOpen = useRef(false);
  React.useLayoutEffect(() => () => { autoOpen.current = false; }, []);

  async function start({ id, revision }: EncounterComposition, name: string) {
    const attempt = { id, revision, creating: true };
    if (pending || !remember(attempt)) return;
    autoOpen.current = true;
    setChecking(false);
    try {
      const encounterId = await create.mutateAsync({ campaignId, encounter: {
        name, system: "dnd5e", status: "planned", description: "", location: "", difficulty: "medium",
        gmNotes: { text: "", timestamp: new Date().toISOString() },
      } });
      if (!Number.isSafeInteger(encounterId) || encounterId < 1) throw new Error("Missing encounter ID");
      if (remember({ id, revision, encounterId }, attempt) && autoOpen.current) onOpen(encounterId);
    } catch {
      // Even a failed response can represent a committed create. Never repeat it here.
      remember({ id, revision }, attempt);
      await client.invalidateQueries({ queryKey: ENCOUNTER_KEYS.campaignSummaries(userId, campaignId) });
    }
  }

  return <>
    <Button onClick={() => setOpen(true)}>{pending ? "Resume creation" : "Encounter library"}</Button>
    {open && (pending
      ? <Dialog isOpen title="Resume creation" onClose={() => { autoOpen.current = false; setOpen(false); }}>
        {pending.creating && <p role="status">Creating encounter…</p>}
        {pending.creating && !checking
          ? <Button onClick={() => { autoOpen.current = false; setChecking(true); }}>Check campaign list</Button>
          : <Recovery campaignId={campaignId} userId={userId} onOpen={onOpen} />}
      </Dialog>
      : <CompositionLibrary userId={userId} campaignId={campaignId} create={start} close={() => setOpen(false)} />)}
  </>;
}

function Recovery({ campaignId, userId, onOpen }: ListLibraryProps) {
  const { pending, remember } = usePendingComposition(userId, campaignId);
  const list = useDnD5eEncounterSummaries(campaignId);
  const [discard, setDiscard] = useState(false);
  if (!pending) return null;
  const { encounterId } = pending;
  return <>
    <p>Composition #{pending.id} · revision {pending.revision}</p>
    {encounterId !== undefined
      ? <Button onClick={() => onOpen(encounterId)}>Rejoin encounter #{encounterId}</Button>
      : <>
        <p role="alert">No creation receipt. Check the refreshed campaign list before creating again.
          Choose the encounter you created. Only an untouched board can receive this setup.</p>
        {list.isFetching ? <p>Refreshing encounters…</p> : list.isError ? <p role="alert">{list.error.message}</p>
          : list.data?.map(row => <p key={row.id}>
            <Button onClick={() => {
              if (remember({ id: pending.id, revision: pending.revision, encounterId: row.id })) onOpen(row.id);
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
