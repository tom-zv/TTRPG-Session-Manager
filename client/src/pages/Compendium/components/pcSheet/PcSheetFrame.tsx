import { SpeedValue } from "src/pages/Compendium/components/ArmorCard/SpeedValue.js";
import { GmReaderContext, PlayerReaderContext } from "./ui/gmReader.js";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { GiCampfire } from "react-icons/gi";
import { LuCoffee } from "react-icons/lu";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { StatCard } from "shared/domain/dnd5e/armorClass.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { BrowserActiveContext } from "../browser/BrowserLayout.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, isBound, PC_SHEET_TABS, usePcSheetAdapter, type PcSheetTab, type PcSheetTabChange } from "./adapter.js";
import { CommandNote } from "./CommandNote.js";
import { PlayTab, type PlayDisclosures } from "./play/PlayTab.js";
import { healthBand, InspirationToggle, StatusChips } from "./play/VitalsStrip.js";
import { ArmorValue } from "../ArmorCard/ArmorCard.js";
import { FullHp } from "../ArmorCard/HpCard.js";
import { ShieldPick } from "./play/ShieldPick.js";
import { RestDialog } from "./rest/RestDialog.js";
import { StoryTab } from "./story/StoryTab.js";
import { PcCommandScope, PcSheetStatusContext, useCommand, usePcCommandGate, type PcSheetStatus } from "./useCommand.js";
import { PcSheetContainerContext, usePcSheetContainer } from "./play/SheetPreview.js";
import { usePcSheetLayout, type PcSheetLayout } from "./usePcSheetLayout.js";
import styles from "./PcSheetFrame.module.css";

/** Board-supplied vitals for the encounter quick header (surfaces U7). Read-only here. */
export type PcQuickVitals = {
  currentHp: number;
  /** The maximum in use. */
  fullHp: number;
  hpCard?: StatCard;
  tempHp: number;
  ac: number;
  /** What it is made of. */
  armorCard?: StatCard;
  speeds?: PcSheet["calculated"]["speeds"];
  speedCard?: PcSheet["calculated"]["speedCard"];
  conditions: string[];
  exhaustion: number;
  concentrating: boolean;
  deathSaves?: Pick<DnD5eEntityState, "deathSaveSuccesses" | "deathSaveFailures" | "stable">;
  /** In the encounter's Grave: the quick header says so. */
  inGrave?: boolean;
  /** The public name the board shows, when it differs from the sheet's own. */
  displayName?: string;
};

export type PcSheetFrameProps = {
  /** Fixes the layout; otherwise it follows the frame's own width. Quick defaults to `compact`. */
  layout?: PcSheetLayout;
  /** Fills its host container edge-to-edge (Compendium desktop reader) without outer card chrome. */
  flush?: boolean;
  tab: PcSheetTab;
  onTabChange: PcSheetTabChange;
  /** Step 09 panels. A missing panel renders "Not available here". */
  panels?: { spells?: ReactNode; features?: ReactNode; gear?: ReactNode };
  /** Host control beside the name, e.g. GM actions. */
  headerAction?: ReactNode;
  /** Host notice under the header, e.g. a load error or stale warning. */
  notice?: ReactNode;
  /** Host content after the open tab, at the end of the reading page. */
  footer?: ReactNode;
  variant?: "full" | "quick";
  /** The GM's encounter reader: compact Play with sticky saves and typed pool amounts. */
  gmReader?: boolean;
  /**
   * The tabs offered, in this order; all of them when omitted or empty. A `tab` outside the list shows
   * the first one. A quick sheet has tabs only when this is given, and is Play alone without it.
   */
  visibleTabs?: readonly PcSheetTab[];
  quickVitals?: PcQuickVitals;
  /** The board's line of what the turn has left, in a running fight. */
  turnMarks?: ReactNode;
  /** Quick player header: wraps the name and vitals, so a host can make them the character switch. */
  identitySwitch?: (identity: ReactNode) => ReactNode;
  /** The bound encounter's name when the binding is visible to this viewer ("Live in …"). */
  liveEncounterName?: string;
  /** Replaces the whole frame after a command returns `unavailable`. */
  unavailable?: ReactNode;
};

const TAB_LABELS: Record<PcSheetTab, string> = { play: "Play", spells: "Spells", features: "Features", gear: "Gear", story: "Story" };

