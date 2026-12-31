import { useId, useState, type RefObject } from "react";
import { FiX } from "react-icons/fi";
import type { PcMonkRest, PcPoolId, PcPoolView, PcRest, PcRestKind, PcSheet } from "shared/DTO/pcSheets/types.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { applyPcSheetCommand, pcRestRecovery } from "shared/domain/encounters/dnd5e/pcResources.js";
import { arcaneGrimoire, arcaneRecoveryBudget } from "shared/domain/encounters/dnd5e/pcWizard/items.js";
import { wizardFeature, isWizard } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { wizardPool } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import { mysticFocus } from "shared/domain/encounters/dnd5e/pcMonk/mysticFocus.js";
import { canReceiveCharm } from "shared/domain/encounters/dnd5e/pcWarcraft/renown.js";
import { WizardDialog } from "../wizard/WizardTools.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcSheetAdapter } from "../adapter.js";
import { artificerRestChanges } from "../artificer/rest.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { useDraftSubmission } from "../useDraftSubmission.js";
import { DruidRest, shortRestChoices, type DruidRestChoices } from "../druid/DruidRest.js";
import { pcDruid } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { druidRestChanges } from "../druid/restChanges.js";
import { PrimalBeastRest, primalBeastOpen, primalBeastRest, primalBeastRestChanges, type PrimalBeastDraft } from "../ranger/PrimalBeastRest.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import { MysticSlotChoice } from "../monk/MysticSlotChoice.js";
import { BrewChoice } from "../monk/BrewChoice.js";
import { DedicateWeapon } from "../monk/DedicateWeapon.js";
import { StaysSpent } from "./StaysSpent.js";
import styles from "./RestDialog.module.css";

type HitDieRoll = { poolId: PcPoolId; roll: number };
type RecoveryChoice = { amount: number; conditionMet: boolean };

type Draft = {
  beast?: PrimalBeastDraft;
  druid?: DruidRestChoices;
  mysticSlot?: PcPoolId;
  monk?: PcMonkRest;
  rolls: HitDieRoll[];
  optional: PcPoolId[];
  recoveries: Partial<Record<PcPoolId, RecoveryChoice>>;
  arcane: Partial<Record<PcPoolId, number>>;
  holdingBook?: boolean;
  prepare?: boolean;
  sanctuary?: "cenarion" | "earthen";
  paladinAwake?: boolean;
  /** Long rest: the rest spans a dawn, so what recovers at dawn refills too (design §5 default). */
  dawn: boolean;
};

const EMPTY: Draft = { rolls: [], optional: [], recoveries: {}, arcane: {}, dawn: true };
const challenging = (sheet: PcSheet) => sheet.play.paladin?.groups?.some(group => group.rule === "challenge");

// Prayer of Healing uses the same Short Rest controls and the same choices within the paid cast.
export { EMPTY as emptyRestDraft, HitDiceSection, RecoveryChoices, ArcaneRecoveryChoice, restSelection, previewRest };

