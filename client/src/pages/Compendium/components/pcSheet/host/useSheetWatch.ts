import { useEffect, useState } from "react";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { useQueryClient } from "@tanstack/react-query";
import { subscribePcSheetUpdates } from "src/services/SocketService/pcSheetUpdates.js";
import { PcSheetUnavailableError } from "../../../api/pcSheetApi.js";
import { INVENTORY_KEYS } from "../../../api/query/inventoryKeys.js";
import { MY_CHARACTER_KEYS } from "../../../api/query/myCharacterKeys.js";
import { PC_SHEET_KEYS } from "../../../api/query/pcSheetKeys.js";
import { refreshMyCharacters, refreshPcSheet } from "../../../api/query/usePcSheet.js";

export function useSheetWatch(
  viewer: ItemViewer, entityId: number, viewerRole: "owner" | "gm", eligible = true,
) {
  const client = useQueryClient();
  const { campaignId, userId, isGm } = viewer;
  const [readyCampaign, setReadyCampaign] = useState<number | null>(null);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (campaignId === null || !eligible) return;
    const viewer = { campaignId, userId, isGm };
    const key = PC_SHEET_KEYS.detail(viewer, entityId);
    const refreshOwnerList = () => {
      if (viewerRole === "owner") void refreshMyCharacters(client, userId, campaignId).catch(() => {});
    };

    let watched = false;
    return subscribePcSheetUpdates({ campaignId, entityId }, {
      async refresh(reason) {
        if (reason === "sheet" || (reason === "watch" && watched)) refreshOwnerList();
        if (reason === "watch") watched = true;
        await refreshPcSheet(client, viewer, entityId);
        if (client.getQueryData(key) === null) throw new PcSheetUnavailableError();
      },
      onReadyChange(value) {
        setReadyCampaign(value ? campaignId : null);
        if (value) setError(undefined);
      },
      onUnavailable() {
        void client.cancelQueries({ queryKey: key, exact: true });
        client.setQueryData(key, null);
        client.removeQueries({ queryKey: INVENTORY_KEYS.projection(viewer, entityId), exact: true });
        if (viewerRole === "owner") {
          client.removeQueries({ queryKey: MY_CHARACTER_KEYS.detail(userId, campaignId, entityId), exact: true });
        }
        setReadyCampaign(null);
        refreshOwnerList();
      },
      onError(reason) {
        if (!(reason instanceof PcSheetUnavailableError)) {
          setError(reason instanceof Error ? reason.message : "Could not keep the character sheet up to date.");
        }
      },
    });
  }, [attempt, campaignId, client, eligible, entityId, isGm, userId, viewerRole]);

  return {
    ready: eligible && campaignId !== null && readyCampaign === campaignId, error,
    /** Keeps the error, and so its Retry, until the watch is ready. */
    retry: () => setAttempt(value => value + 1),
    /** Joins again with a new read of the sheet, which answers for the last error. */
    restart: () => { setError(undefined); setAttempt(value => value + 1); },
  };
}