type FrameState = { get: (key: string) => unknown; set: (key: string, value: unknown) => void };
const PcSheetFrameStateContext = createContext<FrameState | null>(null);

/**
 * Per-tab UI state (search, filters, disclosures) held by the frame for the life of the sheet, so
 * switching tabs does not reset it. Falls back to local state outside a frame.
 */
export function usePcSheetFrameState<T>(key: string, initial: T): [T, (value: T) => void] {
  const frame = useContext(PcSheetFrameStateContext);
  const [local, setLocal] = useState(initial);
  if (!frame) return [local, setLocal];
  const stored = frame.get(key);
  return [stored === undefined ? initial : stored as T, value => frame.set(key, value)];
}

function useFrameState(): FrameState {
  const [store, setStore] = useState<Record<string, unknown>>({});
  return useMemo(() => ({
    get: key => store[key],
    set: (key, value) => setStore(current => ({ ...current, [key]: value })),
  }), [store]);
}

const formatXp = (xp: number) => `${xp.toLocaleString("en-US")} XP`;

function classNames(sheet: PcSheet): string {
  return sheet.build.classes
    .map(entry => [entry.subclass?.name, entry.origin.name, entry.level].filter(Boolean).join(" "))
    .join(" / ");
}

function bindingText(sheet: PcSheet, liveEncounterName?: string): string | undefined {
  const authority = sheet.context.authority;
  if (authority.kind === "persistent") return undefined;
  if (authority.kind === "other-scope") return "In combat";
  return `Live in ${liveEncounterName ?? "an encounter"}`;
}

function Portrait({ name, imageUrl, size }: { name: string; imageUrl?: string | null; size: "brief" | "quick" }) {
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = !!imageUrl && failed !== imageUrl;
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase() ?? "").join("") || "?";
  return (
    <span className={styles.portrait} data-size={size} aria-hidden="true">
      {showImage
        ? <img src={imageUrl} alt="" loading="lazy" onError={() => setFailed(imageUrl)} />
        : <span className={styles.monogram}>{initials}</span>}
    </span>
  );
}

