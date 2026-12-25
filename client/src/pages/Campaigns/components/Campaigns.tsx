import React, { useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { FiArchive, FiArrowUpCircle, FiEdit2, FiExternalLink, FiFlag, FiKey, FiPlus, FiRotateCcw, FiX } from "react-icons/fi";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { CAMPAIGN_LIMITS, type CampaignDTO, type CampaignMemberDTO, type CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import { driveFolderUrlProblem } from "shared/domain/campaigns/driveLink.js";
import { getUsers } from "src/api/usersApi.js";
import { CAMPAIGN_KEYS, USER_KEYS } from "src/api/query/keys.js";
import {
  useAddCampaignMember,
  useAddCampaignPartyMember,
  useArchiveCampaign,
  useCampaignMembers,
  useCampaignParty,
  useCampaigns,
  useCreateCampaign,
  useReadWhileShown,
  useRemoveCampaignMember,
  useRemoveCampaignPartyMember,
  useRestoreCampaign,
  useUpdateCampaign,
  WAITING_READ_MS,
} from "src/api/query/useCampaignQueries.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { useDnD5eEntitySummaries } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { CreateButton } from "src/components/CreateButton/CreateButton.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { PageHeader } from "src/components/PageHeader/PageHeader.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
import { Invitations } from "./Invitations.js";
import { LevelPartyDialog } from "./LevelPartyDialog.js";
import { ResetPasswordDialog } from "./ResetPasswordDialog.js";
import styles from "./Campaigns.module.css";

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong");

/** When an inline form closes, focus goes back to the control that opened it instead of the page. */
const useFocusOnClose = (open: boolean, focus: () => void) => {
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) focus();
    wasOpen.current = open;
  });
};

/**
 * GM administration: every GM creates and edits campaigns and manages their rosters and parties.
 * It has no nav tab; the shell's campaign switcher links here. Archived campaigns are listed apart,
 * read-only, with Restore.
 */
export const Campaigns: React.FC = () => {
  const isActive = useLocation().pathname === "/campaigns";
  const { data: campaigns, error, isLoading } = useCampaigns();
  const userId = useAuth().currentUser?.id ?? 0;
  // Players register, join and create characters while this page is hidden, or while the GM waits here for them.
  useReadWhileShown(isActive, [CAMPAIGN_KEYS.list(userId), CAMPAIGN_KEYS.parties(userId)]);
  useReadWhileShown(isActive, [USER_KEYS.list(), CAMPAIGN_KEYS.rosters(userId), CAMPAIGN_KEYS.invitationLists(userId)], WAITING_READ_MS);
  const active = campaigns?.filter((campaign) => !campaign.archived) ?? [];
  const archived = campaigns?.filter((campaign) => campaign.archived) ?? [];
  const [creating, setCreating] = useState(false);
  const headerActionsRef = useRef<HTMLDivElement>(null);
  useFocusOnClose(creating, () => headerActionsRef.current?.querySelector("button")?.focus());

  useKeyboardShortcuts({
    id: "campaigns-page",
    title: "Campaigns",
    priority: 10,
    enabled: isActive && !creating,
    shortcuts: [
      {
        id: "campaigns-new",
        bindings: [{ key: "n" }],
        label: "New campaign",
        section: "view",
        action: () => { setCreating(true); },
      },
    ],
  });

  return (
    <div className="page-container page-container--narrow">
      <PageHeader
        title="Campaigns"
        subtitle="Each campaign keeps its own encounters and players. Switch between them from the campaign menu at the top."
        actions={
          <div ref={headerActionsRef}>
            {!creating && <CreateButton onClick={() => setCreating(true)} title="New campaign (n)" aria-keyshortcuts="n">New campaign</CreateButton>}
          </div>
        }
      />

      {creating && (
        <div className={`${styles.card} ${styles.creating}`}>
          <CampaignForm onDone={() => setCreating(false)} />
        </div>
      )}

      {/* A later read that failed keeps the cards, and what is being typed in one. */}
      {error && !campaigns ? <p role="alert" className={styles.error}>{errorMessage(error)}</p>
        : isLoading ? (
          <div className={styles.list} aria-busy="true" aria-label="Loading campaigns">
            {[0, 1].map((i) => <span key={i} className={`skeleton ${styles.skeletonCard}`} />)}
          </div>
        )
        : campaigns && campaigns.length > 0 ? (
          <>
            {active.length > 0 ? (
              <ul className={styles.list}>
                {active.map((campaign) => <CampaignCard key={campaign.id} campaign={campaign} />)}
              </ul>
            ) : <p className={styles.muted}>No active campaigns. Restore one below or create a new one.</p>}
            {archived.length > 0 && (
              <section className={styles.archivedSection} aria-labelledby="archived-campaigns-heading">
                <h2 id="archived-campaigns-heading" className={styles.sectionHeading}>Archived</h2>
                <p className={styles.muted}>Players cannot see or join these. Restoring keeps their players, party, encounters and Compendium choices.</p>
                <ul className={styles.list}>
                  {archived.map((campaign) => <CampaignCard key={campaign.id} campaign={campaign} />)}
                </ul>
              </section>
            )}
          </>
        ) : !creating && (
          <EmptyState
            icon={<FiFlag />}
            title="No campaigns yet"
            action={<button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>Create a campaign</button>}
          >
            <p>A campaign holds its own encounters and players.</p>
          </EmptyState>
        )}
    </div>
  );
};

