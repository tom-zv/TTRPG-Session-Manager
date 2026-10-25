import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { FiArrowDown, FiArrowUp, FiChevronDown, FiChevronRight, FiPlus, FiX } from "react-icons/fi";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type {
  PcAbility, PcBuild, PcBuildSave, PcClass, PcClassId, PcModifierInput, PcOrigin, PcPoolView, PcRank, PcSheet, PcSkill,
} from "shared/DTO/pcSheets/types.js";
import { detachRemovedClasses, withoutLostPoolLinks } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { calculatePcSheet, PC_LIMITS, PC_SKILL_ABILITIES, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_LIMITS, PLAYER_CHARACTER_SIZES } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { capitalize } from "src/utils/text.js";
import { formatSignedNumber } from "src/pages/EncounterManager/components/dnd5e/Shared/dnd5eUtils.js";
import { Button } from "src/components/Button/Button.js";
import { NumberStepper } from "src/components/FormControls/NumberStepper.js";
import { appendTag, TagInput } from "src/components/FormControls/TagInput.js";
import { clampNumber, formatNumberValue, parseNumber } from "src/components/FormControls/utils.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { useUnloadWarning } from "../../sheetEditor/DraftSlot.js";
import { ConfirmPrompt } from "../../sheetEditor/SheetEditorToolbar.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { changedAcquisitions, keepRules, lostRules, NO_ANSWERS, refusedLines, type AcquireAnswers } from "../features/acquireDraft.js";
import { AcquirePlanList } from "../features/AcquirePlanList.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import type { PcOptionFilter } from "../features/OptionLibrary.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { catalogOrigin, newLocalId, sameJson } from "../features/buildChanges.js";
import { ClassRulesFields } from "./ClassRulesFields.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { SheetSection } from "../ui/SheetPrimitives.js";
import styles from "./PcBuildEditor.module.css";

type Training = keyof PcBuild["training"];
const TRAINING: Record<Training, string> = { armor: "Armor", weapons: "Weapons", tools: "Tools", languages: "Languages" };
const TRAINING_PLACEHOLDERS: Record<Training, string> = {
  armor: "Add armor proficiency…",
  weapons: "Add weapon proficiency…",
  tools: "Add tool proficiency…",
  languages: "Add language…",
};
const EMPTY_PENDING_TRAINING: Record<Training, string> = { armor: "", weapons: "", tools: "", languages: "" };

function resolveTraining(
  training: Record<Training, string[]>,
  pending: Record<Training, string>,
): Record<Training, string[]> {
  return Object.fromEntries(
    (Object.keys(TRAINING) as Training[]).map(key => [key, appendTag(training[key], pending[key])]),
  ) as Record<Training, string[]>;
}

function normalizeModifierInput(input: PcModifierInput): PcModifierInput | undefined {
  const next: PcModifierInput = {};
  if (input.rank !== undefined) next.rank = input.rank;
  if (input.adjustment !== undefined && input.adjustment !== 0) next.adjustment = input.adjustment;
  if (input.totalOverride !== undefined) next.totalOverride = input.totalOverride;
  return Object.keys(next).length > 0 ? next : undefined;
}

function updateModifierMap<K extends string>(
  current: Partial<Record<K, PcModifierInput>>,
  key: K,
  value: PcModifierInput | undefined,
): Partial<Record<K, PcModifierInput>> {
  const next = { ...current };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

const ABILITIES: Record<PcAbility, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

const SKILLS = Object.keys(PC_SKILL_ABILITIES) as PcSkill[];
const RANKS: Record<PcRank, string> = { none: "None", half: "Half", proficient: "Proficient", expertise: "Expertise" };
const noClassDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });


function parseFiniteNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function isActiveModifier(input?: PcModifierInput): boolean {
  if (!input) return false;
  return input.rank !== undefined || (input.adjustment ?? 0) !== 0 || input.totalOverride != null;
}

function formatSlotPill(pool: PcPoolView): string {
  const count = `${pool.capacity} ${pool.capacity === 1 ? "slot" : "slots"}`;
  if (pool.kind === "pact") return `Pact L${pool.slotLevel ?? 1} · ${count}`;
  if (pool.slotLevel !== undefined) return `L${pool.slotLevel} · ${count}`;
  return `${pool.label} · ${count}`;
}

/** Stat-block values the build editor owns, as typed. Lists are comma-separated; blank means none. */
const BASICS = {
  name: "Name", imageUrl: "Portrait URL", size: "Size", maxHp: "Maximum HP", armorClass: "Armor Class",
  walk: "Walk", climb: "Climb", swim: "Swim", fly: "Fly", burrow: "Burrow",
  senses: "Senses", resistances: "Resistances", immunities: "Immunities", vulnerabilities: "Vulnerabilities",
  conditionImmunities: "Condition immunities",
} as const;
type Basic = keyof typeof BASICS;
const BASIC_KEYS = Object.keys(BASICS) as Basic[];
const SPEEDS = ["walk", "climb", "swim", "fly", "burrow"] as const;
const DEFENSES = ["resistances", "immunities", "vulnerabilities"] as const;

