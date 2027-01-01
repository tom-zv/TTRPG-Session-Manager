import { useId, useState } from "react";
import type { PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcClass, PcRecoveryRule } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { poolCapacity, poolUnlimited } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { LiveInput, LiveSelect, LiveSpecField, LiveToggle, RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import type { OptionDraft, OptionModes } from "./model/optionDraft.js";
import { FACTOR_SUGGESTIONS, formatFactor, parseFactor } from "./model/fractions.js";
import { ABILITY_OPTIONS, SUPERIORITY_DICE, entryLens, lensField, newEntryKey, numberField, textField, withField, type Lens } from "./model/optionFields.js";
import { NUMBER_CELL, TABLE_LEVELS } from "./model/progressionTable.js";
import { Group, Line } from "./EditorParts.js";
import { useOptionEdit } from "./OptionEditContext.js";
import { classBonusText } from "../../pcSheet/features/rulesText.js";
import { UNLIMITED_USES } from "../../pcSheet/play/counterText.js";
import { FormulaFill, ProgressionTableInput } from "./ProgressionTableInput.js";
import styles from "./OptionEditor.module.css";

type Capacity = PcCatalogResource["capacity"];
const CAPACITY_KINDS = [{ value: "fixed", label: "a fixed number" }, { value: "table", label: "a table by level" }, { value: "formula", label: "a formula" }];
const LEVEL_SOURCES = [{ value: "classLevel", label: "class level" }, { value: "characterLevel", label: "character level" }];
const FORMULA_SOURCES = [...LEVEL_SOURCES, { value: "proficiency", label: "proficiency bonus" }];
const UNLIMITED_LEVELS = [{ value: "", label: "never" }, ...Array.from({ length: TABLE_LEVELS }, (_, index) => ({ value: String(index + 1), label: `level ${index + 1}` }))];

const PREVIEW_MODIFIER = 3;
const PREVIEW_MODIFIERS: Record<PcAbility, number> = {
  str: PREVIEW_MODIFIER, dex: PREVIEW_MODIFIER, con: PREVIEW_MODIFIER, int: PREVIEW_MODIFIER, wis: PREVIEW_MODIFIER, cha: PREVIEW_MODIFIER,
};
/** A single-class character of this level. */
function previewAt(capacity: Capacity, level: number) {
  const id = "preview" as PcClass["id"];
  return {
    pool: { capacity: 0, scaling: { ...capacity, classId: id } },
    context: { classes: [{ id, level } as PcClass], characterLevel: level, proficiency: 2 + Math.floor((level - 1) / 4), modifiers: PREVIEW_MODIFIERS },
  };
}

/** A switch keeps the bonus table separately, so only convert the base uses. */
function baseAt(capacity: Capacity, level: number): number {
  const { pool, context } = previewAt({ ...capacity, bonusByClassLevel: undefined }, level);
  return poolCapacity(pool, context);
}

/** What a sheet shows at this level: a number, or that the uses have no limit. */
function usesAt(capacity: Capacity, level: number): number | string {
  if (level < (capacity.fromClassLevel ?? 1)) return "—";
  const { pool, context } = previewAt(capacity, level);
  return poolUnlimited(pool, context) ? UNLIMITED_USES : poolCapacity(pool, context);
}

/** Another kind of capacity, starting near what the resource had. */
function switchCapacity(capacity: Capacity, kind: Capacity["kind"]): Capacity {
  if (kind === capacity.kind) return capacity;
  const start = {
    ...(capacity.fromClassLevel ? { fromClassLevel: capacity.fromClassLevel } : {}),
    ...(capacity.bonusByClassLevel ? { bonusByClassLevel: capacity.bonusByClassLevel } : {}),
  };
  if (kind === "fixed") return { ...start, kind, amount: baseAt(capacity, 1) };
  const by = capacity.kind === "table" || (capacity.kind === "formula" && capacity.by !== "proficiency") ? capacity.by : "classLevel";
  return kind === "formula" ? { ...start, kind, by, factor: 1 }
    : { ...start, kind, by: by as "classLevel" | "characterLevel", table: Array.from({ length: TABLE_LEVELS }, (_, index) => baseAt(capacity, index + 1)) };
}

const capacityLens = <K extends Capacity["kind"]>(key: string, kind: K): Lens<Extract<Capacity, { kind: K }>> => {
  const resource = entryLens("resources", key);
  return {
    get: (draft, modes) => {
      const capacity = resource.get(draft, modes)?.capacity;
      return capacity?.kind === kind ? capacity as Extract<Capacity, { kind: K }> : undefined;
    },
    set: (capacity, draft, modes) => {
      const value = resource.get(draft, modes);
      return value ? resource.set({ ...value, capacity }, draft, modes) : {};
    },
  };
};

function CapacityFields({ resource }: { resource: PcCatalogResource }) {
  const edit = useOptionEdit();
  const previewId = useId();
  const [level, setLevel] = useState(5);
  const { key, label, capacity } = resource;
  const id = `resources[${key}].capacity`;
  const lens = entryLens("resources", key);
  const change = (next: Capacity) => edit.commit(lens.set({ ...resource, capacity: next }, edit.draft, edit.modes));
  const formula = capacityLens(key, "formula");
  const table = capacityLens(key, "table");
  return (
    <>
      <Line label="Uses">
        {capacity.fromClassLevel && <span className={styles.hint}>From class level {capacity.fromClassLevel}</span>}
        {capacity.bonusByClassLevel && <span className={styles.hint}>{classBonusText(capacity.bonusByClassLevel)}</span>}
        <LiveSelect id={`${id}.kind`} alsoTargets={[id]} label={`${label} uses from`} value={capacity.kind} options={CAPACITY_KINDS} onChange={kind => change(switchCapacity(capacity, kind as Capacity["kind"]))} />
        {capacity.kind === "fixed" && (
          <span className={styles.pair}>: <LiveSpecField spec={numberField(capacityLens(key, "fixed"), "amount", { id: `${id}.amount`, label: `${label} uses` }, { min: 0, max: PC_LIMITS.amount, required: true })} /></span>
        )}
        {capacity.kind === "table" && (
          <>
            <LiveSelect id={`${id}.by`} label={`${label} level`} value={capacity.by} options={LEVEL_SOURCES} onChange={by => change({ ...capacity, by: by as typeof capacity.by })} />
            <span className={styles.pair}>no limit from <LiveSelect id={`${id}.unlimitedFrom`} label={`${label} no limit from`} value={String(capacity.unlimitedFrom ?? "")} options={UNLIMITED_LEVELS}
              onChange={from => change(withField(capacity, "unlimitedFrom", from ? Number(from) : undefined))} /></span>
          </>
        )}
        {capacity.kind === "formula" && (
          <>
            <LiveSelect id={`${id}.by`} label={`${label} formula base`} value={capacity.by} options={FORMULA_SOURCES} onChange={by => change({ ...capacity, by: by as typeof capacity.by })} />
            <span className={styles.pair}>× <LiveSpecField spec={lensField(formula, { id: `${id}.factor`, label: `${label} factor`, suggestions: FACTOR_SUGGESTIONS }, value => formatFactor(value.factor), (text, value) => {
              const factor = parseFactor(text);
              return factor === undefined || factor > PC_LIMITS.combatBonus ? { error: "Enter a factor such as ½ or 2." } : { ...value, factor };
            })} /></span>
            <span className={styles.pair}>plus <LiveSpecField spec={numberField(formula, "plus", { id: `${id}.plus`, label: `${label} bonus`, placeholder: "0" }, { min: -PC_LIMITS.combatBonus, max: PC_LIMITS.combatBonus })} /></span>
            <span className={styles.pair}>plus {capacity.ability && capacity.abilityTimes && <span>{capacity.abilityTimes} ×</span>} <LiveSelect id={`${id}.ability`} label={`${label} ability modifier`} value={capacity.ability ?? ""}
              options={[{ value: "", label: "no modifier" }, ...ABILITY_OPTIONS]}
              onChange={ability => change(ability ? { ...capacity, ability: ability as PcAbility }
                : withField(withField(capacity, "ability", undefined), "abilityTimes", undefined))} /></span>
            <span className={styles.pair}>at least <LiveSpecField spec={numberField(formula, "minimum", { id: `${id}.minimum`, label: `${label} minimum`, placeholder: "0" }, { min: 0, max: PC_LIMITS.combatBonus })} /></span>
          </>
        )}
      </Line>
      {capacity.kind === "table" && (
        <ProgressionTableInput
          id={`${id}.table`}
          label={`${label} uses`}
          codec={NUMBER_CELL}
          required
          unlimitedFrom={capacity.unlimitedFrom}
          lens={{
            get: (draft, modes) => {
              const value = table.get(draft, modes);
              return value && { table: value.table };
            },
            set: (next, draft, modes) => {
              const value = table.get(draft, modes);
              return value && next.table ? table.set({ ...value, table: next.table }, draft, modes) : {};
            },
          }}
          fill={apply => <FormulaFill label={`${label} uses`} onFill={apply} />}
        />
      )}
      {(capacity.kind !== "fixed" || capacity.bonusByClassLevel) && (
        <p className={styles.hint}>
          <label htmlFor={previewId}>At level</label>{" "}
          <select id={previewId} aria-label={`${label} preview level`} value={level} onChange={event => setLevel(Number(event.target.value))}>
            {Array.from({ length: TABLE_LEVELS }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
          </select>
          : <output htmlFor={previewId}>{usesAt(capacity, level)}</output>
          {capacity.kind === "formula" && capacity.ability && ` (with a +${PREVIEW_MODIFIER} modifier)`}
        </p>
      )}
    </>
  );
}

const RECOVERIES: ReadonlyArray<{ value: string; label: string; rule: PcRecoveryRule }> = [
  { value: "long-all", label: "all on a long rest", rule: { on: "long", kind: "all" } },
  { value: "short-all", label: "all on a short rest", rule: { on: "short", kind: "all" } },
  { value: "short-fixed", label: "some on a short rest", rule: { on: "short", kind: "fixed", amount: 1 } },
  { value: "long-fixed", label: "some on a long rest", rule: { on: "long", kind: "fixed", amount: 1 } },
  { value: "short-choice", label: "up to some, player's choice, on a short rest", rule: { on: "short", kind: "choice", amount: 1 } },
  { value: "long-choice", label: "up to some, player's choice, on a long rest", rule: { on: "long", kind: "choice", amount: 1 } },
  { value: "initiative-fixed", label: "regain some at combat start", rule: { on: "initiative", kind: "fixed", amount: 1 } },
  { value: "initiative-floor", label: "refill to a minimum at combat start", rule: { on: "initiative", kind: "floor", amount: 1 } },
  { value: "initiative-optional", label: "optional at combat start", rule: { on: "initiative", kind: "optional", allowance: "" } },
  { value: "short-optional", label: "optional on a short rest", rule: { on: "short", kind: "optional", allowance: "" } },
  { value: "dawn-manual", label: "at dawn", rule: { on: "dawn", kind: "manual" } },
  { value: "manual-manual", label: "another way", rule: { on: "manual", kind: "manual" } },
];
const recoveryValue = (rule: PcRecoveryRule) => `${rule.on}-${rule.kind}`;

function RecoveryFields({ resource }: { resource: PcCatalogResource }) {
  const edit = useOptionEdit();
  const { key, label, recovery } = resource;
  const id = `resources[${key}].recovery`;
  const lens = entryLens("resources", key);
  const change = (next: PcRecoveryRule[]) => edit.commit(lens.set({ ...resource, recovery: next }, edit.draft, edit.modes));
  const ruleLens = <T extends PcRecoveryRule>(index: number, expected: T): Lens<T> => ({
    get: (draft, modes) => {
      const rule = lens.get(draft, modes)?.recovery[index];
      return rule?.kind === expected.kind && rule.on === expected.on ? rule as T : undefined;
    },
    set: (rule, draft, modes) => {
      const value = lens.get(draft, modes);
      return value ? lens.set({ ...value, recovery: value.recovery.map((entry, at) => at === index ? rule : entry) }, draft, modes) : {};
    },
  });
  return (
    <Line label="Regains">
      {recovery.map((rule, index) => {
        const place = `${label} recovery ${index + 1}`;
        return (
          <span key={index} className={styles.rule} role="group" aria-label={place}>
            {RECOVERIES.find(entry => entry.value === recoveryValue(rule))?.label ?? recoveryValue(rule)}
            {"amount" in rule && (
              <>
                : <LiveSpecField spec={numberField(ruleLens(index, rule), "amount", { id: `${id}.${index}.amount`, label: `${place} amount` }, { min: 1, max: PC_LIMITS.amount, required: true })} />
                {rule.on !== "initiative" && (
                  <span className={styles.pair}>if <LiveSpecField spec={textField(ruleLens(index, rule), "condition", { id: `${id}.${index}.condition`, label: `${place} condition`, placeholder: "always" }, { max: PC_LIMITS.label })} /></span>
                )}
                {rule.on === "initiative" && rule.kind === "fixed" && (
                  <LiveToggle id={`${id}.${index}.whenEmpty`} label={`${place} only when empty`} text="only when empty" pressed={rule.whenEmpty === true}
                    onToggle={on => change(recovery.map((entry, at) => at === index ? withField(rule, "whenEmpty", on || undefined) : entry))} />
                )}
              </>
            )}
            {rule.kind === "optional" && (
              <>
                <span className={styles.pair}>allowance key <LiveSpecField spec={textField(ruleLens(index, rule), "allowance",
                  { id: `${id}.${index}.allowance`, label: `${place} allowance key`, placeholder: "resource key" }, { required: true, max: PC_LIMITS.localId })} /></span>
                <span className={styles.pair}>share of level <LiveSpecField spec={lensField(ruleLens(index, rule),
                  { id: `${id}.${index}.levelFactor`, label: `${place} share of level`, placeholder: "full refill", suggestions: FACTOR_SUGGESTIONS },
                  value => value.levelFactor === undefined ? "" : formatFactor(value.levelFactor), (text, value) => {
                    if (!text) return withField(value, "levelFactor", undefined);
                    const factor = parseFactor(text);
                    return factor === undefined || !(factor > 0 && factor <= PC_LIMITS.combatBonus)
                      ? { error: `Enter a positive factor up to ${PC_LIMITS.combatBonus}, such as ½.` }
                      : { ...value, levelFactor: factor };
                  })} /></span>
                <LiveToggle id={`${id}.${index}.healsLevelPlusDie`} label={`${place} heals`} text="heals level + die" pressed={rule.healsLevelPlusDie === true}
                  onToggle={on => change(recovery.map((entry, at) => at === index ? withField(rule, "healsLevelPlusDie", on || undefined) : entry))} />
              </>
            )}
            {rule.kind === "manual" && (
              <>: <LiveSpecField spec={textField(ruleLens(index, rule), "description", { id: `${id}.${index}.description`, label: `${place} description`, placeholder: "describe it" }, { max: PC_LIMITS.text })} /></>
            )}
            <span className={styles.pair}>from class level <LiveSpecField spec={numberField(ruleLens(index, rule), "fromLevel",
              { id: `${id}.${index}.fromLevel`, label: `${place} from class level`, placeholder: "any" }, { min: 1, max: PC_LIMITS.level })} /></span>
            <RemoveLiveEntry label={`Remove ${place}`} targetIds={[`${id}.${index}`]} focusId={id} onRemove={() => change(recovery.filter((_, at) => at !== index))} />
          </span>
        );
      })}
      <LiveSelect id={id} label={`Add ${label} recovery`} value="" prompt="+ Add recovery" options={RECOVERIES} onChange={value => {
        const rule = RECOVERIES.find(entry => entry.value === value)?.rule;
        return rule && change([...recovery, rule]);
      }} />
    </Line>
  );
}

/** Limited uses: how many, by level or formula, and how they come back. */
const duplicateDice = "This option already has a Superiority Dice resource.";

const newResource = (key: string, label: string): PcCatalogResource => ({
  key, label, capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }],
});

export function ResourceFields() {
  const edit = useOptionEdit();
  const resources = edit.draft.resources ?? [];
  return (
    <Group legend="Resources">
      {resources.map(resource => (
        <div key={resource.key} className={styles.entry} role="group" aria-label={resource.label}>
          <div className={styles.entryHead}>
            <strong><LiveSpecField spec={textField(entryLens("resources", resource.key), "label", { id: `resources[${resource.key}].label`, label: "Resource name" }, { required: true })} alsoTargets={[`resources[${resource.key}]`]} /></strong>
            <RemoveLiveEntry label={`Remove resource ${resource.label}`} focusId="resources" onRemove={() => {
              const rest = resources.filter(entry => entry.key !== resource.key);
              return edit.commit({ resources: rest.length > 0 ? rest : undefined });
            }} />
          </div>
          <CapacityFields resource={resource} />
          <RecoveryFields resource={resource} />
        </div>
      ))}
      <LiveInput<OptionDraft, OptionModes>
        id="resources"
        label="Add a resource"
        placeholder="+ Add a resource by name"
        add
        read={() => ""}
        parse={(text, draft) => {
          const name = text.trim();
          if (!name) return { ok: true, patch: {} };
          if (name.length > PC_LIMITS.label) return { ok: false, message: "That name is too long." };
          const stored = draft.resources ?? [];
          if (newEntryKey(name, [], "resource") === SUPERIORITY_DICE && stored.some(entry => entry.key === SUPERIORITY_DICE)) {
            return { ok: false, message: duplicateDice };
          }
          return { ok: true, patch: { resources: [...stored, newResource(newEntryKey(name, stored, "resource"), name)] } };
        }}
      />
      <LiveSelect id="resources.preset" label="Resource preset" value="" prompt="+ Add a resource preset"
        options={[{ value: SUPERIORITY_DICE, label: "Superiority Dice" }]}
        onChange={() => {
          if (resources.some(entry => entry.key === SUPERIORITY_DICE)) return duplicateDice;
          return edit.commit({ resources: [...resources, newResource(SUPERIORITY_DICE, "Superiority Dice")] });
        }} />
    </Group>
  );
}
