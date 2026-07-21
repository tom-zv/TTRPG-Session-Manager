import { createContext, useCallback, useContext, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { canRun, isBound, PC_SHEET_TABS, usePcSheetAdapter, type PcSheetTab, type PcSheetTabChange } from "./adapter.js";
import { CommandNote } from "./CommandNote.js";
import { formatModifier } from "./play/AbilitiesAndSkills.js";
import { PlayTab, type PlayDisclosures } from "./play/PlayTab.js";
import { VitalsForm } from "./play/VitalsForm.js";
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

function classLine(sheet: PcSheet): string {
  const { build, calculated } = sheet;
  const classes = build.classes
    .map(entry => [entry.subclass?.name, entry.origin.name, entry.level].filter(Boolean).join(" "))
    .join(" / ");
  return [
    calculated.level > 0 ? `Level ${calculated.level}` : undefined,
    build.advancement === "xp" ? `${sheet.play.xp.toLocaleString("en-US")} XP` : undefined,
    classes || undefined,
    build.lineage ?? build.species?.name,
    build.background?.name,
  ].filter(Boolean).join(" · ");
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
      <Button
        size="sm"
        variant={inspired ? "primary" : "secondary"}
        aria-pressed={inspired}
        disabled={!canRun(context, "setInspiration") || command.locked}
        loading={command.pending}
        onClick={() => void command.submit(
          { kind: "setInspiration", inspired: !inspired, expected: { play: sheet.revisions.play } },
          {
            describe: next => next.play.inspired ? "Heroic Inspiration gained." : "Heroic Inspiration spent.",
            current: next => next.play.inspired ? "You have Heroic Inspiration." : "You do not have Heroic Inspiration.",
          },
        )}
      >
        ★ Heroic Inspiration
      </Button>
      <CommandNote command={command} />
    </span>
  );
}

function XpControl() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const inputId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  if (sheet.build.advancement !== "xp" || !canRun(context, "setXp")) return null;
  if (draft === null) {
    return <Button size="sm" variant="ghost" onClick={() => setDraft(String(sheet.play.xp))}>Set XP</Button>;
  }
  const value = Number(draft);
  const valid = draft.trim() !== "" && Number.isSafeInteger(value) && value >= 0 && value <= PC_LIMITS.amount;
  return (
    <form
      className={styles.inlineForm}
      onSubmit={async event => {
        event.preventDefault();
        if (!valid) return;
        const outcome = await command.submit(
          { kind: "setXp", xp: value, expected: { play: sheet.revisions.play } },
          { describe: next => `Experience: ${next.play.xp.toLocaleString("en-US")} XP.`, current: next => `Experience: ${next.play.xp.toLocaleString("en-US")} XP.` },
        );
        if (outcome?.kind === "ok") setDraft(null);
      }}
    >
      <label htmlFor={inputId}>Experience points</label>
      <input id={inputId} type="number" inputMode="numeric" min={0} step={1} value={draft} onChange={event => setDraft(event.target.value)} />
      <Button size="sm" type="submit" variant="primary" disabled={!valid || command.locked} loading={command.pending}>Save XP</Button>
      <Button size="sm" onClick={() => { command.dismiss(); setDraft(null); }}>Cancel</Button>
      <CommandNote command={command} />
    </form>
  );
}

function FullHeader({ headerAction, liveEncounterName }: Pick<PcSheetFrameProps, "headerAction" | "liveEncounterName">) {
  const { sheet, context } = usePcSheetAdapter();
  const [editingVitals, setEditingVitals] = useState(false);
  const [rest, setRest] = useState<"short" | "long" | null>(null);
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

  return (
    <header className={styles.header}>
      <div className={styles.titleRow}>
        <h2 className={styles.name}>{entity.name}</h2>
        {headerAction}
      </div>
      <p className={styles.identity}>{classLine(sheet)}</p>
      <dl className={styles.vitals}>
        <div className={`${styles.vital} ${styles.hpVital}`}>
          <dt>Hit Points</dt>
          <dd>
            {vitalsEditable ? (
              <button
                type="button"
                className={styles.vitalButton}
                aria-expanded={editingVitals}
                aria-controls={vitalsId}
                aria-label={`Hit points ${hp}. Edit vitals`}
                onClick={() => setEditingVitals(open => !open)}
              >
                {hp}
              </button>
            ) : <span className={styles.vitalValue}>{hp}</span>}
          </dd>
        </div>
        <div className={styles.vital}>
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
      <StatusChips sheet={sheet} />
      {editingVitals && vitalsEditable && (
        <div id={vitalsId}>
          <VitalsForm onClose={() => setEditingVitals(false)} />
        </div>
      )}
      <div className={styles.statusRow}>
        <InspirationToggle />
        <XpControl />
        <Button ref={shortRef} size="sm" disabled={!canRest} aria-describedby={restReason ? reasonId : undefined} onClick={() => setRest("short")}>
          Short rest
        </Button>
        <Button ref={longRef} size="sm" disabled={!canRest} aria-describedby={restReason ? reasonId : undefined} onClick={() => setRest("long")}>
          Long rest
        </Button>
        {binding && <Badge tone="warning">{binding}</Badge>}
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
      <h2 className={styles.name} tabIndex={-1}>{sheet.entity.name}</h2>
      <dl className={styles.vitals}>
        <div className={`${styles.vital} ${styles.hpVital}`}>
          <dt>Hit Points</dt>
          <dd className={styles.vitalValue}>{hpLabel(vitals.currentHp, vitals.maxHp, vitals.tempHp)}</dd>
        </div>
        <div className={styles.vital}>
          <dt>Armor Class</dt>
          <dd className={styles.vitalValue}>{vitals.ac}</dd>
        </div>
      </dl>
      <StatusChips sheet={sheet} quick={vitals} />
      <p className={styles.reason}>Change HP on the board.</p>
      <div className={styles.statusRow}>
        <InspirationToggle />
      </div>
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
