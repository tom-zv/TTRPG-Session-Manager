import React from "react";
import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { CampaignListFields } from "./CampaignListFields.js";
import styles from "./SheetEditor.module.css";

type PlacementFieldsProps = {
  /** What kind of record is created, for the labels ("item"). */
  noun: string;
  /** The campaigns that can be listed; it is always in `currentId`, the campaign it is created in. */
  campaigns: ReadonlyArray<{ id: number; name: string }>;
  /** null: a GM's library view, where a new record is in every campaign. */
  currentId: number | null;
  placement: CompendiumPlacement;
  onChange: (placement: CompendiumPlacement) => void;
  disabled?: boolean;
};

/**
 * Which campaigns a new Compendium record is in and whether players see it at first (see
 * shared/domain/compendiumScope.ts). It starts in the current campaign only, hidden. It is not part
 * of the draft's history; after creation the campaigns change through "Available in…".
 */
export const PlacementFields: React.FC<PlacementFieldsProps> = ({ noun, campaigns, currentId, placement, onChange, disabled }) => (
  <fieldset className={styles.placement} disabled={disabled}>
    <legend className={styles.placementLegend}>New {noun}</legend>
    <div className={styles.placementOptions}>
      <CampaignListFields
        campaigns={currentId === null ? [] : campaigns}
        value={placement.campaignIds}
        required={currentId}
        onChange={campaignIds => onChange({ ...placement, campaignIds })}
      />
      <label className={styles.placementOption}>
        <input type="checkbox" checked={!placement.hidden} onChange={event => onChange({ ...placement, hidden: !event.target.checked })} />
        {placement.campaignIds === null ? "Show to players by default" : "Show to players"}
      </label>
    </div>
  </fieldset>
);
