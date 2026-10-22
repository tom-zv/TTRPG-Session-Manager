import React, { useState } from "react";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { EntityCatalogBrowser } from "./EntityCatalogBrowser.js";
import { MyCharactersBrowser } from "./MyCharactersBrowser.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Entities.module.css";

type PlayerEntitiesProps = {
  /** The signed-in player in the selected campaign. */
  viewer: ItemViewer & { campaignId: number };
  isActive: boolean;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
};

type PlayerEntitiesView = "mine" | "browse";

const VIEWS: ReadonlyArray<{ value: PlayerEntitiesView; label: string }> = [
  { value: "mine", label: "My characters" },
  { value: "browse", label: "Browse" },
];

/**
 * A player's Entities tab: their characters in the campaign's party, with sheets and inventories
 * (My characters, which ignores catalog visibility), or the campaign's visible entities as reference
 * sheets (Browse). The two keep separate reads, so a character the GM hides from browsing stays in
 * My characters. Choosing the other view clears the selection; each browser starts fresh per campaign.
 */
export const PlayerEntities: React.FC<PlayerEntitiesProps> = ({ viewer, isActive, selectedId, onSelect }) => {
  const [view, setView] = useState<PlayerEntitiesView>("mine");
  const campaignKey = `${viewer.userId}:${viewer.campaignId}`;
  return (
    <div className={styles.playerEntities}>
      <div className={`${browserStyles.segmented} ${styles.playerViews}`} role="group" aria-label="Entities to show">
        {VIEWS.map(option => (
          <button
            key={option.value}
            type="button"
            className={`${browserStyles.segment} ${view === option.value ? browserStyles.segmentActive : ""}`}
            aria-pressed={view === option.value}
            onClick={() => {
              if (option.value === view) return;
              setView(option.value);
              onSelect(null);
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
      {view === "mine" ? (
        <MyCharactersBrowser
          key={campaignKey}
          viewer={viewer}
          campaignId={viewer.campaignId}
          isActive={isActive}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      ) : (
        <EntityCatalogBrowser key={campaignKey} viewer={viewer} isActive={isActive} selectedId={selectedId} onSelect={onSelect} />
      )}
    </div>
  );
};
