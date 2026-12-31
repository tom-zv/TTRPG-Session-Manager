import React, { useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { closeOpenDialogs, useNoticeContainer } from "src/components/Dialog/Dialog.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { encounterPaths, parseEncounterPath } from "src/app/campaignSelection.js";
import { useCurrentEncounter } from "src/api/query/useCampaignQueries.js";
import { useCurrentEncounterWatch } from "src/hooks/useCurrentEncounterWatch.js";
import styles from "./OpenEncounterNotice.module.css";

interface ObservedSelection {
  encounterId: number | null;
  seen: boolean;
}

/**
 * For a player: watches the selected campaign's current encounter and, when the GM starts a new one
 * while the player is in another section or viewing a past fight, offers to open it. Nothing
 * navigates on its own. It shows above an open dialog or popup, which stays open until the player
 * opens the encounter.
 */
export const OpenEncounterNotice: React.FC = () => {
  const { selected } = useCampaignSelection();
  const campaignId = selected?.id ?? null;
  useCurrentEncounterWatch(campaignId);
  const current = useCurrentEncounter(campaignId);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const container = useNoticeContainer();
  // A past fight (an encounter ID in the path) is not the current board, so a start is offered there.
  const route = parseEncounterPath(pathname);
  const onEncounter = route !== null && route.encounterId === null && !new URLSearchParams(search).has("past");
  // Per campaign, the selection last observed and whether the player has been shown or dismissed it.
  const [observed, setObserved] = useState<Record<number, ObservedSelection>>({});

  const currentId = current.data === undefined ? undefined : current.data?.id ?? null;
  // A different answer, waiting included, starts a new observation, so an encounter that was
  // replaced or reset is new when it returns. The first answer for a campaign and anything seen on
  // the Encounter page count as seen.
  if (campaignId !== null && currentId !== undefined) {
    const last = observed[campaignId];
    const unchanged = last?.encounterId === currentId;
    const seen = last === undefined || onEncounter || (unchanged && last.seen);
    if (!unchanged || last.seen !== seen) {
      setObserved({ ...observed, [campaignId]: { encounterId: currentId, seen } });
    }
  }

  if (!selected || onEncounter || currentId === undefined || currentId === null || observed[selected.id]?.seen !== false) {
    return null;
  }

  const markSeen = () => setObserved({ ...observed, [selected.id]: { encounterId: currentId, seen: true } });
  const open = () => {
    // A dialog that asks about unsaved work keeps the player here, with the notice still up.
    if (!closeOpenDialogs()) return;
    markSeen();
    navigate(encounterPaths.campaign(selected.id));
  };
  return createPortal(
    <div className={styles.notice} role="status" aria-label="New encounter" data-outside-press="ignore">
      <span>
        {selected.name}: the GM started <strong>{current.data?.name}</strong>.
      </span>
      <button type="button" className="btn btn-primary btn-sm" data-outside-press="count" onClick={open}>
        Open encounter
      </button>
      {/* The press leaves focus, and so the keyboard and a half-typed field, where the player had it. */}
      <button type="button" className="btn btn-ghost btn-sm" onMouseDown={event => event.preventDefault()} onClick={markSeen} aria-label="Dismiss">
        Dismiss
      </button>
    </div>,
    container,
  );
};
