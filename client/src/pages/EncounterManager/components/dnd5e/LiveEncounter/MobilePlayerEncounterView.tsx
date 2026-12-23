import { HeaderArt } from "./HeaderArt.js";
import { FiActivity, FiBookOpen, FiList } from "react-icons/fi";
import { PlayerPreferences } from "./PlayerPreferences.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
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
import { MobileActions, useDrawerViewport } from "../Shared/MobileActions.js";
import { OpenMySheet, PlayerActions, PublicSummary, isPlayerDraft } from "../Shared/PlayerActions/PlayerActions.js";
import { PlayerActionNotice, PlayerActionNoticeProvider } from "../Shared/PlayerActions/PlayerActionNotice.js";
import type { Board } from "../Shared/Effects/useEffectPicker.js";
import { draftTitle } from "../Shared/PlayerActions/PlayerDraftParts.js";
import { TurnReminders } from "../Shared/Effects/TurnReminders.js";
import { PlayerDetails } from "../Shared/DnD5eEntityCard/DnD5eEntityCard.js";
import { Pending } from "./Console/Pending.js";
import { SaveGrid } from "./Console/SaveGrid.js";
import { Activity, type Review } from "./Console/Activity.js";
import { ReversalPanel } from "./Console/ReversalPanel.js";
import { useHistory } from "../../../api/dnd5e/encounters/query/useHistory.js";
import { DnD5eEntityList } from "../Shared/DnD5eEntityList.js";
import { CauseDialog } from "../Shared/Effects/CauseDialog.js";
import { EncounterCampaignId } from "../Shared/DnD5eEntityRow/PartyMemberToggle.js";
import { GraveSection } from "../Shared/GraveSection/GraveSection.js";
import { boardQuickVitals, useQuickSheetBinding } from "./QuickSheet/quickSheetBindings.js";
import { PHONE_LOSS_TIMEOUT, SheetLossNotice, useSheetLoss } from "./SheetLossNotice.js";
import { SheetSwitcher } from "./QuickSheet/SheetSwitcher.js";
import { TurnDock } from "./TurnDock.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";
import styles from "./MobilePlayerEncounterView.module.css";
import { BoardHoldNotice } from "../Shared/BoardHold.js";

type ViewProps = { controller: LiveEncounterController };
const nameOf = (entity: DnD5eEntity) => entity.displayName ?? entity.name;

function ReconnectLine({ controller }: ViewProps) {
  return (
    <p role="status" className={styles.connectionLost}>
      <span>{controller.reconnecting && controller.retiredNote ? "Reconnecting… Unsent actions canceled." : "Reconnecting… Changes paused."}</span>
      {controller.connectionLost && controller.reconnect && <Button onClick={controller.reconnect}>Reconnect</Button>}
    </p>
  );
}

function TurnStrip({ controller, endSlot, sheetOpen }: ViewProps & { endSlot?: HTMLElement | null; sheetOpen?: boolean }) {
  const {
    encounter, encounterEnded, hasDataError, isRunning, activeEntityName, headingRef,
    canEndTurn, endTurnHeld, handleNextTurn, nextTurnDisabled, retryTurn, saves, nextEntityName,
    reconnecting,
  } = controller;
  // One that this turn's end will ask for is told, never counted.
  const [check] = saves.stored.length ? saves.stored : saves.rows;

  return (
    <header className={styles.strip}>
      <div className={styles.identity}>
        <h1 ref={headingRef} tabIndex={-1}>
          {(controller.unavailable ? undefined : encounter?.name)
            || (controller.unavailable && !hasDataError ? "Encounter unavailable" : encounterEnded ? "Encounter Deleted" : hasDataError ? "Error Loading Encounter" : "Loading Encounter...")}
        </h1>
        <HeaderArt />
        {isRunning && encounter && !controller.unavailable && <span className={styles.round}>Round <b>{encounter.currentRound}</b></span>}
      </div>
      {/* An open sheet carries the line itself, so End Turn beside its profile does not move. */}
      {reconnecting && !controller.unavailable && !sheetOpen && <ReconnectLine controller={controller} />}
      {isRunning && encounter && !controller.unavailable && (
        <>
          <TurnDock
            player={controller}
            currentRound={encounter.currentRound}
            activeEntityName={activeEntityName}
            nextEntityName={nextEntityName}
            disabled={nextTurnDisabled}
            onNextTurn={canEndTurn || endTurnHeld ? handleNextTurn.request : undefined}
            endSlot={endSlot}
            retry={retryTurn}
            canMutate={false}
          />
          {check ? (
            <details className={styles.pending}>
              <summary>{saves.stored.length ? `${saves.stored.length} pending` : "At turn end"} · {check.prompt.save.ability.toUpperCase()} DC {check.prompt.save.dc ?? "manual"}</summary>
              <Pending controller={controller} />
            </details>
          ) : <TurnReminders controller={controller} />}
        </>
      )}
    </header>
  );
}

