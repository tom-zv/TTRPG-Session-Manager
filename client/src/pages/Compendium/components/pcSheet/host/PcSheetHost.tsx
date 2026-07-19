import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PcGrantId } from "shared/DTO/pcSheets/types.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { subscribePcSheetUpdates } from "src/services/SocketService/pcSheetUpdates.js";
import { PcSheetUnavailableError } from "../../../api/pcSheetApi.js";
import type { ItemMutationScope } from "../../../api/query/itemCache.js";
import { PC_SHEET_KEYS } from "../../../api/query/pcSheetKeys.js";
import { refreshMyCharacters, refreshPcSheet, usePcSheet } from "../../../api/query/usePcSheet.js";
import browserStyles from "../../browser/Browser.module.css";
import { InventorySection } from "../../entities/InventorySection.js";
import { PcSheetAdapterContext, type PcSheetAdapter, type PcSheetTab, type PcSheetTabChange } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { FeaturesTab } from "../features/FeaturesTab.js";
import { GearTab } from "../gear/GearTab.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { CatalogSpellPreviews } from "../play/SpellActionPreview.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { usePcSheetLayout } from "../usePcSheetLayout.js";
import { useCompendiumPcCatalog } from "./compendiumBindings.js";

export type PcSheetNavigation = {
  tab: PcSheetTab;
  grant?: PcGrantId;
  onTabChange: PcSheetTabChange;
};

type PcSheetHostProps = PcSheetNavigation & {
  scope: ItemMutationScope;
  entityId: number;
  viewerRole: PcSheetAdapter["role"];
  headerAction?: ReactNode;
  notice?: ReactNode;
  inParty?: boolean;
};

export function PcSheetUnavailable() {
  return <p className={browserStyles.status}>This character is not available to you.</p>;
}

function useSheetWatch({ scope, entityId, viewerRole }: Pick<PcSheetHostProps, "scope" | "entityId" | "viewerRole">) {
  const client = useQueryClient();
  const { campaignId, userId, isGm } = scope.viewer;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (campaignId === null) return;
    const viewer = { campaignId, userId, isGm };
    const key = PC_SHEET_KEYS.detail(viewer, entityId);
    const refreshOwnerList = () => {
      if (viewerRole === "owner") void refreshMyCharacters(client, userId, campaignId).catch(() => {});
    };

    return subscribePcSheetUpdates({ campaignId, entityId }, {
      async refresh(reason) {
        if (reason !== "live-vitals") refreshOwnerList();
        await refreshPcSheet(client, viewer, entityId);
        if (client.getQueryData(key) === null) throw new PcSheetUnavailableError();
      },
      onReadyChange(value) {
        setReady(value);
        if (value) setError(undefined);
      },
      onUnavailable() {
        void client.cancelQueries({ queryKey: key, exact: true });
        client.setQueryData(key, null);
        setReady(false);
        refreshOwnerList();
      },
      onError(reason) {
        if (!(reason instanceof PcSheetUnavailableError)) {
          setError(reason instanceof Error ? reason.message : "Could not keep the character sheet up to date.");
        }
      },
    });
  }, [attempt, campaignId, client, entityId, isGm, userId, viewerRole]);

  return { ready, error, retry: () => setAttempt(value => value + 1) };
}

/** The full sheet for a GM's selected PC or an eligible owner character. Key it by viewer scope and entity. */
export function PcSheetHost(props: PcSheetHostProps) {
  const { scope, entityId, viewerRole, tab, grant, onTabChange, headerAction, notice, inParty } = props;
  const query = usePcSheet(scope.viewer, entityId);
  const watch = useSheetWatch(props);
  const catalog = useCompendiumPcCatalog(scope);
  const outer = useRef<HTMLDivElement>(null);
  const layout = usePcSheetLayout(outer);
  const [spellFocus, setSpellFocus] = useState<{ spellKey: string }>();

  const sheet = query.data;
  const context = sheet && (watch.ready ? sheet.context : {
    ...sheet.context, capabilities: { editBuild: false, commands: [], liveActions: false },
  });
  const adapter: PcSheetAdapter | undefined = sheet && context ? {
    sheet, context, role: viewerRole, run: query.run, saveBuild: query.saveBuild, refresh: query.refresh,
  } : undefined;

  return (
    <div ref={outer}>
      {sheet === null ? <PcSheetUnavailable /> : query.isError ? (
        <div className={browserStyles.status} role="alert">
          <p>{query.error.message}</p>
          <Button onClick={() => { void query.refetch(); watch.retry(); }}>Retry</Button>
        </div>
      ) : !adapter ? <p className={browserStyles.status}>Loading character sheet…</p> : (
        <PcCatalogAdapterContext.Provider value={catalog}>
          <PcSheetAdapterContext.Provider value={adapter}>
            <CatalogSpellPreviews>
              <PcSheetFrame
                layout={layout}
                tab={tab}
                onTabChange={(next, focus) => {
                  setSpellFocus(next === "spells" && focus && "spellKey" in focus ? focus : undefined);
                  onTabChange(next, focus);
                }}
                headerAction={<>{inParty && <Badge tone="success">Party</Badge>}{headerAction}</>}
                notice={<>
                  {notice}
                  {watch.error && (
                    <div role="alert">
                      <p>{watch.error}</p>
                      <Button size="sm" onClick={watch.retry}>Retry</Button>
                    </div>
                  )}
                </>}
                liveEncounterName={adapter.context.authority.kind === "live" ? adapter.context.authority.encounterName : undefined}
                unavailable={<PcSheetUnavailable />}
                panels={{
                  spells: <SpellsTab layout={layout} focus={spellFocus} />,
                  features: <FeaturesTab
                    layout={layout}
                    focus={grant ? { grantId: grant } : undefined}
                    onFocusChange={focus => onTabChange("features", focus)}
                  />,
                  gear: <GearTab layout={layout} inventoryEditor={<InventorySection entityId={entityId} scope={scope} canEdit={watch.ready} />} />,
                }}
              />
            </CatalogSpellPreviews>
          </PcSheetAdapterContext.Provider>
        </PcCatalogAdapterContext.Provider>
      )}
    </div>
  );
}
