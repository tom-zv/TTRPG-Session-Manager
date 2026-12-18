import { useEffect, useRef, useState, type RefObject } from "react";
import { Link } from "react-router-dom";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import type { ItemViewer } from "src/pages/Compendium/api/query/itemKeys.js";
import { BrowserActiveContext } from "src/pages/Compendium/components/browser/BrowserLayout.js";
import { PcSheetAdapterContext, type PcSheetFocus, type PcSheetTab } from "src/pages/Compendium/components/pcSheet/adapter.js";
import { PcCatalogAdapterContext } from "src/pages/Compendium/components/pcSheet/catalogAdapter.js";
import { FeaturesTab } from "src/pages/Compendium/components/pcSheet/features/FeaturesTab.js";
import { GearTab } from "src/pages/Compendium/components/pcSheet/gear/GearTab.js";
import { useCompendiumPcCatalog } from "src/pages/Compendium/components/pcSheet/host/compendiumBindings.js";
import { PcSheetFrame } from "src/pages/Compendium/components/pcSheet/PcSheetFrame.js";
import { CatalogSpellPreviews } from "src/pages/Compendium/components/pcSheet/play/SpellActionPreview.js";
import { SpellsTab } from "src/pages/Compendium/components/pcSheet/spells/SpellsTab.js";
import { useItemViewer } from "src/pages/Compendium/hooks/useItemViewer.js";
import { useMountedViewerScope } from "src/pages/Compendium/hooks/useMountedViewerScope.js";
import { useEscapeWithin } from "src/pages/EncounterManager/hooks/useEscapeWithin.js";
import { EncounterStatsModal } from "../../Stats/EncounterStatsModal.js";
import { DnD5eEntityCard } from "../Shared/DnD5eEntityCard/DnD5eEntityCard.js";
import { DnD5eEntityList } from "../Shared/DnD5eEntityList.js";
import { EncounterCampaignId } from "../Shared/DnD5eEntityRow/PartyMemberToggle.js";
import { GraveSection } from "../Shared/GraveSection/GraveSection.js";
import { boardQuickVitals, useQuickSheetBinding } from "./QuickSheet/quickSheetBindings.js";
import { TurnDock } from "./TurnDock.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";
import styles from "./MobilePlayerEncounterView.module.css";

type ViewProps = { controller: LiveEncounterController };
const nameOf = (entity: DnD5eEntity) => entity.displayName ?? entity.name;

function TurnStrip({ controller }: ViewProps) {
  const {
    encounter, encounterEnded, hasDataError, isRunning, activeEntityName, headingRef, quickSheet, openQuickSheetPanel,
    isWritable, sourceCombatants, sourceScope, actingAs, sourceOptions, sourceKey, setSourceOverride,
  } = controller;
  const pc = openQuickSheetPanel?.entity
    ?? quickSheet.openable.find(entity => entity.instanceId === quickSheet.defaultInstanceId)
    ?? sourceCombatants.find(entity => entity.role === "pc");

  return (
    <header className={styles.strip}>
      {isRunning && encounter && (
        <TurnDock
          currentRound={encounter.currentRound}
          activeEntityName={activeEntityName}
          nextEntityName={controller.nextEntityName}
          disabled
          canMutate={false}
          sourceSelector={!openQuickSheetPanel && isWritable && sourceCombatants.length > 1 ? {
            scope: sourceScope,
            label: actingAs ?? "Unattributed",
            options: sourceOptions,
            selectedKey: sourceKey,
            onSelect: key => setSourceOverride(key === "auto" ? undefined : { scope: sourceScope, key }),
          } : undefined}
        />
      )}
      <div className={styles.identity}>
        <h1 ref={headingRef} tabIndex={-1}>
          {encounter?.name
            || (encounterEnded ? "Encounter Deleted" : hasDataError ? "Error Loading Encounter" : "Loading Encounter...")}
        </h1>
        {pc && (
          <div className={styles.badge}>
            <strong>{nameOf(pc)}</strong>
            <span>HP {pc.currentHp}/{pc.maxHp} · AC {pc.ac}</span>
          </div>
        )}
      </div>
    </header>
  );
}

