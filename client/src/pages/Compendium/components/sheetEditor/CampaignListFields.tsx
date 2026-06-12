import React, { useId } from "react";
import type { CompendiumCampaigns } from "shared/domain/compendiumScope.js";
import styles from "./SheetEditor.module.css";

type CampaignListFieldsProps = {
  /** The campaigns that can be listed. An archived one stays here so a list keeps it. */
  campaigns: ReadonlyArray<{ id: number; name: string; archived?: boolean }>;
  /** null: every campaign; otherwise the listed campaign IDs. */
  value: CompendiumCampaigns;
  onChange: (value: CompendiumCampaigns) => void;
  /** A campaign that stays listed (a new record is always in the campaign it is made in). */
  required?: number | null;
};

const sorted = (ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b);

/**
 * Every campaign, or only the checked ones (see shared/domain/compendiumScope.ts). Choosing "Only
 * some campaigns" starts from the required campaign; unchecking the last one is not offered.
 */
export const CampaignListFields: React.FC<CampaignListFieldsProps> = ({ campaigns, value, onChange, required = null }) => {
  const name = useId();
  const listed = value ?? [];
  const startList = () => sorted(required !== null ? [required] : campaigns.slice(0, 1).map(campaign => campaign.id));
  return (
    <div className={styles.campaignList}>
      <label className={styles.placementOption}>
        <input type="radio" name={name} checked={value === null} onChange={() => onChange(null)} />
        Every campaign
      </label>
      {campaigns.length > 0 && (
        <>
          <label className={styles.placementOption}>
            <input type="radio" name={name} checked={value !== null} onChange={() => onChange(startList())} />
            Only some campaigns
          </label>
          {value !== null && (
            <ul className={styles.campaignChoices} aria-label="Campaigns">
              {campaigns.map(campaign => {
                const checked = listed.includes(campaign.id);
                const locked = campaign.id === required || (checked && listed.length === 1);
                return (
                  <li key={campaign.id}>
                    <label className={styles.placementOption}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={locked}
                        onChange={event => onChange(sorted(event.target.checked
                          ? [...listed, campaign.id]
                          : listed.filter(id => id !== campaign.id)))}
                      />
                      {campaign.name}{campaign.archived ? " (archived)" : ""}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
};