/** Commas inside a note ("fire (while raging, unarmored)") do not split. */
const splitList = (text: string) => text.split(/,(?![^(]*\))/).map(entry => entry.trim()).filter(Boolean);
const withNote = (name: string, note?: string) => note ? `${name} (${note})` : name;
function parseNote(text: string): { name: string; conditionNote?: string } {
  const match = /^([^(]+?)\s*\((.+)\)$/.exec(text);
  return match ? { name: match[1], conditionNote: match[2] } : { name: text };
}

function readBasics({ entity, calculated }: PcSheet): Record<Basic, string> {
  const speed = (mode: typeof SPEEDS[number]) => entity.speeds[mode] ? String(entity.speeds[mode]) : "";
  const damage = (entries: PcSheet["entity"]["resistances"]) =>
    (entries ?? []).map(entry => withNote(entry.damageType, entry.conditionNote)).join(", ");
  return {
    name: entity.name,
    imageUrl: entity.imageUrl ?? "",
    size: entity.size,
    maxHp: String(entity.hp),
    armorClass: calculated.ac.manual === undefined ? "" : String(calculated.ac.manual),
    walk: speed("walk"), climb: speed("climb"), swim: speed("swim"), fly: speed("fly"), burrow: speed("burrow"),
    senses: (entity.senses ?? []).join(", "),
    resistances: damage(entity.resistances),
    immunities: damage(entity.immunities),
    vulnerabilities: damage(entity.vulnerabilities),
    conditionImmunities: (entity.conditionImmunities ?? []).map(entry => withNote(entry.conditionName, entry.conditionNote)).join(", "),
  };
}

/** Only edited values are sent, so an untouched maximum HP never conflicts with a running encounter. */
function basicsPatch(base: PcSheet, basics: Record<Basic, string>): { entity: NonNullable<PcBuildSave["entity"]>; armor: PcBuild["armor"] } {
  const before = readBasics(base);
  const changed = (key: Basic) => basics[key].trim() !== before[key].trim();
  const numeric = (text: string) => text.trim() ? Number(text) : NaN;
  const entity: NonNullable<PcBuildSave["entity"]> = {};
  if (changed("name")) entity.name = basics.name.trim();
  if (changed("imageUrl")) entity.imageUrl = basics.imageUrl.trim();
  if (changed("size")) entity.size = basics.size as PcSheet["entity"]["size"];
  if (changed("maxHp")) entity.hp = numeric(basics.maxHp);
  if (SPEEDS.some(changed)) {
    entity.speeds = { ...base.entity.speeds };
    for (const mode of SPEEDS) {
      if (basics[mode].trim()) entity.speeds[mode] = Number(basics[mode]);
      else if (mode === "walk") entity.speeds.walk = 0;
      else delete entity.speeds[mode];
    }
  }
  if (changed("senses")) entity.senses = splitList(basics.senses);
  for (const key of DEFENSES) {
    if (changed(key)) entity[key] = splitList(basics[key]).map(parseNote).map(({ name, ...note }) => ({ damageType: name, ...note }));
  }
  if (changed("conditionImmunities")) {
    entity.conditionImmunities = splitList(basics.conditionImmunities).map(parseNote).map(({ name, ...note }) => ({ conditionName: name, ...note }));
  }
  const armor = { ...base.build.armor };
  if (changed("armorClass")) {
    if (basics.armorClass.trim()) armor.manual = Number(basics.armorClass);
    else armor.manual = null;
  }
  return { entity, armor };
}

type BuildFields = Pick<
  PcBuild,
  "startingClassId" | "species" | "lineage" | "background" | "advancement" | "progressionNotes" | "skills" | "saves"
> & {
  basics: Record<Basic, string>;
  /** A class's Hit Die stays unset until chosen when its option names none. */
  classes: (Omit<PcClass, "level" | "hitDie"> & { level: string; hitDie?: PcClass["hitDie"] })[];
  abilityScores: Record<PcAbility, string>;
  training: Record<Training, string[]>;
  /** Ticks and answers for what the new classes and origins add, so a conflict keeps them. */
  acquire: AcquireAnswers;
};

function readBuildFields(sheet: PcSheet): BuildFields {
  const { build, calculated, entity } = sheet;
  const modifierFields = <K extends string>(
    keys: readonly K[], inputs: Partial<Record<K, PcModifierInput>>, totals: Record<K, { override?: number | string }>,
  ) => Object.fromEntries(keys.flatMap(key => {
    const input = inputs[key];
    const override = totals[key].override;
    if (input?.totalOverride === undefined && override !== undefined) return [[key, { ...input, totalOverride: override }]];
    return input === undefined ? [] : [[key, input]];
  }));
  return {
    basics: readBasics(sheet),
    classes: build.classes.map(entry => ({ ...entry, level: String(entry.level) })),
    startingClassId: build.startingClassId,
    species: build.species,
    lineage: build.lineage,
    background: build.background,
    advancement: build.advancement,
    progressionNotes: build.progressionNotes,
    abilityScores: Object.fromEntries(ABILITY_KEYS.map(key => [key, String(entity.abilityScores[key])])) as BuildFields["abilityScores"],
    training: Object.fromEntries((Object.keys(TRAINING) as Training[]).map(key => [key, [...build.training[key]]])) as BuildFields["training"],
    skills: modifierFields(SKILLS, build.skills, calculated.skills),
    saves: modifierFields(ABILITY_KEYS, build.saves, calculated.saves),
    acquire: NO_ANSWERS,
  };
}

function mergeConflict(base: BuildFields, local: BuildFields, latest: BuildFields) {
  const overlap: string[] = [];
  const adopt = <T,>(label: string, previous: T, edited: T, current: T): T => {
    if (sameJson(previous, edited)) return current;
    if (!sameJson(previous, current) && !sameJson(edited, current)) overlap.push(label);
    return edited;
  };
  const pick = <K extends keyof BuildFields>(key: K, label: string) => adopt(label, base[key], local[key], latest[key]);
  const mergeEntries = <K extends string, T extends Partial<Record<K, unknown>>>(
    keys: readonly K[], label: (key: K) => string, previous: T, edited: T, current: T,
  ) => Object.fromEntries(keys.map(key => [key, adopt(label(key), previous[key], edited[key], current[key])])) as T;

  const fields: BuildFields = {
    basics: mergeEntries(BASIC_KEYS, key => BASICS[key], base.basics, local.basics, latest.basics),
    classes: pick("classes", "Classes and levels"),
    startingClassId: pick("startingClassId", "Starting class"),
    species: pick("species", "Species"),
    lineage: pick("lineage", "Lineage"),
    background: pick("background", "Background"),
    advancement: pick("advancement", "Advancement"),
    progressionNotes: pick("progressionNotes", "Progression notes"),
    abilityScores: mergeEntries(ABILITY_KEYS, key => ABILITIES[key], base.abilityScores, local.abilityScores, latest.abilityScores),
    training: mergeEntries(Object.keys(TRAINING) as Training[], key => TRAINING[key], base.training, local.training, latest.training),
    skills: mergeEntries(SKILLS, capitalize, base.skills, local.skills, latest.skills),
    saves: mergeEntries(ABILITY_KEYS, key => `${ABILITIES[key]} save`, base.saves, local.saves, latest.saves),
    acquire: local.acquire,
  };
  return { fields, overlap };
}

function buildChange(base: PcSheet, fields: BuildFields): PcBuildSave {
  const { basics, classes, abilityScores, training } = fields;
  const { startingClassId, species, lineage, background, advancement, progressionNotes, skills, saves } = fields;
  const build = { startingClassId, species, lineage, background, advancement, progressionNotes, skills, saves };
  const { entity, armor } = basicsPatch(base, basics);
  return {
    expectedRevision: base.revisions.build,
    build: {
      ...base.build,
      ...build,
      armor,
      // An unset Hit Die is refused before saving; d8 only keeps the preview's numbers readable.
      classes: classes.map(entry => ({ ...entry, level: Number(entry.level), hitDie: entry.hitDie ?? 8 })),
      training: Object.fromEntries((Object.keys(TRAINING) as Training[]).map(key =>
        [key, training[key].map(value => value.trim()).filter(Boolean)],
      )) as PcBuild["training"],
    },
    entity: {
      ...entity,
      abilityScores: Object.fromEntries(ABILITY_KEYS.map(key =>
        [key, abilityScores[key].trim() ? Number(abilityScores[key]) : NaN],
      )) as PcSheet["entity"]["abilityScores"],
    },
  };
}

type Picker = { label: string; filter: PcOptionFilter; onPick: (option: PcCatalogOptionDetail) => void; onCustom: (name: string) => void };
type Draft = { base: PcSheet; fields: BuildFields };

function OriginPill({ label, pickLabel, clearLabel, origin, placeholder = "None selected", onPick, onClear }: {
  label: string;
  pickLabel?: string;
  clearLabel?: string;
  origin?: PcOrigin;
  placeholder?: string;
  onPick: (anchor: HTMLButtonElement) => void;
  onClear: () => void;
}) {
  const actionLabel = pickLabel ?? `Choose ${label.toLowerCase()}`;
  const resolvedClearLabel = clearLabel ?? `Clear ${label.toLowerCase()}`;
  return (
    <div className={styles.originField}>
      <span className={styles.fieldLabel}>{label}</span>
      <div className={styles.originControl}>
        <button
          type="button"
          className={styles.originTrigger}
          aria-label={origin ? `${actionLabel}: ${origin.name}` : actionLabel}
          onClick={event => onPick(event.currentTarget)}
        >
          <span className={origin ? styles.originValue : styles.originPlaceholder}>{origin?.name ?? placeholder}</span>
          <FiChevronDown className={styles.originChevron} aria-hidden="true" />
        </button>
        {origin && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon={<FiX aria-hidden="true" />}
            aria-label={resolvedClearLabel}
            title={resolvedClearLabel}
            onClick={onClear}
          />
        )}
      </div>
    </div>
  );
}

