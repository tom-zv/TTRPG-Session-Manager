import React from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { getBackupStatus } from "../api/backupApi.js";
import { HOME_KEYS } from "../api/query/keys.js";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { FiBookOpen, FiChevronRight, FiFlag, FiMusic, FiUsers } from "react-icons/fi";
import { GiCrossedSwords } from "react-icons/gi";
import { useSessionResume } from "src/app/contexts/SessionResumeContext.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { encounterPaths } from "src/app/campaignSelection.js";
import { isFreshRead, useCampaignMembers, useCurrentEncounter } from "src/api/query/useCampaignQueries.js";
import { useDnD5eEncounterSummaries } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { useCampaignStats } from "src/pages/EncounterManager/api/dnd5e/stats/hooks/useCampaignStats.js";
import { Badge, type BadgeTone } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { PageHeader } from "src/components/PageHeader/PageHeader.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { CoreEncounter } from "shared/domain/encounters/coreEncounter.js";
import styles from "./Home.module.css";

const RECENT_ENCOUNTERS = 5;

const STATUS_TONE: Record<CoreEncounter["status"], BadgeTone> = {
  planned: "neutral",
  active: "success",
  completed: "accent",
};

const STATUS_LABEL: Record<CoreEncounter["status"], string> = {
  planned: "Planned",
  active: "In combat",
  completed: "Completed",
};

const QUICK_LINKS = [
  { to: "/sound-manager", label: "Sound Manager", hint: "Music, ambience and effects", keyHint: "g then s", icon: <FiMusic /> },
  { to: encounterPaths.section, label: "Encounters", hint: "Plan and run fights", keyHint: "g then e", icon: <GiCrossedSwords /> },
  { to: "/compendium", label: "Compendium", hint: "Creatures, items and spells", keyHint: "g then c", icon: <FiBookOpen /> },
];

/**
 * The GM's start page: the selected campaign at a glance. Rendered only while Home is the open
 * section, so its reads happen on each visit rather than in the background of every other page.
 */
