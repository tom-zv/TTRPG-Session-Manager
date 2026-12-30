import { useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { FiChevronRight, FiPlus } from "react-icons/fi";
import type { PcCalculatedSheet, PcFeatureId, PcPoolView, PcRecoveryRule, PcSheet } from "shared/DTO/pcSheets/types.js";
import { acquiredFeatures, actionEntries, isNamedReaction } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { shownInView } from "shared/domain/users/playViews.js";
import { pcExpertTools } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { paladinDefenseSummary } from "shared/domain/encounters/dnd5e/pcPaladin/aura.js";
import { SpellRecall } from "./SpellRecall.js";
import { ArmorTrainingNotice } from "../ArmorTraining.js";
import { activeWizardForm } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { MageTools } from "../warcraft/Mage.js";
import { Renown } from "../warcraft/Renown.js";
import { wildguard } from "shared/domain/encounters/dnd5e/pcWarcraft/renown.js";
import { WizardTools } from "../wizard/WizardTools.js";
import { Button } from "src/components/Button/Button.js";
import { CauldronButton } from "../spells/BubblingCauldron.js";
import { ArtificerButton } from "../artificer/Workshop.js";
import { usePcSheetAdapter, type PcSheetTabChange } from "../adapter.js";
import { AddMenu } from "../features/AddMenu.js";
import { MonkActions } from "../monk/MonkActions.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import { PipCounter } from "../ui/PipCounter.js";
import { GmReaderContext, PlayerReaderContext } from "../ui/gmReader.js";
import { PlayerSlotRecovery, PlayerSlots } from "../ui/PlayerSlots.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import { StoryText } from "../story/StoryTab.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import {
  AbilitiesAndSaves, ProficientSkillSummary, RankLegend, SKILL_ORDER, SkillList, StickySaves, formatModifier, type SkillView,
} from "./AbilitiesAndSkills.js";
import { ActionList, ChooseActions, renderedPoolOwners } from "./ActionList.js";
import { ConditionsModule } from "./Conditions.js";
import { RecoveryOffers } from "./RecoveryOffers.js";
import { DruidActions } from "../druid/DruidActions.js";
import { PrimalCompanion } from "../ranger/PrimalCompanion.js";
import { RangersCompanion } from "../ranger/RangersCompanion.js";
import { DrakeCompanion } from "../ranger/DrakeCompanion.js";
import { PlayChooser } from "./PlayChooser.js";
import type { ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { limitedEntries, poolsInActions, withModuleChoices, type LimitedEntry } from "./playEntries.js";
import { PlayViewContext, PlayViewMenu } from "./PlayViewMenu.js";
import { ChooseFeatures, PlayFeatureChips, usePlayFeatures } from "./PlayFeatures.js";
import { ConvertSlots } from "./ConvertSlots.js";
import { chargeCounter, PoolActions, poolCounter } from "./ResourceCounter.js";
import { useCatalogCastingTime } from "./SpellActionPreview.js";
import { RevealReactionsContext } from "./revealReactions.js";
import { PlayVitals } from "./VitalsStrip.js";
import styles from "./PlayTab.module.css";

export type PlayDisclosures = { skills: boolean; features: boolean };

export type PlayTabProps = {
  layout: PcSheetLayout;
  /** `quick` is the encounter variant: compact order, no Training, slot pools spendable here. */
  variant?: "full" | "quick";
  onTabChange?: PcSheetTabChange;
  /** Compact disclosure state, held by the frame so it survives tab switches. */
  disclosures?: PlayDisclosures;
  onDisclosuresChange?: (next: PlayDisclosures) => void;
};

const RECOVERY_LABELS = { short: "short rest", long: "long rest", dawn: "dawn", manual: "manual" };

export function recoveryLabel(rules: PcRecoveryRule[]): string {
  if (rules.length === 0) return "No recovery";
  const parts = rules.map(rule => {
    const level = rule.fromLevel ? ` from class level ${rule.fromLevel}` : "";
    if (rule.kind === "optional") return `Optional ${rule.on === "initiative" ? "at combat start" : "on a short rest"}${level}`;
    if (rule.on === "initiative") {
      if (rule.kind === "floor") return `Refill to ${rule.amount} at combat start${level}`;
      return `Regain ${rule.amount} at combat start${rule.whenEmpty ? " if empty" : ""}${level}`;
    }
    if (rule.kind === "all") return `All on ${RECOVERY_LABELS[rule.on]}${level}`;
    if (rule.kind === "manual") return (rule.description ?? `Recovers at ${RECOVERY_LABELS[rule.on]}`) + level;
    return `${rule.kind === "choice" ? "Up to " : ""}${rule.amount} on ${RECOVERY_LABELS[rule.on]}${rule.condition ? ` (${rule.condition})` : ""}${level}`;
  });
  return parts.join(" · ");
}

/** "1 created, ends on a long rest": the slots of a level that were made from points. */
export const createdLabel = ({ created }: PcPoolView): string | undefined => created ? `${created} created, ${created === 1 ? "ends" : "end"} on a long rest` : undefined;

/** A pool's recovery line, with its created slots. */
export const poolRecoveryLabel = (pool: PcPoolView): string => [recoveryLabel(pool.recovery), createdLabel(pool)].filter(Boolean).join(" · ");

function Disclosure({ title, count, open, onToggle, children }: {
  title: string; count: number; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  const id = useId();
  const panelId = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h3 className={styles.sectionHeading}>
        <button
          id={id}
          type="button"
          className={styles.disclosure}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
        >
          <FiChevronRight aria-hidden="true" className={styles.disclosureIcon} />
          {title} <span className={styles.count}>{count}</span>
        </button>
      </h3>
      <div id={panelId} hidden={!open}>{open && children}</div>
    </section>
  );
}

const slotSummary = (pool: PcPoolView) => pool.kind === "pact" ? `Pact L${pool.slotLevel}` : `L${pool.slotLevel}`;

/** The GM reader's spell slots as one band, "L1" beside its pips (study 05-pc-inspector). */
export function GmSlotBand({ pools, as: Band = "div" }: { pools: PcPoolView[]; as?: "div" | "li" }) {
  return (
    <Band className={styles.slotBand} role={Band === "div" ? "group" : undefined} aria-label="Spell slots">
      {pools.map(pool => (
        <div key={pool.id} className={styles.slotRow} title={`${pool.label} · ${poolRecoveryLabel(pool)}`}>
          <b aria-hidden="true">{slotSummary(pool)}</b>
          <PipCounter compact hideLabel label={pool.label} {...poolCounter(pool.id)} />
        </div>
      ))}
    </Band>
  );
}

function SlotChip({ pool }: { pool: PcPoolView }) {
  const label = slotSummary(pool);
  const showDots = pool.capacity > 0 && pool.capacity <= 8;
  return (
    <span className={styles.slotChip} aria-label={`${pool.label}: ${pool.current} of ${pool.capacity} remaining`} title={createdLabel(pool)}>
      <span className={styles.slotChipLabel}>{label}</span>
      {showDots ? (
        <span className={styles.slotDots} aria-hidden="true">
          {Array.from({ length: pool.capacity }, (_, index) => (
            <span key={index} className={styles.slotDot} data-filled={index < pool.current} />
          ))}
        </span>
      ) : (
        <span className={styles.slotChipCount} aria-hidden="true">{pool.current}/{pool.capacity}</span>
      )}
    </span>
  );
}

function LimitedUses({ entries, variant, onTabChange }: {
  /** The entries to draw; the caller has already applied the player's choices. */
  entries: LimitedEntry[];
  variant: "full" | "quick";
  onTabChange?: PcSheetTabChange;
}) {
  const gm = useContext(GmReaderContext) && variant === "quick";
  const player = useContext(PlayerReaderContext) && variant === "quick";
  if (entries.length === 0) return <p className={styles.muted}>No limited uses shown.</p>;
  const slots = entries.flatMap(entry => entry.kind === "slots" ? entry.slots : []);
  const pools = [
    ...(variant === "quick" && !gm && !player ? slots : []),
    ...entries.flatMap(entry => entry.kind === "pool" ? [entry.pool] : []),
  ];
  const charged = entries.flatMap(entry => entry.kind === "item" ? [entry.item] : []);
  return (
    <>
      {variant === "full" && slots.length > 0 && (
        <div className={styles.slotSummary}>
          <span className={styles.slotSummaryLabel}>Spell slots</span>
          <div className={styles.slotChips}>
            {slots.map(pool => <SlotChip key={pool.id} pool={pool} />)}
          </div>
          {onTabChange && (
            <Button size="sm" variant="ghost" className={styles.slotLink} onClick={() => onTabChange("spells")}>
              Spells →
            </Button>
          )}
        </div>
      )}
      {player && slots.length > 0 && <><PlayerSlots pools={slots} /><PlayerSlotRecovery pools={slots} /></>}
      {(pools.length > 0 || charged.length > 0 || (gm && slots.length > 0)) && (
        <ul className={styles.counterList}>
          {gm && slots.length > 0 && <GmSlotBand as="li" pools={slots} />}
          {pools.map(pool => (
            <li key={pool.id} className={styles.counterItem}>
              <PipCounter inline label={pool.label} detail={poolRecoveryLabel(pool)} {...poolCounter(pool.id)} />
              <ConvertSlots pool={pool} /><PoolActions poolId={pool.id} />
            </li>
          ))}
          {charged.map(item => (
            <li key={item.rowId} className={styles.counterItem}>
              <PipCounter inline label={`${item.name} charges`} detail="Item charges" {...chargeCounter(item.rowId)} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ChooseLimitedUses({ entries }: { entries: LimitedEntry[] }) {
  return (
    <PlayChooser
      noun="limited uses"
      note="A use counted beside its action is left out until you pick it."
      empty="No limited-use resources yet."
      groups={[{
        label: "Counters",
        entries: entries.map(entry => ({
          key: entry.key, label: entry.label, suggested: entry.suggested, shown: entry.shown,
          hint: entry.kind === "pool" && !entry.suggested ? "in Actions" : entry.kind === "pool" && entry.pool.kind === "hitDie" ? "Hit Dice" : undefined,
        })),
      }]}
      apply={(build, shown) => withModuleChoices(build, "limitedUses", entries, shown)}
    />
  );
}

/** Where the viewer cannot change the choices (the encounter panel), hidden entries stay one press away. */
function useHiddenEntries<T extends { shown: boolean }>(entries: T[], noun: string) {
  const { context } = usePcSheetAdapter();
  const [showAll, setShowAll] = useState(false);
  const hidden = entries.filter(entry => !entry.shown).length;
  const offered = hidden > 0 && !context.capabilities.editBuild;
  return {
    showAll: offered && showAll,
    fold: () => setShowAll(false),
    visible: offered && showAll ? entries : entries.filter(entry => entry.shown),
    toggle: offered && (
      <Button size="sm" variant="ghost" className={styles.headingLink} aria-pressed={showAll} aria-label={`Show ${hidden} more ${noun}`} onClick={() => setShowAll(value => !value)}>
        {showAll ? "Show fewer" : `${hidden} more`}
      </Button>
    ),
  };
}

/**
 * In an encounter reader the hidden reactions stay one press away on their own, without the other hidden actions.
 * It is a look for as long as the tab is open: it changes no choice of the player or the GM.
 */
function useReactionLook(entries: ActionEntry[], enabled: boolean) {
  const [all, setAll] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const shown = useContext(RevealReactionsContext);
  // Passive: the reader restores its last position first.
  useEffect(() => {
    if (!shown) return;
    setAll(true);
    shown();
    const group = ref.current;
    const host = group?.closest<HTMLElement>('[role="region"]');
    if (!group) return;
    const saves = host?.querySelector<HTMLElement>("[data-sticky-saves]");
    // The saves stay in view below whatever else does, such as the tabs.
    const covered = saves ? (parseFloat(getComputedStyle(saves).top) || 0) + saves.offsetHeight : 0;
    if (host) host.scrollTop += group.getBoundingClientRect().top - host.getBoundingClientRect().top - covered - 6;
    group.focus({ preventScroll: true });
  }, [shown]);
  const reactions = entries.filter(isNamedReaction);
  return {
    ref, all, count: reactions.length,
    toggle: () => setAll(value => !value),
    fold: () => setAll(false),
    offered: enabled && reactions.length > 0,
    hidden: reactions.some(entry => !entry.shown),
    entries: enabled && all ? entries.map(entry => isNamedReaction(entry) ? { ...entry, shown: true } : entry) : entries,
  };
}

/** The character's own defenses and those of runes, infusions and items, each named once. */
function defenseItems(entries: PcCalculatedSheet["defenses"]["resist"]): string[] {
  const named = new Map<string, string>();
  for (const { value, note, sourceLabel } of entries) {
    const description = note ?? sourceLabel;
    const text = description ? `${value} (${description})` : value;
    const key = text.trim().toLowerCase();
    if (!named.has(key)) named.set(key, text);
  }
  return [...named.values()];
}

type FactRow = { label: string; values: string[]; tone?: "warning" };

function defenseRows(sheet: PcSheet): FactRow[] {
  const { entity, calculated } = sheet;
  const { defenses } = calculated;
  const senses = calculated.druidForm?.senses ?? (activeWizardForm(sheet.build, sheet.play)?.beast ?? entity).senses;
  // The speeds the character moves at now (items, Unarmored Movement, a speed equal to the walk); Details edits the base.
  const speeds = Object.entries(calculated.speeds).filter(([mode, value]) => mode !== "walk" && value !== undefined && value > 0)
    .map(([mode, value]) => `${mode} ${value} ft`);
  return [
    { label: "Senses", values: [`Passive Perception ${calculated.passivePerception.total}`, ...(senses ?? [])] },
    { label: "Resistances", values: defenseItems(paladinDefenseSummary(defenses.resist)) },
    { label: "Vulnerabilities", values: defenseItems(defenses.vulnerable), tone: "warning" },
    { label: "Immunities", values: defenseItems(paladinDefenseSummary(defenses.immune)) },
    { label: "Condition immunities", values: defenseItems(defenses.conditionImmune) },
    { label: "Other speeds", values: speeds },
    ...(wildguard(sheet.build, sheet.play) ? [{ label: "Wildguard", values: ["Advantage on saves against spells"] }] : []),
  ];
}

const trainingRows = (sheet: PcSheet): FactRow[] => {
  const { training } = sheet.build;
  const expert = pcExpertTools(sheet.build, sheet.inventory.items);
  return [
    { label: "Armor", values: training.armor },
    { label: "Weapons", values: training.weapons },
    { label: "Tools", values: training.tools.map(tool => expert.has(tool) ? `${tool} (Expertise)` : tool) },
    { label: "Languages", values: training.languages },
  ];
};

/** Label and chips per row; empty rows are left out unless `showEmpty`. */
function Facts({ rows, showEmpty = false, dense = false }: { rows: FactRow[]; showEmpty?: boolean; dense?: boolean }) {
  return (
    <dl className={styles.facts} data-dense={dense || undefined}>
      {rows.filter(row => showEmpty || row.values.length > 0).map(row => (
        <div key={row.label} className={styles.fact}>
          <dt>{row.label}</dt>
          <dd className={styles.tagList}>
            {row.values.length > 0
              ? row.values.map(value => <span key={value} className={styles.tagChip} data-tone={row.tone}>{value}</span>)
              : <span className={styles.muted}>—</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const SKILL_VIEWS: { view: SkillView; label: string }[] = [
  { view: "all", label: "All" },
  { view: "ability", label: "By ability" },
  { view: "proficient", label: "Proficient" },
];

/**
 * Play answers "what can I do right now?" (surfaces U4). On a wide sheet (the 1080p desktop target)
 * the columns read who you are, what you can do, what you have left. They fill the panel without
 * scrolling it; a long module scrolls inside, and a column only when its modules cannot fit.
 */
export function PlayTab({ layout, variant = "full", onTabChange, disclosures, onDisclosuresChange }: PlayTabProps) {
  const { sheet, context } = usePcSheetAdapter();
  const [localDisclosures, setLocalDisclosures] = useState<PlayDisclosures>({ skills: false, features: false });
  const [skillView, setSkillView] = usePcSheetFrameState<SkillView>("play.skillView", "all");
  const open = disclosures ?? localDisclosures;
  const setOpen = (next: PlayDisclosures) => (onDisclosuresChange ?? setLocalDisclosures)(next);

  const dormant = pcMonk(sheet.build)?.dormant;
  const features = acquiredFeatures(sheet.build.features, sheet.legacyFeatures).filter(row => !dormant?.has(row.id));
  const shownFeatures = usePlayFeatures(features);
  const gm = useContext(GmReaderContext) && variant === "quick";
  const openInFeatures = (variant === "full" || gm) && onTabChange
    ? (featureId: PcFeatureId) => onTabChange("features", { featureId })
    : undefined;
  const compact = variant === "quick" || layout === "compact";
  const canEdit = context.capabilities.editBuild;

  const playerActions = actionEntries(sheet, features, useCatalogCastingTime());
  const view = useContext(PlayViewContext)?.view;
  const actionChoices = view ? playerActions.map(entry => ({ ...entry, shown: shownInView(view, entry) })) : playerActions;
  const look = useReactionLook(actionChoices, variant === "quick" && !canEdit);
  const shownActions = useHiddenEntries(look.entries, "actions");
  const reactionGroup = look.offered ? {
    ref: look.ref,
    toggle: look.hidden && !shownActions.showAll && (
      <button type="button" className={styles.moreReactions} aria-expanded={look.all} onClick={look.toggle}
        aria-label={look.all ? "Show fewer reactions" : `Show all ${look.count} reactions`}>
        {look.all ? "Show fewer" : `All ${look.count}`}
      </button>
    ),
  } : undefined;
  // The GM reader counts a shared pool once: on the first drawn action row that carries it, else under Limited uses.
  const poolOwners = gm ? renderedPoolOwners(sheet, shownActions.visible) : undefined;
  const limitedChoices = limitedEntries(sheet, variant === "quick" && !gm ? undefined : poolsInActions(actionChoices));
  const drawnLimited = poolOwners
    ? limitedChoices.filter(entry => entry.kind !== "pool" || !poolOwners.has(entry.pool.id))
    : limitedChoices;
  const shownLimited = useHiddenEntries(drawnLimited, "limited uses");
  const [scoresOpen, setScoresOpen] = usePcSheetFrameState("play.scores", false);
  const detailsId = useId();
  const limitedRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const toLimitedRef = useRef<HTMLButtonElement>(null);
  const toActionsRef = useRef<HTMLButtonElement>(null);

  const add = (label: string, offer: ComponentProps<typeof AddMenu>["offer"]) => canEdit && (
    <AddMenu label={label} icon={<FiPlus aria-hidden="true" />} triggerClassName={styles.headingIconButton} offer={offer} />
  );
  /** On a board, the body scrolls inside its module when the module is height-limited. */
  const body = (children: ReactNode) => compact ? children : <div className={styles.moduleScroll}>{children}</div>;

  const abilities = (
    <SheetSection
      title="Abilities & saves"
      aside={<span className={styles.headingNote}>Proficiency {formatModifier(sheet.calculated.proficiency)}</span>}
    >
      <AbilitiesAndSaves />
    </SheetSection>
  );
  const actionsModule = (className?: string, jump?: ReactNode) => (
    <SheetSection
      title="Actions"
      className={className}
      aside={<span className={styles.headingTools}>{shownActions.toggle}{jump}{add("Add an action", ["attack", "action"])}<ChooseActions entries={actionChoices} />
        <PlayViewMenu entries={playerActions} onChange={() => { look.fold(); shownActions.fold(); }} /></span>}
    >
      {body(<><PrimalCompanion onOpenInFeatures={openInFeatures} /><RangersCompanion /><DrakeCompanion /><DruidActions /><MonkActions>
        <ActionList entries={shownActions.visible} onOpenInFeatures={openInFeatures} poolOwners={poolOwners} reactions={reactionGroup} />
      </MonkActions></>)}
    </SheetSection>
  );
  const limitedModule = (className?: string, jump?: ReactNode) => (
    <SheetSection
      title="Limited uses"
      className={className}
      aside={<span className={styles.headingTools}>{shownLimited.toggle}{jump}{add("Add a limited use", ["uses"])}<ChooseLimitedUses entries={limitedChoices} /></span>}
    >
      {body(<>
        <SpellRecall sheet={sheet} /><WizardTools /><MageTools /><Renown />
        <CauldronButton />
        <ArtificerButton onTabChange={onTabChange} quick={variant === "quick"} />
        <LimitedUses entries={shownLimited.visible} variant={variant} onTabChange={onTabChange} />
      </>)}
    </SheetSection>
  );

  /** Whatever the player wants in sight. Hidden when empty for a viewer who cannot write it. */
  const notesModule = (className?: string) => (
    <StoryText module field="playNotes" label="Notes" rows={4} canEdit={canEdit} className={`${styles.notesModule} ${className ?? ""}`} />
  );

  const featuresModule = (className?: string) => (
    <SheetSection
      title="Features"
      className={className}
      aside={
        <span className={styles.headingTools}>
          {add("Add a feature", ["catalog", "custom"])}
          <ChooseFeatures />
          {openInFeatures && onTabChange && (
            <Button size="sm" variant="ghost" className={styles.headingLink} onClick={() => onTabChange("features")}>All →</Button>
          )}
        </span>
      }
    >
      {body(<PlayFeatureChips features={features} onOpenInFeatures={openInFeatures} />)}
    </SheetSection>
  );
  if (gm) {
    // Under 620px the two columns stack; each jump scrolls to the other and hands focus to the way back.
    const jumpTo = (section: HTMLElement | null, landing: HTMLElement | null) => {
      section?.scrollIntoView?.({ block: "start" });
      landing?.focus({ preventScroll: true });
    };
    return (
      <div className={styles.gmHost}>
        <div className={styles.gmPlay}>
          <StickySaves open={scoresOpen} onToggle={() => setScoresOpen(!scoresOpen)} detailsId={detailsId} />
          <ArmorTrainingNotice />
          <RecoveryOffers />
          <div className={styles.gmColumns}>
            <div ref={actionsRef} className={styles.gmActions}>
              {actionsModule(undefined, (
                <Button ref={toLimitedRef} size="sm" variant="ghost" className={`${styles.headingLink} ${styles.jumpLink}`}
                  aria-label="Jump to Limited uses" onClick={() => jumpTo(limitedRef.current, toActionsRef.current)}>Limited uses ↓</Button>
              ))}
            </div>
            <div ref={limitedRef} className={styles.gmSide}>
              {limitedModule(undefined, (
                <Button ref={toActionsRef} size="sm" variant="ghost" className={`${styles.headingLink} ${styles.jumpLink}`}
                  aria-label="Jump to Actions" onClick={() => jumpTo(actionsRef.current, toLimitedRef.current)}>Actions ↑</Button>
              ))}
              {featuresModule()}
            </div>
          </div>
          <Disclosure title="All skills" count={SKILL_ORDER.length} open={open.skills} onToggle={() => setOpen({ ...open, skills: !open.skills })}>
            <SkillList />
            <RankLegend />
          </Disclosure>
          <SheetSection title="Senses & defenses">
            <Facts rows={defenseRows(sheet)} />
          </SheetSection>
          {notesModule()}
        </div>
      </div>
    );
  }

  if (compact) {
    return (
      <div className={styles.compact}>
        {variant === "quick" && <StickySaves open={scoresOpen} onToggle={() => setScoresOpen(!scoresOpen)} detailsId={detailsId} />}
        <ArmorTrainingNotice />
        <RecoveryOffers />
        {variant === "full" && <PlayVitals />}
        {actionsModule()}
        {limitedModule()}
        {variant === "full" && <>{abilities}<ProficientSkillSummary /></>}
        <Disclosure title="All skills" count={SKILL_ORDER.length} open={open.skills} onToggle={() => setOpen({ ...open, skills: !open.skills })}>
          <SkillList />
          <RankLegend />
        </Disclosure>
        <Disclosure title="Features" count={shownFeatures.length} open={open.features} onToggle={() => setOpen({ ...open, features: !open.features })}>
          <PlayFeatureChips features={features} onOpenInFeatures={openInFeatures} />
        </Disclosure>
        <SheetSection title="Senses & defenses">
          <Facts rows={defenseRows(sheet)} />
        </SheetSection>
        {notesModule()}
        {variant === "full" && <ConditionsModule />}
      </div>
    );
  }

  const skills = (
    <SheetSection
      title="Skills"
      className={styles.skillsModule}
      aside={
        <div className={styles.segmented} role="group" aria-label="Skill view">
          {SKILL_VIEWS.map(option => (
            <button
              key={option.view}
              type="button"
              className={styles.segment}
              aria-pressed={skillView === option.view}
              onClick={() => setSkillView(option.view)}
            >
              {option.label}
            </button>
          ))}
        </div>
      }
    >
      <SkillList view={skillView} />
    </SheetSection>
  );
  // Who the character is: the same column at both widths.
  const character = (
    <div className={`${styles.column} ${styles.characterColumn}`}>
      <ArmorTrainingNotice />
      <RecoveryOffers />
      <PlayVitals />
      {abilities}
      {skills}
      <SheetSection title="Senses & training" className={styles.shrinkModule}>
        {body(<Facts dense rows={[...defenseRows(sheet), ...trainingRows(sheet)]} />)}
      </SheetSection>
    </div>
  );

  if (layout === "medium") {
    return (
      <div className={`${styles.board} ${styles.medium}`}>
        {character}
        <div className={styles.column}>
          {actionsModule(styles.cappedModule)}
          {limitedModule()}
          {featuresModule(styles.fillModule)}
          {notesModule()}
          <ConditionsModule />
        </div>
      </div>
    );
  }
  return (
    <div className={`${styles.board} ${styles.wide}`}>
      {character}
      <div className={styles.column}>{actionsModule(styles.fillModule)}</div>
      <div className={styles.column}>
        {featuresModule(styles.cappedModule)}
        {limitedModule(styles.shrinkModule)}
        {notesModule(styles.notesFill)}
        <ConditionsModule />
      </div>
    </div>
  );
}