function ModifierRow({ label, abilityTag, input, disabled, onChange }: {
  label: string;
  abilityTag?: string;
  input?: PcModifierInput;
  disabled?: boolean;
  onChange: (input: PcModifierInput | undefined) => void;
}) {
  const hasOverride = input?.totalOverride != null;
  const canonicalAdjustment = formatNumberValue(input?.adjustment ?? 0, "signed");
  const [adjustmentDraft, setAdjustmentDraft] = useState<{ forValue: string; text: string } | null>(null);
  const displayedAdjustment = adjustmentDraft?.forValue === canonicalAdjustment ? adjustmentDraft.text : canonicalAdjustment;

  const commit = (next: PcModifierInput) => {
    const normalized = normalizeModifierInput(next);
    if (!sameJson(normalized, input)) onChange(normalized);
  };

  const handleAdjustmentChange = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed === "+" || trimmed === "-") {
      setAdjustmentDraft({ forValue: canonicalAdjustment, text: raw });
      return;
    }
    const parsed = parseNumber(raw);
    if (parsed !== undefined && Number.isInteger(parsed)) {
      setAdjustmentDraft(null);
      const clamped = clampNumber(parsed, -PC_LIMITS.combatBonus, PC_LIMITS.combatBonus);
      if (clamped === (input?.adjustment ?? 0)) return;
      const next: PcModifierInput = { ...input };
      if (clamped === 0) delete next.adjustment;
      else next.adjustment = clamped;
      commit(next);
      return;
    }
    setAdjustmentDraft({ forValue: canonicalAdjustment, text: raw });
  };

  return (
    <div className={styles.overrideRow} role="group" aria-label={label}>
      <div className={styles.overrideName}>
        <span>{label}</span>
        {abilityTag && <span className={styles.overrideTag}>{abilityTag}</span>}
      </div>
      <select
        className={styles.compactSelect}
        aria-label="Proficiency"
        value={input?.rank ?? ""}
        onChange={event => commit({ ...input, rank: (event.target.value || undefined) as PcRank | undefined })}
      >
        <option value="">Default</option>
        {Object.entries(RANKS).map(([rank, name]) => <option key={rank} value={rank}>{name}</option>)}
      </select>
      <NumberStepper
        className={styles.overrideStepper}
        format="signed"
        min={-PC_LIMITS.combatBonus}
        max={PC_LIMITS.combatBonus}
        value={displayedAdjustment}
        disabled={disabled}
        aria-label="Manual adjustment"
        onChange={handleAdjustmentChange}
      />
      <div className={styles.overrideTotalCell}>
        {hasOverride ? (
          <>
            <input
              className={styles.overrideInput}
              aria-label="Total override"
              maxLength={PC_LIMITS.label}
              value={String(input.totalOverride ?? "")}
              onChange={event => commit({ ...input, totalOverride: event.target.value })}
            />
            <Button size="sm" variant="ghost" onClick={() => commit({ ...input, totalOverride: null })}>Derive</Button>
          </>
        ) : (
          <>
            <span className={styles.derivedTag}>Derived total</span>
            <Button size="sm" variant="ghost" onClick={() => commit({ ...input, totalOverride: 0 })}>Override total</Button>
          </>
        )}
      </div>
    </div>
  );
}

function OverrideDisclosure({ title, nameHeader, activeCount, children }: {
  title: string;
  nameHeader: string;
  activeCount: number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className={styles.overrideSection}>
      <button
        type="button"
        className={styles.disclosure}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(value => !value)}
      >
        <FiChevronRight className={styles.disclosureIcon} aria-hidden="true" />
        <span className={styles.disclosureTitle}>{title}</span>
        <MicroBadge tone={activeCount > 0 ? "accent" : "neutral"}>{activeCount} active</MicroBadge>
      </button>
      {open && (
        <div id={panelId} className={styles.overrideList}>
          <div className={styles.overrideHeader} aria-hidden="true">
            <span>{nameHeader}</span>
            <span>Proficiency</span>
            <span>Adjustment</span>
            <span>Total</span>
          </div>
          {children}
        </div>
      )}
    </div>
  );
}

export type BuildLeaveGuard = Ref<LeaveGuard>;

/**
 * One revisioned draft. Changes from the watch appear immediately on a clean form.
 * Leaving it from outside (`leaveGuard`: a link, another record, Back, a Compendium tab) with unsaved
 * changes asks with the same prompt as Cancel; a save in flight declines without asking.
 */
