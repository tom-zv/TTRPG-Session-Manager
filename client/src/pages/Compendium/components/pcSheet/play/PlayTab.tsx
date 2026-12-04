import { useId, useState, type ReactNode } from "react";
import { FiChevronRight } from "react-icons/fi";
import type { PcGrantId, PcPoolView, PcRecoveryRule } from "shared/DTO/pcSheets/types.js";
import type { DamageModifier } from "shared/domain/encounters/dnd5e/entity.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter, type PcSheetTabChange } from "../adapter.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { AbilitiesAndSaves, ProficientSkillSummary, RankLegend, SKILL_ORDER, SkillList, formatModifier } from "./AbilitiesAndSkills.js";
import { AcquiredNames, acquiredGrants } from "./AcquiredNames.js";
import { ActionList } from "./ActionList.js";
import { chargeCounter, poolCounter, ResourceCounter } from "./ResourceCounter.js";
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

function Section({ title, children, heading }: { title: string; children: ReactNode; heading?: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h3 id={id} className={styles.sectionHeading}>{heading ?? title}</h3>
      {children}
    </section>
  );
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
      <ul className={styles.plainList}>
        {counters.map(pool => (
          <li key={pool.id}>
            <ResourceCounter label={pool.label} detail={recoveryLabel(pool.recovery)} {...poolCounter(pool.id)} />
          </li>
        ))}
        {charged.map(item => (
          <li key={item.rowId}>
            <ResourceCounter label={`${item.name} charges`} detail="Item charges" {...chargeCounter(item.rowId)} />
          </li>
        ))}
      </ul>
      {variant === "full" && slots.length > 0 && (
        <div className={styles.slotSummary}>
          <span className={styles.muted}>Spell slots</span>
          <span>{slots.map(pool => `${slotSummary(pool)} ${pool.current}/${pool.capacity}`).join(" · ")}</span>
          {onTabChange && <Button size="sm" variant="ghost" onClick={() => onTabChange("spells")}>Open Spells</Button>}
        </div>
      )}
    </>
  );
}

const damageList = (entries: DamageModifier[] | undefined) =>
  (entries ?? []).map(entry => entry.conditionNote ? `${entry.damageType} (${entry.conditionNote})` : entry.damageType).join(", ");

function Defenses() {
  const { sheet } = usePcSheetAdapter();
  const { entity } = sheet;
  const speeds = Object.entries(entity.speeds).filter(([mode, value]) => mode !== "walk" && value > 0)
    .map(([mode, value]) => `${mode} ${value} ft`).join(", ");
  const rows: [string, string][] = [
    ["Resistances", damageList(entity.resistances)],
    ["Vulnerabilities", damageList(entity.vulnerabilities)],
    ["Immunities", damageList(entity.immunities)],
    ["Condition immunities", (entity.conditionImmunities ?? [])
      .map(entry => entry.conditionNote ? `${entry.conditionName} (${entry.conditionNote})` : entry.conditionName).join(", ")],
    ["Senses", (entity.senses ?? []).join(", ")],
    ["Other speeds", speeds],
    ["Size", entity.size.charAt(0).toUpperCase() + entity.size.slice(1)],
  ];
  return (
    <dl className={styles.facts}>
      {rows.filter(([, value]) => value).map(([label, value]) => (
        <div key={label} className={styles.fact}>
          <dt>{label}</dt>
          <dd>{value}</dd>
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
          <dd>{values.length > 0 ? values.join(", ") : "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Play answers "what can I do right now?" (surfaces U4). */
export function PlayTab({ layout, variant = "full", onTabChange, disclosures, onDisclosuresChange }: PlayTabProps) {
  const { sheet } = usePcSheetAdapter();
  const [localDisclosures, setLocalDisclosures] = useState<PlayDisclosures>({ skills: false, features: false });
  const open = disclosures ?? localDisclosures;
  const setOpen = (next: PlayDisclosures) => (onDisclosuresChange ?? setLocalDisclosures)(next);

  const grants = acquiredGrants(sheet.build.features, sheet.legacyFeatures);
  const openInFeatures = variant === "full" && onTabChange
    ? (grantId: PcGrantId) => onTabChange("features", { grantId })
    : undefined;
  const compact = variant === "quick" || layout === "compact";

  const abilities = (
    <Section title="Abilities & saves" heading={<>Abilities &amp; saves <span className={styles.headingNote}>Proficiency {formatModifier(sheet.calculated.proficiency)}</span></>}>
      <AbilitiesAndSaves />
    </Section>
  );
  const actions = (
    <Section title="Actions">
      <ActionList grants={grants} onOpenInFeatures={openInFeatures} />
    </Section>
  );
  const limited = (
    <Section title="Limited uses">
      <LimitedUses variant={variant} onTabChange={onTabChange} />
    </Section>
  );
  const defenses = (
    <Section title="Defenses & senses">
      <Defenses />
    </Section>
  );

  if (compact) {
    return (
      <div className={styles.compact}>
        {actions}
        {limited}
        {abilities}
        <ProficientSkillSummary />
        <Disclosure title="All skills" count={SKILL_ORDER.length} open={open.skills} onToggle={() => setOpen({ ...open, skills: !open.skills })}>
          <RankLegend />
          <SkillList />
        </Disclosure>
        <Disclosure title="Features & traits" count={grants.length} open={open.features} onToggle={() => setOpen({ ...open, features: !open.features })}>
          <AcquiredNames grants={grants} onOpenInFeatures={openInFeatures} />
        </Disclosure>
        {defenses}
      </div>
    );
  }

  const skills = (
    <Section title="Skills">
      <RankLegend />
      <SkillList />
    </Section>
  );
  const features = (
    <Section title="Features & traits">
      <AcquiredNames grants={grants} onOpenInFeatures={openInFeatures} />
    </Section>
  );
  const training = (
    <Section title="Training">
      <Training />
    </Section>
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