export const Home: React.FC = () => {
  const { pathname } = useLocation();
  const { currentUser } = useAuth();
  const { selected, campaigns, isLoading, loadFailure } = useCampaignSelection();
  if (pathname !== "/") return null;

  return (
    <div className={`page-container page-container--narrow ${styles.home}`}>
      {currentUser?.isGm && <BackupWarning userId={currentUser.id} />}
      {selected ? (
        // Per campaign, so choosing another one and coming back reads again.
        <CampaignOverview key={selected.id} campaign={selected} />
      ) : loadFailure ? (
        <PageHeader
          title="Welcome back"
          subtitle={<span role="alert">Could not load campaigns. {loadFailure.message}</span>}
          actions={<Button loading={loadFailure.isRetrying} onClick={loadFailure.retry}>Try again</Button>}
        />
      ) : (
        <>
          <PageHeader title="Welcome back" subtitle="Pick a campaign to see its encounters and party here." />
          {!isLoading && (
            <EmptyState
              icon={<FiFlag />}
              title={campaigns?.length ? "No campaign selected" : "No campaigns yet"}
              action={<Link className="btn btn-primary" to="/campaigns">{campaigns?.length ? "Choose a campaign" : "Create a campaign"}</Link>}
            >
              <p>Encounters and players belong to a campaign.</p>
            </EmptyState>
          )}
        </>
      )}
      <ul aria-label="Sections" className={styles.quickLinks}>
        {QUICK_LINKS.map(link => (
          <li key={link.to}>
            <Link to={link.to} className={styles.quickLink} title={`${link.label} (${link.keyHint})`}>
              <span className={styles.quickIcon} aria-hidden="true">{link.icon}</span>
              <span className={styles.quickText}>
                <span className={styles.quickLabel}>{link.label}</span>
                <span className={styles.quickHint}>{link.hint}</span>
              </span>
              <FiChevronRight className={styles.quickChevron} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
};

const DAY_MS = 24 * 60 * 60 * 1000;

function BackupWarning({ userId }: { userId: number }) {
  const query = useQuery({
    queryKey: HOME_KEYS.backupStatus(userId),
    queryFn: ({ signal }) => getBackupStatus(signal),
    refetchOnMount: "always",
  });
  if (query.isError) return <div role="status" className={styles.backupWarning}>Could not check database backups.</div>;
  if (!query.data || !isFreshRead(query)) return null;
  const { completeAgeMs, lastFailure, inspectionWarning, sizeWarning, copyWarning } = query.data;
  const overdue = completeAgeMs === null ? !!lastFailure : completeAgeMs > 2 * DAY_MS;
  if (!overdue && !sizeWarning && !inspectionWarning && !copyWarning) return null;
  return (
    <div role="status" className={styles.backupWarning}>
      {inspectionWarning && <div>{inspectionWarning}</div>}
      {sizeWarning && <div>{sizeWarning}</div>}
      {copyWarning && <div>{copyWarning}</div>}
      {overdue && (
        <div>
          {completeAgeMs === null
            ? "No complete database backup was found."
            : `No complete database backup for ${Math.floor(completeAgeMs / DAY_MS)} days.`}
          {lastFailure && ` Last attempt failed: ${lastFailure.message}`}
        </div>
      )}
    </div>
  );
}

const CampaignOverview: React.FC<{ campaign: CampaignDTO }> = ({ campaign }) => {
  const resume = useSessionResume();
  const navigate = useNavigate();
  const current = useCurrentEncounter(campaign.id);
  // Null while the players wait. Undefined until this visit's read answers: an earlier answer, a wait
  // included, is not what they see now.
  const shown = isFreshRead(current) ? current.data : undefined;
  const summaries = useDnD5eEncounterSummaries(campaign.id);
  const members = useCampaignMembers(campaign.id);
  const recent = [...(summaries.data ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, RECENT_ENCOUNTERS);

  useKeyboardShortcuts({
    id: "home-overview",
    title: "Home",
    priority: 10,
    enabled: Boolean(shown),
    shortcuts: [
      {
        id: "home-resume-encounter",
        bindings: [{ key: "r" }],
        label: shown?.status === "active" ? "Resume current encounter" : "Open current encounter",
        section: "view",
        action: () => {
          if (!shown) return false;
          navigate(encounterPaths.encounter(campaign.id, shown.id));
        },
      },
    ],
  });

  return (
    <>
      <PageHeader
        eyebrow="Current campaign"
        title={campaign.name}
        subtitle={campaign.description || undefined}
        actions={<Link className="btn btn-secondary" to="/campaigns">Manage campaigns</Link>}
      />

      <div className={styles.grid}>
        <section className={`${styles.card} ${styles.spotlight}`} aria-labelledby="home-current-encounter">
          <h2 id="home-current-encounter" className={styles.cardTitle}>Shown to players</h2>
          {current.isError && current.fetchStatus === "idle" ? (
            <p className={styles.muted} role="alert">Could not load the current encounter.</p>
          ) : shown === undefined ? (
            <span className={`skeleton ${styles.skeletonLine}`} />
          ) : shown ? (
            <div className={styles.spotlightBody}>
              <div className={styles.spotlightText}>
                <span className={styles.spotlightName}>{shown.name}</span>
                <span className={styles.spotlightMeta}>
                  <Badge tone={STATUS_TONE[shown.status]}>{STATUS_LABEL[shown.status]}</Badge>
                  {shown.location && <span>{shown.location}</span>}
                </span>
              </div>
              <Link
                className="btn btn-primary"
                to={encounterPaths.encounter(campaign.id, shown.id)}
                aria-keyshortcuts="r"
                title={shown.status === "active" ? "Resume encounter (r)" : "Open encounter (r)"}
              >
                {shown.status === "active" ? "Resume" : "Open"}
              </Link>
            </div>
          ) : (
            <p className={styles.muted}>No encounter yet. Players see the one whose combat you start.</p>
          )}
        </section>
        {resume && (
          <div className={styles.sessionNote}>
            <Button icon={<FiBookOpen />} loading={!!resume.request} onClick={resume.start}>Resume session note</Button>
            {resume.request && <span role="status">Checking Notes…</span>}
            {resume.error && <span role="alert">{resume.error}</span>}
          </div>
        )}
        <CampaignCombatHighlights campaignId={campaign.id} />

        <section className={styles.card} aria-labelledby="home-recent-encounters">
          <div className={styles.cardHead}>
            <h2 id="home-recent-encounters" className={styles.cardTitle}>Recent encounters</h2>
            <Link to={encounterPaths.campaign(campaign.id)} className={styles.cardLink}>All encounters</Link>
          </div>
          {summaries.isPending ? (
            <div className={styles.skeletonList}>
              {[0, 1, 2].map(i => <span key={i} className={`skeleton ${styles.skeletonLine}`} />)}
            </div>
          ) : summaries.error ? (
            <p className={styles.muted} role="alert">Could not load encounters.</p>
          ) : recent.length === 0 ? (
            <p className={styles.muted}>No encounters in this campaign yet.</p>
          ) : (
            <ul className={styles.list}>
              {recent.map(encounter => (
                <li key={encounter.id}>
                  <Link to={encounterPaths.encounter(campaign.id, encounter.id)} className={styles.listRow}>
                    <span className={styles.listName}>{encounter.name}</span>
                    <span className={styles.listMeta}>
                      {encounter.entityCount !== undefined && (
                        <span>{encounter.entityCount} {encounter.entityCount === 1 ? "entity" : "entities"}</span>
                      )}
                      <Badge tone={STATUS_TONE[encounter.status]}>{STATUS_LABEL[encounter.status]}</Badge>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={styles.card} aria-labelledby="home-party">
          <div className={styles.cardHead}>
            <h2 id="home-party" className={styles.cardTitle}>Players</h2>
            <FiUsers className={styles.cardIcon} aria-hidden="true" />
          </div>
          {members.isPending ? (
            <span className={`skeleton ${styles.skeletonLine}`} />
          ) : members.error ? (
            <p className={styles.muted} role="alert">Could not load players.</p>
          ) : members.data.length === 0 ? (
            <p className={styles.muted}>No players yet. Add them from <Link to="/campaigns">Campaigns</Link>.</p>
          ) : (
            <ul className={styles.party}>
              {members.data.map(member => (
                <li key={member.userId} className={styles.member}>
                  <span className={styles.avatar} aria-hidden="true">{member.username.slice(0, 1)}</span>
                  {member.username}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
};

function CampaignCombatHighlights({ campaignId }: { campaignId: number }) {
  const stats = useCampaignStats(campaignId);
  const topDamageDealer = stats.data?.partyStats
    .filter((row) => row.damageDealt > 0)
    .sort((a, b) => b.damageDealt - a.damageDealt || a.name.localeCompare(b.name))[0];

  return (
    <section className={`${styles.card} ${styles.combatCard}`} aria-labelledby="home-campaign-stats">
      <div className={styles.cardHead}>
        <h2 id="home-campaign-stats" className={styles.cardTitle}>Combat highlights</h2>
        <Link to={encounterPaths.campaignStats(campaignId)} className={styles.cardLink}>Campaign statistics</Link>
      </div>
      {stats.isPending ? (
        <span className={`skeleton ${styles.skeletonLine}`} />
      ) : stats.isError ? (
        <p className={styles.muted} role="alert">Could not load combat highlights.</p>
      ) : (
        <dl className={styles.combatMetrics}>
          <div><dt>Encounters completed</dt><dd>{stats.data.encountersCompleted}</dd></div>
          <div><dt>Party damage dealt</dt><dd>{stats.data.encounterTimeline.reduce((sum, row) => sum + row.partyDamageDealt, 0)}</dd></div>
          <div><dt>Top damage dealer</dt><dd>{topDamageDealer ? `${topDamageDealer.name} · ${topDamageDealer.damageDealt}` : "—"}</dd></div>
          <div><dt>Party downs</dt><dd>{stats.data.encounterTimeline.reduce((sum, row) => sum + row.partyDowns, 0)}</dd></div>
        </dl>
      )}
    </section>
  );
}
