import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, isBound, PC_SHEET_TABS, usePcSheetAdapter, type PcSheetTab, type PcSheetTabChange } from "./adapter.js";
import { CommandNote } from "./CommandNote.js";
import { formatModifier } from "./play/AbilitiesAndSkills.js";
import { PlayTab, type PlayDisclosures } from "./play/PlayTab.js";
import { VitalsPopover } from "./play/VitalsForm.js";
import { RestDialog } from "./rest/RestDialog.js";
import { StoryTab } from "./story/StoryTab.js";
import { PcCommandScope, PcSheetStatusContext, useCommand, usePcCommandGate, type PcSheetStatus } from "./useCommand.js";
import { PcSheetContainerContext, usePcSheetContainer } from "./play/SheetPreview.js";
import { usePcSheetLayout, type PcSheetLayout } from "./usePcSheetLayout.js";
import styles from "./PcSheetFrame.module.css";

/** Board-supplied vitals for the encounter quick header (surfaces U7). Read-only here. */
export type PcQuickVitals = {
  currentHp: number;
  maxHp: number;
  tempHp: number;
  ac: number;
  conditions: string[];
  exhaustion: number;
  concentrating: boolean;
  reactionUsed: boolean;
  deathSaves?: { successes: number; failures: number };
};

export type PcSheetFrameProps = {
  /** Fixes the layout; otherwise it follows the frame's own width. Quick defaults to `compact`. */
  layout?: PcSheetLayout;
  tab: PcSheetTab;
  onTabChange: PcSheetTabChange;
  /** Step 09 panels. A missing panel renders "Not available here". */
  panels?: { spells?: ReactNode; features?: ReactNode; gear?: ReactNode };
  /** Host control beside the name, e.g. GM actions. */
  headerAction?: ReactNode;
  /** Host notice under the header, e.g. a load error or stale warning. */
  notice?: ReactNode;
  variant?: "full" | "quick";
  quickVitals?: PcQuickVitals;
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

const hpLabel = (current: number, max: number, temp: number) => `${current} / ${max}${temp > 0 ? ` +${temp} temp` : ""}`;

const formatXp = (xp: number) => `${xp.toLocaleString("en-US")} XP`;

function classNames(sheet: PcSheet): string {
  return sheet.build.classes
    .map(entry => [entry.subclass?.name, entry.origin.name, entry.level].filter(Boolean).join(" "))
    .join(" / ");
}

function acLabel(sheet: PcSheet): string {
  const { ac } = sheet.calculated;
  if (ac.manual !== undefined) return "Manual";
  return ac.options.find(option => option.id === ac.selectedId)?.label ?? "Unarmored";
}

function bindingText(sheet: PcSheet, liveEncounterName?: string): string | undefined {
  const authority = sheet.context.authority;
  if (authority.kind === "persistent") return undefined;
  if (authority.kind === "other-scope") return "In combat";
  return `Live in ${liveEncounterName ?? "an encounter"}`;
}

/** Health band for the HP bar: above half, half to a quarter, a quarter or less. */
function healthBand(current: number, max: number): "healthy" | "wounded" | "critical" {
  if (max <= 0) return "healthy";
  const ratio = current / max;
  if (ratio > 0.5) return "healthy";
  return ratio > 0.25 ? "wounded" : "critical";
}

function Portrait({ name, imageUrl, size }: { name: string; imageUrl?: string | null; size: "full" | "quick" }) {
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

/** Current / max with a color-coded bar. The bar is decorative: the numbers carry the value. */
function HpDisplay({ current, max, temp }: { current: number; max: number; temp: number }) {
  const percent = max > 0 ? Math.max(0, Math.min(100, (current / max) * 100)) : 0;
  return (
    <>
      <span className={styles.hpNumbers}>
        <span className={styles.hpValue}>{current} / {max}</span>
        {temp > 0 && <span className={styles.hpTemp}> +{temp} temp</span>}
      </span>
      <span className={styles.hpBar} aria-hidden="true">
        <span className={styles.hpFill} style={{ width: `${percent}%` }} />
      </span>
    </>
  );
}

function StatusChips({ sheet, quick }: { sheet: PcSheet; quick?: PcQuickVitals }) {
  const authority = sheet.context.authority;
  const combat = authority.kind === "live" ? authority.combat : undefined;
  const chips: string[] = [];
  if (quick) {
    if (quick.exhaustion > 0) chips.push(`Exhaustion ${quick.exhaustion}`);
    chips.push(...quick.conditions);
    if (quick.concentrating) chips.push("Concentrating");
    if (quick.reactionUsed) chips.push("Reaction used");
    if (quick.deathSaves && (quick.currentHp === 0 || quick.deathSaves.successes + quick.deathSaves.failures > 0)) {
      chips.push(`Death saves ${quick.deathSaves.successes}✓ ${quick.deathSaves.failures}✗`);
    }
  } else {
    if (sheet.vitals.exhaustion > 0) chips.push(`Exhaustion ${sheet.vitals.exhaustion}`);
    chips.push(...sheet.vitals.conditions.map(condition => condition.name));
    if (combat) {
      chips.push(...(combat.conditions ?? []).map(condition => condition.name));
      if (combat.isConcentrating) chips.push("Concentrating");
      if (combat.reactionUsed) chips.push("Reaction used");
      if (sheet.vitals.currentHp === 0 || combat.deathSaveSuccesses + combat.deathSaveFailures > 0) {
        chips.push(`Death saves ${combat.deathSaveSuccesses} successes, ${combat.deathSaveFailures} failures`);
      }
    }
  }
  if (chips.length === 0) return null;
  return (
    <ul className={styles.chips} aria-label="Status">
      {chips.map((chip, index) => <li key={`${chip}-${index}`} className={styles.chip}>{chip}</li>)}
    </ul>
  );
}

function InspirationToggle() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const inspired = sheet.play.inspired;
  return (
    <span className={styles.control}>
      <button
        type="button"
        className={styles.inspiration}
        aria-pressed={inspired}
        aria-busy={command.pending || undefined}
        disabled={!canRun(context, "setInspiration") || command.locked}
        onClick={() => void command.submit(
          { kind: "setInspiration", inspired: !inspired, expected: { play: sheet.revisions.play } },
          {
            describe: next => next.play.inspired ? "Heroic Inspiration gained." : "Heroic Inspiration spent.",
            current: next => next.play.inspired ? "You have Heroic Inspiration." : "You do not have Heroic Inspiration.",
          },
        )}
      >
        <span className={styles.inspirationStar} aria-hidden="true">★</span> Heroic Inspiration
      </button>
      <CommandNote command={command} />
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
  const parts = [classNames(sheet), build.lineage ?? build.species?.name, build.background?.name].filter(Boolean);
  return (
    <p className={styles.identity}>
      {calculated.level > 0 && <span className={styles.level}>Level {calculated.level}</span>}
      {build.advancement === "xp" && <span className={styles.identityPart}><XpChip /></span>}
      {parts.map(part => <span key={part} className={styles.identityPart}>{part}</span>)}
    </p>
  );
}

function FullHeader({ headerAction, liveEncounterName }: Pick<PcSheetFrameProps, "headerAction" | "liveEncounterName">) {
  const { sheet, context } = usePcSheetAdapter();
  const [editingVitals, setEditingVitals] = useState(false);
  const [rest, setRest] = useState<"short" | "long" | null>(null);
  const hpRef = useRef<HTMLButtonElement>(null);
  const shortRef = useRef<HTMLButtonElement>(null);
  const longRef = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  const vitalsId = useId();
  const bound = isBound(context);
  const binding = bindingText(sheet, liveEncounterName);
  const vitalsEditable = !bound && (["setHp", "setTempHp", "damage", "setConditions", "setExhaustion"] as const).some(kind => canRun(context, kind));
  const canRest = !bound && canRun(context, "rest");
  const restReason = bound
    ? `Rests are unavailable while the encounter controls hit points (${binding}).`
    : !canRest ? "You cannot record rests for this character." : undefined;
  const { vitals, calculated, entity } = sheet;
  const hp = hpLabel(vitals.currentHp, vitals.maxHp, vitals.tempHp);
  const showVitals = editingVitals && vitalsEditable;

  return (
    <header className={styles.header}>
      <div className={styles.hero}>
        <Portrait name={entity.name} imageUrl={entity.imageUrl} size="full" />
        <div className={styles.heroText}>
          <div className={styles.titleRow}>
            <h2 className={styles.name}>{entity.name}</h2>
            {headerAction}
          </div>
          <IdentityLine sheet={sheet} />
        </div>
      </div>
      <dl className={styles.vitals}>
        <div
          className={`${styles.vital} ${styles.hpVital}`}
          data-health={healthBand(vitals.currentHp, vitals.maxHp)}
          data-temp={vitals.tempHp > 0 || undefined}
        >
          <dt>Hit Points</dt>
          <dd>
            {vitalsEditable ? (
              <button
                ref={hpRef}
                type="button"
                className={styles.hpButton}
                aria-haspopup="dialog"
                aria-expanded={showVitals}
                aria-controls={showVitals ? vitalsId : undefined}
                aria-label={`Hit points ${hp}. Edit vitals`}
                onClick={() => setEditingVitals(open => !open)}
              >
                <HpDisplay current={vitals.currentHp} max={vitals.maxHp} temp={vitals.tempHp} />
              </button>
            ) : (
              <span className={styles.hpStatic}>
                <HpDisplay current={vitals.currentHp} max={vitals.maxHp} temp={vitals.tempHp} />
              </span>
            )}
          </dd>
        </div>
        <div className={styles.vital} title={`Armor Class from ${acLabel(sheet)}`}>
          <dt>Armor Class</dt>
          <dd><span className={styles.vitalValue}>{calculated.ac.total}</span> <span className={styles.vitalNote}>{acLabel(sheet)}</span></dd>
        </div>
        <div className={styles.vital}>
          <dt>Initiative</dt>
          <dd className={styles.vitalValue}>{formatModifier(calculated.initiative.total)}</dd>
        </div>
        <div className={styles.vital}>
          <dt>Speed</dt>
          <dd className={styles.vitalValue}>{entity.speeds.walk ?? 0} ft</dd>
        </div>
        <div className={styles.vital}>
          <dt>Passive Perception</dt>
          <dd className={styles.vitalValue}>{calculated.passivePerception.total}</dd>
        </div>
      </dl>
      {showVitals && <VitalsPopover id={vitalsId} anchorRef={hpRef} onClose={() => setEditingVitals(false)} />}
      <div className={styles.statusRow}>
        <InspirationToggle />
        <StatusChips sheet={sheet} />
        <div className={styles.rests}>
          {binding && <Badge tone="warning">{binding}</Badge>}
          <Button ref={shortRef} size="sm" variant="ghost" disabled={!canRest} aria-describedby={restReason ? reasonId : undefined} onClick={() => setRest("short")}>
            Short rest
          </Button>
          <Button ref={longRef} size="sm" variant="ghost" disabled={!canRest} aria-describedby={restReason ? reasonId : undefined} onClick={() => setRest("long")}>
            Long rest
          </Button>
        </div>
      </div>
      {restReason && <p id={reasonId} className={styles.reason}>{restReason}</p>}
      <RestDialog kind={rest} onClose={() => setRest(null)} returnFocusRef={rest === "long" ? longRef : shortRef} />
    </header>
  );
}

function QuickHeader({ quickVitals }: { quickVitals?: PcQuickVitals }) {
  const { sheet } = usePcSheetAdapter();
  const authority = sheet.context.authority;
  const combat = authority.kind === "live" ? authority.combat : undefined;
  const vitals: PcQuickVitals = quickVitals ?? {
    currentHp: sheet.vitals.currentHp, maxHp: sheet.vitals.maxHp, tempHp: sheet.vitals.tempHp, ac: sheet.calculated.ac.total,
    conditions: [...sheet.vitals.conditions.map(entry => entry.name), ...(combat?.conditions ?? []).map(entry => entry.name)],
    exhaustion: sheet.vitals.exhaustion,
    concentrating: combat?.isConcentrating ?? false,
    reactionUsed: combat?.reactionUsed ?? false,
    deathSaves: combat ? { successes: combat.deathSaveSuccesses, failures: combat.deathSaveFailures } : undefined,
  };
  return (
    <header className={styles.header}>
      <div className={styles.hero}>
        <Portrait name={sheet.entity.name} imageUrl={sheet.entity.imageUrl} size="quick" />
        <h2 className={styles.name} tabIndex={-1}>{sheet.entity.name}</h2>
      </div>
      <dl className={styles.vitals}>
        <div
          className={`${styles.vital} ${styles.hpVital}`}
          data-health={healthBand(vitals.currentHp, vitals.maxHp)}
          data-temp={vitals.tempHp > 0 || undefined}
        >
          <dt>Hit Points</dt>
          <dd className={styles.hpStatic}><HpDisplay current={vitals.currentHp} max={vitals.maxHp} temp={vitals.tempHp} /></dd>
        </div>
        <div className={styles.vital}>
          <dt>Armor Class</dt>
          <dd className={styles.vitalValue}>{vitals.ac}</dd>
        </div>
      </dl>
      <div className={styles.statusRow}>
        <InspirationToggle />
        <StatusChips sheet={sheet} quick={vitals} />
      </div>
      <p className={styles.reason}>Change HP on the board.</p>
    </header>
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

/** Header, vitals, inspiration, rests, tablist and tab panels for every sheet host (surfaces U3). */
export function PcSheetFrame({
  layout: layoutOverride, tab, onTabChange, panels = {}, headerAction, notice, variant = "full", quickVitals, liveEncounterName, unavailable,
}: PcSheetFrameProps) {
  const rootRef = useRef<HTMLElement>(null);
  const layout = usePcSheetLayout(rootRef, variant === "quick" ? layoutOverride ?? "compact" : layoutOverride);
  const container = usePcSheetContainer(rootRef);
  const { sheet } = usePcSheetAdapter();
  const baseId = useId();
  const tabRefs = useRef<Partial<Record<PcSheetTab, HTMLButtonElement | null>>>({});
  const [announcement, setAnnouncement] = useState("");
  const [isUnavailable, setUnavailable] = useState(false);
  const frameState = useFrameState();
  const [disclosures, setDisclosures] = useState<PlayDisclosures>({ skills: false, features: false });

  const announce = useCallback((message: string) => {
    // Clearing first makes a repeated message announce again.
    setAnnouncement("");
    window.setTimeout(() => setAnnouncement(message), 50);
  }, []);
  const status = useMemo<PcSheetStatus>(() => ({ announce, unavailable: () => setUnavailable(true) }), [announce]);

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
    const index = PC_SHEET_TABS.indexOf(tab);
    const last = PC_SHEET_TABS.length - 1;
    const target = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    selectTab(PC_SHEET_TABS[target]);
  };

  const quick = variant === "quick";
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

  return (
    <PcSheetStatusContext.Provider value={status}>
      <PcCommandScope>
        <PcSheetContainerContext.Provider value={container}>
          <PcSheetFrameStateContext.Provider value={frameState}>
            <article ref={rootRef} className={styles.sheet} data-layout={layout} aria-label={`${sheet.entity.name} character sheet`}>
              {quick ? <QuickHeader quickVitals={quickVitals} /> : <FullHeader headerAction={headerAction} liveEncounterName={liveEncounterName} />}
              {notice && <div className={styles.notice}>{notice}</div>}
              <ReconcileNotice />
              {quick ? (
                <div className={styles.panel}>{panelFor("play")}</div>
              ) : (
                <>
                  <div className={styles.tablist} role="tablist" aria-label="Character sheet sections">
                    {PC_SHEET_TABS.map(current => (
                      <button
                        key={current}
                        ref={element => {
                          tabRefs.current[current] = element;
                        }}
                        id={`${baseId}-tab-${current}`}
                        type="button"
                        role="tab"
                        className={styles.tab}
                        aria-selected={tab === current}
                        aria-controls={`${baseId}-panel-${current}`}
                        tabIndex={tab === current ? 0 : -1}
                        onClick={() => onTabChange(current)}
                        onKeyDown={onTabKeyDown}
                      >
                        {TAB_LABELS[current]}
                      </button>
                    ))}
                  </div>
                  <div
                    id={`${baseId}-panel-${tab}`}
                    role="tabpanel"
                    aria-labelledby={`${baseId}-tab-${tab}`}
                    className={styles.panel}
                  >
                    {panelFor(tab)}
                  </div>
                </>
              )}
              <div role="status" aria-live="polite" className="visually-hidden">{announcement}</div>
            </article>
          </PcSheetFrameStateContext.Provider>
        </PcSheetContainerContext.Provider>
      </PcCommandScope>
    </PcSheetStatusContext.Provider>
  );
}
