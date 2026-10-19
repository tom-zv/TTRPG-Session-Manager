import React, { createContext, useContext } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import {
  useAddCampaignPartyMember,
  useCampaignParty,
  useRemoveCampaignPartyMember,
} from "src/api/query/useCampaignQueries.js";
import { ToggleSwitch } from "../ToggleSwitch/ToggleSwitch.js";
import styles from "./DnD5eEntityRow.module.css";

/** The campaign of the encounter on screen, for options that change that campaign. */
export const EncounterCampaignId = createContext<number | null>(null);

/**
 * Puts the player character in, or takes it out of, the party of the encounter's campaign: the
 * characters "Add party" brings in and the campaign's players open in My Characters. Other
 * campaigns' parties are unaffected.
 */
export const PartyMemberToggle: React.FC<{ entity: DnD5eEntity }> = ({ entity }) => {
  const campaignId = useContext(EncounterCampaignId);
  if (campaignId === null) return null;
  return <CampaignPartyToggle campaignId={campaignId} entity={entity} />;
};

const CampaignPartyToggle: React.FC<{ campaignId: number; entity: DnD5eEntity }> = ({ campaignId, entity }) => {
  const { data: party, isPending } = useCampaignParty(campaignId);
  const add = useAddCampaignPartyMember(campaignId);
  const remove = useRemoveCampaignPartyMember(campaignId);
  const inParty = party?.some((member) => member.entityId === entity.templateId) ?? false;
  const error = add.error ?? remove.error;

  return (
    <div className={styles.secondaryOption}>
      <ToggleSwitch
        checked={inParty}
        disabled={isPending || add.isPending || remove.isPending}
        onChange={(member) => (member ? add : remove).mutate(entity.templateId)}
        label="In this campaign's party"
        help="Added with “Add party” in this campaign, and shown in its players' My Characters."
      />
      {error && <p role="alert" className={styles.inlineError}>{error.message}</p>}
    </div>
  );
};