function MobileBoard({ controller, board }: ViewProps & { board: Board }) {
  const {
    encounter, encounterId, actions, isHistory, phase, isBootstrapping, hasDataError, encounterEnded, sheetRoute, connectionLost,
    visibleEntities, graveEntities, canControlEntity, canAdjustHpOf, hpDisplayForEntity, hideHpActions, actionSource,
    selectedEntityId, effectiveIsPinned, handleSelectEntity, handleTogglePin,
  } = controller;
  const rows = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [detailId, setDetailId] = useState<number>();
  // The keyboard can cover the bottom of the screen where Apply sits.
  const draft = board.targets?.draft;
  const hpDraft = isPlayerDraft(draft?.action);
  const viewport = useDrawerViewport(detailId !== undefined || hpDraft);
  // The drawer follows the tapped combatant, not the board's selection, which moves with the turn.
  const detail = visibleEntities.find(entity => entity.instanceId === detailId);
  const shown = sheetRoute.boardActive && !controller.quickSheetShown;
  if (detailId !== undefined && (!detail || !shown || isBootstrapping || hasDataError)) setDetailId(undefined);
  // A canceled action is explained on the board, outside the modal drawer, so the drawer yields when the note arrives.
  const [seenNote, setSeenNote] = useState(controller.retiredNote);
  if (controller.retiredNote !== seenNote) {
    setSeenNote(controller.retiredNote);
    if (controller.retiredNote && detailId !== undefined) setDetailId(undefined);
  }
  if (encounterEnded) return null;
  if (controller.unavailable) return <p role="alert">This encounter is no longer available to you. Checking your access…</p>;
  if (isHistory && phase !== undefined && phase !== "ended") return <p role="status">The GM reopened this encounter, so it is no longer a past fight.</p>;
  if (hasDataError) return <p role="alert">Failed to load encounter data. {controller.retryDetails && <Button onClick={controller.retryDetails}>Retry</Button>}</p>;
  if ((isBootstrapping && !connectionLost) || !encounter || !actions) return <p role="status">Connecting to encounter…</p>;

  // A tap only opens the combatant's drawer. Nothing is sent or inspected beyond what the player asks for.
  const rowOf = (id: number | undefined) => rows.current?.querySelector<HTMLElement>(`[data-entity-instance-id="${id}"]`) ?? null;
  const inspect = (id: number) => {
    trigger.current = rowOf(id);
    handleSelectEntity(id);
    setDetailId(id);
  };
  const closeDetail = () => {
    // The innermost choice closes before the action does, and an action both drafts are waiting for stays.
    if (hpDraft && !board.leave()) return;
    setDetailId(undefined);
  };
  const selection = { selectedEntityId, isPinned: effectiveIsPinned, onTogglePin: handleTogglePin, onSelectEntity: inspect };

  return (
    <MobileActions controller={controller} board={board} rows={rows} trigger={trigger}
      onResume={ids => { trigger.current = rowOf(ids[0]) ?? controller.headingRef.current; }}>
      <DnD5eEntityList
        playerRows={controller.setPlayerRows}
        targets={board.targets}
        entities={visibleEntities}
        initiativeOrder={encounter.initiativeOrder}
        encounter={encounter}
        playerActiveIds={controller.activeIds}
        mode="live"
        actions={actions}
        canMutate={false}
        canControlEntity={canControlEntity}
        canAdjustHpOf={canAdjustHpOf}
        hpDisplayFor={hpDisplayForEntity}
        readOnly={hideHpActions}
        watching={controller.observer}
        actionSource={actionSource}
        {...selection}
        bottomAdornment={
          <GraveSection
            encounterId={encounterId}
            entities={graveEntities}
            hpDisplayFor={hpDisplayForEntity}
            {...selection}
          />
        }
      />
      {shown && (detail || hpDraft) && (
        <Dialog
          isOpen
          title={hpDraft && draft ? draftTitle(draft) : detail ? nameOf(detail) : ""}
          className={styles.drawer}
          style={viewport}
          returnFocusRef={trigger}
          onClose={closeDetail}
        >
          <BoardHoldNotice />
          {!draft && detail && <PublicSummary phone controller={controller} member={detail} />}
          <PlayerActions controller={controller} board={board} member={detail} titled
            onSelect={id => {
              setDetailId(undefined);
              trigger.current = rowOf(id);
            }}
            onAccepted={() => setDetailId(undefined)}
            onEffect={id => {
              trigger.current?.focus();
              setDetailId(undefined);
              board.open(id);
            }} />
          {!draft && detail && <PlayerDetails member={detail} exact={hpDisplayForEntity(detail) === "exact"} />}
          {!draft && detail && <OpenMySheet board={board} controller={controller} member={detail} />}
        </Dialog>
      )}
    </MobileActions>
  );
}