/** The rest selection exactly as it will be sent. */
function restSelection(kind: PcRestKind, draft: Draft, sheet: PcSheet): PcRest {
  const recoveries = Object.entries(draft.recoveries)
    .filter((entry): entry is [PcPoolId, RecoveryChoice] => !!entry[1] && entry[1].amount > 0)
    .map(([poolId, choice]) => ({ poolId, amount: choice.amount, ...(choice.conditionMet ? { conditionMet: true as const } : {}) }));
  const beast = primalBeastRest(sheet, draft.beast);
  if (kind === "long") return { kind: "long", completed: true, ...(beast.long && { beast: beast.long }), ...draft.monk, ...(draft.dawn ? { dawn: true } : {}),
    ...(draft.druid?.omen && { druidOmen: draft.druid.omen }), ...(draft.druid?.land && { druidLand: draft.druid.land }),
    ...(draft.sanctuary === "cenarion" && canReceiveCharm(sheet.build, sheet.play, "cenarion") && { cenarionSanctuary: true }),
    ...(draft.sanctuary === "earthen" && canReceiveCharm(sheet.build, sheet.play, "earthen") && { earthenSanctuary: true }),
    ...(draft.paladinAwake && challenging(sheet) && { paladinAwake: true }),
    ...(recoveries.length ? { recoveries } : {}) };
  const optional = sheet.calculated.optionalRecoveries
    .filter(choice => !choice.unavailable && draft.optional.includes(choice.allowanceId))
    .map(choice => choice.allowanceId);
  const tracker = sheet.calculated.pools.find(pool => pool.kind === "arcaneRecovery" && pool.current > 0);
  const slots = Object.entries(draft.arcane)
    .filter((entry): entry is [PcPoolId, number] => (entry[1] ?? 0) > 0)
    .map(([poolId, amount]) => ({ poolId, amount }));
  return {
    kind: "short", completed: true,
    ...(beast.short && { beast: beast.short }),
    ...shortRestChoices(draft.druid),
    ...draft.monk,
    ...(draft.mysticSlot ? { mysticSlot: draft.mysticSlot } : {}),
    ...(optional.length ? { optional } : {}),
    ...(draft.rolls.length ? { hitDice: draft.rolls } : {}),
    ...(recoveries.length ? { recoveries } : {}),
    ...(tracker?.classId && slots.length ? { arcaneRecovery: { classId: tracker.classId, slots, ...(draft.holdingBook === false && { holdingBook: false }) } } : {}),
  };
}

/** One before → after line; `of` is the capacity, when the value has one. `ends` names an expiring condition. */
type Change = { label: string; before: number; after: number; of?: number } | { label: string; ends: string };

type Preview =
  /** `stays`: the pools the rest leaves with the same uses spent, as they are after it. */
  | { ok: true; changes: Change[]; stays: PcPoolView[]; play: PcSheet["play"]; healed: number; hpAfter: number; maximum: number }
  | { ok: false; message: string };

/** Uses step 01's planner on the canonical sheet; the component never applies rest rules itself. */
function previewRest(sheet: PcSheet, rest: PcRest): Preview {
  const result = applyPcSheetCommand(sheet, {
    kind: "rest", rest, expected: { build: sheet.revisions.build, play: sheet.revisions.play },
  });
  if (!result.ok) {
    return { ok: false, message: result.issue.kind === "invalid" ? result.issue.issues.map(issue => issue.message).join(" ") : result.issue.message };
  }
  const { change } = result;
  const play = change.play ?? sheet.play;
  const hpAfter = change.currentHp ?? sheet.vitals.currentHp;
  const { calculated: after, vitals: { maxHp: maximum } } = projectPcSheet({
    ...sheet, play, build: change.build ?? sheet.build, currentHp: hpAfter, inventory: change.items ?? sheet.inventory.items,
  });
  const changes: Change[] = [];
  const stays: PcPoolView[] = [];
  changes.push(...druidRestChanges(sheet, play, rest));
  if (maximum !== sheet.vitals.maxHp) changes.push({ label: "Maximum HP", before: sheet.vitals.maxHp, after: maximum });
  if (hpAfter !== sheet.vitals.currentHp) changes.push({ label: "Hit points", before: sheet.vitals.currentHp, after: hpAfter, of: maximum });
  if (challenging(sheet) && !play.paladin?.groups?.some(group => group.rule === "challenge")) {
    changes.push({ label: "Champion Challenge ends", ends: "Sleep incapacitates you" });
  }
  const prior = sheet.play.paladin;
  if (play.paladin?.rest?.prepare && !prior?.rest?.prepare) changes.push({ label: "Change choices", ends: "Replace one prepared Paladin spell" });
  if (play.paladin?.rest?.mastery && !prior?.rest?.mastery) changes.push({ label: "Change choices", ends: "Change one or both Weapon Masteries" });
  if (play.paladin?.forging?.transfer && !prior?.forging?.transfer) {
    changes.push({ label: "Runeforging", ends: prior?.forging?.inscribed ? "Transfer your rune" : "Inscribe a melee weapon" });
  }
  if (play.tempHp !== sheet.play.tempHp) changes.push({ label: "Temporary HP", before: sheet.play.tempHp, after: play.tempHp });
  if (play.exhaustion !== sheet.play.exhaustion) changes.push({ label: "Exhaustion", before: sheet.play.exhaustion, after: play.exhaustion });
  for (const pool of sheet.calculated.pools) {
    const next = after.pools.find(entry => entry.id === pool.id);
    if (next && next.current !== pool.current) changes.push({ label: pool.label, before: pool.current, after: next.current, of: next.capacity });
    else if (next && next.current < next.capacity && !next.unlimited) stays.push(next);
    // Created slots end with the rest, and take their level's counter with them where the class has none.
    if (pool.created && !next?.created) changes.push({ label: "Created slots end", ends: `${pool.label} (${pool.created})` });
  }
  changes.push(...primalBeastRestChanges(sheet, play));
  changes.push(...artificerRestChanges(sheet, play, change.items));
  for (const condition of result.rest?.expires ?? []) changes.push({ label: "Condition ends", ends: condition.name });
  return { ok: true, changes, stays, play, healed: result.rest?.healed ?? 0, hpAfter, maximum };
}

