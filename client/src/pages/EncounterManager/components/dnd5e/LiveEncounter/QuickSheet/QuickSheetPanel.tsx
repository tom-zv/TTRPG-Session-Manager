import { SheetSwitcher, switcherLabels } from "./SheetSwitcher.js";
import { useEffect, useLayoutEffect, useState, useMemo, useId, useRef, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { FiX } from "react-icons/fi";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { Button } from "src/components/Button/Button.js";
import { BrowserActiveContext } from "src/pages/Compendium/components/browser/BrowserLayout.js";
import { PcCatalogAdapterContext } from "src/pages/Compendium/components/pcSheet/catalogAdapter.js";
import { FeaturesTab } from "src/pages/Compendium/components/pcSheet/features/FeaturesTab.js";
import { GearTab } from "src/pages/Compendium/components/pcSheet/gear/GearTab.js";
import { useCompendiumPcCatalog } from "src/pages/Compendium/components/pcSheet/host/compendiumBindings.js";
import { SpellsTab } from "src/pages/Compendium/components/pcSheet/spells/SpellsTab.js";
import { useMountedViewerScope } from "src/pages/Compendium/hooks/useMountedViewerScope.js";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";
import type { UsePick } from "../../Shared/UseAction/useDraft.js";
import { PcSheetAdapterContext, type PcSheetFocus, type PcSheetTab } from "src/pages/Compendium/components/pcSheet/adapter.js";
import { PcSheetFrame } from "src/pages/Compendium/components/pcSheet/PcSheetFrame.js";
import { CatalogSpellPreviews } from "src/pages/Compendium/components/pcSheet/play/SpellActionPreview.js";
import { CreatureReader } from "../CreatureReader/CreatureReader.js";
import { MarkMove } from "./MarkMove.js";
import type { BoardReaction } from "../boardReaction.js";
import { boardQuickVitals, useQuickSheetBinding } from "./quickSheetBindings.js";
import type { QuickSheetDock } from "./useQuickSheetDock.js";
import { CharacterEditorContext } from "src/pages/Compendium/components/pcSheet/features/characterEditor.js";
import { RevealReactionsContext } from "src/pages/Compendium/components/pcSheet/play/revealReactions.js";
import { PlayViewContext } from "src/pages/Compendium/components/pcSheet/play/PlayViewMenu.js";
import { usePlayView } from "src/api/query/usePlayViews.js";
import { reactionsLeft } from "src/pages/Compendium/components/pcSheet/play/reactionLeft.js";
import { useSpellResolver } from "src/pages/Compendium/hooks/useSpellResolver.js";
import { catalogSpellRef } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { reactionsShown, usePublishReactionsLeft, useWantedReactions } from "../../Shared/Reactions/reactionDesk.js";
import styles from "./QuickSheetPanel.module.css";

export type SheetPlace = {
  tab: PcSheetTab;
  offsets: Partial<Record<PcSheetTab, number>>;
  /** The feature the GM left for its editor, opened again once when they come back. */
  leftAt?: PcFeatureId;
};

export type QuickSheetPanelProps = {
  onAccessLost?: (instanceId: number) => void;
  /** Where a canceled, unsent choice is explained. */
  onRetired?: (note: string) => void;
  playerPlaces?: Map<number, SheetPlace>;
  places?: Map<number, SheetPlace>;
  restored?: boolean;
  /** The open board instance. Its vitals come from the board, never from the sheet response. */
  entity: DnD5eEntity;
  /** Every instance this viewer may open here, in board order (the switcher). */
  openable: readonly DnD5eEntity[];
  userId: number;
  isGm: boolean;
  campaignId: number;
  encounterId: number;
  /** Docked over the side panel's measured box, or a bottom sheet (A11-3). */
  dock: QuickSheetDock;
  onSwitch: (instanceId: number) => void;
  /** The visible members of the current turn: the switch marks the PCs that are acting. */
  activeIds?: readonly number[];
  /** The player controls more than one character in play, so a payment names whom it charges. */
  severalControlled?: boolean;
  /** The board's connection is lost: this panel carries the one visible status, with the Reconnect action. */
  boardOffline?: boolean;
  /** Work this player had not sent was dropped with the connection. */
  unsentCanceled?: boolean;
  onReconnect?: () => void;
  /** The board's part of this sheet's named reactions. */
  reaction?: BoardReaction;
  /** The board's line of what this turn has left. */
  turnMarks?: ReactNode;
  /** This board's join and eligibility are current. Until then the open sheet is readable and its commands paused. */
  admitted: boolean;
  /** A player's board is out of date: commands wait, the watch stays. */
  paused?: boolean;
  onUse?: (pick?: UsePick) => void;
  onClose: () => void;
};

const entityName = (entity: DnD5eEntity) => entity.displayName ?? entity.name;

/** The full sheet in Compendium (surfaces U8): the owner's My Characters view, the GM's reader. */
const fullSheetUrl = (templateId: number, isGm: boolean) =>
  `/compendium?entity=${templateId}&tab=play${isGm ? "" : "&view=mine"}`;

/**
 * The encounter quick sheet (surfaces U7): a non-modal panel over the mounted board with the PC's
 * combat essentials. It holds no board state; closing it leaves selection, turn, action source and
 * typed amounts as they were. Mounted only while open.
 */
export function QuickSheetPanel({ onAccessLost, onRetired, playerPlaces, places, restored, entity, openable, userId, isGm, campaignId, encounterId, dock, onSwitch, activeIds = [], severalControlled = false, boardOffline = false, onReconnect, unsentCanceled, reaction, turnMarks, admitted, paused, onUse, onClose }: QuickSheetPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const switcherId = useId();
  const name = entityName(entity);
  const binding = useQuickSheetBinding({ userId, isGm, campaignId, templateId: entity.templateId, instanceId: entity.instanceId, boardEncounterId: encounterId, admitted, paused, inGrave: !isGm && entity.inGrave, owner: !isGm && severalControlled ? name : undefined, onRetired, reaction, entity, onUse: boardOffline ? undefined : onUse });
  // A GM whose refresh failed sees board vitals and a retry, never the sheet as it was before the failure.
  // A plain reconnect has no error and stays readable with commands paused.
  const refreshFailed = places !== undefined && binding.status === "ready" && !!binding.error;
  const showSheet = binding.status === "ready" && !!binding.adapter && !refreshFailed;
  // The GM's automatic sheet is the inspector's content, not a dismissible panel: Escape belongs to the board
  // (targeting, selection) there. Players and an explicitly opened sheet close on Escape, inner editors first.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (restored) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !panelRef.current?.contains(document.activeElement)) return;
      event.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [restored]);
  useEffect(() => {
    if (playerPlaces && binding.status === "unavailable") {
      playerPlaces.delete(entity.instanceId);
      onAccessLost?.(entity.instanceId);
      onCloseRef.current();
    }
  }, [binding.status, playerPlaces, entity.instanceId, onAccessLost]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const navigation = playerPlaces ?? places;
  // Tab and focus belong to the open instance: another PC, even a copy of the same template, starts from its own place.
  const [nav, setNav] = useState<{ id: number; tab: PcSheetTab; target?: PcSheetFocus }>(
    () => {
      const place = navigation?.get(entity.instanceId);
      return { id: entity.instanceId, tab: place?.tab ?? "play", target: place?.leftAt ? { featureId: place.leftAt } : undefined };
    });
  if (nav.id !== entity.instanceId) setNav({ id: entity.instanceId, tab: navigation?.get(entity.instanceId)?.tab ?? "play" });
  const { tab, target } = nav;
  const revealing = useWantedReactions(entity.instanceId) && showSheet;
  if (revealing && tab !== "play") setNav({ id: entity.instanceId, tab: "play" });
  const playView = usePlayView(entity.templateId);
  const { resolve } = useSpellResolver({ enabled: showSheet });
  const freshSheet = binding.fresh && showSheet && !boardOffline ? binding.adapter?.sheet : undefined;
  usePublishReactionsLeft(entity.templateId, useMemo(
    () => freshSheet && reactionsLeft(freshSheet, spell => resolve(catalogSpellRef(spell))?.castingTime), [freshSheet, resolve]));
  const viewer = useMemo(() => ({ userId, campaignId, isGm }), [userId, campaignId, isGm]);
  const catalog = useCompendiumPcCatalog(useMountedViewerScope(viewer));
  useLayoutEffect(() => {
    const node = bodyRef.current;
    if (!navigation || !node || !showSheet) return;
    const offsets = navigation.get(entity.instanceId)?.offsets ?? {};
    navigation.set(entity.instanceId, { tab, offsets });
    node.scrollTop = offsets[tab] ?? 0;
  }, [navigation, entity.instanceId, tab, binding.status, showSheet]);

  // Focus the heading on open; follow it from the loading heading to the sheet's own heading unless
  // the user has moved elsewhere meanwhile.
  const focus = useRef<"initial" | "follow" | "done">("initial");
  useEffect(() => {
    if (revealing) focus.current = "done";
    if (restored || focus.current === "done") return;
    const panel = panelRef.current;
    const heading = panel?.querySelector<HTMLElement>("h2");
    if (!panel || !heading) return;
    const active = document.activeElement;
    if (focus.current === "initial" || !active || active === document.body || panel.contains(active)) heading.focus(playerPlaces ? { preventScroll: true } : undefined);
    focus.current = binding.status === "loading" ? "follow" : "done";
  });

  const compendiumLink = (
    <Link to={fullSheetUrl(entity.templateId, isGm)} className={styles.compendiumLink}
      aria-label="Open in Compendium" title="Open in Compendium">Compendium <span aria-hidden="true">↗</span></Link>
  );
  /** Without a readable sheet the inspector still shows who this is, from the board alone. */
  const boardOnly = (children: ReactNode) => (
    <div className={styles.state}>
      <h2 className="visually-hidden" tabIndex={-1}>{name}</h2>
      <CreatureReader entity={entity} turnMarks={turnMarks} />
      {children}
    </div>
  );
  const unavailableView = places ? boardOnly(
    <>
      <p role="status">This character&apos;s sheet is not available.</p>
      <Button size="sm" variant="secondary" onClick={binding.retry}>Retry sheet</Button>
    </>
  ) : (
    <div className={styles.state}>
      <h2 className={styles.stateHeading} tabIndex={-1}>{name}</h2>
      <p>This character&apos;s sheet is not available to you.</p>
      <Button size="sm" onClick={onClose}>Close</Button>
    </div>
  );

  let body;
  if (refreshFailed) {
    body = boardOnly(
      <>
        <p role="alert">Could not refresh the character sheet: {binding.error}</p>
        <Button size="sm" variant="secondary" onClick={binding.retry}>Retry sheet</Button>
      </>
    );
  } else if (binding.status === "ready" && binding.adapter) {
    // The open sheet carries the player's one reconnect line, so the board and its End Turn do not move under it.
    const playerNotice = !binding.ready || boardOffline ? (
      <p className={styles.reconnecting} role="status">
        <span>{unsentCanceled ? "Reconnecting… Unsent actions canceled." : "Reconnecting… Changes paused."}</span>
        {boardOffline && onReconnect && <Button size="sm" variant="secondary" onClick={onReconnect}>Reconnect</Button>}
      </p>
    ) : undefined;
    const connection = binding.error ? (
      <div className={styles.notice} role="alert">
        <span>Live updates stopped: {binding.error}</span>
        <Button size="sm" variant="secondary" onClick={binding.retry}>Reconnect</Button>
      </div>
    ) : playerPlaces ? playerNotice : !binding.ready || boardOffline ? (
      <p className={styles.notice} role="status">
        Reconnecting… changes are paused.
        {boardOffline && onReconnect && <> <Button size="sm" variant="secondary" onClick={onReconnect}>Reconnect</Button></>}
      </p>
    ) : undefined;
    const notice = binding.markMove ? <>
      {connection}
      <MarkMove caster={entity} move={binding.markMove} offline={boardOffline} sheet={panelRef} />
    </> : connection;
    body = (
      <PcSheetAdapterContext.Provider value={binding.adapter}>
        <CatalogSpellPreviews>
          <CharacterEditorContext.Provider value={places ? {
            name, paused: !binding.ready || boardOffline,
            hrefOf: id => `/compendium?entity=${entity.templateId}&tab=features&feature=${encodeURIComponent(id)}`,
            onLeave: id => {
              const place = places.get(entity.instanceId);
              if (place) place.leftAt = id;
            },
          } : undefined}>
          <PlayViewContext.Provider value={places ? playView : undefined}>
          <RevealReactionsContext.Provider value={revealing ? reactionsShown : undefined}>
          <PcSheetFrame
            key={entity.templateId}
            variant="quick"
            gmReader={!!places}
            layout="compact"
            visibleTabs={navigation ? ["play", "spells", "features", "gear"] : undefined}
            tab={tab}
            onTabChange={(next, destination) => setNav({ id: entity.instanceId, tab: next, target: destination })}
            panels={navigation ? {
              spells: <SpellsTab layout="compact" focus={target && "spellKey" in target ? target : undefined} />,
              features: <FeaturesTab layout="compact" focus={target && "featureId" in target ? target : undefined} />,
              gear: <GearTab layout="compact" />,
            } : undefined}
            turnMarks={turnMarks}
            quickVitals={boardQuickVitals(entity, binding.adapter.sheet, encounterId)}
            identitySwitch={!isGm && openable.length > 1 ? identity => (
              <SheetSwitcher openable={openable} open={entity} activeIds={activeIds} disabled={!admitted} onSwitch={onSwitch}
                tabOf={id => id === entity.instanceId ? tab : navigation?.get(id)?.tab}>{identity}</SheetSwitcher>
            ) : undefined}
            headerAction={<>
              {onUse && <Button size="sm" disabled={!binding.ready || boardOffline} onClick={() => onUse()}>Use</Button>}
              {places ? compendiumLink : playerPlaces || openable.length === 1 ?
              <button type="button" className={styles.boardLink} aria-label={`Board: close ${name} quick sheet`} onClick={onClose}>Board</button> : undefined}
            </>}
            notice={notice}
            unavailable={unavailableView}
            footer={playerPlaces ? <Link to={fullSheetUrl(entity.templateId, isGm)} className={styles.playerFullSheet} aria-label="Open in Compendium">
              Open in Compendium <span aria-hidden="true">↗</span></Link> : undefined}
          />
          </RevealReactionsContext.Provider>
          </PlayViewContext.Provider>
          </CharacterEditorContext.Provider>
        </CatalogSpellPreviews>
      </PcSheetAdapterContext.Provider>
    );
  } else if (binding.status === "unavailable") {
    body = unavailableView;
  } else if (binding.status === "error") {
    const failure = (
      <>
        <p role="alert">Could not load the character sheet{binding.error ? `: ${binding.error}` : "."}</p>
        <Button size="sm" variant="secondary" onClick={binding.retry}>{places ? "Retry sheet" : "Try again"}</Button>
      </>
    );
    body = places ? boardOnly(failure) : (
      <div className={styles.state}>
        <h2 className={styles.stateHeading} tabIndex={-1}>{name}</h2>
        {failure}
      </div>
    );
  } else {
    body = places ? boardOnly(<p role="status">Loading the character sheet…</p>) : (
      <div className={styles.state}>
        <h2 className={styles.stateHeading} tabIndex={-1}>{name}</h2>
        <p role="status">Loading the character sheet…</p>
      </div>
    );
  }

  const labels = switcherLabels(openable);
  return (
    <section
      ref={panelRef}
      className={styles.panel}
      role="dialog"
      aria-modal="false"
      aria-label={name}
      data-quick-sheet
      data-placement={places ? "inspector" : dock.placement}
      style={dock.placement === "dock"
        ? { "--quick-dock-left": `${dock.left}px`, "--quick-dock-width": `${dock.width}px` } as CSSProperties
        : undefined}
    >
      {/* 07-player-board: one row, the switcher left and Board right. Without a sheet to carry it, the toolbar stays. */}
      {!places && !(showSheet && (playerPlaces || openable.length === 1)) && <div className={styles.toolbar}>
        {openable.length > 1 && (isGm || !showSheet) ? (
          <span className={styles.switcher}>
            <label htmlFor={switcherId}>Character</label>
            <select id={switcherId} value={entity.instanceId} disabled={!admitted} onChange={event => onSwitch(Number(event.target.value))}>
              {openable.map(candidate => (
                <option key={candidate.instanceId} value={candidate.instanceId}>{labels.get(candidate.instanceId)}</option>
              ))}
            </select>
          </span>
        ) : <span className={styles.title}>My Sheet</span>}
        <button type="button" className={styles.close} aria-label={`Close ${name} quick sheet`} onClick={onClose}>
          <FiX aria-hidden="true" />
        </button>
      </div>}
      <div ref={bodyRef} className={styles.body} role={navigation ? "region" : undefined} aria-label={navigation ? "Sheet reader" : undefined}
        onScroll={event => {
          const place = navigation?.get(entity.instanceId);
          if (place && showSheet) place.offsets[tab] = event.currentTarget.scrollTop;
        }}>
        {navigation ? <BrowserActiveContext.Provider value={true}>
          <PcCatalogAdapterContext.Provider value={catalog}>{body}</PcCatalogAdapterContext.Provider>
        </BrowserActiveContext.Provider> : body}
      </div>
      {!places && !(playerPlaces && showSheet) && <div className={styles.footer}>
        <Link to={fullSheetUrl(entity.templateId, isGm)} className={styles.fullLink}>Open full sheet ↗</Link>
      </div>}
    </section>
  );
}
