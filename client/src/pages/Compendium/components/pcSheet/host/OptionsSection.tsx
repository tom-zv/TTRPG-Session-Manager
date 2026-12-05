import type { ReactNode } from "react";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { useMountedViewerScope } from "../../../hooks/useMountedViewerScope.js";
import { BrowserLayout, useBrowserDetail } from "../../browser/BrowserLayout.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { OptionLibrary } from "../features/OptionLibrary.js";
import { useCompendiumPcCatalog } from "./compendiumBindings.js";

function OptionsLayout({ selectedId, list, detail, showingDetail, close }: {
  selectedId: number | null;
  list: ReactNode;
  detail: ReactNode;
  showingDetail: boolean;
  close: () => void;
}) {
  const state = useBrowserDetail({ selectedId, keepOpen: showingDetail && selectedId === null });
  return (
    <BrowserLayout
      detailState={{ ...state, close: () => { close(); state.close(); } }}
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
