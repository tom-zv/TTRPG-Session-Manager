import { useContext, useEffect, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { PC_CATALOG_KEYS } from "../../../api/query/pcSheetKeys.js";
import { ReferenceVisit } from "../../../hooks/ReferenceVisit.js";
import { useMountedViewerScope } from "../../../hooks/useMountedViewerScope.js";
import { BrowserLayout, useBrowserDetail } from "../../browser/BrowserLayout.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { OptionLibrary } from "../features/OptionLibrary.js";
import { useCompendiumPcCatalog } from "./compendiumBindings.js";

function OptionsLayout({ selectedId, toolbar, list, detail, showingDetail, close }: {
  selectedId: number | null;
  toolbar: ReactNode;
  list: ReactNode;
  detail: ReactNode;
  showingDetail: boolean;
  close: () => void;
}) {
  const state = useBrowserDetail({ selectedId, keepOpen: showingDetail && selectedId === null });
  return (
    <BrowserLayout
      detailState={{ ...state, close: () => { close(); state.close(); } }}
      toolbar={toolbar}
      list={list}
      detail={detail}
      detailLabel="Option details"
      dialogTitle={selectedId === null ? "New option" : "Option details"}
      hasSelection={showingDetail}
    />
  );
}

export function OptionsSection({ viewer, selectedId, onSelect }: {
  viewer: ItemViewer;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
}) {
  const scope = useMountedViewerScope(viewer);
  const catalog = useCompendiumPcCatalog(scope);
  useResetCatalogAfterVisit(viewer);
  return (
    <PcCatalogAdapterContext.Provider value={catalog}>
      <OptionLibrary
        mode="library"
        selectedId={selectedId}
        onSelect={onSelect}
        renderLayout={parts => <OptionsLayout {...parts} selectedId={selectedId} />}
      />
    </PcCatalogAdapterContext.Provider>
  );
}

/**
 * Each player visit to Options reads the catalog again, like the other sections' visit-scoped reads:
 * the GM may have hidden an option since. The section mounts once per visit, so when a visit ends
 * this viewer's catalog lists and details are reset; the next visit shows loading, never the old
 * answer. GMs (visit 0) keep their cache, which their own writes refresh.
 */
function useResetCatalogAfterVisit(viewer: ItemViewer) {
  const queryClient = useQueryClient();
  const visit = useContext(ReferenceVisit);
  useEffect(() => {
    if (visit === 0) return;
    return () => void queryClient.resetQueries({ queryKey: PC_CATALOG_KEYS.viewer(viewer) });
  }, [queryClient, viewer, visit]);
}
