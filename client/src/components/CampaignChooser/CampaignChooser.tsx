import React from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { parseEncounterPath } from "src/app/campaignSelection.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { useJoinableCampaigns, useJoinCampaign, useReadWhileShown, WAITING_READ_MS } from "src/api/query/useCampaignQueries.js";
import styles from "./CampaignChooser.module.css";

/**
 * What the encounter section shows before a campaign is resolved: loading, a failed read, no
 * campaign at all (a GM creates one) or a list to choose from. A player also picks campaigns to
 * join here.
 */
export const CampaignChooser: React.FC<{ isGm: boolean }> = ({ isGm }) => {
  const { campaigns, error, select } = useCampaignSelection();
  const userId = useAuth().currentUser?.id ?? 0;
  // A player waits here for the GM to create a campaign or add them to one.
  const shown = parseEncounterPath(useLocation().pathname) !== null;
  useReadWhileShown(shown && !isGm, [CAMPAIGN_KEYS.list(userId), CAMPAIGN_KEYS.joinable(userId)], WAITING_READ_MS);

  if (error) return <p role="alert" className={styles.notice}>Could not load campaigns: {error.message}</p>;
  if (!campaigns) return <p className={styles.notice}>Loading campaigns…</p>;
  if (campaigns.length === 0) {
    return isGm
      ? <p className={styles.notice}>No campaigns yet. <Link to="/campaigns">Create one</Link> to prepare encounters.</p>
      : <JoinCampaigns />;
  }

  return (
    <>
      <section className={styles.chooser} aria-labelledby="campaign-chooser-heading">
        <h2 id="campaign-chooser-heading">Choose a campaign</h2>
        <ul className={styles.list}>
          {campaigns.map((campaign) => (
            <li key={campaign.id}>
              <button type="button" className="btn btn-secondary" onClick={() => select(campaign.id)}>{campaign.name}</button>
              {campaign.description && <span className={styles.description}>{campaign.description}</span>}
            </li>
          ))}
        </ul>
      </section>
      {!isGm && <JoinCampaigns />}
    </>
  );
};

/** A player's campaigns to join. Joining selects the campaign. */
const JoinCampaigns: React.FC = () => {
  const { campaigns, select } = useCampaignSelection();
  const joinable = useJoinableCampaigns();
  const join = useJoinCampaign();
  const hasCampaigns = (campaigns?.length ?? 0) > 0;

  const onJoin = async (campaignId: number) => {
    await join.mutateAsync(campaignId);
    select(campaignId);
  };

  if (joinable.error) return <p role="alert" className={styles.notice}>Could not load campaigns to join: {joinable.error.message}</p>;
  if (!joinable.data) return hasCampaigns ? null : <p className={styles.notice}>Loading campaigns…</p>;
  if (joinable.data.length === 0) {
    return hasCampaigns ? null : <p role="status" className={styles.notice}>No campaigns yet. Waiting for your GM to create one.</p>;
  }

  return (
    <section className={styles.chooser} aria-labelledby="campaign-join-heading">
      <h2 id="campaign-join-heading">{hasCampaigns ? "Join another campaign" : "Join a campaign"}</h2>
      {join.error && <p role="alert" className={styles.notice}>{join.error.message}</p>}
      <ul className={styles.list}>
        {joinable.data.map((campaign) => (
          <li key={campaign.id}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={join.isPending}
              aria-label={`Join ${campaign.name}`}
              onClick={() => { onJoin(campaign.id).catch(() => undefined); }}
            >
              {campaign.name}
            </button>
            {campaign.description && <span className={styles.description}>{campaign.description}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
};

/** A URL named a campaign this account cannot open. Nothing of it is read or shown. */
export const CampaignUnavailable: React.FC = () => {
  const { selected } = useCampaignSelection();
  return (
    <div role="alert" className={styles.notice}>
      <p>This campaign is not available to you.</p>
      {selected && <Link to={`/encounter-manager/${selected.id}`}>Open {selected.name}</Link>}
    </div>
  );
};