/** Pools where the player chooses how much to recover on this rest (choice or conditional rules). */
function choicePools(sheet: PcSheet, kind: PcRestKind): { pool: PcPoolView; max: number; condition?: string }[] {
  return sheet.calculated.pools.flatMap(pool => {
    const rule = pcRestRecovery(pool, kind).find(entry => entry.kind === "choice" || (entry.kind === "fixed" && entry.condition));
    if (!rule || rule.kind === "all" || pool.spent === 0) return [];
    return [{ pool, max: Math.min(rule.amount, pool.spent), condition: rule.condition }];
  });
}

/** The choices still open in this dialog that would restore the pool, each checked against the rest's own planner. */
function openChoices(sheet: PcSheet, kind: PcRestKind, draft: Draft, pool: PcPoolView): string[] {
  const { id } = pool;
  const choices: [label: string, next: Draft][] = [];
  const recovery = choicePools(sheet, kind).find(entry => entry.pool.id === id);
  if (recovery) {
    choices.push([`Choose recoveries${recovery.condition ? ` (${recovery.condition})` : ""}`,
      { ...draft, recoveries: { ...draft.recoveries, [id]: { amount: recovery.max, conditionMet: true } } }]);
  }
  if (kind === "long") {
    if (!draft.dawn && pool.recovery.some(rule => rule.on === "dawn")) choices.push(["The rest lasts past dawn", { ...draft, dawn: true }]);
  } else {
    for (const { poolId, allowanceId, allowanceLabel, unavailable } of sheet.calculated.optionalRecoveries) {
      if (poolId === id && !unavailable) choices.push([allowanceLabel, { ...draft, optional: [...draft.optional, allowanceId] }]);
    }
    if (pool.kind === "slot" && (pool.slotLevel ?? 9) <= 5) {
      choices.push(["Arcane Recovery", { ...draft, arcane: { ...draft.arcane, [id]: 1 } }]);
      if (pcDruid(sheet.build)?.pool("natural-recovery")) {
        choices.push(["Natural Recovery", { ...draft, druid: { ...draft.druid, natural: { ...draft.druid?.natural, [id]: 1 } } }]);
      }
    }
    // Recovering any slot also restores a Bladesong. Another choice may already take one of them back.
    if (sheet.build.classes.some(entry => isWizard(entry) && wizardPool(sheet, entry, "bladesong")?.id === id)) {
      for (const slot of sheet.calculated.pools) {
        if (slot.kind === "slot" && (slot.slotLevel ?? 9) <= 5 && slot.spent > 0) choices.push(["Arcane Recovery", { ...draft, arcane: { [slot.id]: 1 } }]);
      }
    }
    if ((pool.kind === "slot" || pool.kind === "pact") && !draft.mysticSlot && mysticFocus(sheet.build)) choices.push(["Mystic Focus", { ...draft, mysticSlot: id }]);
  }
  const open = new Set<string>();
  for (const [label, next] of choices) {
    if (open.has(label)) continue;
    const preview = previewRest(sheet, restSelection(kind, next, sheet));
    if (preview.ok && !preview.stays.some(entry => entry.id === id)) open.add(label);
  }
  return [...open];
}

