import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import type { GalleryImage, GallerySummary, LiveImage } from "shared/DTO/gallery/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { galleryKeys, type GalleryScope } from "../query/keys.js";
import { GalleryContext, useGallery, type Artwork } from "../hooks/useGallery.js";
import { useLiveGallery } from "../hooks/useLiveGallery.js";
import { SharedArt, Viewer } from "./Artwork.js";

const SharePanel = lazy(() => import("./SharePanel.js"));

export function GalleryProvider({ children }: { children: ReactNode }) {
  const { currentUser, sessionToken } = useAuth();
  const campaign = useSelectedCampaign();
  const userId = currentUser?.id;
  const gm = !!currentUser?.isGm;
  const campaignId = campaign?.id;
  const name = campaign?.name;
  const scope = useMemo<GalleryScope | null>(() => userId && campaignId && name && sessionToken ?
    { userId, gm, campaignId, name, active: true } : null, [userId, gm, campaignId, name, sessionToken]);
  const [notice, setNotice] = useState<GalleryImage | null>(null);
  const [viewer, setViewer] = useState<Artwork | null>(null);
  const [panel, setPanel] = useState(false);
  const clear = useCallback(() => { setNotice(null); setViewer(null); setPanel(false); }, []);
  useLayoutEffect(() => {
    clear();
    if (scope) scope.active = true;
    return () => { if (scope) scope.active = false; };
  }, [scope, clear]);
  const reveal = useCallback((item: LiveImage | null) => {
    setNotice(item?.mode === "notify" ? item.image : null);
    if (item?.mode === "open") setViewer({ image: item.image });
  }, []);
  useLiveGallery(scope, reveal, clear);
  const controls = useMemo(() => ({ scope, preview: setViewer, openPanel: () => setPanel(true) }), [scope]);
  useKeyboardShortcuts({
    id: "gallery-share", title: "Gallery", enabled: gm && !!scope, priority: 0,
    shortcuts: [{ id: "share-image", bindings: [{ chord: ["g", "i"] }], label: "Share image",
      chordLabel: "Share image", section: "global", action: controls.openPanel }],
  });
  return <GalleryContext.Provider value={controls}>
    {children}
    {scope && gm && panel && <Suspense fallback={null}>
      <SharePanel scope={scope} close={() => setPanel(false)} />
    </Suspense>}
    {scope && notice && <SharedArt key={`notice-${notice.id}`} scope={scope} initialImage={notice}
      close={() => setNotice(null)} open={() => { setViewer({ image: notice }); setNotice(null); }} />}
    {scope && viewer && ("local" in viewer ?
      <Viewer title="Image preview" close={() => setViewer(null)}><img draggable={false} src={viewer.local} alt="" /></Viewer> :
      <SharedArt key={`art-${viewer.image.id}-${viewer.image.latestShareId}`} scope={scope} initialImage={viewer.image} close={() => setViewer(null)} />)}
  </GalleryContext.Provider>;
}

export function useUnreadCount() {
  const { scope } = useGallery();
  const { data } = useQuery<GallerySummary>({ queryKey: scope ? galleryKeys.summary(scope) : ["gallery", "none"], queryFn: skipToken, enabled: false });
  return scope?.gm ? 0 : data?.unread ?? 0;
}
