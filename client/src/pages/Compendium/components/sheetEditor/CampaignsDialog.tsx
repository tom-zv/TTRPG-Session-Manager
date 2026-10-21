import React, { useState } from "react";
import type { CompendiumCampaigns } from "shared/domain/compendiumScope.js";
import { useCampaignList, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { CampaignListFields } from "./CampaignListFields.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./SheetEditor.module.css";

type CampaignsDialogProps = {
  /** The record's name. */
  name: string;
  /** Its campaigns now: null for every campaign. */
  initial: CompendiumCampaigns;
  pending: boolean;
  error: Error | null;
  onSave: (campaignIds: CompendiumCampaigns) => void;
  onClose: () => void;
};

/**
 * "Campaigns for …": every campaign or only the checked ones. A campaign taken off no longer has
 * the record, also for the GM; the dialog warns when that is the current campaign.
 */
export const CampaignsDialog: React.FC<CampaignsDialogProps> = ({ name, initial, pending, error, onSave, onClose }) => {
  const campaigns = useCampaignList();
  const current = useSelectedCampaign();
  const [value, setValue] = useState<CompendiumCampaigns>(initial);
  const leavesHere = value !== null && current !== null && !value.includes(current.id);
  return (
    <Dialog isOpen onClose={onClose} title={`Campaigns for ${name}`}>
      <div className={styles.campaignsDialog}>
        <CampaignListFields campaigns={campaigns} value={value} onChange={setValue} />
        {leavesHere && <p role="note">{name} will no longer be in {current.name}, for you or its players.</p>}
        {error && <p className={browserStyles.statusError} role="alert">{error.message}</p>}
        <div className={browserStyles.actionRow}>
          <button type="button" className={browserStyles.secondaryButton} onClick={onClose}>Cancel</button>
          <button type="button" className={browserStyles.primaryButton} disabled={pending} onClick={() => onSave(value)}>
            {pending ? "Saving…" : "Save campaigns"}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
