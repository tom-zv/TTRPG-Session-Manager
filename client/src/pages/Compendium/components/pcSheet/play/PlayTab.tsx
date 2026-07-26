import { useId, useState, type ReactNode } from "react";
import { FiChevronRight } from "react-icons/fi";
import type { PcGrantId, PcPoolView, PcRecoveryRule } from "shared/DTO/pcSheets/types.js";
import type { DamageModifier } from "shared/domain/encounters/dnd5e/entity.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter, type PcSheetTabChange } from "../adapter.js";
import { PipCounter } from "../ui/PipCounter.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { AbilitiesAndSaves, ProficientSkillSummary, RankLegend, SKILL_ORDER, SkillList, formatModifier } from "./AbilitiesAndSkills.js";
import { AcquiredNames, acquiredGrants } from "./AcquiredNames.js";
import { ActionList } from "./ActionList.js";
import { chargeCounter, poolCounter } from "./ResourceCounter.js";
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

const RECOVERY_LABELS: Record<PcRecoveryRule["on"], string> = { short: "short rest", long: "long rest", dawn: "dawn", manual: "manual" };

export function recoveryLabel(rules: PcRecoveryRule[]): string {
  if (rules.length === 0) return "No recovery";
  const parts = rules.map(rule => {
    if (rule.kind === "all") return `All on ${RECOVERY_LABELS[rule.on]}`;
    if (rule.kind === "manual") return rule.description ?? `Recovers at ${RECOVERY_LABELS[rule.on]}`;
    return `${rule.kind === "choice" ? "Up to " : ""}${rule.amount} on ${RECOVERY_LABELS[rule.on]}${rule.condition ? ` (${rule.condition})` : ""}`;
  });
  return parts.join(" · ");
}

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