function MobileBoard({ controller }: ViewProps) {
  const {
    encounter, encounterId, actions, isHistory, phase, isBootstrapping, hasDataError, encounterEnded, sheetRoute,
    visibleEntities, graveEntities, canControlEntity, canAdjustHpOf, hpDisplayForEntity, hideHpActions, actionSource,
    selectedEntityId, effectiveIsPinned, handleSelectEntity, handleTogglePin,
  } = controller;
  const rows = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [detailId, setDetailId] = useState<number>();
  // The drawer follows the tapped combatant, not the board's selection, which moves with the turn.
  const detail = visibleEntities.find(entity => entity.instanceId === detailId);
  const showDetail = detail !== undefined && sheetRoute.boardActive && !controller.quickSheetShown;
  if (detailId !== undefined && (!showDetail || isBootstrapping || hasDataError)) setDetailId(undefined);
  if (encounterEnded) return null;
  if (isHistory && phase !== undefined && phase !== "ended") return <p role="status">The GM reopened this encounter, so it is no longer a past fight.</p>;
  if (hasDataError) return <p role="alert">Failed to load encounter data.</p>;
  if (isBootstrapping || !encounter || !actions) return <p role="status">Connecting to encounter…</p>;

  const inspect = (id: number) => {
    trigger.current = rows.current?.querySelector(`[data-entity-instance-id="${id}"]`) ?? null;
    handleSelectEntity(id);
    setDetailId(id);
  };
  const selection = { selectedEntityId, isPinned: effectiveIsPinned, onTogglePin: handleTogglePin, onSelectEntity: inspect };

  return (
    <div ref={rows} className={styles.rows}>
      <DnD5eEntityList
        entities={visibleEntities}
        initiativeOrder={encounter.initiativeOrder}
        currentTurn={controller.activeTurnIndex}
        mode="live"
        actions={actions}
        canMutate={false}
        canControlEntity={canControlEntity}
        canAdjustHpOf={canAdjustHpOf}
        hpDisplayFor={hpDisplayForEntity}
        readOnly={hideHpActions}
        actionSource={actionSource}
        {...selection}
        bottomAdornment={
          <GraveSection
            encounterId={encounterId}
            entities={graveEntities}
            actions={actions}
            canMutate={false}
            hpDisplayFor={hpDisplayForEntity}
            {...selection}
          />
        }
      />
      {showDetail && (
        <Dialog
          isOpen
          title={nameOf(detail)}
          className={styles.drawer}
          returnFocusRef={trigger}
          onClose={() => setDetailId(undefined)}
        >
          <DnD5eEntityCard entity={{ ...detail, name: nameOf(detail) }} redactedName={hpDisplayForEntity(detail) !== "exact" ? nameOf(detail) : undefined} />
        </Dialog>
      )}
    </div>
  );
}

type SheetProps = ViewProps & {
  viewer: ItemViewer;
  panel: NonNullable<LiveEncounterController["openQuickSheetPanel"]>;
  wasOpen: RefObject<boolean>;
};

function CombatSheet({ controller, viewer, wasOpen, panel: { entity, openable } }: SheetProps) {
  const { campaignId, encounterId, sheetRoute } = controller;
  const root = useRef<HTMLElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const [tab, setTab] = useState<PcSheetTab>("play");
  const [focus, setFocus] = useState<PcSheetFocus>();
  const scope = useMountedViewerScope(viewer);
  const catalog = useCompendiumPcCatalog(scope);
  const binding = useQuickSheetBinding({
    userId: viewer.userId, isGm: false, campaignId, templateId: entity.templateId, boardEncounterId: encounterId,
  });
  useEscapeWithin(root, sheetRoute.close);
  useEffect(() => {
    // Back from Compendium mounts this sheet before the shell clears the page's inert state.
    if (!wasOpen.current) queueMicrotask(() => root.current?.focus());
    // A character switch remounts the sheet, dropping focus along with the old select.
    else if (document.activeElement === document.body) (select.current ?? root.current)?.focus();
  }, [wasOpen]);

  const unavailable = <p role="status">This character&apos;s sheet is not available to you.</p>;
  const notice = binding.error ? (
    <div role="alert">
      Live updates stopped: {binding.error} <Button onClick={binding.retry}>Reconnect</Button>
    </div>
  ) : !binding.ready ? <p role="status">Reconnecting… changes are paused.</p> : undefined;

  return (
    <section className={styles.sheet} ref={root} tabIndex={-1} aria-label="My Sheet">
      {binding.status === "ready" && notice && <div className={styles.notice}>{notice}</div>}
      <div className={styles.toolbar}>
        {openable.length > 1 && (
          <select ref={select} aria-label="Character" value={entity.instanceId} onChange={event => sheetRoute.switchTo(Number(event.target.value))}>
            {openable.map((candidate, index) => (
              <option key={candidate.instanceId} value={candidate.instanceId}>{index + 1}. {nameOf(candidate)}</option>
            ))}
          </select>
        )}
        <Link to={`/compendium?entity=${entity.templateId}&tab=play&view=mine`}>Open in Compendium ↗</Link>
      </div>
      {binding.status === "unavailable" ? unavailable : binding.status === "error" ? (
        <div role="alert">
          Could not load the character sheet. {binding.error} <Button onClick={binding.retry}>Try again</Button>
        </div>
      ) : binding.adapter ? (
        <BrowserActiveContext.Provider value={sheetRoute.boardActive}>
          <PcCatalogAdapterContext.Provider value={catalog}>
            <PcSheetAdapterContext.Provider value={binding.adapter}>
              <CatalogSpellPreviews>
                <PcSheetFrame
                  variant="quick"
                  layout="compact"
                  visibleTabs={["play", "spells", "features", "gear"]}
                  tab={tab}
                  onTabChange={(next, target) => { setTab(next); setFocus(target); }}
                  quickVitals={boardQuickVitals(entity)}
                  unavailable={unavailable}
                  panels={{
                    spells: <SpellsTab layout="compact" focus={focus && "spellKey" in focus ? focus : undefined} />,
                    features: <FeaturesTab layout="compact" focus={focus && "featureId" in focus ? focus : undefined} />,
                    gear: <GearTab layout="compact" />,
                  }}
                />
              </CatalogSpellPreviews>
            </PcSheetAdapterContext.Provider>
          </PcCatalogAdapterContext.Provider>
        </BrowserActiveContext.Provider>
      ) : <p role="status">Loading the character sheet…</p>}
    </section>
  );
}