/** Creates a campaign, or edits one when `campaign` is given. */
const CampaignForm: React.FC<{ campaign?: CampaignDTO; onDone: () => void }> = ({ campaign, onDone }) => {
  const [name, setName] = useState(campaign?.name ?? "");
  const [description, setDescription] = useState(campaign?.description ?? "");
  const [driveUrl, setDriveUrl] = useState(campaign?.driveUrl ?? "");
  const [driveProblem, setDriveProblem] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const create = useCreateCampaign();
  const update = useUpdateCampaign(campaign?.id ?? 0);
  const mutation = campaign ? update : create;
  const label = campaign ? `Edit ${campaign.name}` : "New campaign";
  const driveId = useId();

  useEffect(() => { nameRef.current?.focus(); }, []);

  const cancelOnEscape = (event: React.KeyboardEvent) => { if (event.key === "Escape") onDone(); };

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const link = driveUrl.trim();
    const problem = link === "" ? null : driveFolderUrlProblem(link);
    setDriveProblem(problem);
    if (problem) return;
    mutation.mutate({ name, description, driveUrl: link === "" ? null : link }, { onSuccess: onDone });
  };

  return (
    <form
      className={styles.form}
      onSubmit={onSubmit}
      aria-label={label}
    >
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Name</span>
        <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} maxLength={CAMPAIGN_LIMITS.name} onKeyDown={cancelOnEscape} required />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Description</span>
        <textarea
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={CAMPAIGN_LIMITS.description}
          onKeyDown={cancelOnEscape}
          placeholder="Optional: the setting, the table, the schedule"
        />
      </label>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor={driveId}>Drive folder link</label>
        <input
          id={driveId}
          type="url"
          value={driveUrl}
          onChange={(e) => { setDriveUrl(e.target.value); setDriveProblem(null); }}
          maxLength={CAMPAIGN_LIMITS.driveUrl}
          onKeyDown={cancelOnEscape}
          placeholder="Optional: https://drive.google.com/drive/folders/…"
          aria-invalid={driveProblem !== null}
          aria-describedby={`${driveId}-note`}
        />
        {driveProblem
          ? <span id={`${driveId}-note`} role="alert" className={styles.error}>{driveProblem}</span>
          : <span id={`${driveId}-note`} className={styles.hint}>Players of this campaign see it as a link. Drive decides who can open the folder.</span>}
      </div>
      <div className={styles.formActions}>
        {mutation.error && <p role="alert" className={styles.error}>{errorMessage(mutation.error)}</p>}
        <button type="button" className={styles.ghostButton} onClick={onDone}>Cancel</button>
        <button type="submit" className={styles.primaryButton} disabled={mutation.isPending || name.trim() === ""}>
          {campaign ? "Save" : "Create campaign"}
        </button>
      </div>
    </form>
  );
};

