import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import styles from './EncounterListView.module.css';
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
}

export const EncounterListView: React.FC<EncounterListViewProps> = ({ system, campaign, setSystem, onOpen, encounterSummaries, isGm, showStats }) => {
  
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<string>('');
  const [difficulty, setDifficulty] = useState<string>('');
  const [isCreateEncounterDialogOpen, setIsCreateEncounterDialogOpen] = useState(false);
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

  const header = (
    <>
      <PageHeader
        eyebrow={showStats ? "Campaign statistics" : "Encounters"}
        title={campaign.name}
        actions={isGm && !showStats && (
          <CreateButton onClick={() => setIsCreateEncounterDialogOpen(true)}>
            New Encounter
          </CreateButton>
        )}
      />
      {isGm && (
        <nav className={styles.modeSwitch} aria-label="Campaign encounter views">
          <Link to={encounterPaths.campaign(campaign.id)} aria-current={!showStats ? "page" : undefined}>Encounters</Link>
          <Link to={encounterPaths.campaignStats(campaign.id)} aria-current={showStats ? "page" : undefined}>Statistics</Link>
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
        <input
          type="search"
          className={styles.search}
          aria-label="Search encounters"
          placeholder="Search name, description, location…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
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
            <tbody>
              {encounters.map((enc) => (
                <tr key={enc.id}>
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
