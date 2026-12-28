import { createContext, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import { FiChevronRight } from "react-icons/fi";
import type {
  PcAbility, PcBuild, PcBuildSave, PcCalculatedModifier, PcModifierInput, PcCustomNote, PcRank, PcSheet, PcSkill,
} from "shared/DTO/pcSheets/types.js";
import { calculatePcSheet, PC_LIMITS, PC_SKILL_ABILITIES, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcSettledLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { pcVitalEffects } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_SIZES } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { sameJson } from "shared/domain/sameJson.js";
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
import { BuildLayoutContext } from "../build/BuildShell.js";
import { liveNotes, withNotes } from "../build/marks.js";
import { ArmorFormulas } from "../play/ArmorFormulas.js";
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
/** A skill named as Play names it ("Sleight of Hand"). */
const skillLabel = (skill: PcSkill) => skill.replace(/\b(?!of\b)\w/g, letter => letter.toUpperCase());

/** Play's rank marks (play/AbilitiesAndSkills): the mark beside a name, its word for a screen reader. */
const RANK_MARKS: Record<PcRank, { mark: string; label: string } | null> = {
  none: null,
  half: { mark: "½", label: "Half proficiency" },
  proficient: { mark: "●", label: "Proficient" },
  expertise: { mark: "◆", label: "Expertise" },
};

function RankMark({ rank, decorative }: { rank: PcRank; decorative?: boolean }) {
  const mark = RANK_MARKS[rank];
  if (!mark) return <span className={styles.rankMark} aria-hidden="true" />;
  return (
    <span className={styles.rankMark} aria-hidden={decorative || undefined}>
      <span aria-hidden="true">{mark.mark}</span>
      <span className="visually-hidden">{mark.label}</span>
    </span>
  );
}

/** A typed value that adjusts or replaces a calculated total (Overrides), as opposed to a rank (Proficiencies). */
function isManualModifier(input?: PcModifierInput): boolean {
  if (!input) return false;
  return (input.adjustment ?? 0) !== 0 || input.totalOverride != null;
}

/** One part of every skill's or save's input, so Proficiencies and Overrides each mark only their own changes. */
function modifierParts(inputs: Partial<Record<string, PcModifierInput>>, part: "rank" | "manual") {
  return Object.fromEntries(Object.entries<PcModifierInput | undefined>(inputs).flatMap(([key, input]): [string, unknown][] => {
    if (part === "rank") return input?.rank === undefined ? [] : [[key, input.rank]];
    return isManualModifier(input) ? [[key, [input?.adjustment ?? 0, input?.totalOverride ?? null]]] : [];
  }));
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

function readBasics({ entity, calculated, build }: PcSheet): Record<Basic, string> {
  const speed = (mode: typeof SPEEDS[number]) => entity.speeds[mode] ? String(entity.speeds[mode]) : "";
  const damage = (entries: PcSheet["entity"]["resistances"]) =>
    (entries ?? []).map(entry => withNote(entry.damageType, entry.conditionNote)).join(", ");
  return {
    name: entity.name,
    imageUrl: entity.imageUrl ?? "",
    size: pcVitalEffects(build).size ? build.sizeOverride ?? "" : entity.size,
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
  if (changed("size") && !pcVitalEffects(base.build).size) entity.size = basics.size as PcSheet["entity"]["size"];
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

/** What Details edits. Species, background, lineage and ability scores are the Origin stop's. */
type BuildFields = Pick<PcBuild, "advancement" | "progressionNotes" | "skills" | "saves"> & {
  selectedId: PcBuild["armor"]["selectedId"];
  basics: Record<Basic, string>;
  training: Record<Training, string[]>;
};

/** Overrides edit the permanent body. A temporary Beast's AC or training cannot become a draft value. */
function baseBody(sheet: PcSheet): PcSheet {
  return { ...sheet, calculated: calculatePcSheet(sheet.entity, sheet.build, sheet.play, sheet.inventory.items) };
}

function readBuildFields(sheet: PcSheet): BuildFields {
  const { build, calculated } = sheet;
  const modifierFields = <K extends string>(
    keys: readonly K[], inputs: Partial<Record<K, PcModifierInput>>, totals: Record<K, { override?: number | string }>,
  ) => Object.fromEntries(keys.flatMap(key => {
    const input = inputs[key];
    const override = totals[key].override;
    if (input?.totalOverride === undefined && override !== undefined) return [[key, { ...input, totalOverride: override }]];
    return input === undefined ? [] : [[key, input]];
  }));
  return {
    selectedId: build.armor.selectedId,
    basics: readBasics(sheet),
    advancement: build.advancement,
    progressionNotes: build.progressionNotes,
    training: Object.fromEntries((Object.keys(TRAINING) as Training[]).map(key => [key, [...build.training[key]]])) as BuildFields["training"],
    skills: modifierFields(SKILLS, build.skills, calculated.skills),
    saves: modifierFields(ABILITY_KEYS, build.saves, calculated.saves),
  };
}

function mergeConflict(base: BuildFields, local: BuildFields, sheet: PcSheet) {
  const latest = readBuildFields(sheet);
  const { options, formulas } = sheet.calculated.ac;
  const lostSelection = local.selectedId !== undefined && ![...options, ...formulas].some(entry => entry.id === local.selectedId);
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
    selectedId: lostSelection ? latest.selectedId : pick("selectedId", "Armor calculation"),
    basics: mergeEntries(BASIC_KEYS, key => BASICS[key], base.basics, local.basics, latest.basics),
    advancement: pick("advancement", "Advancement"),
    progressionNotes: pick("progressionNotes", "Progression notes"),
    training: mergeEntries(Object.keys(TRAINING) as Training[], key => TRAINING[key], base.training, local.training, latest.training),
    skills: mergeEntries(SKILLS, capitalize, base.skills, local.skills, latest.skills),
    saves: mergeEntries(ABILITY_KEYS, key => `${ABILITIES[key]} save`, base.saves, local.saves, latest.saves),
  };
  return { fields, overlap };
}

/** The build as stored with Details' fields over it, so what Details does not edit is sent unchanged. */
function buildChange(base: PcSheet, fields: BuildFields): PcBuildSave {
  const { basics, training, selectedId, ...build } = fields;
  const { entity, armor } = basicsPatch(base, basics);
  if (selectedId !== base.build.armor.selectedId) {
    armor.selectedId = selectedId;
    armor.manual ??= null;
  }
  const sizeChanged = basics.size !== (base.build.sizeOverride ?? "") && pcVitalEffects(base.build).size;
  // A maximum typed here is a custom answer (design §5): a note on `hp` says so. Notes of levels
  // that no longer exist are dropped by this save.
  const typed: PcCustomNote[] = entity.hp === undefined ? [] : [{ decision: "hp", kind: "typedValue", label: `Maximum HP typed: ${entity.hp}` }];
  const notes = [...liveNotes(base.build).filter(note => typed.length === 0 || note.decision !== "hp"), ...typed];
  return {
    expectedRevision: base.revisions.build,
    build: withNotes({
      ...base.build,
      ...build,
      ...(sizeChanged && { sizeOverride: PLAYER_CHARACTER_SIZES.find(size => size === basics.size) ?? null }),
      armor,
      training: Object.fromEntries((Object.keys(TRAINING) as Training[]).map(key =>
        [key, training[key].map(value => value.trim()).filter(Boolean)],
      )) as PcBuild["training"],
      // The whole maximum counts every level, so none owes its roll.
      ...(entity.hp !== undefined && base.build.levels ? { levels: base.build.levels.map(pcSettledLevel) } : {}),
    }, notes),
    ...(Object.keys(entity).length > 0 ? { entity } : {}),
    // The typed number is the whole maximum: the server books any owed catalog bonus inside it (catalog-vitals D1).
    ...(entity.hp !== undefined ? { typedMaximum: true as const } : {}),
  };
}

type Draft = { base: PcSheet; fields: BuildFields };

/**
 * A skill or save in Proficiencies: Play's mark and colour for its rank, and the rank itself. Not
 * proficient is the unset rank (Half with Jack of All Trades), so a stored "none" reads the same.
 */
function ProficiencyRow({ label, abilityTag, input, rank, defaultRank, overridden, onChange }: {
  label: string;
  abilityTag?: string;
  input?: PcModifierInput;
  /** The rank the sheet uses now. */
  rank: PcRank;
  /** The rank with nothing chosen. */
  defaultRank: PcRank;
  /** A typed total replaces this row's total in Overrides. */
  overridden: boolean;
  onChange: (input: PcModifierInput | undefined) => void;
}) {
  const chosen = input?.rank === "none" ? "" : input?.rank ?? "";
  return (
    <div className={styles.rankRow} role="group" aria-label={label} data-rank={rank}>
      <RankMark rank={rank} />
      <span className={styles.rowName}>
        <span>{label}</span>
        {abilityTag && <span className={styles.rowTag}>{abilityTag}</span>}
        {overridden && <span className={styles.customWord}>Overridden</span>}
      </span>
      <select
        className={styles.rankSelect}
        aria-label={`${label} proficiency`}
        value={chosen}
        onChange={event => {
          const next = normalizeModifierInput({ ...input, rank: (event.target.value || undefined) as PcRank | undefined });
          if (!sameJson(next, input)) onChange(next);
        }}
      >
        <option value="">{defaultRank === "half" ? "Half (Jack of All Trades)" : "Not proficient"}</option>
        {defaultRank !== "half" && <option value="half">Half</option>}
        <option value="proficient">Proficient</option>
        <option value="expertise">Expertise</option>
      </select>
    </div>
  );
}

/**
 * A skill or save in Overrides: the calculated total, an adjustment added to it, and a typed total
 * that replaces it (the override), with a way back to the calculated one.
 */
function ModifierRow({ label, abilityTag, input, stored, rank, calculated, disabled, onChange }: {
  label: string;
  abilityTag?: string;
  input?: PcModifierInput;
  /** The saved input, so "Use calculated" on an override that was never saved leaves the form clean. */
  stored?: PcModifierInput;
  rank: PcRank;
  /** The total the sheet works out, adjustment included. */
  calculated: number;
  disabled?: boolean;
  onChange: (input: PcModifierInput | undefined) => void;
}) {
  const hasOverride = input?.totalOverride != null;
  const adjusted = (input?.adjustment ?? 0) !== 0;
  const canonicalAdjustment = formatNumberValue(input?.adjustment ?? 0, "signed");
  const [adjustmentDraft, setAdjustmentDraft] = useState<{ forValue: string; text: string } | null>(null);
  const displayedAdjustment = adjustmentDraft?.forValue === canonicalAdjustment ? adjustmentDraft.text : canonicalAdjustment;

  // "Use calculated" is replaced by "Override total", which takes the focus it had.
  const overrideButton = useRef<HTMLButtonElement>(null);
  const refocusOverride = useRef(false);
  useEffect(() => {
    if (!refocusOverride.current || hasOverride) return;
    refocusOverride.current = false;
    overrideButton.current?.focus();
  });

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
    <div className={styles.overrideRow} role="group" aria-label={label} data-rank={rank} data-custom={hasOverride || adjusted || undefined}>
      <div className={styles.overrideName}>
        {/* The rank's word belongs to Proficiencies; here the mark is only a visual cue. */}
        <RankMark rank={rank} decorative />
        <span className={styles.rowName}>
          <span>{label}</span>
          {abilityTag && <span className={styles.rowTag}>{abilityTag}</span>}
          {(hasOverride || adjusted) && <span className={styles.customWord}>{hasOverride ? "Overridden" : "Adjusted"}</span>}
        </span>
      </div>
      <span className={styles.calculatedCell} data-replaced={hasOverride || undefined}>
        <span className={styles.cellLabel}>Calculated</span>{" "}
        <span className={styles.calculatedValue}>{formatSignedNumber(calculated)}</span>
      </span>
      <NumberStepper
        className={styles.overrideStepper}
        format="signed"
        min={-PC_LIMITS.combatBonus}
        max={PC_LIMITS.combatBonus}
        value={displayedAdjustment}
        disabled={disabled}
        aria-label={`${label} adjustment`}
        onChange={handleAdjustmentChange}
      />
      <div className={styles.overrideTotalCell}>
        {hasOverride ? (
          <>
            <input
              className={styles.overrideInput}
              aria-label={`${label} total override`}
              maxLength={PC_LIMITS.label}
              value={String(input.totalOverride ?? "")}
              onChange={event => commit({ ...input, totalOverride: event.target.value })}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Use calculated ${label} total`}
              onClick={() => {
                refocusOverride.current = true;
                commit({ ...input, totalOverride: stored?.totalOverride === undefined ? undefined : null });
              }}
            >
              Use calculated
            </Button>
          </>
        ) : (
          // The typed total starts at the calculated one, so overriding changes nothing until it is edited.
          <Button ref={overrideButton} size="sm" variant="ghost" aria-label={`Override ${label} total`} onClick={() => commit({ ...input, totalOverride: calculated })}>
            Override total
          </Button>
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
  // A native disclosure (Modern Web Guidance, accordion): the summary is the button, its marker sits
  // before the label, and the closed rows stay findable with find-in-page.
  return (
    <details className={styles.overrideSection}>
      <summary className={styles.disclosure}>
        <FiChevronRight className={styles.disclosureIcon} aria-hidden="true" />
        <span className={styles.disclosureTitle}>{title}</span>
        <span className={styles.disclosureNote} data-active={activeCount > 0 || undefined}>{activeCount} active</span>
      </summary>
      <div className={styles.overrideList}>
        <div className={styles.overrideHeader} aria-hidden="true">
          <span>{nameHeader}</span>
          <span>Calculated</span>
          <span>Adjustment</span>
          <span>Total</span>
        </div>
        {children}
      </div>
    </details>
  );
}

/** A section of Details as the Build view lists it in its rail. Advancement is part of Basics. */
export type DetailsSectionKey = "basics" | "senses" | "proficiencies" | "overrides";
export const DETAILS_SECTIONS: readonly { key: DetailsSectionKey; title: string }[] = [
  { key: "basics", title: "Basics" },
  { key: "senses", title: "Senses and defenses" },
  { key: "proficiencies", title: "Proficiencies and languages" },
  { key: "overrides", title: "Overrides" },
];

/** The browsers own the draft and selected section across a pane/dialog remount.
 * Closing Build or switching characters starts a fresh editing session. */
export function useDetailsDraft(owner?: string) {
  const [current, setCurrent] = useState(owner);
  const [section, setSection] = useState<DetailsSectionKey | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pendingTraining, setPendingTraining] = useState<Record<Training, string>>(EMPTY_PENDING_TRAINING);
  const [changed, setChanged] = useState<string | null>(null);
  if (owner !== current) {
    setCurrent(owner);
    setSection(null);
    setDraft(null);
    setPendingTraining(EMPTY_PENDING_TRAINING);
    setChanged(null);
  }
  const latest = useRef({ draft, pendingTraining });
  useLayoutEffect(() => {
    latest.current = { draft, pendingTraining };
  }, [draft, pendingTraining]);
  /**
   * Drops the draft a save has stored, also after the editor that sent it closed. A draft changed since
   * then stays whole, as does one begun later or for another character. So does text typed since and not
   * added yet, even while it only repeats a listed entry: the rest of the word may be on its way.
   */
  const dropStored = useCallback((base: PcSheet, fields: BuildFields, sentText: Record<Training, string>) => {
    const { draft: held, pendingTraining: text } = latest.current;
    if (held?.base !== base || !sameJson({ ...held.fields, training: resolveTraining(held.fields.training, text) }, fields)) return;
    if ((Object.keys(TRAINING) as Training[]).some(key => text[key] !== "" && text[key] !== sentText[key])) return;
    setDraft(null);
    setPendingTraining(EMPTY_PENDING_TRAINING);
  }, []);
  // The editor can close in the update that empties the draft, before it says so.
  const stored = draft !== null || Object.values(pendingTraining).some(text => text !== "");
  return {
    section, setSection, draft, setDraft, pendingTraining, setPendingTraining, dropStored,
    /** The character the draft holds unsaved changes to, as the editor last said; kept while it is unmounted. */
    unsaved: stored ? changed : null,
    setChanged,
  };
}

export const DetailsDraftContext = createContext<ReturnType<typeof useDetailsDraft> | null>(null);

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
   * Rendered as the Build view's Details (design §4.1, §7): one section at a time in the view's main
   * area, with Save and Cancel in a foot bar; hidden (still one draft) while no section is shown. It
   * says whether it holds unsaved changes, which sections hold one or a field error, and whether it
   * offers Retry (false once unmounted); Save waits while a stop's save is in flight.
   */
  details: {
    onDirtyChange: (dirty: boolean) => void;
    onRetryChange?: (offered: boolean) => void;
    saveLocked: boolean;
    /**
     * Where the discard question asked by a leave (the view's Back to sheet, a link, Back) is drawn,
     * and where focus returns after Keep editing. Cancel's question stays in Details' header.
     */
    leavePrompt?: { slot: HTMLElement | null; focus: RefObject<HTMLElement | null> };
    session: ReturnType<typeof useDetailsDraft>;
    /** The sections holding an unsaved change or a field error. */
    onMarksChange?: (marks: Partial<Record<DetailsSectionKey, boolean>>) => void;
  };
}) {
  const { sheet: active, context, saveBuild, refresh } = usePcSheetAdapter();
  const sheet = useMemo(() => baseBody(active), [active]);
  const notesId = useId();
  const advancementId = useId();
  const fieldsId = useId();
  const layout = useContext(BuildLayoutContext);
  const { draft, setDraft, pendingTraining, setPendingTraining, section: shown, setChanged, dropStored } = details.session;
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const keepRef = useRef<HTMLButtonElement | null>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);
  // Retry, when it had focus as it ran. It is disabled while it runs, so the browser moves focus off it.
  const retryFocus = useRef<HTMLButtonElement | null>(null);
  // Whose question the open discard prompt is: it is drawn where that asker is.
  const [prompt, setPrompt] = useState<"cancel" | "leave" | null>(null);
  // What opened the discard prompt: Cancel, or only a leave from outside (withdrawn, it closes).
  const promptFor = useRef<"cancel" | "leave" | null>(null);
  // A leave asked for from outside, waiting on the discard prompt. Unmounting drops it unanswered.
  const leaving = useRef<{ onLeave: () => void; onStay?: () => void } | null>(null);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [issues, setIssues] = useState<WriteIssue[]>([]);
  const [message, setMessage] = useState<{ text: string; failed?: boolean; alert?: boolean }>();
  const [overlap, setOverlap] = useState<string[]>([]);

  const base = draft?.base ?? sheet;
  const baseline = readBuildFields(base);
  const fields = draft?.fields ?? baseline;
  const effectiveFields: BuildFields = {
    ...fields,
    training: resolveTraining(fields.training, pendingTraining),
  };
  const dirty = !sameJson(baseline, effectiveFields);
  const showConfirmDiscard = prompt !== null && dirty && !pending;
  const serverChanged = dirty && sheet.revisions.build !== base.revisions.build;
  const openPrompt = (by: "cancel" | "leave") => {
    if (by === "cancel" || !promptFor.current) promptFor.current = by;
    setPrompt(promptFor.current);
  };
  const closePrompt = () => {
    promptFor.current = null;
    setPrompt(null);
  };
  const leaveFocus = details.leavePrompt?.focus;
  /** Focus after the prompt closes: beside the asker, Back to sheet for a leave and Cancel otherwise. */
  const refocus = (by: "cancel" | "leave" | null) => ((by === "leave" ? leaveFocus?.current : null) ?? cancelRef.current)?.focus();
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
      // Also when focus went with the control that ended the leave (Discard in the unsaved bar).
      const active = document.activeElement;
      const focused = !active || active === document.body || keepRef.current?.parentElement?.contains(active) === true;
      closePrompt();
      if (focused) refocus("leave");
    };
  };
  useImperativeHandle(leaveGuard, () => askToLeave);
  useUnloadWarning(dirty || pending, () => dirty || saving.current);
  const guarded = dirty || pending;
  useEffect(() => {
    onGuardedChange?.(guarded);
  }, [onGuardedChange, guarded]);
  useEffect(() => () => onGuardedChange?.(false), [onGuardedChange]);
  const changedName = dirty ? sheet.entity.name : null;
  useEffect(() => {
    setChanged(changedName);
  }, [setChanged, changedName]);
  const onDirtyChange = details.onDirtyChange;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [onDirtyChange, dirty]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  const retryOffered = message?.failed === true;
  const onRetryChange = details.onRetryChange;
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
      const by = promptFor.current;
      closePrompt();
      stay();
      ((by === "leave" ? leaveFocus?.current : null) ?? cancelRef.current)?.focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
    };
    // The prompt moves when Cancel takes over a leave's question: focus Keep editing where it is now.
  }, [showConfirmDiscard, prompt, leaveFocus]);

  // A save sent before this editor opened was stored while it asked: the question asks about nothing. It closes as a
  // withdrawn one does. A held address then goes on by itself, and a control waits to be used again.
  const settledQuestion = prompt !== null && !dirty && !pending;
  useEffect(() => {
    if (!settledQuestion) return;
    const by = promptFor.current;
    promptFor.current = null;
    leaving.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the question ends with the draft it was about
    setPrompt(null);
    // Focus was in the question, which is no longer drawn.
    if (!document.activeElement || document.activeElement === document.body) {
      ((by === "leave" ? leaveFocus?.current : null) ?? cancelRef.current)?.focus();
    }
  }, [settledQuestion, leaveFocus]);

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

  const change = buildChange(base, effectiveFields);
  const previewEntity = base.entity;
  const previewBuild = change.build;
  // Both the typed value and its placeholder edit base AC. A passing effect such as Resilience applies after either.
  const preview = calculatePcSheet(previewEntity, previewBuild, sheet.play, sheet.inventory.items);
  const sizes = pcVitalEffects(previewBuild).size;
  const sizeRule = sizes?.filter(entry => entry.level <= preview.level).at(-1);
  const activeSkillOverrides = SKILLS.filter(key => isManualModifier(fields.skills[key])).length;
  const activeSaveOverrides = ABILITY_KEYS.filter(key => isManualModifier(fields.saves[key])).length;
  // The sheet with no rank chosen and no typed Armor Class: each row's default rank, and the Armor
  // Class a typed one replaces. Worked out only where a section shows them.
  const unset = shown === "basics" || shown === "proficiencies"
    ? calculatePcSheet(previewEntity, {
      ...previewBuild, skills: {}, saves: {}, armor: { ...previewBuild.armor, manual: null },
    }, sheet.play, sheet.inventory.items)
    : null;

  const save = async () => {
    if (saving.current || !context.capabilities.editBuild || !dirty || message?.failed || details.saveLocked) return;
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok
      ? validatePcBuild(decoded.value.build).map(issue => ({ path: issue.field, message: issue.message }))
      : decoded.issues;
    setIssues(invalid);
    setOverlap([]);
    setMessage(undefined);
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
          const current = baseBody(outcome.sheet);
          const merged = mergeConflict(baseline, effectiveFields, current);
          setDraft({ base: current, fields: merged.fields });
          setPendingTraining(EMPTY_PENDING_TRAINING);
          setOverlap(merged.overlap);
          setMessage({ text: "The build changed elsewhere. Your edits are kept and other fields show the current build.", alert: true });
          break;
        }
        case "invalid":
          setIssues(outcome.issues);
          break;
        case "failed":
          setMessage({ text: outcome.message, failed: true, alert: true });
          break;
        case "unavailable":
          // This editor is gone, but the draft outlives it: a stored one must not be asked about again.
          if (outcome.stored) dropStored(base, effectiveFields, pendingTraining);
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
    const by = promptFor.current;
    closePrompt();
    stay();
    refocus(by);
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

  /** A field of the grid: its label above its control; `span` widens it to half the grid's columns. */
  const basic = (key: Basic, props: React.ComponentProps<"input"> = {}, span?: boolean) => (
    <label
      key={key}
      className={span ? `${styles.field} ${styles.span2}` : styles.field}
      data-dirty={baseline.basics[key].trim() !== effectiveFields.basics[key].trim() || undefined}
    >
      <span className={styles.fieldLabel}>{BASICS[key]}</span>
      <input
        className={styles.control}
        value={fields.basics[key]}
        onChange={event => edit({ basics: { ...fields.basics, [key]: event.target.value } })}
        {...props}
      />
    </label>
  );
  const number = { type: "number", min: 0, step: 1 } as const;
  /** Saves or skills in Proficiencies: a row per entry with its rank, under a sub-heading. */
  const rankGroup = <K extends string>(
    id: string,
    heading: string,
    rows: { key: K; label: string; tag?: string }[],
    inputs: Partial<Record<K, PcModifierInput>>,
    now: Record<K, PcCalculatedModifier>,
    plain: Record<K, PcCalculatedModifier> | undefined,
    write: (inputs: Partial<Record<K, PcModifierInput>>) => void,
  ) => (
    <section className={styles.subsection} aria-labelledby={`${fieldsId}-${id}`}>
      <h4 id={`${fieldsId}-${id}`} className={styles.subheading}>{heading}</h4>
      <div className={styles.rankGrid}>
        {rows.map(({ key, label, tag }) => (
          <ProficiencyRow
            key={key}
            label={label}
            abilityTag={tag}
            input={inputs[key]}
            rank={now[key].rank}
            defaultRank={plain?.[key].rank ?? "none"}
            overridden={inputs[key]?.totalOverride != null}
            onChange={input => write(updateModifierMap(inputs, key, input))}
          />
        ))}
      </div>
    </section>
  );
  // A typed Armor Class replaces the one worked out from armor: an override, shown beside that value.
  const armorClassId = `${fieldsId}-armor-class`;
  const armorClassTyped = effectiveFields.basics.armorClass.trim() !== "";
  // Typing the value the armor already gives replaces nothing, so it is not shown as an override.
  const armorClassOverrides = armorClassTyped && (!unset || Number(effectiveFields.basics.armorClass) !== unset.ac.total);
  const armorClassField = (
    <div
      className={styles.field}
      data-dirty={baseline.basics.armorClass.trim() !== effectiveFields.basics.armorClass.trim() || undefined}
      data-custom={armorClassOverrides || undefined}
    >
      <label htmlFor={armorClassId} className={styles.fieldLabel}>{BASICS.armorClass}</label>
      <input
        id={armorClassId}
        className={styles.control}
        {...number}
        placeholder={unset ? `From armor (${unset.ac.total})` : "From armor"}
        aria-describedby={armorClassOverrides ? `${armorClassId}-note` : undefined}
        value={fields.basics.armorClass}
        onChange={event => edit({ basics: { ...fields.basics, armorClass: event.target.value } })}
      />
      {armorClassOverrides && (
        <span id={`${armorClassId}-note`} className={styles.fieldNote}>
          <span className={styles.customWord}>Override</span>
          {unset && <> · calculated {unset.ac.total}</>}
        </span>
      )}
    </div>
  );

  const discardPrompt = (
    <ConfirmPrompt
      label="Discard unsaved build changes?"
      message={`Discard unsaved build changes to ${sheet.entity.name}?`}
      confirmLabel="Discard changes"
      onConfirm={discard}
      keepLabel="Keep editing"
      onKeep={dismissConfirm}
      keepRef={keepRef}
    />
  );
  const promptSlot = details.leavePrompt?.slot;
  const promptElsewhere = prompt === "leave" && promptSlot != null;

  // Details marks a section with an unsaved change or a field error under the track.
  const differs = <K extends keyof BuildFields>(...keys: K[]) => keys.some(key => !sameJson(baseline[key], effectiveFields[key]));
  const basicsDiffer = (...keys: Basic[]) => keys.some(key => baseline.basics[key].trim() !== effectiveFields.basics[key].trim());
  const erred = (...names: string[]) => issues.some(({ path }) => names.some(name => new RegExp(`(^|\\.)${name}(\\.|$)`).test(path)));
  // A skill's or save's rank is Proficiencies'; its adjustment and typed total are Overrides'.
  const partsDiffer = (part: "rank" | "manual") => (["skills", "saves"] as const).some(key =>
    !sameJson(modifierParts(baseline[key], part), modifierParts(effectiveFields[key], part)));
  const rankErred = issues.some(({ path }) => /(^|\.)(skills|saves)\.[^.]+\.rank(\.|$)/.test(path));
  const manualErred = issues.some(({ path }) => /(^|\.)(skills|saves)(\.|$)/.test(path) && !/\.rank(\.|$)/.test(path));
  const marks: Record<DetailsSectionKey, boolean> = {
    basics: basicsDiffer("name", "imageUrl", "size", "maxHp", "armorClass", ...SPEEDS) || differs("advancement", "progressionNotes", "selectedId")
      || erred("name", "imageUrl", "size", "sizeOverride", "hp", "speeds", "armor", "advancement", "progressionNotes"),
    senses: basicsDiffer("senses", ...DEFENSES, "conditionImmunities") || erred("senses", ...DEFENSES, "conditionImmunities"),
    proficiencies: differs("training") || partsDiffer("rank") || erred("training") || rankErred,
    overrides: partsDiffer("manual") || manualErred,
  };
  const marksKey = JSON.stringify(marks);
  const onMarksChange = details.onMarksChange;
  useEffect(() => {
    onMarksChange?.(JSON.parse(marksKey) as Record<DetailsSectionKey, boolean>);
  }, [onMarksChange, marksKey]);
  const shownTitle = DETAILS_SECTIONS.find(entry => entry.key === shown)?.title;
  const noteId = (key: DetailsSectionKey) => `${fieldsId}-${key}-note`;
  const section = (key: DetailsSectionKey, children: ReactNode, note?: string) => {
    if (key !== shown) return null;
    return (
      <div className={styles.detailsSection}>
        {note && <p id={noteId(key)} className={styles.sectionHint}>{note}</p>}
        {children}
      </div>
    );
  };

  const toolbarActions = (
    <>
      <Button ref={cancelRef} size="sm" variant="ghost" disabled={pending} onClick={handleCancelClick}>
        {dirty ? "Cancel" : "Close"}
      </Button>
      {message?.failed
        ? <Button ref={retryRef} size="sm" variant="secondary" disabled={pending} onClick={() => void retry()}>Retry</Button>
        : (
          <Button size="sm" type="submit" variant="primary" disabled={pending || !dirty || !context.capabilities.editBuild || details.saveLocked}>
            {pending ? "Saving…" : "Save"}
          </Button>
        )}
    </>
  );
  const banners = (serverChanged || message || overlap.length > 0 || issues.length > 0) && (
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
  );
  const unsavedIn = DETAILS_SECTIONS.filter(entry => marks[entry.key]).map(entry => entry.title);

  return (
    <>
      <form
        className={styles.details}
        data-layout={layout}
        aria-label="Build"
        hidden={shown === null}
        onSubmit={event => { event.preventDefault(); void save(); }}
      >
        <div className={styles.detailsHead}>
          <h3 className={styles.detailsHeading}>
            {shownTitle}
            <span className={styles.detailsNote}>Details</span>
          </h3>
          {banners}
        </div>

        <fieldset className={styles.formFields} disabled={pending}>
          {section("basics", (<>
            <div className={styles.form}>
              {basic("name", {}, true)}
              {basic("imageUrl", { placeholder: "https://…" }, true)}
              <div className={styles.field} data-dirty={baseline.basics.size !== effectiveFields.basics.size || undefined}>
                <label htmlFor={`${fieldsId}-size`} className={styles.fieldLabel}>{BASICS.size}</label>
                <select
                  className={styles.control}
                  id={`${fieldsId}-size`}
                  value={fields.basics.size}
                  onChange={event => edit({ basics: { ...fields.basics, size: event.target.value } })}
                >
                  {sizes && <option value="">{capitalize(sizeRule?.size ?? base.entity.size)} {sizeRule ? "(derived)" : "(until level 1)"}</option>}
                  {PLAYER_CHARACTER_SIZES.map(size => <option key={size} value={size}>{capitalize(size)}</option>)}
                </select>
                {sizes && (fields.basics.size ? (
                  <Button size="sm" variant="ghost" onClick={() => edit({ basics: { ...fields.basics, size: "" } })}>
                    Use derived size
                  </Button>
                ) : sizeRule && <span className={styles.fieldNote}>Set by {previewBuild.species?.name ?? "species"} at level {sizeRule.level}</span>)}
              </div>
              {basic("maxHp", {
                ...number, min: 1, disabled: isBound(context),
                title: isBound(context) ? "Change maximum HP on the encounter board." : undefined,
              })}
              {armorClassField}
            </div>
            <ArmorFormulas ac={preview.ac} disabled={!context.capabilities.editBuild} select={selectedId => edit({ selectedId })} />
            <fieldset className={styles.subgroup}>
              <legend className={styles.subheading}>Speeds in feet</legend>
              <div className={`${styles.form} ${styles.speeds}`}>
                {SPEEDS.map(mode => basic(mode, { ...number, placeholder: "—", "aria-label": `${BASICS[mode]} speed` }))}
              </div>
            </fieldset>
            <section className={styles.subgroup} aria-labelledby={`${fieldsId}-advancement`}>
              <h4 id={`${fieldsId}-advancement`} className={styles.subheading}>Advancement</h4>
              <div className={styles.form}>
                <fieldset className={styles.choiceGroup} aria-label="Advancement method">
                  <legend className={styles.fieldLabel}>Method</legend>
                  <div className={styles.choices}>
                    {(["milestone", "xp"] as const).map(method => (
                      <label key={method} className={styles.choice}>
                        <input
                          type="radio"
                          name={`${advancementId}-method`}
                          value={method}
                          checked={fields.advancement === method}
                          onChange={() => edit({ advancement: method })}
                        />
                        {method === "milestone" ? "Milestones" : "XP"}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className={`${styles.field} ${styles.span3}`} data-dirty={(baseline.progressionNotes ?? "") !== (effectiveFields.progressionNotes ?? "") || undefined}>
                  <label htmlFor={notesId} className={styles.fieldLabel}>Progression notes</label>
                  <textarea
                    id={notesId}
                    className={`${styles.control} ${styles.notes}`}
                    rows={3}
                    placeholder="Level-up plans, ASI notes, retraining reminders…"
                    value={fields.progressionNotes ?? ""}
                    maxLength={PC_LIMITS.text}
                    onChange={event => edit({ progressionNotes: event.target.value || undefined })}
                  />
                </div>
              </div>
            </section>
          </>))}

          {section("senses", (
            <div className={styles.form}>
              {basic("senses", { placeholder: "darkvision 60 ft.", "aria-describedby": noteId("senses") }, true)}
              {DEFENSES.map(key => basic(key, { placeholder: "fire, cold (while raging)", "aria-describedby": noteId("senses") }, true))}
              {basic("conditionImmunities", { placeholder: "poisoned", "aria-describedby": noteId("senses") }, true)}
            </div>
          ), "Separate entries with commas.")}

          {section("proficiencies", (<>
            <p className={styles.rankLegend} aria-hidden="true">
              <span className={styles.legendMark} data-rank="proficient">●</span> Proficient
              {" · "}<span className={styles.legendMark} data-rank="expertise">◆</span> Expertise
              {" · "}<span className={styles.legendMark} data-rank="half">½</span> Half
            </p>
            {rankGroup("saves", "Saving throws", ABILITY_KEYS.map(key => ({ key, label: `${ABILITIES[key]} save` })),
              fields.saves, preview.saves, unset?.saves, saves => edit({ saves }))}
            {rankGroup("skills", "Skills", SKILLS.map(key => ({ key, label: skillLabel(key), tag: PC_SKILL_ABILITIES[key].toUpperCase() })),
              fields.skills, preview.skills, unset?.skills, skills => edit({ skills }))}
            {([["Armor, weapons and tools", ["armor", "weapons", "tools"]], ["Languages", ["languages"]]] as const).map(([heading, keys]) => (
              <section key={heading} className={styles.subsection} aria-labelledby={`${fieldsId}-${keys[0]}`}>
                <h4 id={`${fieldsId}-${keys[0]}`} className={styles.subheading}>{heading}</h4>
                <div className={styles.form}>
                  {keys.map(key => (
                    <TagInput
                      key={key}
                      className={`${styles.tags} ${styles.span2}${key === "languages" ? ` ${styles.languageTags}` : ""}`}
                      label={TRAINING[key]}
                      items={fields.training[key]}
                      placeholder={TRAINING_PLACEHOLDERS[key]}
                      pendingText={{ value: pendingTraining[key], onChange: value => editPendingTraining(key, value) }}
                      onChange={items => edit({ training: { ...fields.training, [key]: items } })}
                    />
                  ))}
                </div>
              </section>
            ))}
          </>), "Ranks and lists the character has. Choose a rank, or type an entry and press Enter.")}

          {section("overrides", (
            <div className={styles.overridesStack}>
              <OverrideDisclosure title="Skill overrides" nameHeader="Skill" activeCount={activeSkillOverrides}>
                {SKILLS.map(key => (
                  <ModifierRow
                    key={key}
                    label={skillLabel(key)}
                    abilityTag={PC_SKILL_ABILITIES[key].toUpperCase()}
                    input={fields.skills[key]}
                    stored={baseline.skills[key]}
                    rank={preview.skills[key].rank}
                    calculated={preview.skills[key].derived}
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
                    stored={baseline.saves[key]}
                    rank={preview.saves[key].rank}
                    calculated={preview.saves[key].derived}
                    disabled={pending}
                    onChange={input => edit({ saves: updateModifierMap(fields.saves, key, input) })}
                  />
                ))}
              </OverrideDisclosure>
            </div>
          ), "For homebrew, a ruling, or anything the builder does not model. An adjustment adds to the calculated total; an override replaces it.")}
        </fieldset>
        <div className={styles.detailsFoot}>
          {showConfirmDiscard && !promptElsewhere && <div className={styles.footPrompt}>{discardPrompt}</div>}
          <p className={styles.footHint}>
            {unsavedIn.length > 0 ? `Unsaved changes in ${unsavedIn.join(", ")}.` : dirty ? "Unsaved changes in Details." : "Details is saved with its own Save."}
          </p>
          <span className={styles.footActions}>{toolbarActions}</span>
        </div>
      </form>
      {showConfirmDiscard && promptElsewhere && createPortal(discardPrompt, promptSlot)}
    </>
  );
}