/** Each eligible PC keeps its own tab and scroll while this view is mounted. */
type SheetPlace = Map<number, { tab: PcSheetTab; offsets: Partial<Record<PcSheetTab, number>> }>;

type SheetProps = ViewProps & {
  place: RefObject<SheetPlace>;
  viewer: ItemViewer;
  panel: NonNullable<LiveEncounterController["openQuickSheetPanel"]>;
  wasOpen: RefObject<boolean>;
  /** Where the turn strip puts End Turn while this sheet is open. */
  onEndSlot: (node: HTMLElement | null) => void;
  onAccessLost: (instanceId: number) => void;
};

function CombatSheet({ controller, viewer, place, wasOpen, onEndSlot, onAccessLost, panel: { entity, openable } }: SheetProps) {
  const { campaignId, encounterId, sheetRoute } = controller;
  const root = useRef<HTMLElement>(null);
  // Copies of one template share this mounted sheet (one watch), but each instance keeps its own tab and focus.
  const [nav, setNav] = useState<{ id: number; tab: PcSheetTab; focus?: PcSheetFocus }>(
    () => ({ id: entity.instanceId, tab: place.current.get(entity.instanceId)?.tab ?? "play" }));
  if (nav.id !== entity.instanceId) setNav({ id: entity.instanceId, tab: place.current.get(entity.instanceId)?.tab ?? "play" });
  const { tab, focus } = nav;
  const scope = useMountedViewerScope(viewer);
  const catalog = useCompendiumPcCatalog(scope);
  const binding = useQuickSheetBinding({
    userId: viewer.userId, isGm: false, campaignId, templateId: entity.templateId, instanceId: entity.instanceId, boardEncounterId: encounterId,
    admitted: controller.sheetAdmitted, paused: controller.outOfDate, inGrave: entity.inGrave, owner: controller.sourceCombatants.length > 1 ? nameOf(entity) : undefined,
    onRetired: controller.noteRetired,
  });
  const close = sheetRoute.close;
  const forget = controller.forgetSheet;
  useEscapeWithin(root, close);
  useEffect(() => {
    if (binding.status === "unavailable") {
      place.current.delete(entity.instanceId);
      forget(entity.instanceId);
      onAccessLost(entity.instanceId);
      close();
    }
  }, [binding.status, place, close, entity.instanceId, forget, onAccessLost]);
  // Keep navigation only. Closing still releases the private reader and watch.
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || binding.status !== "ready") return;
    const places = place.current;
    const offsets = places.get(entity.instanceId)?.offsets ?? {};
    node.scrollTop = offsets[tab] ?? 0;
    return () => {
      offsets[tab] = node.scrollTop;
      places.set(entity.instanceId, { tab, offsets });
    };
  }, [binding.status, entity.instanceId, tab, place]);
  useEffect(() => {
    // Back from Compendium mounts this sheet before the shell clears the page's inert state.
    if (!wasOpen.current) queueMicrotask(() => root.current?.focus({ preventScroll: true }));
    // A character switch remounts the sheet, dropping focus along with the old select.
    else if (document.activeElement === document.body) root.current?.focus({ preventScroll: true });
  }, [wasOpen]);

  // A switch remounts the sheet; the switch button returns once the new sheet's header exists.
  const refocusSwitch = useRef(wasOpen.current);
  const ready = binding.status === "ready" && !!binding.adapter;
  useEffect(() => {
    if (!refocusSwitch.current || !ready) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== root.current) return;
    refocusSwitch.current = false;
    root.current?.querySelector<HTMLElement>('button[aria-label^="Switch sheet"]')?.focus({ preventScroll: true });
  }, [ready]);

  const unavailable = <p role="status">This character&apos;s sheet is not available to you.</p>;
  const notice = binding.error ? (
    <div role="alert">
      Live updates stopped: {binding.error} <Button onClick={binding.retry}>Reconnect</Button>
    </div>
  ) : undefined;
  const reconnecting = !binding.error && (!binding.ready || controller.reconnecting) ? <ReconnectLine controller={controller} /> : undefined;

  // The notice sticks to the top of this scroller; the sheet's pinned switch and tabs stay under it.
  const noticeRef = useCallback((node: HTMLDivElement | null) => {
    const section = node?.parentElement;
    if (!node || !section || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => section.style.setProperty("--pc-sheet-notice", `${node.getBoundingClientRect().height}px`));
    observer.observe(node);
    return () => {
      observer.disconnect();
      section.style.removeProperty("--pc-sheet-notice");
    };
  }, []);

  return (
    <section className={styles.sheet} ref={root} tabIndex={-1} aria-label="My Sheet">
      {binding.status === "ready" && notice && <div ref={noticeRef} className={styles.notice}>{notice}</div>}
      {!binding.adapter && controller.reconnecting && <ReconnectLine controller={controller} />}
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
                  headerAction={<span ref={onEndSlot} className={styles.endSlot} />}
                  footer={<Link className={styles.fullSheet} aria-label="Open in Compendium"
                    to={`/compendium?entity=${entity.templateId}&tab=play&view=mine`}>Open in Compendium <span aria-hidden="true">↗</span></Link>}
                  variant="quick"
                  layout="compact"
                  visibleTabs={["play", "spells", "features", "gear"]}
                  tab={tab}
                  onTabChange={(next, target) => setNav({ id: entity.instanceId, tab: next, focus: target })}
                  quickVitals={boardQuickVitals(entity)}
                  identitySwitch={openable.length > 1 ? identity => (
                    <SheetSwitcher openable={openable} open={entity} activeIds={controller.activeIds} disabled={!controller.sheetAdmitted} phone
                      onSwitch={sheetRoute.switchTo} tabOf={id => id === entity.instanceId ? tab : place.current.get(id)?.tab}>{identity}</SheetSwitcher>
                  ) : undefined}
                  notice={reconnecting}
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

export function MobilePlayerEncounterView({ controller, effectBoard }: ViewProps & { effectBoard: Board }) {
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
  const place = useRef<SheetPlace>(new Map());
  useEffect(() => {
    if (controller.isBootstrapping) return;
    for (const id of place.current.keys()) {
      if (!quickSheet.openable.some(pc => pc.instanceId === id)) place.current.delete(id);
    }
  }, [controller.isBootstrapping, quickSheet.openable]);
  // A board update can close the sheet before its watch is refused, so the loss is noted from either.
  const sheetLoss = useSheetLoss({
    scope: controller.boardScope, admitted: controller.sheetAdmitted, openable: quickSheet.openable, open: panel?.entity, timeout: PHONE_LOSS_TIMEOUT,
  });
  const [endSlot, setEndSlot] = useState<HTMLElement | null>(null);
  // With several characters the button names where it goes.
  // It counts the characters the player controls, not the sheets they may open, and a lone Grave sheet says so.
  const target = !panel ? quickSheet.openable.find(pc => pc.instanceId === quickSheet.defaultInstanceId) : undefined;
  const destination = target && (controller.sourceCombatants.length > 1 || target.inGrave) ? target : undefined;
  const [activity, setActivity] = useState(false);
  const showActivity = !encounterEnded && !controller.unavailable && !controller.isBootstrapping && !controller.hasDataError &&
    (controller.phase === "ended" || (controller.isRunning && !isHistory));
  if (activity && (!showActivity || !sheetRoute.boardActive)) setActivity(false);
  // A send without an answer sends the player to Activity, where it shows whether it applied.
  const [askedActivity, setAskedActivity] = useState(controller.activityRequest);
  if (askedActivity !== controller.activityRequest) {
    setAskedActivity(controller.activityRequest);
    if (showActivity && sheetRoute.boardActive) setActivity(true);
  }
  const review = controller.handleNextTurn.review ?? controller.saves.review;
  const reviewing = useRef(false);
  useEffect(() => {
    // Control and sheet loss can arrive separately. Let Dialog and the route
    // return focus first, then cover a launcher that disappeared with its grant.
    const closed = (sheetWasOpen.current && !panel) || (reviewing.current && !review);
    if (closed && sheetRoute.boardActive) {
      window.requestAnimationFrame(() => {
        if (document.activeElement === document.body) controller.headingRef.current?.focus();
      });
    }
    reviewing.current = !!review;
    sheetWasOpen.current = !!panel;
  });

  // Nothing of the board, the actor, a recent result, a sheet or Activity outlives a refused admission.
  if (controller.unavailable) {
    return <div className={styles.workspace}>
      <TurnStrip controller={controller} />
      <p role="alert">This encounter is no longer available to you. Checking your access…</p>
      {controller.reconnect && <Button onClick={controller.reconnect}>Reconnect</Button>}
    </div>;
  }

  return (
    <EncounterCampaignId.Provider value={campaignId}>
     <PlayerActionNoticeProvider epoch={controller.syncs}>
      <CauseDialog board={effectBoard} />
      <div className={styles.workspace}>
        <TurnStrip controller={controller} endSlot={panel ? endSlot : null} sheetOpen={!!panel} />
        <BoardHoldNotice />
        {review && <SaveGrid {...review} />}
        {activity && showActivity && currentUser && <MobileActivity controller={controller}
          userId={currentUser.id} close={() => setActivity(false)} />}
        {!controller.connectionLost && lifecycleError && <p role="alert">Connection error: {lifecycleError}</p>}
        {commandError && <p role="alert">{commandError}</p>}
        {controller.retiredNote && !controller.reconnecting && <p role="status" className={styles.retiredNote}>{controller.retiredNote}</p>}
        {encounterEnded && <p role="status">This encounter was deleted.</p>}
        {canViewStats && (
          <div className={styles.summary}>
            <span role="status">Combat has ended. Final round {controller.encounter?.currentRound}.{isHistory && " This is a past fight. Nothing here can be changed."}</span>
            <Button onClick={openStats} aria-keyshortcuts="s">Stats &amp; Log</Button>
          </div>
        )}
        <p role="status" aria-live="polite" className="visually-hidden">{deathAnnouncement}</p>
        <PlayerActionNotice visible={visibleEntities} hpDisplayFor={controller.hpDisplayForEntity} scope={controller.boardScope} />
        <div ref={setBoardAreaElement} className={styles.board} hidden={!!panel}>
          <MobileBoard controller={controller} board={effectBoard} />
        </div>
        {panel && viewer && <CombatSheet place={place} key={panel.entity.templateId} controller={controller} panel={panel} viewer={viewer} wasOpen={sheetWasOpen}
          onEndSlot={setEndSlot} onAccessLost={sheetLoss.refused} />}
        <SheetLossNotice loss={sheetLoss.loss} reading={!!panel} onDismiss={() => { sheetLoss.dismiss(); controller.headingRef.current?.focus(); }} />
        {(showActivity || controller.controlsHeld || quickSheet.openable.length > 0 || panel) && (
          <nav className={styles.navigation} aria-label="Encounter views">
            <button type="button" aria-pressed={!panel} onClick={() => { if (panel) sheetRoute.close(); }}><FiList aria-hidden="true" />Board</button>
            {(quickSheet.openable.length > 0 || panel) && <button
              type="button"
              ref={mySheetRef}
              aria-pressed={!!panel}
              aria-label={destination ? `My Sheet · ${nameOf(destination)}${destination.inGrave ? " · Grave" : ""}` : undefined}
              aria-keyshortcuts="q"
              disabled={!panel && !controller.sheetAdmitted}
              onClick={event => {
                if (panel) return;
                openQuickSheet(quickSheet.defaultInstanceId, event.currentTarget);
              }}
            >
              {destination ? <>
                <span className={styles.tabLabel}>My Sheet</span>
                <b className={styles.sheetName}>{nameOf(destination)}{destination.inGrave ? " · Grave" : ""}</b>
              </> : <><FiBookOpen aria-hidden="true" />My Sheet</>}
            </button>}
            {(showActivity || controller.controlsHeld) && <button type="button" aria-haspopup="dialog" disabled={controller.controlsHeld} onClick={() => setActivity(true)}><FiActivity aria-hidden="true" />Activity</button>}
            <PlayerPreferences controller={controller} />
          </nav>
        )}
        {canViewStats && statsEncounterId === encounterId && (
          <EncounterStatsModal campaignId={campaignId} expectedRun={isHistory ? controller.run?.runId : undefined} system={system} encounterId={encounterId} isGm={false} combatants={visibleEntities} onClose={() => setStatsEncounterId(null)} />
        )}
      </div>
     </PlayerActionNoticeProvider>
    </EncounterCampaignId.Provider>
  );
}

function MobileActivity({ controller, userId, close }: ViewProps & { userId: number; close: () => void }) {
  const { encounterId, campaignId, encounter, actions, isWritable, isRunning } = controller;
  const version = encounter?.version;
  const history = useHistory({ userId, campaignId, encounterId }, true, version);
  const { first, busy, refreshing, failed, hasOlder, loadOlder, retry, refresh } = history;
  const [review, setReview] = useState<Review>();
  const entries = refreshing ? undefined : history.entries;
  const watching = controller.observer;
  if (review && watching) setReview(undefined);
  const writable = isWritable && !controller.observer && isRunning && first?.phase === "running" && first.version === version;
  return <Dialog isOpen title="Activity" className={styles.drawer} onClose={close}>
    {failed ? <p>Activity unavailable. <Button onClick={retry}>Retry</Button></p>
      : !entries ? <p role="status">Loading activity…</p> : <>
        <Activity entries={entries} isGm={false} busy={busy} review={writable ? setReview : undefined} />
        {hasOlder && <Button disabled={busy} onClick={loadOlder}>Load older</Button>}
      </>}
    {review && actions && version !== undefined && <ReversalPanel review={review}
      entries={writable && entries ? entries : []} encounterId={encounterId} runId={first?.runId ?? null}
      version={version} busy={busy} refresh={refresh} confirm={preview => actions.history.confirm(preview)}
      unanswered={controller.lastSendUnconfirmed} close={() => setReview(undefined)} />}
  </Dialog>;
}