function HitDiceSection({ draft, setDraft, preview }: { draft: Draft; setDraft: (draft: Draft) => void; preview: Preview }) {
  const { sheet, rollDie } = usePcSheetAdapter();
  const [entries, setEntries] = useState<Partial<Record<PcPoolId, string>>>({});
  const hitDice = sheet.calculated.pools.filter(pool => pool.kind === "hitDie");
  const atMax = preview.ok ? preview.hpAfter >= preview.maximum : sheet.vitals.currentHp >= sheet.vitals.maxHp;
  const con = sheet.calculated.abilities.con.modifier;

  const add = (pool: PcPoolView, roll: number) => {
    setDraft({ ...draft, rolls: [...draft.rolls, { poolId: pool.id, roll }] });
    setEntries({ ...entries, [pool.id]: "" });
  };

  return (
    <fieldset className={styles.fieldset}>
      <legend>Spend Hit Dice</legend>
      <p className={styles.muted}>
        Each die heals its roll {formatModifier(con)} (Constitution), minimum 1 per die, up to your maximum HP.
      </p>
      {atMax && <p className={styles.muted}>At maximum HP. No more Hit Dice can be spent.</p>}
      {hitDice.map(pool => {
        const selected = draft.rolls.filter(roll => roll.poolId === pool.id).length;
        const left = pool.current - selected;
        const text = entries[pool.id] ?? "";
        const value = Number(text);
        const valid = text.trim() !== "" && Number.isInteger(value) && value >= 1 && value <= (pool.die ?? 0);
        const disabled = left <= 0 || atMax;
        const inputId = `${pool.id}-roll`;
        return (
          <div key={pool.id} className={styles.poolRow}>
            <span className={styles.poolLabel}>
              <span className={styles.poolName}>{pool.label}</span>
              <span className={styles.poolCount}>{left} / {pool.capacity} left</span>
            </span>
            <span className={styles.rollControls}>
              <label className="visually-hidden" htmlFor={inputId}>Result for {pool.label}</label>
              <input
                id={inputId}
                className={styles.rollInput}
                type="number"
                inputMode="numeric"
                min={1}
                max={pool.die}
                step={1}
                placeholder={pool.die ? `1–${pool.die}` : undefined}
                value={text}
                disabled={disabled}
                onChange={event => setEntries({ ...entries, [pool.id]: event.target.value })}
                onKeyDown={event => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  if (!disabled && valid) add(pool, value);
                }}
              />
              <Button size="sm" disabled={disabled || !valid} aria-label={`Add ${pool.label} result`} onClick={() => add(pool, value)}>
                Add
              </Button>
              {rollDie && pool.die && (
                <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Roll d${pool.die} for ${pool.label}`} onClick={() => add(pool, rollDie(pool.die ?? 6))}>
                  Roll d{pool.die}
                </Button>
              )}
            </span>
          </div>
        );
      })}
      {draft.rolls.length > 0 && (
        <ol className={styles.rollList} aria-label="Hit Dice results">
          {draft.rolls.map((roll, index) => {
            const pool = hitDice.find(entry => entry.id === roll.poolId);
            return (
              <li key={index} className={styles.rollChip}>
                <span className={styles.rollDie}>d{pool?.die}</span> {roll.roll}
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon={<FiX aria-hidden="true" />}
                  aria-label={`Remove d${pool?.die} result ${roll.roll}`}
                  onClick={() => setDraft({ ...draft, rolls: draft.rolls.filter((_, other) => other !== index) })}
                />
              </li>
            );
          })}
        </ol>
      )}
    </fieldset>
  );
}

function RecoveryChoices({ kind, draft, setDraft }: { kind: PcRestKind; draft: Draft; setDraft: (draft: Draft) => void }) {
  const { sheet } = usePcSheetAdapter();
  const pools = choicePools(sheet, kind);
  if (pools.length === 0) return null;
  return (
    <fieldset className={styles.fieldset}>
      <legend>Choose recoveries</legend>
      {pools.map(({ pool, max, condition }) => {
        const choice = draft.recoveries[pool.id] ?? { amount: 0, conditionMet: false };
        const inputId = `${pool.id}-recover`;
        return (
          <div key={pool.id} className={styles.poolRow}>
            <label htmlFor={inputId} className={styles.poolLabel}>
              <span className={styles.poolName}>{pool.label}</span>
              <span className={styles.poolCount}>up to {max}</span>
            </label>
            <input
              id={inputId}
              className={styles.rollInput}
              type="number"
              min={0}
              max={max}
              step={1}
              value={choice.amount}
              onChange={event => setDraft({ ...draft, recoveries: { ...draft.recoveries, [pool.id]: { ...choice, amount: Math.max(0, Math.trunc(Number(event.target.value) || 0)) } } })}
            />
            {condition && (
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={choice.conditionMet}
                  onChange={event => setDraft({ ...draft, recoveries: { ...draft.recoveries, [pool.id]: { ...choice, conditionMet: event.target.checked } } })}
                />
                {condition}
              </label>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

function ArcaneRecoveryChoice({ draft, setDraft }: { draft: Draft; setDraft: (draft: Draft) => void }) {
  const { sheet } = usePcSheetAdapter();
  const tracker = sheet.calculated.pools.find(pool => pool.kind === "arcaneRecovery" && pool.current > 0);
  const expended = sheet.calculated.pools.filter(pool => pool.kind === "slot" && (pool.slotLevel ?? 9) <= 5 && pool.spent > 0);
  if (!tracker || expended.length === 0) return null;
  const entry = sheet.build.classes.find(row => row.id === tracker.classId);
  const spent = expended.reduce((sum, pool) => sum + (pool.slotLevel ?? 0) * (draft.arcane[pool.id] ?? 0), 0);
  const budget = entry && arcaneRecoveryBudget(sheet, entry.level);
  return (
    <fieldset className={styles.fieldset}>
      <legend>Arcane Recovery {tracker.capacity === 1 ? "(once per long rest)" : `(${tracker.current} of ${tracker.capacity} left · Grimoire Infinitus)`}</legend>
      {entry && <>
        <p className={styles.muted} aria-live="polite">{spent} of {budget} slot levels · study your spellbook{arcaneGrimoire(sheet) && " · includes +1 from Arcane Grimoire"}</p>
        {wizardFeature(sheet.build, entry, "bladesong") && <p className={styles.muted}>Using Arcane Recovery also restores one expended Bladesong.</p>}
        {wizardFeature(sheet.build, entry, "gravePower") && sheet.play.exhaustion > 0 && <label className={styles.checkRow}>
          <input type="checkbox" checked={draft.holdingBook !== false} onChange={event => setDraft({ ...draft, holdingBook: event.target.checked })} />
          Holding my spellbook · remove one level of Exhaustion with Arcane Recovery
        </label>}
      </>}
      {expended.map(pool => {
        const inputId = `${pool.id}-arcane`;
        return (
          <div key={pool.id} className={styles.poolRow}>
            <label htmlFor={inputId} className={styles.poolLabel}>
              <span className={styles.poolName}>{pool.label}</span>
              <span className={styles.poolCount}>{pool.spent} expended</span>
            </label>
            <input
              id={inputId}
              className={styles.rollInput}
              type="number"
              min={0}
              max={pool.spent}
              step={1}
              value={draft.arcane[pool.id] ?? 0}
              onChange={event => setDraft({ ...draft, arcane: { ...draft.arcane, [pool.id]: Math.max(0, Math.trunc(Number(event.target.value) || 0)) } })}
            />
          </div>
        );
      })}
    </fieldset>
  );
}

function ChangeRow({ change }: { change: Change }) {
  if ("ends" in change) {
    return (
      <li className={styles.change}>
        <span className={`${styles.changeLabel} ${styles.endsLabel}`}>{change.label}</span>{" "}
        <span className={styles.changeEnds}>{change.ends}</span>
      </li>
    );
  }
  const gain = change.after > change.before;
  return (
    <li className={styles.change}>
      <span className={styles.changeLabel}>{change.label}</span>{" "}
      <span className={styles.changeValue}>
        <span className={styles.before}>{change.before}</span>
        <span className={styles.arrow} aria-hidden="true"> → </span>
        <span className="visually-hidden"> to </span>
        <span className={gain ? styles.gain : styles.after}>{change.after}</span>
        {change.of !== undefined && <span className={styles.of}> / {change.of}</span>}
      </span>
    </li>
  );
}

type RestDialogProps = {
  kind: PcRestKind | null;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

/** Preview, then confirm one rest command (design §4 Rest). */
export function RestDialog(props: RestDialogProps) {
  // Each opening owns its draft and inline command notes. The write gate lives in the sheet.
  return props.kind && <OpenRestDialog {...props} key={props.kind} kind={props.kind} />;
}

function OpenRestDialog({ kind, onClose, returnFocusRef }: RestDialogProps & { kind: PcRestKind }) {
  const { sheet } = usePcSheetAdapter();
  const command = useCommand();
  const listId = useId();
  const submission = useDraftSubmission();
  const [draft, updateDraft] = useState<Draft>(EMPTY);
  const setDraft = (next: Draft) => {
    submission.changed();
    updateDraft(next);
  };
  const [preparing, prepare] = useState(false);
  const wizard = sheet.build.classes.find(entry => isWizard(entry) && (kind === "long"
    || wizardFeature(sheet.build, entry, "memorize") || wizardFeature(sheet.build, entry, "awakened")));

  if (preparing && wizard) return <WizardDialog classId={wizard.id} initial="prepare" anchor={returnFocusRef} onClose={onClose} />;
  const rest = restSelection(kind, draft, sheet);
  const preview = previewRest(sheet, rest);
  const beastOpen = primalBeastOpen(sheet, kind, draft.beast);
  const title = kind === "short" ? "Short rest" : "Long rest";

  return (
    <Dialog isOpen onClose={onClose} title={title} returnFocusRef={returnFocusRef}>
      <form
        className={styles.form}
        onChangeCapture={submission.changed}
        onSubmit={async event => {
          event.preventDefault();
          if (!preview.ok || command.locked || beastOpen) return;
          const isCurrent = submission.begin();
          const outcome = await command.submit(
            { kind: "rest", rest, expected: { build: sheet.revisions.build, play: sheet.revisions.play } },
            {
              describe: next => `${title} complete. Hit points ${next.vitals.currentHp} of ${next.vitals.maxHp}.`,
              current: next => isCurrent() ? `Hit points ${next.vitals.currentHp} of ${next.vitals.maxHp}. The preview now shows the current sheet.` : undefined,
            },
          );
          if (outcome?.kind === "ok" && isCurrent()) {
            if (wizard && draft.prepare) prepare(true);
            else onClose();
          }
        }}
      >
        {kind === "short" && <HitDiceSection draft={draft} setDraft={setDraft} preview={preview} />}
        <RecoveryChoices kind={kind} draft={draft} setDraft={setDraft} />
        {kind === "long" && (
          <label className={styles.checkRow}>
            <input type="checkbox" checked={draft.dawn} onChange={event => setDraft({ ...draft, dawn: event.target.checked })} />
            The rest lasts past dawn
          </label>
        )}
        {kind === "long" && challenging(sheet) && <label className={styles.checkRow}>
          <input type="checkbox" checked={!!draft.paladinAwake} onChange={event => setDraft({ ...draft, paladinAwake: event.target.checked })} />
          A trait let me stay conscious throughout this rest · keep Champion Challenge
        </label>}
        {kind === "long" && canReceiveCharm(sheet.build, sheet.play, "cenarion") && <label className={styles.checkRow}>
          <input type="checkbox" checked={draft.sanctuary === "cenarion"}
            onChange={event => setDraft({ ...draft, sanctuary: event.target.checked ? "cenarion" : undefined })} />
          Rest in a Cenarion Circle sanctuary · gain a Charm of Restoration with 3 charges
        </label>}
        {kind === "long" && canReceiveCharm(sheet.build, sheet.play, "earthen") && <label className={styles.checkRow}>
          <input type="checkbox" checked={draft.sanctuary === "earthen"}
            onChange={event => setDraft({ ...draft, sanctuary: event.target.checked ? "earthen" : undefined })} />
          Rest in an Earthen Ring sanctuary · gain a Charm of the Earthen Ring with 3 charges
        </label>}
        {kind === "short" && sheet.calculated.optionalRecoveries.map(({ allowanceId, allowanceLabel, restores, poolLabel, unavailable }) => (
          <label key={allowanceId} className={styles.checkRow}>
            <input
              type="checkbox"
              disabled={!!unavailable}
              checked={!unavailable && draft.optional.includes(allowanceId)}
              onChange={event => setDraft({
                ...draft,
                optional: event.target.checked
                  ? [...draft.optional, allowanceId]
                  : draft.optional.filter(id => id !== allowanceId),
              })}
            />
            <span>Use {allowanceLabel} to regain {restores} {poolLabel}. {unavailable}</span>
          </label>
        ))}
        {kind === "short" && <ArcaneRecoveryChoice draft={draft} setDraft={setDraft} />}
        <PrimalBeastRest kind={kind} value={draft.beast} change={beast => setDraft({ ...draft, beast })} after={preview.ok ? preview.play : undefined} />
        <DruidRest kind={kind} value={draft.druid} change={druid => setDraft({ ...draft, druid })} />
        <DedicateWeapon value={draft.monk?.dedicatedWeaponId} onChange={dedicatedWeaponId => setDraft({ ...draft, monk: { ...draft.monk, dedicatedWeaponId } })} />
        <BrewChoice kind={kind} value={draft.monk} onChange={monk => setDraft({ ...draft, monk })} />
        {kind === "short" && (
          <MysticSlotChoice
            trigger={{ kind: "rest", rest: restSelection(kind, { ...draft, mysticSlot: undefined }, sheet), expected: sheet.revisions }}
            value={draft.mysticSlot}
            onChange={mysticSlot => setDraft({ ...draft, mysticSlot })}
          />
        )}
        {wizard && <label className={styles.checkRow}>
          <input type="checkbox" checked={!!draft.prepare} onChange={event => setDraft({ ...draft, prepare: event.target.checked })} />
          {kind === "short" && wizardFeature(sheet.build, wizard, "memorize") ? "Swap one spell after this rest" : "Open spellbook after this rest"}
        </label>}
        <section className={styles.preview} aria-labelledby={listId}>
          <h3 id={listId} className={styles.previewHeading}>Changes</h3>
          {preview.ok ? (
            preview.changes.length > 0 ? (
              <ul className={styles.changes}>
                {preview.changes.map(change => <ChangeRow key={`${change.label}-${"ends" in change ? change.ends : ""}`} change={change} />)}
              </ul>
            ) : <p className={styles.muted}>Nothing to recover.</p>
          ) : <p className={styles.issue} role="alert">{preview.message}</p>}
        </section>
        {/* Stays mounted while a half-entered choice has no preview, so an opened list comes back open. */}
        <StaysSpent pools={preview.ok ? preview.stays : []} kind={kind} offers={pool => openChoices(sheet, kind, draft, pool)} />
        <CommandNote command={command} />
        <div className={styles.actions}>
          <Button variant="primary" type="submit" disabled={!preview.ok || command.locked || beastOpen} loading={command.pending}>
            Finish {title.toLowerCase()}
          </Button>
          <Button onClick={onClose}>{command.pending ? "Close preview" : "Cancel"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
