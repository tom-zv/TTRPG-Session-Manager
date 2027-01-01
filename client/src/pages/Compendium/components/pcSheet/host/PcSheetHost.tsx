import { useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import type { DnD5eInventoryReplacement } from "shared/domain/encounters/dnd5e/inventory.js";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { SheetActionContext } from "src/app/contexts/SheetActionContext.js";
import type { UsePick } from "src/pages/EncounterManager/components/dnd5e/Shared/UseAction/useDraft.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { EntityEntrySections } from "src/pages/EncounterManager/components/dnd5e/Shared/DnD5eEntityCard/DnD5eEntityCardSections.js";
import { useSocketLost } from "src/hooks/useSocketLost.js";
import { handOnFocus } from "src/services/keyboard/handOnFocus.js";
import type { ItemMutationScope } from "../../../api/query/itemCache.js";
import { useSaveInventory } from "../../../api/query/useInventoryQueries.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { useSheetWatch } from "./useSheetWatch.js";
import { usePcSheet } from "../../../api/query/usePcSheet.js";
import browserStyles from "../../browser/Browser.module.css";
import { PcSheetAdapterContext, type PcSheetAdapter, type PcSheetTab, type PcSheetTabChange } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { FeaturesTab } from "../features/FeaturesTab.js";
import { GearTab } from "../gear/GearTab.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { CatalogSpellPreviews } from "../play/SpellActionPreview.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { usePcSheetLayout } from "../usePcSheetLayout.js";
import { BuildStatusScope } from "../build/BuildStatusScope.js";
import { BuildChip } from "../build/BuildChip.js";
import { BuildView, SHEET_SCREEN_SELECTOR } from "../build/BuildView.js";
import { useCompendiumPcCatalog } from "./compendiumBindings.js";
import type { KeptDraft } from "./keptDraft.js";
import styles from "./PcSheetHost.module.css";

export type PcSheetNavigation = {
  tab: PcSheetTab;
  feature?: PcFeatureId;
  onTabChange: PcSheetTabChange;
  leaveGuard?: RefObject<LeaveGuard | null>;
  /** The open build editor reports whether leaving it needs `leaveGuard`, for URL changes. */
  onBuildGuardedChange?: (guarded: boolean) => void;
  /** The browser reports the unsaved Details draft it stores, also while the editor is unmounted. */
  onDraftKept?: (draft: KeptDraft | null) => void;
};

/** What a browser that hosts the sheet also needs. */
export type PcSheetBrowserNavigation = PcSheetNavigation & {
  /** Asks before a control beside the sheet leaves it: the open editor, or a dialog about the stored draft while none is mounted. */
  mayLeave: LeaveGuard;
};

type PcSheetHostProps = PcSheetNavigation & {
  mayLeave?: LeaveGuard;
  scope: ItemMutationScope;
  entityId: number;
  viewerRole: PcSheetAdapter["role"];
  headerAction?: ReactNode;
  notice?: ReactNode;
  inParty?: boolean;
  eligible?: boolean;
  /** Opens Build; the header chip uses it. Without it the sheet shows no chip. */
  onBuildOpen?: () => void;
  /** Set while Build is open: the host shows Build instead of the sheet. */
  onBuildClose?: () => void;
  onBuildSetup?: () => void;
  flush?: boolean;
};

/** What stands in for a character that is gone: the way back to the player's own, or else this message again. */
const unavailableTarget = () =>
  document.querySelector<HTMLElement>("[data-show-own]") ?? document.querySelector<HTMLElement>("[data-sheet-unavailable]");

export function PcSheetUnavailable() {
  return (
    // The player's list can drop the character right after this shows, which replaces it.
    <p className={browserStyles.status} data-sheet-unavailable="" tabIndex={-1} onFocus={event => handOnFocus(event.currentTarget, unavailableTarget)}>
      This character is not available to you.
    </p>
  );
}

/** The full sheet for a GM's selected PC or an eligible owner character. Key it by viewer scope and entity. */
export function PcSheetHost(props: PcSheetHostProps) {
  const {
    scope, entityId, viewerRole, tab, feature, onTabChange, headerAction, notice, inParty, leaveGuard,
    onBuildGuardedChange, eligible = true, onBuildOpen, onBuildClose, onBuildSetup, flush = false,
  } = props;
  const query = usePcSheet(scope.viewer, entityId, { enabled: eligible });
  const saveInventory = useSaveInventory(entityId);
  const watch = useSheetWatch(scope.viewer, entityId, props.viewerRole, eligible);
  const catalog = useCompendiumPcCatalog(scope);
  const offline = useSocketLost("/encounter", eligible && scope.viewer.campaignId !== null);
  const outer = useRef<HTMLDivElement>(null);
  const layout = usePcSheetLayout(outer);
  const readRetry = useRef<HTMLButtonElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const setup = useRef<HTMLButtonElement>(null);
  const opener = useRef<"chip" | "setup" | "menu">("menu");
  const building = Boolean(onBuildClose);
  const wasBuilding = useRef(building);
  useLayoutEffect(() => {
    if (wasBuilding.current && !building && outer.current?.closest(SHEET_SCREEN_SELECTOR)) {
      const trigger = opener.current === "chip" ? chip.current : opener.current === "setup" ? setup.current : null;
      (trigger ?? outer.current?.querySelector<HTMLButtonElement>('header button[aria-haspopup="menu"]'))?.focus();
      opener.current = "menu";
    }
    wasBuilding.current = building;
  }, [building]);
  const [spellFocus, setSpellFocus] = useState<{ spellKey: string }>();
  // The Build view's Details offers its own Retry, which also clears its failure: then the read error has no second one.
  const [detailsRetry, setDetailsRetry] = useState(false);

  // Keep the reader mounted while a new GM campaign loads so its inventory editor keeps its input.
  // The old scope's sheet is hidden until the new scope has an authorized answer.
  const [lastSheet, setLastSheet] = useState(query.data);
  if (query.data !== undefined && query.data !== lastSheet) setLastSheet(query.data);
  const visible = eligible && Boolean(query.data);
  const sheet = query.data === undefined ? lastSheet : query.data;
  const canWrite = watch.ready && !query.isError;
  // The watch is joining (again, after a move between the pane and the dialog): editing waits rather
  // than reading as refused, so Build keeps its open stop (X20).
  const editPending = !canWrite && !watch.error && !query.isError && Boolean(sheet?.context.capabilities.editBuild);
  const context = sheet && (canWrite ? sheet.context : {
    ...sheet.context, capabilities: { editBuild: false, commands: [], liveActions: false },
  });
  const transfer = useContext(SheetActionContext);
  const binding = context?.authority;
  const launch = transfer && visible && !building && binding?.kind === "live" && context?.capabilities.liveActions
    && context.campaignId === scope.viewer.campaignId ? (pick?: UsePick) => {
      const open = () => transfer.open({
        campaignId: context.campaignId, encounterId: binding.encounterId,
        templateId: entityId, instanceId: binding.instanceId, pick,
      });
      if (props.mayLeave) props.mayLeave(open);
      else open();
    } : undefined;
  const inventoryEdit = canWrite ? {
    viewer: scope.viewer,
    save: async (replacement: DnD5eInventoryReplacement) => {
      const saved = await saveInventory.mutateAsync({ replacement, scope });
      // The save is stored by now; a failed reread shows as the sheet's own error.
      await query.refresh().catch(() => undefined);
      return saved;
    },
  } : undefined;
  const adapter: PcSheetAdapter | undefined = sheet && context ? {
    sheet, context, role: viewerRole, useInEncounter: launch, inventoryEdit, run: query.run, saveBuild: query.saveBuild, latest: query.latest, refresh: query.refresh,
  } : undefined;

  // A Retry that goes away while it has focus hands it on: to a Retry still offered, or to what the read brought.
  const afterRetry = () => {
    // The player's list can also drop the character while the read runs, which takes this host away.
    if (!outer.current) return unavailableTarget();
    const target = readRetry.current
      ?? outer.current.querySelector<HTMLElement>("[data-sheet-unavailable], [data-sheet-body]:not([hidden]) header h2");
    if (target instanceof HTMLHeadingElement) {
      // The name takes focus for this only: a press on it must not, so a closing editor can still return it.
      target.tabIndex = -1;
      target.addEventListener("blur", () => target.removeAttribute("tabindex"), { once: true });
    }
    return target;
  };
  const keepFocus = (event: SyntheticEvent<HTMLButtonElement>) => handOnFocus(event.currentTarget, afterRetry);

  const offlineNotice = offline && <p role="status">Reconnecting… Changes paused.</p>;
  // A failed read also stops the watch. Its Retry restarts both, so the watch has none of its own meanwhile.
  // A lost connection watches again by itself, so its line stands in for the watch's error.
  const watchNotice = offlineNotice || watch.error && !query.isError && (
    <div role="alert">
      <p>{watch.error}</p>
      <Button size="sm" onFocus={keepFocus} onClick={event => { keepFocus(event); watch.retry(); }}>Retry</Button>
    </div>
  );

  const isFlush = flush && !onBuildClose;
  // Build fills the reader's height beside a phone's layout, so its columns scroll and the page does not.
  const fills = isFlush || (onBuildClose !== undefined && layout !== "compact");
  return (
    <div ref={outer} data-pc-sheet="" className={fills ? styles.hostFlush : undefined}>
      {query.data === null ? <PcSheetUnavailable /> : query.isError ? (
        <div className={browserStyles.status} role="alert">
          <p>{query.error.message}</p>
          {!detailsRetry && <Button ref={readRetry} onFocus={keepFocus} onClick={event => { keepFocus(event); void query.refetch(); watch.restart(); }}>Retry</Button>}
        </div>
      ) : !visible ? <p className={browserStyles.status}>Loading character sheet…</p> : null}
      {!visible && offlineNotice}
      {adapter && (
        <div hidden={!visible} data-sheet-body="" className={fills ? styles.hostFlushInner : undefined}>
          <PcCatalogAdapterContext.Provider value={catalog}>
            <PcSheetAdapterContext.Provider value={adapter}>
              <BuildStatusScope>
                {onBuildClose ? <>{watchNotice}<BuildView
                  onClose={onBuildClose}
                  leaveGuard={leaveGuard}
                  onGuardedChange={onBuildGuardedChange}
                  onRetryChange={setDetailsRetry}
                  layout={layout}
                  editPending={editPending}
                  onOpenTab={next => onTabChange(next)}
                /></> : (
                  <CatalogSpellPreviews>
                    <PcSheetFrame
                      layout={layout}
                      flush={isFlush}
                      tab={tab}
                      onTabChange={(next, focus) => {
                        setSpellFocus(next === "spells" && focus && "spellKey" in focus ? focus : undefined);
                        onTabChange(next, focus);
                      }}
                      headerAction={<>
                        {launch && <Button size="sm" onClick={() => launch()}>Use in encounter</Button>}
                        {inParty && <Badge tone="success">Party</Badge>}
                        <BuildChip ref={chip} onOpen={onBuildOpen && (() => { opener.current = "chip"; onBuildOpen(); })} />
                        {headerAction}
                      </>}
                      notice={<>
                        {notice}
                        {onBuildSetup && <Button ref={setup} size="sm" disabled={!adapter.context.capabilities.editBuild} onClick={() => { opener.current = "setup"; onBuildSetup(); }}>Set up class, species and background</Button>}
                        {watchNotice}
                      </>}
                      liveEncounterName={adapter.context.authority.kind === "live" ? adapter.context.authority.encounterName : undefined}
                      unavailable={<PcSheetUnavailable />}
                      panels={{
                        spells: <>
                          <SpellsTab layout={layout} focus={spellFocus} />
                          {adapter.sheet.build.spellSources.length === 0 && !!adapter.sheet.entity.spellcasting?.length && (
                            <section aria-label="Stat-block spells">
                              <EntityEntrySections entity={adapter.sheet.entity} kinds={["spellcasting"]} />
                            </section>
                          )}
                        </>,
                        features: (
                          <FeaturesTab
                            layout={layout}
                            focus={feature ? { featureId: feature } : undefined}
                            onFocusChange={focus => onTabChange("features", focus)}
                          />
                        ),
                        gear: <GearTab layout={layout} inventoryEdit={inventoryEdit} />,
                      }}
                    />
                  </CatalogSpellPreviews>
                )}
              </BuildStatusScope>
            </PcSheetAdapterContext.Provider>
          </PcCatalogAdapterContext.Provider>
        </div>
      )}
    </div>
  );
}
