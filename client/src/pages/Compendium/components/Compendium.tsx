import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Group, Panel, Separator } from "react-resizable-panels";
import { GiSparkles, GiBookshelf, GiDragonHead, GiScrollUnfurled, GiSpellBook, GiSwapBag } from "react-icons/gi";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignSwitchGuard } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import { usePlayerLayoutMode } from "src/hooks/usePlayerLayoutMode.js";
import { MY_CHARACTER_KEYS } from "../api/query/myCharacterKeys.js";
import { INVENTORY_KEYS } from "../api/query/inventoryKeys.js";
import { forgetOtherViewers } from "../api/query/itemCache.js";
import { forgetOtherPcCatalogScopes } from "../api/query/usePcCatalog.js";
import { forgetOtherSpellScopes } from "../api/query/spellCache.js";
import { forgetOtherEntityCatalogs } from "../api/query/useEntityCatalogQueries.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { EFFECT_KEYS } from "../api/query/useEffectQueries.js";
import { ITEM_KEYS, type ItemViewer } from "../api/query/itemKeys.js";
import { ReferenceVisit, type ReferenceVisitKey } from "../hooks/ReferenceVisit.js";
import { bothLeave, isFollowedRecordLink, isRecordLink, leaveThrough, useCompendiumUrl, type CompendiumSection, type LeaveGuard } from "../hooks/useCompendiumUrl.js";
import { ReaderMemory, useReaderMemory } from "../hooks/useReaderMemory.js";
import { useItemViewer } from "../hooks/useItemViewer.js";
import { BrowserActiveContext, BrowserDetailSlot, NARROW_BROWSER_QUERY } from "./browser/BrowserLayout.js";
import type { SelectVia } from "./browser/BrowserList.js";
import { CompendiumModeSwitch, type CompendiumMode } from "./CompendiumModeSwitch.js";
import { LibraryDialog } from "./library/LibraryDialog.js";
import { EntityBrowser } from "./entities/EntityBrowser.js";
import { useKeptDraftGuard, type KeptDraft } from "./pcSheet/host/keptDraft.js";
import { EffectsSection } from "./effects/EffectsSection.js";
import { ItemBrowser } from "./items/ItemBrowser.js";
import { PlayerEntities } from "./entities/PlayerEntities.js";
import { OptionsSection } from "./pcSheet/host/OptionsSection.js";
import { SpellBrowser } from "./spells/SpellBrowser.js";
import styles from "./Compendium.module.css";
import browserStyles from "./browser/Browser.module.css";

const MODES: readonly CompendiumMode[] = [
  { value: "spells", label: "Spells", hint: "Spell list and homebrew", icon: GiSpellBook, panelId: "compendium-spells-panel" },
  { value: "entities", label: "Entities", hint: "Characters, NPCs and creatures", icon: GiDragonHead, panelId: "compendium-entities-panel" },
  { value: "items", label: "Items", hint: "Equipment, magic items and homebrew", icon: GiSwapBag, panelId: "compendium-items-panel" },
  { value: "options", label: "Options", hint: "Classes, origins and features", icon: GiScrollUnfurled, panelId: "compendium-options-panel" },
  { value: "effects", label: "Effects", hint: "Ongoing effects and conditions", icon: GiSparkles, panelId: "compendium-effects-panel" },
];

const COMPENDIUM_PATH = "/compendium";

