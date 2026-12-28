import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CampaignSocketEvents as Events, type GalleryChanged, type ImageShared } from "shared/sockets/campaigns/types.js";
import type { LiveImage } from "shared/DTO/gallery/types.js";
import { getSocket } from "src/services/SocketService/socket.js";
import { onCampaignWatch } from "src/services/SocketService/namespaces/campaigns.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { readAgain } from "src/api/query/useCampaignQueries.js";
import { GalleryError, galleryApi } from "../api/gallery.js";
import { galleryKeys, type GalleryScope } from "../query/keys.js";

export function useLiveGallery(scope: GalleryScope | null, reveal: (item: LiveImage | null) => void, clear: () => void) {
  const client = useQueryClient();
  useEffect(() => {
    if (!scope) return;
    const { campaignId, userId, gm } = scope;
    const api = galleryApi(scope);
    const socket = getSocket("/encounter");
    const keys = galleryKeys.all(scope);
    let baseline: number | null = null;
    let latest = 0;
    let retry: number | undefined;
    let pending: AbortController | undefined;
    let syncing: AbortController | undefined;
    let reading: AbortController | undefined;

    const failed = (request: AbortController, error: unknown) => {
      if (request.signal.aborted || !scope.active) return;
      if (error instanceof GalleryError && [401, 403, 404].includes(error.status)) {
        suspend();
        clear();
        client.removeQueries({ queryKey: keys });
        void readAgain(client, { queryKey: CAMPAIGN_KEYS.list(userId) });
      } else if (request === syncing) {
        // Waking a phone can precede its network. Never leave a live watch without a baseline.
        syncing = undefined;
        retry = window.setTimeout(synchronize, 3000);
      }
    };
    const show = async (id: number) => {
      pending?.abort();
      const request = pending = new AbortController();
      try {
        const item = await api.event(id, request.signal);
        if (!request.signal.aborted && scope.active && !document.hidden && latest === id && item.mode !== "quiet") reveal(item);
      } catch { /* A withdrawn event cannot be displayed. The badge sync is independent. */ }
      finally { if (pending === request) pending = undefined; }
    };
    const resume = (shareId: number) => {
      window.clearTimeout(retry);
      baseline = shareId;
      if (latest > baseline) void show(latest);
      latest = Math.max(latest, baseline);
    };
    const live = (event: ImageShared) => {
      if (document.hidden || gm || event.campaignId !== campaignId || event.shareId <= latest) return;
      latest = event.shareId;
      if (baseline !== null && latest > baseline) void show(latest);
    };
    const refresh = () => {
      void readAgain(client, { predicate: query => keys.every((key, i) => query.queryKey[i] === key) && query.queryKey[4] !== "summary" });
    };
    const changed = (event: GalleryChanged) => {
      if (!scope.active || event.campaignId !== campaignId) return;
      refresh();
      // A hide can commit after the server read a pending reveal, before its response arrived.
      if (pending) void show(latest);
      reading?.abort();
      const request = reading = new AbortController();
      void api.summary(request.signal).then(summary => {
        if (request.signal.aborted || !scope.active) return;
        client.setQueryData(galleryKeys.summary(scope), summary);
        if (!gm && !document.hidden && baseline === null && !syncing) resume(summary.latestShareId);
      }).catch(error => failed(request, error));
    };
    function suspend() {
      window.clearTimeout(retry);
      latest = 0;
      baseline = null;
      pending?.abort();
      syncing?.abort();
      reading?.abort();
      pending = syncing = reading = undefined;
      reveal(null);
    }
    function synchronize() {
      suspend();
      if (!scope?.active || document.hidden) return;
      refresh();
      if (gm) return;
      const request = syncing = new AbortController();
      void api.summary(request.signal).then(summary => {
        if (request.signal.aborted || !scope.active || document.hidden) return;
        if (!reading) client.setQueryData(galleryKeys.summary(scope), summary);
        resume(summary.latestShareId);
      }).catch(error => failed(request, error));
    }
    const off = onCampaignWatch(id => { if (id === campaignId) synchronize(); });
    document.addEventListener("visibilitychange", synchronize);
    window.addEventListener("pageshow", synchronize);
    socket.on("disconnect", suspend);
    socket.on(Events.GALLERY_CHANGED, changed);
    socket.on(Events.IMAGE_SHARED, live);
    synchronize();
    return () => {
      off();
      suspend();
      document.removeEventListener("visibilitychange", synchronize);
      window.removeEventListener("pageshow", synchronize);
      socket.off("disconnect", suspend);
      socket.off(Events.GALLERY_CHANGED, changed);
      socket.off(Events.IMAGE_SHARED, live);
      client.removeQueries({ queryKey: keys });
    };
  }, [client, scope, reveal, clear]);
}
