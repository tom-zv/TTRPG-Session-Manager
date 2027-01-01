import { isStable } from "shared/domain/encounters/dnd5e/entity.js";
import { useId, useRef, useState } from "react";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { isArmorChange } from "shared/domain/dnd5e/statChange.js";
import { isArmorBase } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { Button } from "src/components/Button/Button.js";
import { pendingBenefits } from "../build/VitalsPreview.js";
import { useBuildSave } from "../features/buildChanges.js";
import { ArmorRoll } from "../ArmorTraining.js";
import { ArmorFormulas } from "./ArmorFormulas.js";
import { canRun, isBound, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import type { PcQuickVitals } from "../PcSheetFrame.js";
import { useCommand } from "../useCommand.js";
import { describeEffect } from "../../items/itemFormat.js";
import { formatModifier } from "./AbilitiesAndSkills.js";
import { SheetPreview } from "./SheetPreview.js";
import { HpAdjust, HpFields, VitalsPopover } from "./VitalsForm.js";
import { conditionLabel } from "shared/domain/dnd5e/effects/conditionRules.js";
import styles from "./VitalsStrip.module.css";

const hpLabel = (current: number, max: number, temp: number) =>
  `${current} / ${max}${temp > 0 ? ` +${temp} temp` : ""}`;

/** What the total comes from: the manual value, the chosen formula, the worn armor or the armor option. */
function acLabel(sheet: PcSheet): string {
  const { ac, itemModifiers } = sheet.calculated;
  if (ac.manual !== undefined) return "Manual";
  const selected = ac.formulas.find(entry => entry.id === ac.selectedId);
  if (selected && !selected.eligible) return "Fallback";
  // With an eligible formula, only a better base that is no armor (a robe) counts.
  const worn = itemModifiers.find(({ effect, overruled }) => isArmorBase(effect) && !overruled);
  return worn?.item ?? selected?.label ?? ac.options.find(option => option.id === ac.selectedId)?.label ?? "Unarmored";
}

/** Health band for the HP bar: above half, half to a quarter, a quarter or less. */
export function healthBand(current: number, max: number): "healthy" | "wounded" | "critical" {
  if (max <= 0) return "healthy";
  const ratio = current / max;
  if (ratio > 0.5) return "healthy";
  return ratio > 0.25 ? "wounded" : "critical";
}

/** Current / max with a color-coded bar. The bar is decorative: the numbers carry the value. */
export function HpDisplay({
  current,
  max,
  temp,
  inlineLabel,
}: {
  current: number;
  max: number;
  temp: number;
  inlineLabel?: string;
}) {
  const percent = max > 0 ? Math.max(0, Math.min(100, (current / max) * 100)) : 0;
  return (
    <>
      <span className={styles.hpNumbers}>
        {inlineLabel && <span className={styles.hpInlineLabel}>{inlineLabel}</span>}
        <span className={styles.hpValue}>{current} / {max}</span>
        {temp > 0 && <span className={styles.hpTemp}> +{temp} temp</span>}
      </span>
      <span className={styles.hpBar} aria-hidden="true">
        <span className={styles.hpFill} style={{ width: `${percent}%` }} />
      </span>
    </>
  );
}

export function statusChips(sheet: PcSheet, quick?: PcQuickVitals): string[] {
  const authority = sheet.context.authority;
  const combat = authority.kind === "live" ? authority.combat : undefined;
  const chips: string[] = [];
  const { currentHp, exhaustion } = quick ?? sheet.vitals;
  const conditions = quick?.conditions ?? [
    ...sheet.vitals.conditions.map(condition => condition.name),
    ...(combat?.conditions ?? []).map(condition => condition.name),
  ];
  if (exhaustion > 0) chips.push(`Exhaustion ${exhaustion}`);
  chips.push(...conditions.map(conditionLabel));
  if (quick ? quick.concentrating : combat?.isConcentrating) chips.push("Concentrating");
  // A quick sheet has the board's own line for it.
  if (!quick && combat?.reactionSpent) chips.push("Reaction used");

  const saves = quick ? quick.deathSaves : combat;
  if (saves && (currentHp === 0 || saves.deathSaveSuccesses + saves.deathSaveFailures > 0)) {
    const { deathSaveSuccesses: successes, deathSaveFailures: failures } = saves;
    if (conditions.some(name => /^dead(?: · lasting)?$/i.test(name))) return chips;
    if (exhaustion >= 6 || failures >= 3) chips.push("Dead");
    else if (isStable({ currentHp, deathSaveSuccesses: successes, deathSaveFailures: failures, stable: saves.stable })) chips.push("Stable");
    else chips.push(quick ? `Death saves ${successes}✓ ${failures}✗` : `Death saves ${successes} successes, ${failures} failures`);
  }
  return chips;
}

export function StatusChips({ sheet, quick }: { sheet: PcSheet; quick?: PcQuickVitals }) {
  const chips = statusChips(sheet, quick);
  if (chips.length === 0) return null;
  return (
    <ul className={styles.chips} aria-label="Status">
      {chips.map((chip, index) => <li key={`${chip}-${index}`} className={styles.chip}>{chip}</li>)}
    </ul>
  );
}

export function InspirationToggle({ short = false }: { short?: boolean }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const inspired = sheet.play.inspired;
  const setInspired = (from: PcSheet): PcSheetCommand => ({ kind: "setInspiration", inspired: !inspired, expected: { play: from.revisions.play } });
  return (
    <span className={styles.control}>
      <button
        type="button"
        className={styles.inspiration}
        aria-pressed={inspired}
        aria-busy={command.pending || undefined}
        aria-label={short ? "Heroic Inspiration" : undefined}
        title={short ? "Heroic Inspiration" : undefined}
        disabled={!canRun(context, "setInspiration") || command.blocked}
        onClick={() => void command.submit(
          setInspired(sheet),
          {
            rebuild: setInspired,
            describe: next => next.play.inspired ? "Heroic Inspiration gained." : "Heroic Inspiration spent.",
            current: next => next.play.inspired ? "You have Heroic Inspiration." : "You do not have Heroic Inspiration.",
          },
        )}
      >
        <span className={styles.inspirationStar} aria-hidden="true">★</span> {short ? "Inspiration" : "Heroic Inspiration"}
      </button>
      <CommandNote command={command} />
    </span>
  );
}

/** Every armor calculation the sheet knows, with the one in use marked. */
function ArmorClassBreakdown() {
  const { sheet } = usePcSheetAdapter();
  const { ac } = sheet.calculated;
  const save = useBuildSave();
  const manual = ac.manual !== undefined;
  const itemArmor = sheet.calculated.itemModifiers.filter(modifier => isArmorChange(modifier.effect));
  return (
    <article className={styles.acPreview}>
      <header>
        <strong>Armor Class {ac.total}</strong>
        <span className={styles.muted}>{manual ? "Set manually" : acLabel(sheet)}</span>
      </header>
      {ac.formulas.length > 0 ? (
        <>
          <ArmorFormulas ac={ac} disabled={save.command.locked || !sheet.context.capabilities.editBuild}
            select={selectedId => void save.save(build => ({ ...build, armor: { ...build.armor, selectedId, manual: null } }),
              { describe: next => `Armor Class ${next.calculated.ac.total}.` })} />
          {save.localIssues.map(issue => <p key={issue.path} role="alert">{issue.message}</p>)}
          <CommandNote command={save.command} />
        </>
      ) : ac.options.length > 0 ? (
        <ul className={styles.acOptions}>
          {ac.options.map(option => {
            const active = !manual && option.id === ac.selectedId;
            return (
              <li key={option.id} className={styles.acOption} data-active={active || undefined}>
                <span className={styles.acOptionName}>
                  {option.label}
                  {active && <span className="visually-hidden"> (in use)</span>}
                  {option.condition && <span className={styles.muted}>{option.condition}</span>}
                </span>
                <span className={styles.acOptionTotal}>{option.total}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.muted}>Unarmored: {ac.unarmored}</p>
      )}
      {itemArmor.length > 0 && (
        <ul className={styles.acOptions} aria-label="From items">
          {itemArmor.map((modifier, index) => (
            <li key={`${modifier.rowId}-${index}`} className={styles.acOption}>
              <span className={styles.acOptionName}>
                {modifier.item}
                <span className={styles.muted}>{describeEffect(modifier.effect)}{modifier.overruled ? " (not counted)" : ""}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {manual && <p className={styles.muted}>A manual Armor Class of {ac.manual} replaces these.</p>}
    </article>
  );
}

/** The AC shield: total in a crest, its source beneath, and a preview of every armor option. */
function ArmorClassShield() {
  const { sheet } = usePcSheetAdapter();
  const { ac } = sheet.calculated;
  const source = acLabel(sheet);
  return (
    <div className={styles.acShield}>
      <SheetPreview label={`Armor Class ${ac.total}, ${source}`} closeLabel="Close Armor Class" preview={<ArmorClassBreakdown />}>
        <svg className={styles.acCrest} viewBox="0 0 64 72" aria-hidden="true">
          <path d="M32 2 L60 12 V34 C60 52 47 64 32 70 C17 64 4 52 4 34 V12 Z" />
        </svg>
        <span className={styles.acLabel} aria-hidden="true">AC</span>
        <span className={styles.acValue}><span className="visually-hidden">Armor Class</span> {ac.total}</span>
      </SheetPreview>
      <span className={styles.acSource} title={source}>{source}</span>
    </div>
  );
}

/** The bar's fill, then temporary HP as its own segment on the same scale. Decorative. */
function HpBar({ current, max, temp }: { current: number; max: number; temp: number }) {
  const scale = Math.max(1, max, current + temp);
  return (
    <span className={styles.hpBar} data-size="large" aria-hidden="true">
      <span className={styles.hpFill} style={{ width: `${(Math.max(0, current) / scale) * 100}%` }} />
      {temp > 0 && <span className={styles.hpTempFill} style={{ width: `${(temp / scale) * 100}%` }} />}
    </span>
  );
}

/**
 * The Play vitals module, in the sheet's neutral tones: AC crest, hit points (Damage and Heal inline,
 * the numbers open exact and temporary HP), then initiative, speed and Heroic Inspiration as one line.
 * The HP bar carries the theme color and turns amber, then red, as HP drops; Inspiration is gold when held.
 */
export function PlayVitals() {
  const { sheet, context } = usePcSheetAdapter();
  const settle = useCommand();
  const [editingVitals, setEditingVitals] = useState(false);
  const hpRef = useRef<HTMLButtonElement>(null);
  const vitalsId = useId();
  const bound = isBound(context);
  const editable = !bound && (["setHp", "setTempHp", "damage"] as const).some(kind => canRun(context, kind));
  const { vitals, calculated } = sheet;
  const hp = hpLabel(vitals.currentHp, vitals.maxHp, vitals.tempHp);
  const showVitals = editingVitals && editable;
  const numbers = (
    <>
      <span className={styles.hpCurrent}>{vitals.currentHp}</span>
      <span className={styles.hpMax}>/ {vitals.maxHp}</span>
      {vitals.tempHp > 0 && <span className={styles.hpTemp}>+{vitals.tempHp} temp</span>}
    </>
  );

  return (
    <section className={styles.vitals} aria-label="Combat vitals">
      <ArmorClassShield />
      <div className={styles.hpLine} data-health={healthBand(vitals.currentHp, vitals.maxHp)}>
        <span className={styles.vitalLabel} aria-hidden="true">HP</span>
        {editable ? (
          <button
            ref={hpRef}
            type="button"
            className={styles.hpNumbersButton}
            aria-haspopup="dialog"
            aria-expanded={showVitals}
            aria-controls={showVitals ? vitalsId : undefined}
            aria-label={`Hit points ${hp}. Edit vitals`}
            title="Set exact or temporary HP"
            onClick={() => setEditingVitals(open => !open)}
          >
            {numbers}
          </button>
        ) : <span className={styles.hpNumbersStatic} role="group" aria-label={`Hit points ${hp}`}>{numbers}</span>}
        {editable && <div className={styles.hpControls}><HpAdjust /></div>}
        <HpBar current={vitals.currentHp} max={vitals.maxHp} temp={vitals.tempHp} />
      </div>
      {showVitals && (
        <VitalsPopover id={vitalsId} label="Edit vitals" title="Vitals" anchorRef={hpRef} onClose={() => setEditingVitals(false)}>
          <HpFields />
        </VitalsPopover>
      )}
      <div className={styles.statLine}>
        <dl className={styles.statBar}>
          <div className={styles.statCell}>
            <dt>Initiative</dt>
            <dd className={styles.statValue}>{formatModifier(calculated.initiative.total)}<ArmorRoll ability={calculated.initiative.ability} /></dd>
          </div>
          <div className={styles.statCell}>
            <dt>Speed</dt>
            <dd className={styles.statValue}>{calculated.speeds.walk ?? 0} ft</dd>
          </div>
        </dl>
        <InspirationToggle short />
      </div>
      {(calculated.hp.owed !== 0 || settle.note) && (
        <div className={styles.pendingHp} role="group" aria-label="Maximum HP">
          {calculated.hp.owed !== 0 && (
            <>
              <span>{pendingBenefits(sheet)} {bound && "Settle after the encounter."}</span>
              <Button size="sm" variant="secondary" disabled={bound || settle.locked || !canRun(context, "settleMaxHp")}
                onClick={() => void settle.submit({
                  kind: "settleMaxHp", expected: { build: sheet.revisions.build, play: sheet.revisions.play },
                }, { describe: next => `Maximum HP ${next.entity.hp}.` })}>
                Settle max HP
              </Button>
            </>
          )}
          <CommandNote command={settle} />
        </div>
      )}
    </section>
  );
}