// Reference data. The page stays mounted like the others, and so do all tabs, so each keeps its
// filters and selection; sections load when first shown. Section and selection live in the URL
// (see useCompendiumUrl), which only this component reads and writes.
//
// Layout: finding things happens in the left column (mode switch, filters, list); reading takes the
// whole right side. Each browser renders its details into its section's reader through a portal
// (BrowserDetailSlot). On narrow screens there is only the column, and details open in a dialog, except
// a player's own character sheet, which fills the column.
export const Compendium: React.FC = () => {
  const location = useLocation();
  const navigationType = useNavigationType();
  const isActive = location.pathname === COMPENDIUM_PATH;
  // An open build editor with unsaved changes: leaving its entity, view or section asks first, in
  // the editor, whether by a control here or by a link or Back/Forward (see useCompendiumUrl).
  const leaveGuard = useRef<LeaveGuard | null>(null);
  const [buildGuarded, setBuildGuarded] = useState(false);
  // The browser keeps the editor's draft while no editor is mounted to ask: another page or section is
  // shown, or the sheet is loading or its read failed. A link to another entity, or a control beside
  // the sheet, asks here.
  const [keptDraft, setKeptDraft] = useState<KeptDraft | null>(null);
  const kept = useKeptDraftGuard(keptDraft);
  // The editor can mount under a control's dialog; Back then asks in that dialog, not in both.
  const mayLeaveDraft = leaveThrough(kept.asking ? undefined : leaveGuard, kept.guard);
  // The same for an effect being edited, which stays while another page is shown but goes with its section.
  const effectGuard = useRef<LeaveGuard | null>(null);
  const [effectGuarded, setEffectGuarded] = useState(false);
  // Both belong to the campaign they were typed in: switching drops them, also from another page or section.
  useCampaignSwitchGuard(keptDraft !== null || effectGuarded, bothLeave(leaveThrough(effectGuard), mayLeaveDraft));
  const {
    addressed, section, selection, edits, showSection, select, editRecord, endEdit,
    playerView, changeEntityView, sheetTab, sheetFeature, changeSheetTab,
  } = useCompendiumUrl(isActive, {
    guarded: buildGuarded, kept: keptDraft !== null, mayLeave: mayLeaveDraft,
    effect: { guarded: effectGuarded, mayLeave: leaveThrough(effectGuard) },
  });
  const entitiesActive = isActive && section === "entities";
  const readerMemory = useReaderMemory({
    key: location.key,
    action: navigationType,
    record: `${section}:${section === "entities" ? playerView : ""}:${selection[section] ?? ""}`,
    addressed,
    hasRecord: selection[section] !== null,
    linked: isRecordLink(location.search, location.state),
    followed: isFollowedRecordLink(location.search, location.state, navigationType),
    enabled: !edits[section] && !buildGuarded && !effectGuarded,
  });
  // From another section the draft stays as it is, so only a control used beside the sheet asks.
  const withdrawLeave = useRef<ReturnType<LeaveGuard>>(undefined);
  const mayLeaveSheet: LeaveGuard = (onLeave, onStay) => {
    const withdraw = leaveThrough(leaveGuard, entitiesActive ? kept.guard : undefined)(onLeave, onStay);
    withdrawLeave.current = withdraw;
    return withdraw;
  };
  // Back or Forward can leave the sheet's page or section under a control's question, which then asks about nothing.
  useEffect(() => {
    if (!entitiesActive) withdrawLeave.current?.();
  }, [entitiesActive]);
  const sheetNavigation = {
    tab: sheetTab, feature: sheetFeature, onTabChange: changeSheetTab, leaveGuard, mayLeave: mayLeaveSheet, onBuildGuardedChange: setBuildGuarded,
    onDraftKept: setKeptDraft,
  };
  const { isLoading: authLoading } = useAuth();
  // Item, spell and entity reads, My Characters and the GM's Party badges follow the campaign selected in the shell.
  const viewer = useItemViewer();
  const campaignId = viewer?.campaignId ?? null;
  // The GM's library upkeep (sources, custom lists): rare, so a dialog rather than a tab.
  const [libraryOpen, setLibraryOpen] = useState(false);
  const playerViewer = useMemo(() => viewer && viewer.campaignId !== null
    ? { ...viewer, campaignId: viewer.campaignId } : null, [viewer]);
  useViewerScope(viewer, () => {
    select("entities", null);
    select("items", null);
    select("options", null);
    select("effects", null);
  });
  const visits = useSectionVisits(isActive ? section : null, viewer !== null && !viewer.isGm);
  const isNarrow = useMediaQuery(NARROW_BROWSER_QUERY);
  // A player's own sheet fills the page up to the mobile width, wider than where the other browsers
  // turn narrow. In between, the reader is hidden rather than removed, so they keep what is in it.
  const mobileSheet = usePlayerLayoutMode() === "mobile" && playerViewer !== null && !playerViewer.isGm
    && section === "entities" && playerView === "mine";
  const [spellsReader, setSpellsReader] = useState<HTMLDivElement | null>(null);
  const [entitiesReader, setEntitiesReader] = useState<HTMLDivElement | null>(null);
  const [itemsReader, setItemsReader] = useState<HTMLDivElement | null>(null);
  const [effectsReader, setEffectsReader] = useState<HTMLDivElement | null>(null);
  const [optionsReader, setOptionsReader] = useState<HTMLDivElement | null>(null);

  // Each record pressed in turn is a step for Back. The arrow keys only pass over records, and a narrow
  // screen returns to its list by closing the record.
  const choose = (from: CompendiumSection, id: number | null, via?: SelectVia) =>
    select(from, id, { asStep: via === "pointer" && !isNarrow });

  const switchSection = (next: CompendiumSection) => {
    if (next !== section) leaveThrough(effectGuard)(() => mayLeaveSheet(() => showSection(next)));
  };

  useKeyboardShortcuts({
    id: "compendium-sections",
    title: "Compendium",
    priority: 10,
    enabled: isActive,
    shortcuts: [
      {
        id: "compendium-spells",
        bindings: [{ key: "1" }],
        label: "Switch to Spells",
        section: "view",
        action: () => { switchSection("spells"); },
      },
      {
        id: "compendium-entities",
        bindings: [{ key: "2" }],
        label: "Switch to Entities",
        section: "view",
        action: () => { switchSection("entities"); },
      },
      {
        id: "compendium-items",
        bindings: [{ key: "3" }],
        label: "Switch to Items",
        section: "view",
        action: () => { switchSection("items"); },
      },
      {
        id: "compendium-options",
        bindings: [{ key: "4" }],
        label: "Switch to Options",
        section: "view",
        action: () => { switchSection("options"); },
      },
      {
        id: "compendium-effects",
        bindings: [{ key: "5" }],
        label: "Switch to Effects",
        section: "view",
        action: () => { switchSection("effects"); },
      },
      ...(viewer?.isGm
        ? [
            {
              id: "compendium-library",
              bindings: [{ key: "l" }],
              label: "Open Library (sources & lists)",
              section: "view" as const,
              action: () => { setLibraryOpen(true); },
            },
          ]
        : []),
    ],
  });

  const page = (
    <div className={styles.compendium} data-mobile-sheet={mobileSheet || undefined}>
      {kept.question}
      {/* The same Group in both layouts, so the column (and every browser's state) never remounts. The
          library hit-tests every press on the document by position, so a hidden page's handle would catch it. */}
      <Group orientation="horizontal" className={styles.panels} disabled={!isActive || mobileSheet}>
        <Panel id="compendium-finder" defaultSize="36%" minSize="22%" maxSize={isNarrow || mobileSheet ? "100%" : "55%"} className={styles.finderPanel}>
          <div className={styles.finder}>
            <h1 className="visually-hidden">Compendium</h1>
            <div className={styles.modeRow}>
              <CompendiumModeSwitch modes={MODES} value={section} onChange={switchSection} />
              {viewer?.isGm && (
                <button
                  type="button"
                  className={`icon-button ${styles.libraryButton}`}
                  aria-label="Library: sources and custom lists"
                  aria-keyshortcuts="l"
                  title="Library: sources and custom lists (l)"
                  onClick={() => setLibraryOpen(true)}
                >
                  <GiBookshelf aria-hidden="true" />
                </button>
              )}
            </div>
            {libraryOpen && viewer?.isGm && <LibraryDialog onClose={() => setLibraryOpen(false)} />}
            <section
              id="compendium-spells-panel"
              role="tabpanel"
              aria-labelledby="compendium-spells-panel-label"
              className={styles.panel}
              hidden={section !== "spells"}
            >
              <BrowserActiveContext.Provider value={isActive && section === "spells"}>
                <BrowserDetailSlot.Provider value={isNarrow ? null : spellsReader}>
                  <ReferenceVisit.Provider value={visits.spells}>
                    <SpellBrowser
                      isActive={isActive && section === "spells"}
                      // A new spell's draft is not a selection; the previous one returns when it closes.
                      selectedId={edits.spells?.target === "new" ? null : selection.spells}
                      onSelect={(id, via) => choose("spells", id, via)}
                      editing={edits.spells}
                      onEdit={edit => editRecord("spells", edit)}
                      onEditEnd={selected => endEdit("spells", selected)}
                    />
                  </ReferenceVisit.Provider>
                </BrowserDetailSlot.Provider>
              </BrowserActiveContext.Provider>
            </section>
            <section
              id="compendium-entities-panel"
              role="tabpanel"
              aria-labelledby="compendium-entities-panel-label"
              className={styles.panel}
              hidden={section !== "entities"}
            >
              {/* Wait for the user: GMs browse the templates in the selected campaign, players their
                  characters in its party or the entities shown there. Keyed by viewer (account and
                  role); the player's browsers also by campaign, so a switch starts fresh. */}
              <BrowserActiveContext.Provider value={entitiesActive}>
                <BrowserDetailSlot.Provider value={isNarrow ? null : entitiesReader}>
                  <ReferenceVisit.Provider value={visits.entities}>
                    {authLoading || !viewer ? (
                      <p className={browserStyles.status}>Loading…</p>
                    ) : viewer.isGm ? (
                      <EntityBrowser
                        key={ITEM_KEYS.viewerSegment(viewer)}
                        viewer={viewer}
                        sheetNavigation={sheetNavigation}
                        partyCampaignId={campaignId}
                        isActive={entitiesActive}
                        // A new entity's draft is not a selection; the previous one returns when it closes.
                        selectedId={edits.entities?.target === "new" ? null : selection.entities}
                        onSelect={(id, via) => choose("entities", id, via)}
                        editing={edits.entities}
                        onEdit={edit => editRecord("entities", edit)}
                        onEditEnd={selected => endEdit("entities", selected)}
                      />
                    ) : !playerViewer ? (
                      <p className={browserStyles.status}>Choose a campaign to see your characters.</p>
                    ) : (
                      <PlayerEntities
                        key={ITEM_KEYS.viewerSegment(viewer)}
                        viewer={playerViewer}
                        view={playerView}
                        onViewChange={next => { if (next !== playerView) mayLeaveSheet(() => changeEntityView(next)); }}
                        sheetNavigation={sheetNavigation}
                        isActive={entitiesActive}
                        selectedId={selection.entities}
                        onSelect={(id, via) => choose("entities", id, via)}
                      />
                    )}
                  </ReferenceVisit.Provider>
                </BrowserDetailSlot.Provider>
              </BrowserActiveContext.Provider>
            </section>
            <section
              id="compendium-items-panel"
              role="tabpanel"
              aria-labelledby="compendium-items-panel-label"
              className={styles.panel}
              hidden={section !== "items"}
            >
              {/* Players see only the items visible in their campaign, GMs every item there: wait for
                  the user, and start fresh per viewer. A campaign switch keeps the browser (and a
                  GM's draft); its reads are keyed by campaign. */}
              <BrowserActiveContext.Provider value={isActive && section === "items"}>
                <BrowserDetailSlot.Provider value={isNarrow ? null : itemsReader}>
                  <ReferenceVisit.Provider value={visits.items}>
                    {authLoading || !viewer ? (
                      <p className={browserStyles.status}>Loading…</p>
                    ) : !viewer.isGm && campaignId === null ? (
                      <p className={browserStyles.status}>Choose a campaign to browse items.</p>
                    ) : (
                      <ItemBrowser
                        key={ITEM_KEYS.viewerSegment(viewer)}
                        viewer={viewer}
                        isActive={isActive && section === "items"}
                        // A new item's draft is not a selection; the previous one returns when it closes.
                        selectedId={edits.items?.target === "new" ? null : selection.items}
                        onSelect={(id, via) => choose("items", id, via)}
                        editing={edits.items}
                        onEdit={edit => editRecord("items", edit)}
                        onEditEnd={selected => endEdit("items", selected)}
                      />
                    )}
                  </ReferenceVisit.Provider>
                </BrowserDetailSlot.Provider>
              </BrowserActiveContext.Provider>
            </section>
            <section
              id="compendium-options-panel"
              role="tabpanel"
              aria-labelledby="compendium-options-panel-label"
              className={styles.panel}
              hidden={section !== "options"}
            >
              {isActive && section === "options" && (
                <BrowserActiveContext.Provider value={true}>
                  <BrowserDetailSlot.Provider value={isNarrow ? null : optionsReader}>
                    <ReferenceVisit.Provider value={visits.options}>
                      {authLoading || !viewer ? (
                        <p className={browserStyles.status}>Loading…</p>
                      ) : !viewer.isGm && campaignId === null ? (
                        <p className={browserStyles.status}>Choose a campaign to browse options.</p>
                      ) : (
                        <OptionsSection
                          key={ITEM_KEYS.scopeSegment(viewer)}
                          viewer={viewer}
                          selectedId={selection.options}
                          onSelect={id => choose("options", id, "pointer")}
                        />
                      )}
                    </ReferenceVisit.Provider>
                  </BrowserDetailSlot.Provider>
                </BrowserActiveContext.Provider>
              )}
            </section>
            <section
              id="compendium-effects-panel"
              role="tabpanel"
              aria-labelledby="compendium-effects-panel-label"
              className={styles.panel}
              hidden={section !== "effects"}
            >
              <BrowserActiveContext.Provider value={isActive && section === "effects"}>
                <BrowserDetailSlot.Provider value={isNarrow ? null : effectsReader}>
                  {authLoading || !viewer ? (
                    <p className={browserStyles.status}>Loading…</p>
                  ) : (
                    <EffectsSection
                      key={ITEM_KEYS.scopeSegment(viewer)}
                      viewer={viewer}
                      isSection={section === "effects"}
                      isActive={isActive}
                      selectedId={selection.effects}
                      onSelect={(id, via) => choose("effects", id, via)}
                      leaveGuard={effectGuard}
                      onGuardedChange={setEffectGuarded}
                    />
                  )}
                </BrowserDetailSlot.Provider>
              </BrowserActiveContext.Provider>
            </section>
          </div>
        </Panel>
        {!isNarrow && (
          <>
            <Separator className={styles.resizeHandle} />
            <Panel id="compendium-reader" defaultSize="64%" minSize="40%" className={styles.readerPanel}>
              <div ref={setSpellsReader} className={styles.reader} hidden={section !== "spells"} />
              <div ref={setEntitiesReader} className={styles.reader} hidden={section !== "entities"} />
              <div ref={setItemsReader} className={styles.reader} hidden={section !== "items"} />
              <div ref={setEffectsReader} className={styles.reader} hidden={section !== "effects"} />
              <div ref={setOptionsReader} className={styles.reader} hidden={section !== "options"} />
            </Panel>
          </>
        )}
      </Group>
    </div>
  );
  return <ReaderMemory.Provider value={readerMemory}>{page}</ReaderMemory.Provider>;
};