export function MobilePlayerEncounterView({ controller }: ViewProps) {
  const {
    system, campaignId, encounterId, currentUser, isHistory, encounterEnded, deathAnnouncement,
    lifecycleError, commandError, canViewStats, openStats, statsEncounterId, setStatsEncounterId, visibleEntities,
    setBoardAreaElement, mySheetRef, quickSheet, sheetRoute, openQuickSheet, openQuickSheetPanel, quickSheetShown,
  } = controller;
  const viewer = useItemViewer();
  // The controller holds the open instance while the board reloads, even with no openable rows.
  const panel = quickSheetShown && currentUser && viewer?.userId === currentUser.id && viewer.campaignId === campaignId
    ? openQuickSheetPanel : undefined;
  // Read by a mounting sheet before this effect runs: true means it replaces an open one.
  const sheetWasOpen = useRef(false);
  useEffect(() => { sheetWasOpen.current = !!panel; });

  return (
    <EncounterCampaignId.Provider value={campaignId}>
      <div className={styles.workspace}>
        <TurnStrip controller={controller} />
        {lifecycleError && <p role="alert">Connection error: {lifecycleError}</p>}
        {commandError && <p role="alert">Action failed: {commandError}</p>}
        {encounterEnded && <p role="status">This encounter was deleted.</p>}
        {canViewStats && (
          <div className={styles.summary}>
            <span role="status">Combat has ended.{isHistory && " This is a past fight. Nothing here can be changed."}</span>
            <Button onClick={openStats} aria-keyshortcuts="s">View Combat Summary</Button>
          </div>
        )}
        <p role="status" aria-live="polite" className="visually-hidden">{deathAnnouncement}</p>
        <div ref={setBoardAreaElement} className={styles.board} hidden={!!panel}>
          <MobileBoard controller={controller} />
        </div>
        {panel && viewer && <CombatSheet key={panel.entity.templateId} controller={controller} panel={panel} viewer={viewer} wasOpen={sheetWasOpen} />}
        {(quickSheet.openable.length > 0 || panel) && (
          <nav className={styles.navigation} aria-label="Encounter views">
            <button type="button" aria-pressed={!panel} onClick={() => { if (panel) sheetRoute.close(); }}>Board</button>
            <button
              type="button"
              ref={mySheetRef}
              aria-pressed={!!panel}
              aria-keyshortcuts="q"
              onClick={event => { if (!panel) openQuickSheet(quickSheet.defaultInstanceId, event.currentTarget); }}
            >
              My Sheet
            </button>
          </nav>
        )}
        {canViewStats && statsEncounterId === encounterId && (
          <EncounterStatsModal system={system} encounterId={encounterId} isGm={false} combatants={visibleEntities} onClose={() => setStatsEncounterId(null)} />
        )}
      </div>
    </EncounterCampaignId.Provider>
  );
}