export function PcBuildEditor({ onClose, leaveGuard, onGuardedChange, details }: {
  onClose: () => void;
  leaveGuard?: BuildLeaveGuard;
  /** Whether leaving now needs `leaveGuard` (unsaved changes or a save in flight); false once unmounted. */
  onGuardedChange?: (guarded: boolean) => void;
  /**
   * Rendered as the Build view's Details (design §4.1): a section heading instead of the page title (the
   * view has it), it says whether it holds unsaved changes and whether it offers Retry (false once
   * unmounted), and Save waits while a stop's save is in flight.
   */
  details?: { onDirtyChange: (dirty: boolean) => void; onRetryChange?: (offered: boolean) => void; saveLocked: boolean };
}) {
  const { sheet, context, saveBuild, refresh } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const lineageId = useId();
  const notesId = useId();
  const advancementId = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pendingTraining, setPendingTraining] = useState<Record<Training, string>>(EMPTY_PENDING_TRAINING);
  const [picker, setPicker] = useState<Picker | null>(null);
  const pickerAnchorRef = useRef<HTMLElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const keepRef = useRef<HTMLButtonElement | null>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);
  // Retry, when it had focus as it ran. It is disabled while it runs, so the browser moves focus off it.
  const retryFocus = useRef<HTMLButtonElement | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // What opened the discard prompt: Cancel, or only a leave from outside (withdrawn, it closes).
  const promptFor = useRef<"cancel" | "leave" | null>(null);
  // A leave asked for from outside, waiting on the discard prompt. Unmounting drops it unanswered.
  const leaving = useRef<{ onLeave: () => void; onStay?: () => void } | null>(null);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [issues, setIssues] = useState<WriteIssue[]>([]);
  const [message, setMessage] = useState<{ text: string; failed?: boolean; alert?: boolean }>();
  const [overlap, setOverlap] = useState<string[]>([]);
  const [refused, setRefused] = useState<Record<string, string>>({});

  const base = draft?.base ?? sheet;
  const baseline = readBuildFields(base);
  const fields = draft?.fields ?? baseline;
  const effectiveFields: BuildFields = {
    ...fields,
    training: resolveTraining(fields.training, pendingTraining),
  };
  const dirty = !sameJson(baseline, effectiveFields);
  const showConfirmDiscard = confirmDiscard && dirty && !pending;
  const serverChanged = dirty && sheet.revisions.build !== base.revisions.build;
  const openPrompt = (by: "cancel" | "leave") => {
    if (by === "cancel" || !promptFor.current) promptFor.current = by;
    setConfirmDiscard(true);
  };
  const closePrompt = () => {
    promptFor.current = null;
    setConfirmDiscard(false);
  };
  /** Answers a waiting leave with no: the asker stays (and puts its address back). */
  const stay = () => {
    const waiting = leaving.current;
    leaving.current = null;
    waiting?.onStay?.();
  };
  const askToLeave: LeaveGuard = (onLeave, onStay) => {
    if (saving.current) {
      onStay?.();
      return;
    }
    if (!dirty) {
      onLeave();
      return;
    }
    // One question at a time: a newer leave replaces the waiting one.
    stay();
    const waiting = { onLeave, onStay };
    leaving.current = waiting;
    openPrompt("leave");
    // Withdrawn while it waits: the prompt closes, unless Cancel asked it too, as Keep editing does.
    return () => {
      if (leaving.current !== waiting) return;
      leaving.current = null;
      if (promptFor.current !== "leave") return;
      const focused = keepRef.current?.parentElement?.contains(document.activeElement) === true;
      closePrompt();
      if (focused) cancelRef.current?.focus();
    };
  };
  useImperativeHandle(leaveGuard, () => askToLeave);
  useUnloadWarning(dirty || pending, () => dirty || saving.current);
  const guarded = dirty || pending;
  useEffect(() => {
    onGuardedChange?.(guarded);
  }, [onGuardedChange, guarded]);
  useEffect(() => () => onGuardedChange?.(false), [onGuardedChange]);
  const onDirtyChange = details?.onDirtyChange;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [onDirtyChange, dirty]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const retryOffered = message?.failed === true;
  const onRetryChange = details?.onRetryChange;
  useEffect(() => {
    onRetryChange?.(retryOffered);
  }, [onRetryChange, retryOffered]);
  useEffect(() => () => onRetryChange?.(false), [onRetryChange]);
  useEffect(() => {
    if (!showConfirmDiscard) return;
    keepRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closePrompt();
      stay();
      cancelRef.current?.focus();
    };
    // A mouse back or forward button, in either order (both tested). Back on release (headless Chrome
    // on Linux): the press moves focus first, then the prompt opens and focuses Keep editing above.
    // Back on press: the prompt is open when the press arrives and its default moves focus to what was
    // pressed (the page, a heading, a stepper), so focus goes back to Keep editing after it.
    let refocus: number | undefined;
    const onPress = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      window.clearTimeout(refocus);
      refocus = window.setTimeout(() => keepRef.current?.focus());
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("mousedown", onPress, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mousedown", onPress, true);
      window.clearTimeout(refocus);
    };
  }, [showConfirmDiscard]);

  const openPicker = (anchor: HTMLElement | null, next: Picker) => {
    pickerAnchorRef.current = anchor;
    setPicker(next);
  };

  const edit = (patch: Partial<BuildFields>) => {
    setDraft(current => {
      const draftBase = current?.base ?? sheet;
      const draftBaseline = readBuildFields(draftBase);
      const currentFields = current?.fields ?? draftBaseline;
      const nextFields = { ...currentFields, ...patch };
      const nextEffective = { ...nextFields, training: resolveTraining(nextFields.training, pendingTraining) };
      return sameJson(nextEffective, draftBaseline) ? null : { base: draftBase, fields: nextFields };
    });
    closePrompt();
    stay();
    setIssues([]);
  };

  const editPendingTraining = (key: Training, value: string) => {
    const nextPending = { ...pendingTraining, [key]: value };
    setPendingTraining(nextPending);
    setDraft(current => {
      const draftBase = current?.base ?? sheet;
      const draftBaseline = readBuildFields(draftBase);
      const currentFields = current?.fields ?? draftBaseline;
      const nextEffective = { ...currentFields, training: resolveTraining(currentFields.training, nextPending) };
      return sameJson(nextEffective, draftBaseline) ? null : { base: draftBase, fields: currentFields };
    });
    closePrompt();
    stay();
    setIssues([]);
  };

  const editClass = (id: PcClassId, patch: Partial<BuildFields["classes"][number]>) => {
    edit({ classes: fields.classes.map(entry => entry.id === id ? { ...entry, ...patch } : entry) });
  };
  const moveClass = (index: number, direction: -1 | 1) => {
    const classes = [...fields.classes];
    const next = index + direction;
    [classes[index], classes[next]] = [classes[next], classes[index]];
    edit({ classes });
  };
  /** A catalog class takes its Hit Die from the option. A custom one starts with empty rules, so its name decides nothing. */
  const addClass = (added: Pick<PcClass, "origin" | "rules"> & { hitDie?: PcClass["hitDie"] }) => {
    const id = newLocalId("class") as PcClassId;
    edit({
      classes: [...fields.classes, { id, level: "1", ...added }],
      startingClassId: fields.startingClassId ?? fields.classes[0]?.id ?? id,
    });
  };

  const change = buildChange(base, effectiveFields);
  const previewEntity = {
    ...base.entity,
    abilityScores: Object.fromEntries(ABILITY_KEYS.map(key => {
      const score = change.entity?.abilityScores?.[key];
      return [key, typeof score === "number" && Number.isFinite(score) ? score : base.entity.abilityScores[key]];
    })) as PcSheet["entity"]["abilityScores"],
  };
  const previewBuild: PcBuild = {
    ...change.build,
    classes: change.build.classes.map(entry => ({
      ...entry,
      level: Number.isFinite(entry.level) ? Math.max(0, Math.trunc(entry.level)) : 0,
    })),
  };
  // What removing or lowering a class leaves behind, as the server will settle it.
  const settledBuild = withoutLostPoolLinks(base.build, detachRemovedClasses(base.build, previewBuild, base.entity));
  const acquireItems = changedAcquisitions(base.build, settledBuild);
  const { preview: acquirePreview, refresh: refreshCatalog } = useAcquirePreview(
    catalog, { build: settledBuild, entity: previewEntity, previous: base.build }, acquireItems, fields.acquire,
  );
  // Typed rules for a class known by name replace what its name gave it, as an acquisition does.
  const rulesChanged = settledBuild.classes.some(entry => {
    const was = base.build.classes.find(candidate => candidate.id === entry.id);
    return was !== undefined && JSON.stringify(was.rules) !== JSON.stringify(entry.rules);
  });
  const lost = acquireItems.length > 0 || rulesChanged ? lostRules(base.entity, base.build, acquirePreview.build) : [];
  // A catalog class's Hit Die is the option's: editable only to correct a stored die that differs from it.
  const classDetails = (catalog?.useDetails ?? noClassDetails)(
    fields.classes.flatMap(entry => entry.origin.catalogId === undefined ? [] : [entry.origin.catalogId]),
  );
  const fixedHitDie = (entry: { origin: PcOrigin; hitDie?: PcClass["hitDie"] }) => {
    const optionId = entry.origin.catalogId;
    if (optionId === undefined || entry.hitDie === undefined) return false;
    const option = classDetails.options.get(optionId);
    return option ? option.metadata.hitDie?.faces === entry.hitDie : !classDetails.failed.has(optionId);
  };
  // Maximum HP is stored, never worked out from the levels: say so once the levels differ from the saved ones.
  const levelsChanged = fields.classes.length !== base.build.classes.length
    || fields.classes.some(entry => base.build.classes.find(was => was.id === entry.id)?.level !== Number(entry.level));
  const keptRules = lost.filter(rule => fields.acquire.ticks[`keep:${rule.label}`]);
  const preview = calculatePcSheet(previewEntity, previewBuild, sheet.play, sheet.inventory.items);
  const slots = preview.pools.filter(pool => pool.kind === "slot" || pool.kind === "pact");
  const isMulticlass = fields.classes.length > 1;
  const activeSkillOverrides = SKILLS.filter(key => isActiveModifier(fields.skills[key])).length;
  const activeSaveOverrides = ABILITY_KEYS.filter(key => isActiveModifier(fields.saves[key])).length;

  const save = async () => {
    if (saving.current || !context.capabilities.editBuild || !dirty || message?.failed || details?.saveLocked) return;
    const unset = fields.classes.findIndex(entry => entry.hitDie === undefined);
    if (unset >= 0) {
      setIssues([{ path: `classes.${unset}.hitDie`, message: `Choose a Hit Die for ${fields.classes[unset].origin.name}.` }]);
      return;
    }
    if (acquirePreview.loading || acquirePreview.invalid) {
      setIssues([{ path: "acquire", message: acquirePreview.loading ? "Still reading the Compendium." : "Finish or clear the half-answered choices." }]);
      return;
    }
    const decoded = validatePcBuildSave({
      ...change, build: keepRules(settledBuild, keptRules), ...(acquirePreview.requests.length > 0 ? { acquire: acquirePreview.requests } : {}),
    });
    const invalid = decoded.ok
      ? validatePcBuild(decoded.value.build).map(issue => ({ path: issue.field, message: issue.message }))
      : decoded.issues;
    setIssues(invalid);
    setOverlap([]);
    setMessage(undefined);
    setRefused({});
    if (!decoded.ok || invalid.length) return;

    closePrompt();
    stay();
    saving.current = true;
    setPending(true);
    try {
      const outcome = await saveBuild(decoded.value);
      switch (outcome.kind) {
        case "ok":
          setDraft(null);
          setPendingTraining(EMPTY_PENDING_TRAINING);
          setMessage({ text: "Build saved." });
          break;
        case "conflict": {
          const current = outcome.sheet;
          const merged = mergeConflict(baseline, effectiveFields, readBuildFields(current));
          setDraft({ base: current, fields: merged.fields });
          setPendingTraining(EMPTY_PENDING_TRAINING);
          setOverlap(merged.overlap);
          setMessage({ text: "The build changed elsewhere. Your edits are kept and other fields show the current build.", alert: true });
          break;
        }
        case "invalid": {
          // The Compendium changed since the preview was read: read it again and mark the refused lines.
          const refusal = refusedLines(acquirePreview, outcome.issues);
          if (Object.keys(refusal.lines).length > 0 || outcome.issues.some(issue => issue.path.startsWith("acquire."))) refreshCatalog();
          setRefused(refusal.lines);
          setIssues(outcome.issues.filter(issue => !/^acquire\.\d+\.keys\.\d+/.test(issue.path)));
          if (Object.keys(refusal.lines).length > 0) {
            setMessage({ text: "The Compendium changed since this preview. Check the marked lines and save again.", alert: true });
          }
          break;
        }
        case "failed":
          setMessage({ text: outcome.message, failed: true, alert: true });
          break;
        case "unavailable":
          setMessage({ text: "This character is not available to you.", alert: true });
          break;
      }
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  const retry = async () => {
    if (saving.current) return;
    retryFocus.current = retryRef.current !== null && document.activeElement === retryRef.current ? retryRef.current : null;
    saving.current = true;
    setPending(true);
    try {
      await refresh();
      setMessage({ text: "Sheet refreshed. Review your changes before saving again." });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Could not refresh the sheet.", failed: true, alert: true });
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  // After Retry, focus returns to the editor unless it was moved elsewhere meanwhile: Retry again when
  // it is still offered, or else Cancel.
  useEffect(() => {
    const pressed = retryFocus.current;
    if (pending || !pressed) return;
    retryFocus.current = null;
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused !== pressed) return;
    (retryRef.current ?? cancelRef.current)?.focus();
  }, [pending]);

  const handleCancelClick = () => {
    if (saving.current) return;
    if (!dirty) {
      onClose();
      return;
    }
    // Cancel asks to close in place: a leave waiting on the prompt is declined.
    stay();
    openPrompt("cancel");
  };

  const dismissConfirm = () => {
    closePrompt();
    stay();
    cancelRef.current?.focus();
  };

  /** Discard: the draft goes, the editor closes, and a waiting leave goes on, once. */
  const discard = () => {
    const waiting = leaving.current;
    leaving.current = null;
    closePrompt();
    setDraft(null);
    setPendingTraining(EMPTY_PENDING_TRAINING);
    onClose();
    waiting?.onLeave();
  };

  const basic = (key: Basic, props: React.ComponentProps<"input"> = {}) => (
    <label key={key} className={styles.basicField}>
      <span className={styles.fieldLabel}>{BASICS[key]}</span>
      <input
        className={styles.textInput}
        value={fields.basics[key]}
        onChange={event => edit({ basics: { ...fields.basics, [key]: event.target.value } })}
        {...props}
      />
    </label>
  );
  const number = { type: "number", min: 0, step: 1 } as const;

  return (
    <>
      <form
        className={styles.editor}
        aria-label="Build"
        onSubmit={event => { event.preventDefault(); void save(); }}
      >
        <div className={styles.stickyHeader}>
          <div className={styles.toolbarRow}>
            <div className={styles.headingGroup}>
              <span className={styles.statusDot} data-dirty={dirty || undefined} aria-hidden="true" />
              {details
                ? <h3 className={styles.title}>Details</h3>
                : <h2 className={styles.title}>Editing build · {sheet.entity.name}</h2>}
              {dirty && <MicroBadge tone="warning">Unsaved</MicroBadge>}
            </div>
            <div className={styles.toolbarActions}>
              <Button ref={cancelRef} size="sm" variant="ghost" disabled={pending} onClick={handleCancelClick}>
                {dirty ? "Cancel" : "Close"}
              </Button>
              {message?.failed
                ? <Button ref={retryRef} size="sm" variant="secondary" disabled={pending} onClick={() => void retry()}>Retry</Button>
                : (
                  <Button size="sm" type="submit" variant="primary" disabled={pending || !dirty || !context.capabilities.editBuild || details?.saveLocked}>
                    {pending ? "Saving…" : "Save"}
                  </Button>
                )}
            </div>
          </div>

          <div className={styles.summaryStrip} role="region" aria-label="Build summary">
            <span className={styles.summaryPill}>Level {preview.level}</span>
            <span className={styles.summaryPill}>Prof {formatSignedNumber(preview.proficiency)}</span>
            <span className={styles.summaryPill}>Max HP {sheet.vitals.maxHp}</span>
            {slots.map(pool => (
              <span key={pool.id} className={`${styles.summaryPill} ${styles.slotPill}`}>{formatSlotPill(pool)}</span>
            ))}
          </div>

          {showConfirmDiscard && (
            <ConfirmPrompt
              label="Discard unsaved build changes?"
              message={`Discard unsaved build changes to ${sheet.entity.name}?`}
              confirmLabel="Discard changes"
              onConfirm={discard}
              keepLabel="Keep editing"
              onKeep={dismissConfirm}
              keepRef={keepRef}
            />
          )}

          {(serverChanged || message || overlap.length > 0 || issues.length > 0) && (
            <div className={styles.banners}>
              {serverChanged && (
                <p className={styles.bannerWarning} role="status">
                  The server has a newer build. Your unsaved changes are still here.
                </p>
              )}
              {message && (
                <p className={message.alert ? styles.bannerDanger : styles.bannerStatus} role={message.alert ? "alert" : "status"}>
                  {message.text}
                </p>
              )}
              {overlap.length > 0 && (
                <p className={styles.bannerWarning}>Changed on both sides: {overlap.join(", ")}.</p>
              )}
              {issues.length > 0 && (
                <ul className={styles.errors} role="alert">
                  {issues.map(({ path, message: issue }) => (
                    <li key={`${path}:${issue}`}>{path ? `${path}: ` : ""}{issue}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <fieldset className={styles.formFields} disabled={pending}>
          <SheetSection
            title="Classes"
            aside={isMulticlass ? <MicroBadge tone="info">{fields.classes.length} classes</MicroBadge> : undefined}
          >
            {fields.classes.length === 0 ? (
              <p className={styles.muted}>No classes added yet.</p>
            ) : (
              <ol className={styles.classes}>
                {fields.classes.map((entry, index) => {
                  const isStarting = fields.startingClassId === entry.id;
                  return (
                    <li key={entry.id} className={styles.classRow}>
                      <div className={styles.classMain}>
                        <div className={styles.classTitleGroup}>
                          <strong className={styles.className}>{entry.origin.name}</strong>
                          {isMulticlass && (
                            <button
                              type="button"
                              className={styles.startingToggle}
                              aria-pressed={isStarting}
                              aria-label={`Starting class, ${entry.origin.name}`}
                              title={isStarting ? `${entry.origin.name} is the starting class` : `Set ${entry.origin.name} as starting class`}
                              onClick={() => edit({ startingClassId: entry.id })}
                            >
                              Starting
                            </button>
                          )}
                        </div>
                        <div className={styles.classMetrics}>
                          <div className={styles.inlineField}>
                            <span className={styles.inlineLabel}>Lvl</span>
                            <NumberStepper
                              className={styles.levelStepper}
                              min={1}
                              max={PC_LIMITS.level}
                              value={entry.level}
                              disabled={pending}
                              aria-label={`${entry.origin.name} level`}
                              onChange={value => editClass(entry.id, { level: value })}
                            />
                          </div>
                          <div className={styles.inlineField}>
                            <span className={styles.inlineLabel}>HD</span>
                            {fixedHitDie(entry) ? (
                              <span className={styles.hitDieValue} aria-label={`${entry.origin.name} hit die`}>d{entry.hitDie}</span>
                            ) : (
                              <select
                                className={styles.hitDieSelect}
                                aria-label={`${entry.origin.name} hit die`}
                                aria-invalid={entry.hitDie === undefined || undefined}
                                value={entry.hitDie ?? ""}
                                onChange={event => editClass(entry.id, { hitDie: Number(event.target.value) as PcClass["hitDie"] })}
                              >
                                {entry.hitDie === undefined && <option value="" disabled>Choose…</option>}
                                {PC_HIT_DICE.map(faces => <option key={faces} value={faces}>d{faces}</option>)}
                              </select>
                            )}
                          </div>
                        </div>
                        <div className={styles.classControls}>
                          {isMulticlass && (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                iconOnly
                                icon={<FiArrowUp aria-hidden="true" />}
                                aria-label={`Move ${entry.origin.name} up`}
                                title={`Move ${entry.origin.name} up`}
                                disabled={index === 0}
                                onClick={() => moveClass(index, -1)}
                              />
                              <Button
                                size="sm"
                                variant="ghost"
                                iconOnly
                                icon={<FiArrowDown aria-hidden="true" />}
                                aria-label={`Move ${entry.origin.name} down`}
                                title={`Move ${entry.origin.name} down`}
                                disabled={index === fields.classes.length - 1}
                                onClick={() => moveClass(index, 1)}
                              />
                            </>
                          )}
                          <Button
                            size="sm"
                            variant="danger-ghost"
                            iconOnly
                            icon={<FiX aria-hidden="true" />}
                            aria-label={`Remove ${entry.origin.name}`}
                            title={`Remove ${entry.origin.name}`}
                            onClick={() => edit({
                              classes: fields.classes.filter(value => value.id !== entry.id),
                              startingClassId: fields.startingClassId === entry.id
                                ? fields.classes.find(value => value.id !== entry.id)?.id
                                : fields.startingClassId,
                            })}
                          />
                        </div>
                      </div>
                      {entry.origin.catalogId === undefined && (entry.rules !== undefined || !base.build.classes.some(was => was.id === entry.id)) && (
                        <ClassRulesFields
                          className={entry.origin.name}
                          rules={entry.rules}
                          disabled={pending}
                          onChange={rules => editClass(entry.id, { rules })}
                        />
                      )}
                      <div className={styles.subclassRow}>
                        <OriginPill
                          label="Subclass"
                          pickLabel={`Choose ${entry.origin.name} subclass`}
                          clearLabel={`Clear ${entry.origin.name} subclass`}
                          origin={entry.subclass}
                          placeholder="No subclass selected"
                          onPick={anchor => openPicker(anchor, {
                            label: `Choose ${entry.origin.name} subclass`,
                            filter: { kind: "subclass", parentId: entry.origin.catalogId },
                            onPick: option => editClass(entry.id, { subclass: catalogOrigin(option) }),
                            onCustom: name => editClass(entry.id, { subclass: { name } }),
                          })}
                          onClear={() => editClass(entry.id, { subclass: undefined })}
                        />
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            <Button
              size="sm"
              variant="secondary"
              icon={<FiPlus aria-hidden="true" />}
              className={styles.addClassButton}
              onClick={event => openPicker(event.currentTarget, {
                label: "Add class",
                filter: { kind: "class" },
                onPick: option => addClass({ origin: catalogOrigin(option), hitDie: option.metadata.hitDie?.faces }),
                onCustom: name => addClass({ origin: { name }, rules: {} }),
              })}
            >
              Add class
            </Button>
          </SheetSection>

          <SheetSection title="Origins and advancement">
            <div className={styles.originsGrid}>
              <div className={styles.originCard}>
                <OriginPill
                  label="Species"
                  origin={fields.species}
                  onClear={() => edit({ species: undefined, lineage: undefined })}
                  onPick={anchor => openPicker(anchor, {
                    label: "Choose species",
                    filter: { kind: "species" },
                    onPick: option => edit({ species: catalogOrigin(option), lineage: undefined }),
                    onCustom: name => edit({ species: { name }, lineage: undefined }),
                  })}
                />
                <div className={styles.originField}>
                  <label htmlFor={lineageId} className={styles.fieldLabel}>Lineage</label>
                  <div className={styles.lineageControl}>
                    <input
                      id={lineageId}
                      className={styles.textInput}
                      value={fields.lineage ?? ""}
                      maxLength={PC_LIMITS.label}
                      placeholder="Optional lineage"
                      onChange={event => edit({ lineage: event.target.value || undefined })}
                    />
                    {fields.species?.catalogId !== undefined && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className={styles.lineageButton}
                        onClick={event => openPicker(event.currentTarget, {
                          label: "Choose lineage",
                          filter: { kind: "lineage", parentId: fields.species?.catalogId },
                          onPick: option => edit({ lineage: option.name }),
                          onCustom: name => edit({ lineage: name }),
                        })}
                      >
                        Choose lineage
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              <div className={styles.originCard}>
                <OriginPill
                  label="Background"
                  origin={fields.background}
                  onClear={() => edit({ background: undefined })}
                  onPick={anchor => openPicker(anchor, {
                    label: "Choose background",
                    filter: { kind: "background" },
                    onPick: option => edit({ background: catalogOrigin(option) }),
                    onCustom: name => edit({ background: { name } }),
                  })}
                />
                <div className={styles.originField}>
                  <span id={advancementId} className={styles.fieldLabel}>Advancement method</span>
                  <div role="group" aria-labelledby={advancementId} className={styles.segmented}>
                    {(["milestone", "xp"] as const).map(method => (
                      <button
                        key={method}
                        type="button"
                        className={styles.segment}
                        aria-pressed={fields.advancement === method}
                        onClick={() => edit({ advancement: method })}
                      >
                        {method === "milestone" ? "Milestones" : "XP"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className={styles.notesField}>
              <label htmlFor={notesId} className={styles.fieldLabel}>Progression notes</label>
              <textarea
                id={notesId}
                className={styles.notesTextarea}
                rows={2}
                placeholder="Level-up plans, ASI notes, retraining reminders…"
                value={fields.progressionNotes ?? ""}
                maxLength={PC_LIMITS.text}
                onChange={event => edit({ progressionNotes: event.target.value || undefined })}
              />
            </div>
          </SheetSection>

          {(acquireItems.length > 0 || lost.length > 0) && (
            <SheetSection title="This adds" aside={<span className={styles.muted}>Saved with the build</span>}>
              <div className={styles.acquirePanel}>
                {lost.length > 0 && (
                  <div className={styles.lostRules} role="group" aria-label="Rules the Compendium's class does not have">
                    {lost.map(rule => (
                      <label key={rule.label} className={styles.checkRow}>
                        <input
                          type="checkbox"
                          checked={fields.acquire.ticks[`keep:${rule.label}`] ?? false}
                          onChange={event => edit({ acquire: { ...fields.acquire, ticks: { ...fields.acquire.ticks, [`keep:${rule.label}`]: event.target.checked } } })}
                        />
                        <span>
                          {rule.label} came from the class's name and the Compendium's rules do not include it, so it goes.
                          Tick to keep it as your own {rule.poolId ? "counter" : "setting"}.
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                <AcquirePlanList
                  preview={acquirePreview}
                  answers={fields.acquire}
                  onAnswers={acquire => edit({ acquire })}
                  refused={refused}
                  disabled={pending}
                />
              </div>
            </SheetSection>
          )}

          <SheetSection
            title="Ability scores"
            aside={<span className={styles.muted}>Final scores including adjustments</span>}
          >
            <div className={styles.abilityGrid}>
              {ABILITY_KEYS.map(key => {
                const raw = fields.abilityScores[key];
                const currentScore = parseFiniteNumber(raw);
                const baselineScore = parseFiniteNumber(baseline.abilityScores[key]);
                const modifier = currentScore !== undefined ? formatSignedNumber(Math.floor((currentScore - 10) / 2)) : "—";
                const delta = currentScore !== undefined && baselineScore !== undefined ? currentScore - baselineScore : 0;
                return (
                  <div key={key} className={styles.abilityCard} role="group" aria-label={ABILITIES[key]}>
                    <div className={styles.abilityHeader}>
                      <span className={styles.abilityCode} title={ABILITIES[key]}>{key.toUpperCase()}</span>
                      {delta !== 0 && (
                        <MicroBadge tone="warning">{formatSignedNumber(delta)}</MicroBadge>
                      )}
                    </div>
                    <strong className={styles.abilityModifier} aria-label={`${ABILITIES[key]} modifier ${modifier}`}>
                      {modifier}
                    </strong>
                    <NumberStepper
                      className={styles.abilityStepper}
                      min={PLAYER_CHARACTER_LIMITS.abilityScore[0]}
                      max={PLAYER_CHARACTER_LIMITS.abilityScore[1]}
                      value={raw}
                      disabled={pending}
                      aria-label={`${ABILITIES[key]} score`}
                      onChange={value => edit({ abilityScores: { ...fields.abilityScores, [key]: value } })}
                    />
                  </div>
                );
              })}
            </div>
          </SheetSection>

          <SheetSection title="Basics">
            <div className={styles.basicsGrid}>
              {basic("name")}
              {basic("imageUrl", { placeholder: "https://…" })}
              <label className={styles.basicField}>
                <span className={styles.fieldLabel}>{BASICS.size}</span>
                <select
                  className={styles.textInput}
                  value={fields.basics.size}
                  onChange={event => edit({ basics: { ...fields.basics, size: event.target.value } })}
                >
                  {PLAYER_CHARACTER_SIZES.map(size => <option key={size} value={size}>{capitalize(size)}</option>)}
                </select>
              </label>
              {basic("maxHp", {
                ...number, min: 1, disabled: isBound(context),
                title: isBound(context) ? "Change maximum HP on the encounter board." : undefined,
              })}
              {basic("armorClass", { ...number, placeholder: "From armor" })}
            </div>
            {levelsChanged && !isBound(context) && fields.basics.maxHp === String(base.entity.hp) && (
              <p className={styles.muted}>Max HP stays {sheet.vitals.maxHp}. Change it under Basics.</p>
            )}
            <div className={styles.speedsGrid} role="group" aria-label="Speeds in feet">
              {SPEEDS.map(mode => basic(mode, { ...number, placeholder: "—", "aria-label": `${BASICS[mode]} speed` }))}
            </div>
          </SheetSection>

          <SheetSection title="Senses and defenses" aside={<span className={styles.muted}>Separate entries with commas</span>}>
            <div className={styles.basicsGrid}>
              {basic("senses", { placeholder: "darkvision 60 ft." })}
              {DEFENSES.map(key => basic(key, { placeholder: "fire, cold (while raging)" }))}
              {basic("conditionImmunities", { placeholder: "poisoned" })}
            </div>
          </SheetSection>

          <SheetSection title="Training and languages">
            <div className={styles.trainingGrid}>
              {(Object.keys(TRAINING) as Training[]).map(key => (
                <div key={key} className={styles.trainingCard}>
                  <TagInput
                    label={TRAINING[key]}
                    items={fields.training[key]}
                    placeholder={TRAINING_PLACEHOLDERS[key]}
                    pendingText={{ value: pendingTraining[key], onChange: value => editPendingTraining(key, value) }}
                    onChange={items => edit({ training: { ...fields.training, [key]: items } })}
                  />
                </div>
              ))}
            </div>
          </SheetSection>

          <SheetSection title="Overrides">
            <div className={styles.overridesStack}>
              <OverrideDisclosure title="Skill overrides" nameHeader="Skill" activeCount={activeSkillOverrides}>
                {SKILLS.map(key => (
                  <ModifierRow
                    key={key}
                    label={capitalize(key)}
                    abilityTag={PC_SKILL_ABILITIES[key].toUpperCase()}
                    input={fields.skills[key]}
                    disabled={pending}
                    onChange={input => edit({ skills: updateModifierMap(fields.skills, key, input) })}
                  />
                ))}
              </OverrideDisclosure>

              <OverrideDisclosure title="Saving throw overrides" nameHeader="Save" activeCount={activeSaveOverrides}>
                {ABILITY_KEYS.map(key => (
                  <ModifierRow
                    key={key}
                    label={`${ABILITIES[key]} save`}
                    input={fields.saves[key]}
                    disabled={pending}
                    onChange={input => edit({ saves: updateModifierMap(fields.saves, key, input) })}
                  />
                ))}
              </OverrideDisclosure>
            </div>
          </SheetSection>
        </fieldset>
      </form>

      <PcOptionPicker
        isOpen={picker !== null}
        title={picker?.label ?? ""}
        filter={picker?.filter ?? {}}
        presentation="anchored"
        anchorRef={pickerAnchorRef}
        onClose={() => setPicker(null)}
        onPick={option => {
          picker?.onPick(option);
          setPicker(null);
        }}
        onCustom={picker ? name => {
          picker.onCustom(name);
          setPicker(null);
        } : undefined}
      />
    </>
  );
}
