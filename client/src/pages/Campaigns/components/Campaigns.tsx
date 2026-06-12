import React, { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FiEdit2, FiFlag, FiPlus, FiX } from "react-icons/fi";
import { CAMPAIGN_LIMITS, type CampaignDTO, type CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import { getUsers } from "src/api/usersApi.js";
import { USER_KEYS } from "src/api/query/keys.js";
import {
  useAddCampaignMember,
  useAddCampaignPartyMember,
  useCampaignMembers,
  useCampaignParty,
  useCampaigns,
  useCreateCampaign,
  useRemoveCampaignMember,
  useRemoveCampaignPartyMember,
  useUpdateCampaign,
} from "src/api/query/useCampaignQueries.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { useDnD5eEntitySummaries } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { CreateButton } from "src/components/CreateButton/CreateButton.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { PageHeader } from "src/components/PageHeader/PageHeader.js";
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
 * It has no nav tab; the shell's campaign switcher links here.
 */
export const Campaigns: React.FC = () => {
  const { data: campaigns, error, isLoading } = useCampaigns();
  const [creating, setCreating] = useState(false);
  const headerActionsRef = useRef<HTMLDivElement>(null);
  useFocusOnClose(creating, () => headerActionsRef.current?.querySelector("button")?.focus());

  return (
    <div className="page-container page-container--narrow">
      <PageHeader
        title="Campaigns"
        subtitle="Each campaign keeps its own encounters and players. Switch between them from the campaign menu at the top."
        actions={
          <div ref={headerActionsRef}>
            {!creating && <CreateButton onClick={() => setCreating(true)}>New campaign</CreateButton>}
          </div>
        }
      />

      {creating && (
        <div className={`${styles.card} ${styles.creating}`}>
          <CampaignForm onDone={() => setCreating(false)} />
        </div>
      )}

      {error ? <p role="alert" className={styles.error}>{errorMessage(error)}</p>
        : isLoading ? (
          <div className={styles.list} aria-busy="true" aria-label="Loading campaigns">
            {[0, 1].map((i) => <span key={i} className={`skeleton ${styles.skeletonCard}`} />)}
          </div>
        )
        : campaigns && campaigns.length > 0 ? (
          <ul className={styles.list}>
            {campaigns.map((campaign) => <CampaignCard key={campaign.id} campaign={campaign} />)}
          </ul>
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
  const nameRef = useRef<HTMLInputElement>(null);
  const create = useCreateCampaign();
  const update = useUpdateCampaign(campaign?.id ?? 0);
  const mutation = campaign ? update : create;
  const label = campaign ? `Edit ${campaign.name}` : "New campaign";

  useEffect(() => { nameRef.current?.focus(); }, []);

  const cancelOnEscape = (event: React.KeyboardEvent) => { if (event.key === "Escape") onDone(); };

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    mutation.mutate({ name, description }, { onSuccess: onDone });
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
  const editRef = useRef<HTMLButtonElement>(null);
  useFocusOnClose(editing, () => editRef.current?.focus());
  const { selected } = useCampaignSelection();
  const headingId = `campaign-${campaign.id}`;

  return (
    <li className={styles.card} aria-labelledby={headingId}>
      {editing ? <CampaignForm campaign={campaign} onDone={() => setEditing(false)} /> : (
        <div className={styles.cardHead}>
          <div className={styles.titleBlock}>
            <div className={styles.titleRow}>
              <h3 id={headingId}>{campaign.name}</h3>
              {selected?.id === campaign.id && <span className={styles.currentPill}>Current</span>}
            </div>
            {campaign.description
              ? <p className={styles.description}>{campaign.description}</p>
              : <p className={styles.muted}>No description</p>}
          </div>
          <button ref={editRef} type="button" className={styles.iconButton} onClick={() => setEditing(true)} aria-label={`Edit ${campaign.name}`}>
            <FiEdit2 aria-hidden="true" />
          </button>
        </div>
      )}
      <Roster campaign={campaign} />
      <Party campaign={campaign} />
    </li>
  );
};

const Roster: React.FC<{ campaign: CampaignDTO }> = ({ campaign }) => {
  const { data: members, error } = useCampaignMembers(campaign.id);
  const { data: users } = useQuery({ queryKey: USER_KEYS.list(), queryFn: getUsers });
  const add = useAddCampaignMember(campaign.id);
  const remove = useRemoveCampaignMember(campaign.id);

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
          <li key={member.userId} className={styles.member}>
            <span className={styles.avatar} aria-hidden="true">{member.username.charAt(0).toUpperCase()}</span>
            <span>{member.username}</span>
            <button
              type="button"
              className={styles.removeButton}
              onClick={() => remove.mutate(member.userId)}
              disabled={remove.isPending}
              aria-label={`Remove ${member.username} from ${campaign.name}`}
            >
              <FiX aria-hidden="true" />
            </button>
          </li>
        ))}
        <li className={styles.addPlayer}>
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
        </li>
      </ul>
      {(add.error || remove.error) && (
        <p role="alert" className={styles.error}>{errorMessage(add.error ?? remove.error)}</p>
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
const Party: React.FC<{ campaign: CampaignDTO }> = ({ campaign }) => {
  const { data: party, error } = useCampaignParty(campaign.id, { refetchOnMount: true });
  const { data: summaries } = useDnD5eEntitySummaries(campaign.id);
  const add = useAddCampaignPartyMember(campaign.id);
  const remove = useRemoveCampaignPartyMember(campaign.id);

  const partyIds = new Set(party?.map((member) => member.entityId));
  const candidates = summaries?.filter((summary) => summary.role === "pc" && !partyIds.has(summary.templateId)) ?? [];

  return (
    <section className={styles.roster} aria-label={`${campaign.name} party`}>
      <p className={styles.sectionLabel} aria-hidden="true">
        Party <span className={styles.count}>{party?.length ?? 0}</span>
      </p>
      {error && <p role="alert" className={styles.error}>{errorMessage(error)}</p>}
      <ul className={styles.members}>
        {party?.map((member) => (
          <li key={member.entityId} className={styles.member}>
            <span className={styles.avatar} aria-hidden="true">{member.name.charAt(0).toUpperCase()}</span>
            <span>{member.name}</span>
            <span
              className={member.controllers.some((controller) => controller.member) ? styles.controllers : styles.controllersWarning}
            >
              {controllerText(member)}
            </span>
            <button
              type="button"
              className={styles.removeButton}
              onClick={() => remove.mutate(member.entityId)}
              disabled={remove.isPending}
              aria-label={`Remove ${member.name} from the ${campaign.name} party`}
            >
              <FiX aria-hidden="true" />
            </button>
          </li>
        ))}
        <li className={styles.addPlayer}>
          <FiPlus className={styles.addIcon} aria-hidden="true" />
          {/* Picking a character adds it at once; the value stays empty so the control resets. */}
          <select
            aria-label={`Add character to the ${campaign.name} party`}
            value=""
            onChange={(e) => { if (e.target.value) add.mutate(Number(e.target.value)); }}
            disabled={add.isPending || candidates.length === 0}
          >
            <option value="">{candidates.length > 0 ? "Add character" : "No player characters to add"}</option>
            {candidates.map((summary) => <option key={summary.templateId} value={summary.templateId}>{summary.name}</option>)}
          </select>
        </li>
      </ul>
      {(add.error || remove.error) && (
        <p role="alert" className={styles.error}>{errorMessage(add.error ?? remove.error)}</p>
      )}
    </section>
  );
};
