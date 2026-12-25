import { useContext, useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ITEM_KEYS, type ItemViewer } from "../../../api/query/itemKeys.js";
import { PC_CATALOG_KEYS } from "../../../api/query/pcSheetKeys.js";
import { ReferenceVisit } from "../../../hooks/ReferenceVisit.js";
import { useMountedViewerScope } from "../../../hooks/useMountedViewerScope.js";
import { BrowserLayout, useBrowserDetail } from "../../browser/BrowserLayout.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { OptionLibrary, type OptionLibraryView } from "../features/OptionLibrary.js";
import { useCompendiumPcCatalog } from "./compendiumBindings.js";

function OptionsLayout({ rowMenus, selectedId, toolbar, list, detail, showingDetail, close }: {
  rowMenus: boolean;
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
      rowMenus={rowMenus}
    />
  );
}

/**
 * The list as this viewer left it. The section unmounts whenever another one is shown, so the search,
 * filters and page wait here for the way back; another account or campaign starts afresh.
 */
let lastView: { scope: string; view: OptionLibraryView } | null = null;

export function OptionsSection({ viewer, selectedId, onSelect }: {
  viewer: ItemViewer;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
}) {
  const scope = useMountedViewerScope(viewer);
  const catalog = useCompendiumPcCatalog(scope);
  useResetCatalogAfterVisit(viewer);
  const viewScope = ITEM_KEYS.scopeSegment(viewer);
  const [initialView] = useState(() => lastView?.scope === viewScope ? lastView.view : undefined);
  return (
    <PcCatalogAdapterContext.Provider value={catalog}>
      <OptionLibrary
        mode="library"
        selectedId={selectedId}
        onSelect={onSelect}
        initialView={initialView}
        onViewChange={view => { lastView = { scope: viewScope, view }; }}
        renderLayout={parts => <OptionsLayout {...parts} rowMenus={viewer.isGm} selectedId={selectedId} />}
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