const CampaignCard: React.FC<{ campaign: CampaignDTO }> = ({ campaign }) => {
  const [editing, setEditing] = useState(false);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  const archiveRef = useRef<HTMLButtonElement>(null);
  useFocusOnClose(editing, () => editRef.current?.focus());
  const { selected } = useCampaignSelection();
  const restore = useRestoreCampaign(campaign.id);
  const headingId = `campaign-${campaign.id}`;
  const readOnly = campaign.archived;
  const menu = useContextMenu<null>(() => ({
    label: `Actions for ${campaign.name}`,
    items: readOnly
      ? [{ label: "Restore", icon: <FiRotateCcw />, disabled: restore.isPending, onSelect: () => restore.mutate() }]
      : [
        ...(editing ? [] : [{ label: "Edit", icon: <FiEdit2 />, onSelect: () => setEditing(true) }]),
        { label: "Archive", icon: <FiArchive />, onSelect: () => setConfirmingArchive(true) },
      ],
  }));

  return (
    <li
      className={`${styles.card} ${readOnly ? styles.archivedCard : ""}`}
      aria-labelledby={headingId}
      onContextMenu={event => menu.open(event, null)}
    >
      {editing ? <CampaignForm campaign={campaign} onDone={() => setEditing(false)} /> : (
        <div className={styles.cardHead}>
          <div className={styles.titleBlock}>
            <div className={styles.titleRow}>
              <h3 id={headingId}>{campaign.name}</h3>
              {selected?.id === campaign.id && <span className={styles.currentPill}>Current</span>}
              {readOnly && <span className={styles.archivedPill}>Archived</span>}
            </div>
            {campaign.description
              ? <p className={styles.description}>{campaign.description}</p>
              : <p className={styles.muted}>No description</p>}
            {campaign.driveUrl && (
              <a className={styles.driveLink} href={campaign.driveUrl} target="_blank" rel="noopener noreferrer">
                <FiExternalLink aria-hidden="true" /> Drive folder
              </a>
            )}
          </div>
          {readOnly ? (
            <button type="button" className={styles.ghostButton} onClick={() => restore.mutate()} disabled={restore.isPending}>
              <FiRotateCcw aria-hidden="true" /> {restore.isPending ? "Restoring…" : "Restore"}
            </button>
          ) : (
            <div className={styles.cardActions}>
              <button ref={editRef} type="button" className={styles.iconButton} onClick={() => setEditing(true)} aria-label={`Edit ${campaign.name}`}>
                <FiEdit2 aria-hidden="true" />
              </button>
              <button ref={archiveRef} type="button" className={styles.iconButton} onClick={() => setConfirmingArchive(true)} aria-label={`Archive ${campaign.name}`}>
                <FiArchive aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}
      {restore.error && <p role="alert" className={styles.error}>{errorMessage(restore.error)}</p>}
      <Roster campaign={campaign} readOnly={readOnly} />
      <Party campaign={campaign} readOnly={readOnly} />
      {menu.menu}
      {confirmingArchive && (
        <ArchiveDialog campaign={campaign} returnFocusRef={archiveRef} onClose={() => setConfirmingArchive(false)} />
      )}
    </li>
  );
};

/** Archiving asks first: the campaign's players lose it until it is restored. */
const ArchiveDialog: React.FC<{
  campaign: CampaignDTO;
  returnFocusRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}> = ({ campaign, returnFocusRef, onClose }) => {
  const archive = useArchiveCampaign(campaign.id);
  return (
    <Dialog isOpen onClose={onClose} title={`Archive ${campaign.name}?`} returnFocusRef={returnFocusRef as React.RefObject<HTMLElement>}>
      <div className={styles.dialogBody}>
        <p>Its players can no longer open or join it, and its current encounter is cleared.</p>
        <p className={styles.muted}>Players, party, encounters, Compendium choices and the Drive link are kept. Restore it from Archived on this page.</p>
        {archive.error && <p role="alert" className={styles.error}>{errorMessage(archive.error)}</p>}
        <div className={styles.formActions}>
          <button type="button" className={styles.ghostButton} onClick={onClose}>Cancel</button>
          <button type="button" className={styles.primaryButton} disabled={archive.isPending} onClick={() => archive.mutate(undefined, { onSuccess: onClose })}>
            {archive.isPending ? "Archiving…" : "Archive campaign"}
          </button>
        </div>
      </div>
    </Dialog>
  );
};

const Roster: React.FC<{ campaign: CampaignDTO; readOnly: boolean }> = ({ campaign, readOnly }) => {
  const { data: members, error } = useCampaignMembers(campaign.id);
  const { data: users } = useQuery({ queryKey: USER_KEYS.list(), queryFn: getUsers });
  const add = useAddCampaignMember(campaign.id);
  const remove = useRemoveCampaignMember(campaign.id);

  const [resetting, setResetting] = useState<CampaignMemberDTO | null>(null);
  const resetRef = useRef<HTMLButtonElement>(null);

  const menu = useContextMenu<{ userId: number; resetButton: HTMLButtonElement | null }>(({ userId, resetButton }) => {
    const member = members?.find((other) => other.userId === userId);
    return member && !readOnly ? {
      label: `Actions for ${member.username}`,
      items: [
        { label: "Reset password", icon: <FiKey />, onSelect: () => { resetRef.current = resetButton; setResetting(member); } },
        {
          label: "Remove from campaign", icon: <FiX />, danger: true, ruleBefore: true, disabled: remove.isPending,
          onSelect: () => remove.mutate(userId),
        },
      ],
    } : null;
  });

  const memberIds = new Set(members?.map((member) => member.userId));
  const candidates = users?.filter((user) => !user.isGm && !memberIds.has(user.id)) ?? [];
  const count = members?.length ?? campaign.memberCount ?? 0;

  return (
    <section className={styles.roster} aria-label={`${campaign.name} players`}>
      <p className={styles.sectionLabel} aria-hidden="true">
        Players <span className={styles.count}>{count}</span>
      </p>
      {error && <p role="alert" className={styles.error}>{errorMessage(error)}</p>}
      <ul className={styles.members}>
        {members?.map((member) => (
          <li
            key={member.userId}
            className={styles.member}
            onContextMenu={(event) => menu.open(event, { userId: member.userId, resetButton: event.currentTarget.querySelector("button") })}
          >
            <span className={styles.avatar} aria-hidden="true">{member.username.charAt(0).toUpperCase()}</span>
            <span>{member.username}</span>
            {!readOnly && (
              <>
                <button
                  type="button"
                  className={styles.removeButton}
                  onClick={(event) => { resetRef.current = event.currentTarget; setResetting(member); }}
                  aria-label={`Reset ${member.username}’s password`}
                  title="Reset password"
                >
                  <FiKey aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={styles.removeButton}
                  onClick={() => remove.mutate(member.userId)}
                  disabled={remove.isPending}
                  aria-label={`Remove ${member.username} from ${campaign.name}`}
                >
                  <FiX aria-hidden="true" />
                </button>
              </>
            )}
          </li>
        ))}
        {!readOnly && <li className={styles.addPlayer}>
          <FiPlus className={styles.addIcon} aria-hidden="true" />
          {/* Picking a player adds them at once; the value stays empty so the control resets. */}
          <select
            aria-label={`Add player to ${campaign.name}`}
            value=""
            onChange={(e) => { if (e.target.value) add.mutate(Number(e.target.value)); }}
            disabled={add.isPending || candidates.length === 0}
          >
            <option value="">{candidates.length > 0 ? "Add player" : "No players to add"}</option>
            {candidates.map((user) => <option key={user.id} value={user.id}>{user.username}</option>)}
          </select>
        </li>}
      </ul>
      {(add.error || remove.error) && (
        <p role="alert" className={styles.error}>{errorMessage(add.error ?? remove.error)}</p>
      )}
      {!readOnly && <Invitations campaign={campaign} />}
      {menu.menu}
      {resetting && (
        <ResetPasswordDialog campaignId={campaign.id} member={resetting} returnFocusRef={resetRef} onClose={() => setResetting(null)} />
      )}
    </section>
  );
};

/** Who runs a party character, as the chip shows it. */
const controllerText = (member: CampaignPartyMemberDTO): string =>
  member.controllers.length === 0
    ? "no player"
    : member.controllers.map((controller) => controller.member ? controller.username : `${controller.username} (not a player here)`).join(", ");

/**
 * The campaign's party: the player characters "Add party" puts in its encounters and its players
 * open in My Characters. Separate from the roster; each character's controllers decide who runs it,
 * and they are assigned from the character's options in an encounter.
 */
const Party: React.FC<{ campaign: CampaignDTO; readOnly: boolean }> = ({ campaign, readOnly }) => {
  const { data: party, error } = useCampaignParty(campaign.id, { refetchOnMount: true });
  // An archived campaign's Compendium is closed; its party is only listed.
  const { data: summaries } = useDnD5eEntitySummaries(campaign.id, { enabled: !readOnly });
  const add = useAddCampaignPartyMember(campaign.id);
  const remove = useRemoveCampaignPartyMember(campaign.id);
  const [levelling, setLevelling] = useState(false);
  const levelRef = useRef<HTMLButtonElement>(null);
  const emptyNoteId = useId();
  const empty = party !== undefined && party.length === 0;

  const menu = useContextMenu<number>((entityId) => {
    const member = party?.find((other) => other.entityId === entityId);
    return member && !readOnly ? {
      label: `Actions for ${member.name}`,
      items: [{ label: "Remove from party", icon: <FiX />, danger: true, disabled: remove.isPending, onSelect: () => remove.mutate(entityId) }],
    } : null;
  });

  const partyIds = new Set(party?.map((member) => member.entityId));
  const candidates = summaries?.filter((summary) => summary.role === "pc" && !partyIds.has(summary.templateId)) ?? [];

  return (
    <section className={styles.roster} aria-label={`${campaign.name} party`}>
      {menu.menu}
      <p className={styles.sectionLabel} aria-hidden="true">
        Party <span className={styles.count}>{party?.length ?? 0}</span>
      </p>
      {error && <p role="alert" className={styles.error}>{errorMessage(error)}</p>}
      <ul className={styles.members}>
        {party?.map((member) => (
          <li key={member.entityId} className={styles.member} onContextMenu={(event) => menu.open(event, member.entityId)}>
            <span className={styles.avatar} aria-hidden="true">{member.name.charAt(0).toUpperCase()}</span>
            <span>{member.name}</span>
            <span
              className={member.controllers.some((controller) => controller.member) ? styles.controllers : styles.controllersWarning}
            >
              {controllerText(member)}
            </span>
            {!readOnly && (
              <button
                type="button"
                className={styles.removeButton}
                onClick={() => remove.mutate(member.entityId)}
                disabled={remove.isPending}
                aria-label={`Remove ${member.name} from the party of ${campaign.name}`}
              >
                <FiX aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
        {!readOnly && <li className={styles.addPlayer}>
          <FiPlus className={styles.addIcon} aria-hidden="true" />
          {/* Picking a character adds it at once; the value stays empty so the control resets. */}
          <select
            aria-label={`Add character to the party of ${campaign.name}`}
            value=""
            onChange={(e) => { if (e.target.value) add.mutate(Number(e.target.value)); }}
            disabled={add.isPending || candidates.length === 0}
          >
            <option value="">{candidates.length > 0 ? "Add character" : "No player characters to add"}</option>
            {candidates.map((summary) => <option key={summary.templateId} value={summary.templateId}>{summary.name}</option>)}
          </select>
        </li>}
      </ul>
      {(add.error || remove.error) && (
        <p role="alert" className={styles.error}>{errorMessage(add.error ?? remove.error)}</p>
      )}
      {!readOnly && (
        <div className={styles.partyActions}>
          <button
            ref={levelRef}
            type="button"
            className={styles.ghostButton}
            onClick={() => setLevelling(true)}
            disabled={party === undefined || empty}
            aria-describedby={empty ? emptyNoteId : undefined}
          >
            <FiArrowUpCircle aria-hidden="true" /> Level party up
          </button>
          {empty && <span id={emptyNoteId} className={styles.hint}>Add a character to the party first.</span>}
        </div>
      )}
      {levelling && (
        <LevelPartyDialog campaign={campaign} returnFocusRef={levelRef} onClose={() => setLevelling(false)} />
      )}
    </section>
  );
};