const initialVisits = { spells: 0, entities: 0, items: 0, options: 0, effects: 0 } as const;

/** Give each player tab visit a fresh key in the render that shows it. Tabs share the spell index. */
function useSectionVisits(shown: CompendiumSection | null, counts: boolean): Readonly<Record<CompendiumSection, ReferenceVisitKey>> {
  const instance = useId();
  const [visits, setVisits] = useState<Record<CompendiumSection, number>>(initialVisits);
  const [lastShown, setLastShown] = useState<CompendiumSection | null>(null);
  const playerTab = counts ? shown : null;
  if (playerTab !== lastShown) {
    setLastShown(playerTab);
    if (playerTab !== null) {
      setVisits(current => ({ ...current, [playerTab]: Math.max(...Object.values(current)) + 1 }));
    }
  }
  if (!counts) return initialVisits;
  // The query client can outlive this Compendium when the player signs out and back in.
  const key = (tab: CompendiumSection): ReferenceVisitKey => visits[tab] ? `${instance}:${visits[tab]}` : 0;
  return { spells: key("spells"), entities: key("entities"), items: key("items"), options: key("options"), effects: key("effects") };
}

/**
 * When a different account signs in while the page stays mounted, or the account's role changes:
 * clear the entity and item selections (they belonged to the previous viewer) and drop other
 * accounts' cached character sheets and other viewers' inventories and item entries.
 * Signing in for the first time keeps a selection that came from the URL.
 * A campaign switch keeps the selections and drops the other campaigns' item entries, so a return
 * reads that campaign's visibility again.
 */