function SlotChip({ pool }: { pool: PcPoolView }) {
  const label = slotSummary(pool);
  const showDots = pool.capacity > 0 && pool.capacity <= 8;
  return (
    <span className={styles.slotChip} aria-label={`${pool.label}: ${pool.current} of ${pool.capacity} remaining`}>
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

function LimitedUses({ variant, onTabChange }: { variant: "full" | "quick"; onTabChange?: PcSheetTabChange }) {
  const { sheet } = usePcSheetAdapter();
  const pools = sheet.calculated.pools;
  const slots = pools.filter(pool => pool.kind === "slot" || pool.kind === "pact");
  const tracked = pools.filter(pool => pool.kind !== "slot" && pool.kind !== "pact");
  const charged = sheet.inventory.items.filter(item => item.copy?.charges);
  const counters = variant === "quick" ? [...slots, ...tracked] : tracked;

  if (counters.length === 0 && charged.length === 0 && slots.length === 0) {
    return <p className={styles.muted}>No limited-use resources.</p>;
  }
  return (
    <>
      {(counters.length > 0 || charged.length > 0) && (
        <ul className={styles.counterList}>
          {counters.map(pool => (
            <li key={pool.id} className={styles.counterItem}>
              <PipCounter label={pool.label} detail={recoveryLabel(pool.recovery)} {...poolCounter(pool.id)} />
            </li>
          ))}
          {charged.map(item => (
            <li key={item.rowId} className={styles.counterItem}>
              <PipCounter label={`${item.name} charges`} detail="Item charges" {...chargeCounter(item.rowId)} />
            </li>
          ))}
        </ul>
      )}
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
    </>
  );
}

const damageItems = (entries: DamageModifier[] | undefined) =>
  (entries ?? []).map(entry => entry.conditionNote ? `${entry.damageType} (${entry.conditionNote})` : entry.damageType);

function Defenses() {
  const { sheet } = usePcSheetAdapter();
  const { entity } = sheet;
  const speeds = Object.entries(entity.speeds).filter(([mode, value]) => mode !== "walk" && value > 0)
    .map(([mode, value]) => `${mode} ${value} ft`);
  const rows: { label: string; values: string[]; tone?: "warning" }[] = [
    { label: "Resistances", values: damageItems(entity.resistances) },
    { label: "Vulnerabilities", values: damageItems(entity.vulnerabilities), tone: "warning" },
    { label: "Immunities", values: damageItems(entity.immunities) },
    {
      label: "Condition immunities",
      values: (entity.conditionImmunities ?? [])
        .map(entry => entry.conditionNote ? `${entry.conditionName} (${entry.conditionNote})` : entry.conditionName),
    },
    { label: "Senses", values: entity.senses ?? [] },
    { label: "Other speeds", values: speeds },
    { label: "Size", values: [entity.size.charAt(0).toUpperCase() + entity.size.slice(1)] },
  ];
  return (
    <dl className={styles.facts}>
      {rows.filter(row => row.values.length > 0).map(row => (
        <div key={row.label} className={styles.fact}>
          <dt>{row.label}</dt>
          <dd className={styles.tagList}>
            {row.values.map(value => (
              <span key={value} className={styles.tagChip} data-tone={row.tone}>{value}</span>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Training() {
  const { sheet } = usePcSheetAdapter();
  const { training } = sheet.build;
  const rows: [string, string[]][] = [
    ["Armor", training.armor], ["Weapons", training.weapons], ["Tools", training.tools], ["Languages", training.languages],
  ];
  return (
    <dl className={styles.facts}>
      {rows.map(([label, values]) => (
        <div key={label} className={styles.fact}>
          <dt>{label}</dt>
          <dd className={styles.tagList}>
            {values.length > 0
              ? values.map(value => <span key={value} className={styles.tagChip}>{value}</span>)
              : <span className={styles.muted}>—</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Play answers "what can I do right now?" (surfaces U4). */
export function PlayTab({ layout, variant = "full", onTabChange, disclosures, onDisclosuresChange }: PlayTabProps) {
  const { sheet } = usePcSheetAdapter();
  const [localDisclosures, setLocalDisclosures] = useState<PlayDisclosures>({ skills: false, features: false });
  const [skillFilter, setSkillFilter] = useState<"all" | "proficient">("all");
  const open = disclosures ?? localDisclosures;
  const setOpen = (next: PlayDisclosures) => (onDisclosuresChange ?? setLocalDisclosures)(next);

  const grants = acquiredGrants(sheet.build.features, sheet.legacyFeatures);
  const openInFeatures = variant === "full" && onTabChange
    ? (grantId: PcGrantId) => onTabChange("features", { grantId })
    : undefined;
  const compact = variant === "quick" || layout === "compact";

  const abilities = (
    <SheetSection
      title="Abilities & saves"
      aside={<span className={styles.headingNote}>Proficiency {formatModifier(sheet.calculated.proficiency)}</span>}
    >
      <AbilitiesAndSaves />
    </SheetSection>
  );
  const actions = (
    <SheetSection title="Actions">
      <ActionList grants={grants} onOpenInFeatures={openInFeatures} />
    </SheetSection>
  );
  const limited = (
    <SheetSection title="Limited uses">
      <LimitedUses variant={variant} onTabChange={onTabChange} />
    </SheetSection>
  );
  const defenses = (
    <SheetSection title="Defenses & senses">
      <Defenses />
    </SheetSection>
  );

  if (compact) {
    return (
      <div className={styles.compact}>
        {actions}
        {limited}
        {abilities}
        <ProficientSkillSummary />
        <Disclosure title="All skills" count={SKILL_ORDER.length} open={open.skills} onToggle={() => setOpen({ ...open, skills: !open.skills })}>
          <SkillList />
          <RankLegend />
        </Disclosure>
        <Disclosure title="Features & traits" count={grants.length} open={open.features} onToggle={() => setOpen({ ...open, features: !open.features })}>
          <AcquiredNames grants={grants} onOpenInFeatures={openInFeatures} />
        </Disclosure>
        {defenses}
      </div>
    );
  }

  const skills = (
    <SheetSection
      title="Skills"
      aside={
        <div className={styles.segmented} role="group" aria-label="Skill filter">
          <button
            type="button"
            className={styles.segment}
            aria-pressed={skillFilter === "all"}
            onClick={() => setSkillFilter("all")}
          >
            All
          </button>
          <button
            type="button"
            className={styles.segment}
            aria-pressed={skillFilter === "proficient"}
            onClick={() => setSkillFilter("proficient")}
          >
            Proficient
          </button>
        </div>
      }
    >
      <SkillList proficientOnly={skillFilter === "proficient"} />
      <RankLegend />
    </SheetSection>
  );
  const features = (
    <SheetSection title="Features & traits">
      <AcquiredNames grants={grants} onOpenInFeatures={openInFeatures} />
    </SheetSection>
  );
  const training = (
    <SheetSection title="Training">
      <Training />
    </SheetSection>
  );

  if (layout === "medium") {
    return (
      <div className={`${styles.columns} ${styles.medium}`}>
        <div className={styles.column}>{abilities}{skills}</div>
        <div className={styles.column}>{actions}{limited}{features}{defenses}{training}</div>
      </div>
    );
  }
  return (
    <div className={`${styles.columns} ${styles.wide}`}>
      <div className={styles.column}>{abilities}{skills}</div>
      <div className={styles.column}>{actions}{limited}</div>
      <div className={styles.column}>{features}{defenses}{training}</div>
    </div>
  );
}