/** The XP chip in the identity line; when the viewer may set XP it opens a small anchored editor. */
function XpChip() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const inputId = useId();
  const popoverId = useId();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  // Each open editor is one session. A save that resolves after its session closed still updates the
  // sheet through the command, but must not close a newer session or pull focus back to the chip (03-R1).
  const sessionRef = useRef(0);
  const open = draft !== null;
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);
  if (sheet.build.advancement !== "xp") return null;
  const xp = formatXp(sheet.play.xp);
  if (!canRun(context, "setXp")) return <span className={styles.xpChip}>{xp}</span>;

  const close = (returnFocus: boolean) => {
    sessionRef.current += 1;
    command.dismiss();
    setDraft(null);
    if (returnFocus) anchorRef.current?.focus();
  };
  const value = Number(draft);
  const valid = draft !== null && draft.trim() !== "" && Number.isSafeInteger(value) && value >= 0 && value <= PC_LIMITS.amount;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`${styles.xpChip} ${styles.xpButton}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`Experience ${xp}. Edit experience points`}
        onClick={() => {
          if (open) return close(false);
          sessionRef.current += 1;
          setDraft(String(sheet.play.xp));
        }}
      >
        {xp}
      </button>
      {open && (
        <Popover id={popoverId} label="Edit experience points" anchorRef={anchorRef} className={styles.xpPopover} onClose={() => close(false)}>
          <form
            className={styles.xpForm}
            onSubmit={async event => {
              event.preventDefault();
              if (!valid) return;
              const session = sessionRef.current;
              const outcome = await command.submit(
                { kind: "setXp", xp: value, expected: { play: sheet.revisions.play } },
                { describe: next => `Experience: ${formatXp(next.play.xp)}.`, current: next => `Experience: ${formatXp(next.play.xp)}.` },
              );
              if (outcome?.kind === "ok" && sessionRef.current === session) close(true);
            }}
          >
            <label htmlFor={inputId}>Experience points</label>
            <input
              ref={inputRef}
              id={inputId}
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={draft}
              onChange={event => setDraft(event.target.value)}
            />
            <div className={styles.popoverActions}>
              <Button size="sm" variant="ghost" onClick={() => close(true)}>Cancel</Button>
              <Button size="sm" type="submit" variant="primary" disabled={!valid || command.locked} loading={command.pending}>Save XP</Button>
            </div>
            <CommandNote command={command} />
          </form>
        </Popover>
      )}
    </>
  );
}

function IdentityLine({ sheet }: { sheet: PcSheet }) {
  const { build, calculated } = sheet;
  // The lineage held as the feature a species' lineage choice gave (P5-U5), or the one named at Origin for a species without that choice.
  const lineage = build.features.find(feature => feature.id === sheet.lineageFeatureId)?.name ?? build.lineage;
  const parts = [classNames(sheet), lineage ?? build.species?.name, build.background?.name].filter(Boolean);
  return (
    <p className={styles.identity}>
      {build.classes.length > 0 && calculated.level > 0 && <span className={styles.level}>Level {calculated.level}</span>}
      {build.advancement === "xp" && <span className={styles.identityPart}><XpChip /></span>}
      {parts.map(part => <span key={part} className={styles.identityPart}>{part}</span>)}
    </p>
  );
}

/**
 * The full sheet's header bar: portrait, name and identity line, then the host's actions on the right.
 * The Build view draws it too, so the character stays in sight there (`nameAside` holds its chips).
 */
export function SheetHeaderBar({ nameAside, actions, children }: { nameAside?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  const { sheet } = usePcSheetAdapter();
  const { entity } = sheet;
  const name = <h2 className={styles.name}>{entity.name}</h2>;
  return (
    <header className={styles.header}>
      <div className={styles.headerBar}>
        <div className={styles.hero}>
          <Portrait name={entity.name} imageUrl={entity.imageUrl} size="brief" />
          <div className={styles.heroText}>
            {nameAside ? <div className={styles.nameRow}>{name}{nameAside}</div> : name}
            <IdentityLine sheet={sheet} />
          </div>
        </div>
        <div className={styles.headerActions}>{actions}</div>
      </div>
      {children}
    </header>
  );
}

function FullHeader({ headerAction, liveEncounterName }: Pick<PcSheetFrameProps, "headerAction" | "liveEncounterName">) {
  const { sheet, context } = usePcSheetAdapter();
  const [rest, setRest] = useState<"short" | "long" | null>(null);
  const shortRef = useRef<HTMLButtonElement>(null);
  const longRef = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  const bound = isBound(context);
  const binding = bindingText(sheet, liveEncounterName);
  const canRest = !bound && canRun(context, "rest");
  const restReason = bound
    ? `Rests are unavailable while the encounter controls hit points (${binding}).`
    : !canRest ? "You cannot record rests for this character." : undefined;

  return (
    <SheetHeaderBar
      actions={<>
        {binding && <Badge tone="warning">{binding}</Badge>}
        <div className={styles.rests}>
          <Button ref={shortRef} size="sm" variant="ghost" icon={<LuCoffee aria-hidden="true" />} disabled={!canRest} aria-describedby={restReason ? reasonId : undefined} onClick={() => setRest("short")}>
            Short rest
          </Button>
          <Button ref={longRef} size="sm" variant="ghost" icon={<GiCampfire aria-hidden="true" />} disabled={!canRest} aria-describedby={restReason ? reasonId : undefined} onClick={() => setRest("long")}>
            Long rest
          </Button>
        </div>
        {headerAction}
      </>}
    >
      {restReason && <p id={reasonId} className={styles.reason}>{restReason}</p>}
      <RestDialog kind={rest} onClose={() => setRest(null)} returnFocusRef={rest === "long" ? longRef : shortRef} />
    </SheetHeaderBar>
  );
}

/** The board's number with its reasons. A shield can go on and off here, since these sheets show no vitals of their own. */
function QuickArmor({ vitals: { ac, armorCard } }: { vitals: PcQuickVitals }) {
  return <ArmorValue ac={ac} card={armorCard} shield={armorCard?.shield && <ShieldPick shield={armorCard.shield} />} />;
}

function QuickHeader({ quickVitals, turnMarks, headerAction, identitySwitch }: { quickVitals?: PcQuickVitals; turnMarks?: ReactNode; headerAction?: ReactNode; identitySwitch?: (identity: ReactNode) => ReactNode }) {
  const { sheet } = usePcSheetAdapter();
  const gm = useContext(GmReaderContext);
  const authority = sheet.context.authority;
  const combat = authority.kind === "live" ? authority.combat : undefined;
  const vitals: PcQuickVitals = quickVitals ?? {
    currentHp: sheet.vitals.currentHp, fullHp: sheet.vitals.fullHp, hpCard: sheet.vitals.hpCard, tempHp: sheet.vitals.tempHp, ac: sheet.calculated.ac.total, armorCard: sheet.calculated.ac.card,
    speeds: sheet.calculated.speeds, speedCard: sheet.calculated.speedCard,
    conditions: [...sheet.vitals.conditions.map(entry => entry.name), ...(combat?.conditions ?? []).map(entry => entry.name)],
    exhaustion: sheet.vitals.exhaustion,
    concentrating: combat?.isConcentrating ?? false,
    deathSaves: combat,
  };
  if (gm) {
    // The GM reads beside the board: the title, then one line of AC, HP with temp and Speed. HP changes on the board.
    return (
      <header className={styles.header}>
        <div className={styles.hero}>
          <Portrait name={sheet.entity.name} imageUrl={sheet.entity.imageUrl} size="quick" />
          <h2 className={styles.name} tabIndex={-1}>{sheet.entity.name}</h2>
          <span className={styles.gmClass}>{classNames(sheet)}</span>
          {headerAction}
        </div>
        <p className={styles.gmLine} data-health={healthBand(vitals.currentHp, vitals.fullHp)}>
          <span>AC <b><QuickArmor vitals={vitals} /></b></span>
          <span>HP <b>{vitals.currentHp} / <FullHp fullHp={vitals.fullHp} card={vitals.hpCard} /></b>{vitals.tempHp > 0 && <em> +{vitals.tempHp} temp</em>}</span>
          <span>Speed <b><SpeedValue compact speeds={vitals.speeds ?? sheet.calculated.speeds} card={vitals.speedCard ?? sheet.calculated.speedCard} /></b></span>
        </p>
        {turnMarks}
        <div className={styles.statusRow}>
          <InspirationToggle />
          <StatusChips sheet={sheet} quick={vitals} />
        </div>
      </header>
    );
  }
  return (
    <>
    <header className={styles.playerHeader}>
      {(identitySwitch ?? ((identity: ReactNode) => <div>{identity}</div>))(<>
        <h2 tabIndex={-1}>{vitals.displayName ?? sheet.entity.name}{vitals.inGrave && " · Grave"}</h2>
        <span>HP <strong>{vitals.currentHp} / <FullHp fullHp={vitals.fullHp} card={vitals.hpCard} /></strong>{vitals.tempHp > 0 && ` (+${vitals.tempHp} temp)`} · AC <QuickArmor vitals={vitals} /> · Speed <SpeedValue compact speeds={vitals.speeds ?? sheet.calculated.speeds} card={vitals.speedCard ?? sheet.calculated.speedCard} /></span>
      </>)}
      <span className={styles.boardHint}>Change HP on the board.</span>
      {headerAction}
    </header>
    </>
  );
}

/** The player quick sheet's conditions and Inspiration: below the pinned tabs, so they scroll away with the sheet. */
function PlayerStatus({ quickVitals, turnMarks }: { quickVitals?: PcQuickVitals; turnMarks?: ReactNode }) {
  const { sheet } = usePcSheetAdapter();
  const combat = sheet.context.authority.kind === "live" ? sheet.context.authority.combat : undefined;
  const vitals = quickVitals ?? {
    currentHp: sheet.vitals.currentHp, fullHp: sheet.vitals.fullHp, hpCard: sheet.vitals.hpCard, tempHp: sheet.vitals.tempHp, ac: sheet.calculated.ac.total, armorCard: sheet.calculated.ac.card,
    speeds: sheet.calculated.speeds, speedCard: sheet.calculated.speedCard,
    conditions: [...sheet.vitals.conditions.map(entry => entry.name), ...(combat?.conditions ?? []).map(entry => entry.name)],
    exhaustion: sheet.vitals.exhaustion,
    concentrating: combat?.isConcentrating ?? false,
    deathSaves: combat,
  };
  return (
    <div className={styles.playerStatus}>
      {turnMarks}
      <StatusChips sheet={sheet} quick={vitals} />
      <InspirationToggle short />
    </div>
  );
}

/**
 * Shown while a command on this sheet may or may not have been applied (a failed transport). Every
 * write stays disabled until the refresh succeeds, wherever the failing control was (06-R1).
 */
function ReconcileNotice() {
  const adapter = usePcSheetAdapter();
  const [gate, state] = usePcCommandGate();
  if (!state.unconfirmed) return null;
  return (
    <div className={styles.reconcile} role="alert">
      <p>
        {state.refreshFailed
          ? "Still unable to reach the server. Refresh before making another change."
          : "A change could not be confirmed. Refresh the sheet before making another change."}
      </p>
      <Button size="sm" variant="secondary" loading={state.refreshing} onClick={() => void gate.reconcile(adapter.refresh)}>
        Refresh sheet
      </Button>
    </div>
  );
}

/** What a pane must have below the pinned rows for them to stay, in pixels. */
const LEAST_READING_ROOM = 120;

/** Header, rests, tablist and tab panels for every sheet host (surfaces U3). */
export function PcSheetFrame({
  layout: layoutOverride, flush = false, tab, onTabChange, panels = {}, headerAction, notice, variant = "full", gmReader = false, visibleTabs, quickVitals, turnMarks, identitySwitch, liveEncounterName, unavailable, footer,
}: PcSheetFrameProps) {
  const rootRef = useRef<HTMLElement>(null);
  const layout = usePcSheetLayout(rootRef, variant === "quick" ? layoutOverride ?? "compact" : layoutOverride);
  const container = usePcSheetContainer(rootRef);
  // The player quick sheet pins its header and tabs; what sticks or takes focus below them needs their heights.
  useLayoutEffect(() => {
    const article = rootRef.current;
    const header = article?.querySelector(":scope > header");
    if (!article || !header || variant !== "quick" || gmReader || typeof ResizeObserver === "undefined") return;
    const tabs = article.querySelector(':scope > [role="tablist"]');
    const line = article.querySelector(":scope > [data-pinned-notice]");
    const pane = article.parentElement;
    const publish = () => {
      const own = header.getBoundingClientRect().height, both = own + (tabs?.getBoundingClientRect().height ?? 0);
      // In a pane that the lines above it left little of, they scroll away as on a turned phone.
      const tight = !!pane?.clientHeight && pane.clientHeight < both + LEAST_READING_ROOM;
      article.toggleAttribute("data-tight", tight);
      const [height, rows] = tight ? [0, 0] : [own, both];
      article.style.setProperty("--pc-sheet-header", `${height}px`);
      article.style.setProperty("--pc-sheet-rows", `${rows}px`);
      article.style.setProperty("--pc-sheet-pinned", `${rows + (line?.getBoundingClientRect().height ?? 0)}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(header);
    if (tabs) observer.observe(tabs);
    if (line) observer.observe(line);
    if (pane) observer.observe(pane);
    return () => observer.disconnect();
  });
  const { sheet } = usePcSheetAdapter();
  const baseId = useId();
  const tabRefs = useRef<Partial<Record<PcSheetTab, HTMLButtonElement | null>>>({});
  const [announcement, setAnnouncement] = useState("");
  const [isUnavailable, setUnavailable] = useState(false);
  const frameState = useFrameState();
  const [disclosures, setDisclosures] = useState<PlayDisclosures>({ skills: false, features: false });

  const announceTimer = useRef<number | undefined>(undefined);
  const announce = useCallback((message: string) => {
    // Clearing first makes a repeated message announce again.
    setAnnouncement("");
    window.clearTimeout(announceTimer.current);
    announceTimer.current = window.setTimeout(() => setAnnouncement(message), 50);
  }, []);
  // A frame that unmounts within the delay must not set state afterwards.
  useEffect(() => () => window.clearTimeout(announceTimer.current), []);
  const status = useMemo<PcSheetStatus>(() => ({ announce, unavailable: () => setUnavailable(true) }), [announce]);
  const isBrowserActive = useContext(BrowserActiveContext);
  const quick = variant === "quick";
  const tabs = visibleTabs?.length ? visibleTabs : PC_SHEET_TABS;
  const tabbed = !quick || Boolean(visibleTabs?.length);
  const activeTab = tabs.includes(tab) ? tab : tabs[0];
  const stepTab = (step: number) => tabs[(tabs.indexOf(activeTab) + step + tabs.length) % tabs.length];

  useKeyboardShortcuts({
    id: `pc-sheet-tabs-${baseId}`,
    title: "Character Sheet",
    priority: 12,
    enabled: tabbed && isBrowserActive && !isUnavailable,
    shortcuts: [
      {
        id: "pc-sheet-prev-tab",
        bindings: [{ key: "," }],
        label: "Previous sheet tab",
        section: "view",
        action: () => { onTabChange(stepTab(-1)); },
      },
      {
        id: "pc-sheet-next-tab",
        bindings: [{ key: "." }],
        label: "Next sheet tab",
        section: "view",
        action: () => { onTabChange(stepTab(1)); },
      },
    ],
  });

  if (isUnavailable) {
    return <>{unavailable ?? <EmptyState compact headingLevel={3} title="This character is no longer available" />}</>;
  }

  const selectTab = (next: PcSheetTab) => {
    onTabChange(next);
    const button = tabRefs.current[next];
    button?.focus();
    button?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const target = {
      ArrowRight: stepTab(1),
      ArrowLeft: stepTab(-1),
      Home: tabs[0],
      End: tabs[tabs.length - 1],
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    selectTab(target);
  };
  const panelFor = (current: PcSheetTab): ReactNode => {
    switch (current) {
      case "play":
        return (
          <PlayTab layout={layout} variant={variant} onTabChange={onTabChange} disclosures={disclosures} onDisclosuresChange={setDisclosures} />
        );
      case "story":
        return <StoryTab />;
      default:
        return panels[current] ?? <p className={styles.unavailablePanel}>Not available here.</p>;
    }
  };

  const playerReader = quick && !gmReader;
  return (
    <GmReaderContext.Provider value={gmReader}>
    <PlayerReaderContext.Provider value={playerReader}>
    <PcSheetStatusContext.Provider value={status}>
      <PcCommandScope>
        <PcSheetContainerContext.Provider value={container}>
          <PcSheetFrameStateContext.Provider value={frameState}>
            <article ref={rootRef} className={styles.sheet} data-layout={layout} data-quick={variant === "quick" || undefined} data-flush={flush || undefined} data-gm-reader={gmReader || undefined} data-player-reader={playerReader || undefined} aria-label={`${(!gmReader && quickVitals?.displayName) || sheet.entity.name} character sheet`}>
              {quick ? <QuickHeader quickVitals={quickVitals} turnMarks={turnMarks} headerAction={headerAction} identitySwitch={identitySwitch} /> : <FullHeader headerAction={headerAction} liveEncounterName={liveEncounterName} />}
              {notice && !playerReader && <div className={styles.notice}>{notice}</div>}
              <ReconcileNotice />
              {!tabbed ? (
                <>
                  {notice && playerReader && <div className={styles.playerNotice} data-pinned-notice>{notice}</div>}
                  {playerReader && <PlayerStatus quickVitals={quickVitals} turnMarks={turnMarks} />}
                  <div className={styles.panel}>{panelFor("play")}</div>
                </>
              ) : (
                <>
                  <div className={styles.tablist} role="tablist" aria-label="Character sheet sections">
                    {tabs.map(current => (
                      <button
                        key={current}
                        ref={element => {
                          tabRefs.current[current] = element;
                        }}
                        id={`${baseId}-tab-${current}`}
                        type="button"
                        role="tab"
                        className={styles.tab}
                        aria-selected={activeTab === current}
                        aria-controls={`${baseId}-panel-${current}`}
                        tabIndex={activeTab === current ? 0 : -1}
                        onClick={() => onTabChange(current)}
                        onKeyDown={onTabKeyDown}
                      >
                        {TAB_LABELS[current]}
                      </button>
                    ))}
                  </div>
                  {notice && playerReader && <div className={styles.playerNotice} data-pinned-notice>{notice}</div>}
                  {playerReader && <PlayerStatus quickVitals={quickVitals} turnMarks={turnMarks} />}
                  <div
                    id={`${baseId}-panel-${activeTab}`}
                    role="tabpanel"
                    aria-labelledby={`${baseId}-tab-${activeTab}`}
                    className={styles.panel}
                  >
                    {panelFor(activeTab)}
                  </div>
                </>
              )}
              {footer}
              <div role="status" aria-live="polite" className="visually-hidden">{announcement}</div>
            </article>
          </PcSheetFrameStateContext.Provider>
        </PcSheetContainerContext.Provider>
      </PcCommandScope>
    </PcSheetStatusContext.Provider>
    </PlayerReaderContext.Provider>
    </GmReaderContext.Provider>
  );
}