function useViewerScope(viewer: ItemViewer | null, clearSelection: () => void) {
  const queryClient = useQueryClient();
  const scope = viewer ? ITEM_KEYS.viewerSegment(viewer) : null;
  const [seenScope, setSeenScope] = useState(scope);
  if (scope !== null && scope !== seenScope) {
    setSeenScope(scope);
    if (seenScope !== null) clearSelection();
  }

  const userId = viewer?.userId ?? null;
  const isGm = viewer?.isGm ?? false;
  const campaignId = viewer?.campaignId ?? null;
  useEffect(() => {
    if (userId === null) return;
    queryClient.removeQueries({
      queryKey: MY_CHARACTER_KEYS.all,
      predicate: query => query.queryKey[MY_CHARACTER_KEYS.all.length] !== userId,
    });
    // Return to a campaign with a fresh projection of its inventory links.
    const segment = ITEM_KEYS.viewerSegment({ userId, isGm });
    queryClient.removeQueries({
      queryKey: INVENTORY_KEYS.all,
      predicate: query => query.queryKey[INVENTORY_KEYS.all.length] !== segment
        || INVENTORY_KEYS.campaignOf(query.queryKey) !== campaignId,
    });
    queryClient.removeQueries({
      queryKey: EFFECT_KEYS.all,
      predicate: query => query.queryKey[EFFECT_KEYS.all.length] !== ITEM_KEYS.scopeSegment({ userId, isGm, campaignId }),
    });
    forgetOtherViewers(queryClient, { userId, isGm, campaignId });
    forgetOtherPcCatalogScopes(queryClient, { userId, isGm, campaignId });
    forgetOtherSpellScopes(queryClient, { userId, isGm, campaignId });
    forgetOtherEntityCatalogs(queryClient, { userId, isGm, campaignId });
    // A GM's entity lists are per campaign; only another account's are dropped.
    queryClient.removeQueries({
      queryKey: ENTITY_KEYS.summaryLists(),
      predicate: query => !String(query.queryKey[ENTITY_KEYS.summaryLists().length]).startsWith(`${segment}@`),
    });
  }, [queryClient, userId, isGm, campaignId]);
}
