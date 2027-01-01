import React from "react";
import { ITEM_LIMITS, ITEM_SPELL_TIMINGS, type ItemEffect, type ItemEffectRequirement } from "shared/domain/dnd5e/item.js";
import { NUMBER_NAMES, STAT_CHANGE_LIMITS, WORN_NEEDS, WORN_TEXT } from "shared/domain/dnd5e/statChange.js";
import { termOptions } from "../../../api/query/libraryVocabulary.js";
import { EditTarget } from "../../sheetEditor/EditTarget.js";
import { useEditorState } from "../../sheetEditor/SheetEditContext.js";
import { speedChangeText } from "shared/domain/dnd5e/statChange.js";
import { Field, PopoverForm } from "../../sheetEditor/PopoverForm.js";
import { SpellSearch } from "../../sheetEditor/SpellSearch.js";
import { RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import liveStyles from "../../sheetEditor/live/LiveFields.module.css";
import { describeEffect, effectRequirement, EFFECT_REQUIREMENT_TEXT } from "../itemFormat.js";
import { useActiveItemEdit } from "./ItemEditContext.js";
import {
  EFFECT_KIND_OPTIONS,
  EFFECT_MODES,
  REQUIREMENT_OPTIONS,
  SPEED_MODES,
  blankEffectForm,
  effectIssueField,
  effectToForm,
  formToEffects,
  placeEffect,
  withKind,
  type EffectForm,
  type EffectFormKind,
} from "./model/effects.js";
import styles from "../Items.module.css";
import effectStyles from "./Effects.module.css";

// The item sheet's Effects: what the item does on a character sheet that carries it. Each effect is a
// chip that opens its editor (in both presentations, as a spell chip does); "+ effect" adds one.

const ABILITY_OPTIONS = [
  { value: "str", label: "Strength" },
  { value: "dex", label: "Dexterity" },
  { value: "con", label: "Constitution" },
  { value: "int", label: "Intelligence" },
  { value: "wis", label: "Wisdom" },
  { value: "cha", label: "Charisma" },
];

const COST_OPTIONS = [
  { value: "charges", label: "item charges" },
  { value: "perRest", label: "uses per rest" },
  { value: "atWill", label: "at will" },
];

const AMOUNT_OPTIONS = [{ value: "", label: "a number" }, ...Object.entries(NUMBER_NAMES).map(([value, label]) => ({ value, label: `the ${label}` }))];
const WORN_OPTIONS = [{ value: "", label: "whatever is worn" }, ...WORN_NEEDS.map(value => ({ value, label: WORN_TEXT[value] }))];

const TIMING_OPTIONS = [{ value: "", label: "as the spell says" }, ...ITEM_SPELL_TIMINGS.map(value => ({ value, label: value }))];
const CONCENTRATION_OPTIONS = [{ value: "spell", label: "as the spell says" }, { value: "none", label: "not needed" }];

const REST_OPTIONS = [
  { value: "long", label: "long rest" },
  { value: "short", label: "short or long rest" },
  { value: "dawn", label: "dawn" },
];

type Errors = Record<string, string>;

/** A select whose stored value outside its options stays selectable. */
const Select: React.FC<{
  id: string; value: string; options: readonly { value: string; label: string }[]; onChange: (value: string) => void; invalid?: boolean; prompt?: string;
}> = ({ id, value, options, onChange, invalid, prompt }) => (
  <select id={id} value={value} aria-invalid={invalid || undefined} onChange={event => onChange(event.target.value)}>
    {prompt !== undefined && <option value="">{prompt}</option>}
    {value !== "" && !options.some(option => option.value === value) && <option value={value}>{value}</option>}
    {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>
);

const NumberInput: React.FC<{ id: string; value: string; onChange: (value: string) => void; invalid?: boolean; placeholder?: string }> = (
  { id, value, onChange, invalid, placeholder },
) => (
  <input id={id} inputMode="numeric" value={value} placeholder={placeholder} aria-invalid={invalid || undefined} onChange={event => onChange(event.target.value)} />
);

/** The fields of one kind of effect. `errors` is keyed by the validator's field (`value`, `cost.amount`). */
const KindFields: React.FC<{ form: EffectForm; errors: Errors; set: (patch: Partial<EffectForm>) => void; onEscape: () => void }> = (
  { form, errors, set, onEscape },
) => {
  const [spellQuery, setSpellQuery] = useEditorState("effect.spellQuery", "");
  const number = (key: keyof EffectForm & string, label: string, placeholder?: string) => (
    <Field label={label}>
      {id => <NumberInput id={id} value={String(form[key] ?? "")} invalid={key in errors} placeholder={placeholder} onChange={value => set({ [key]: value })} />}
    </Field>
  );
  const mode = (label: string) => (
    <Field label={label}>
      {id => <Select id={id} value={form.mode} options={EFFECT_MODES[form.kind] ?? []} invalid={"mode" in errors} onChange={value => set({ mode: value })} />}
    </Field>
  );
  switch (form.kind) {
    case "armorClass":
      return (
        <>
          {mode("Type")}
          {form.mode === "add" && (
            <Field label="Amount">
              {id => <Select id={id} value={form.of} options={AMOUNT_OPTIONS} onChange={value => set({ of: value as EffectForm["of"] })} />}
            </Field>
          )}
          {(form.mode !== "add" || !form.of) && number("value", form.mode === "add" ? "Bonus" : "Armor Class")}
          {form.mode === "base" && number("dexCap", "Maximum Dexterity bonus", "no limit")}
          {form.mode !== "atLeast" && (
            <Field label="Armor">
              {id => <Select id={id} value={form.needs} options={WORN_OPTIONS} onChange={value => set({ needs: value as EffectForm["needs"] })} />}
            </Field>
          )}
          {form.mode === "add" && (
            <Field label="Only when">
              {id => <input id={id} value={form.when} placeholder="always" maxLength={STAT_CHANGE_LIMITS.text} aria-invalid={"when" in errors || undefined}
                onChange={event => set({ when: event.target.value })} />}
            </Field>
          )}
        </>
      );
    case "attack":
      return (
        <>
          {number("attackBonus", "Attack bonus", "none")}
          {number("damageBonus", "Damage bonus", "none, a number or 2d6")}
          <Field label="Damage type">
            {id => <Select id={id} value={form.damageType} prompt="as the attack" options={termOptions("damageType")} onChange={value => set({ damageType: value })} />}
          </Field>
          <Field label="Only when">
            {id => <input id={id} value={form.when} placeholder="always" maxLength={STAT_CHANGE_LIMITS.text} aria-invalid={"when" in errors || undefined}
              onChange={event => set({ when: event.target.value })} />}
          </Field>
        </>
      );
    case "initiative":
    case "saves":
    case "abilityChecks":
    case "spellAttack":
    case "spellDc":
      return number("bonus", "Bonus");
    case "hitPoints":
      return number("value", "Hit Points", form.byLevel ? "the character's level" : undefined);
    case "abilityScore":
      return (
        <>
          <Field label="Ability">
            {id => <Select id={id} value={form.ability} options={ABILITY_OPTIONS} invalid={"ability" in errors} onChange={value => set({ ability: value })} />}
          </Field>
          {mode("Type")}
          {number("value", form.mode === "set" ? "Score" : "Bonus")}
          {form.mode === "bonus" && number("max", "Maximum score", "30")}
        </>
      );
    case "defense": {
      const condition = form.mode === "conditionImmune";
      return (
        <>
          {mode("Type")}
          <Field label={condition ? "Condition" : "Damage type"}>
            {id => (
              <Select
                id={id}
                value={form.value}
                prompt={condition ? "Choose a condition" : "Choose a damage type"}
                options={termOptions(condition ? "condition" : "damageType")}
                invalid={"value" in errors}
                onChange={value => set({ value })}
              />
            )}
          </Field>
        </>
      );
    }
    case "speed":
      if (form.keptSpeed && (form.keptSpeed.kind !== "gives" || typeof form.keptSpeed.amount !== "number")) return <p>{speedChangeText(form.keptSpeed)}</p>;
      return (
        <>
          <Field label="Movement">
            {id => <select id={id} value={form.mode} onChange={event => set({ mode: event.target.value })}>
              {SPEED_MODES.map(mode => <option key={mode}>{mode}</option>)}
            </select>}
          </Field>
          {number("value", "Speed (ft.)")}
        </>
      );
    case "spell":
      return (
        <>
          <Field label="Spell">
            {id => form.spellName ? (
              <span id={id} className={effectStyles.spell}>
                {form.spellSource ? `${form.spellName} (${form.spellSource})` : form.spellName}{" "}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ spellName: "", spellSource: "", spellId: undefined, saveDc: "", spellAttack: "", timing: "", noConcentration: false, note: "" })}>
                  Change
                </button>
              </span>
            ) : (
              <SpellSearch
                label="Spell"
                allowUnknown
                query={spellQuery}
                onQueryChange={setSpellQuery}
                onPick={spell => set({ spellName: spell.name, spellSource: spell.source ?? "", spellId: spell.spellId })}
                onEscape={onEscape}
              />
            )}
          </Field>
          {number("level", "Cast at level", "spell's own")}
          {number("saveDc", "Save DC", "the character's")}
          {number("spellAttack", "Attack bonus", "the character's")}
          <Field label="Casting time">
            {id => <Select id={id} value={form.timing} options={TIMING_OPTIONS} onChange={value => set({ timing: value as EffectForm["timing"] })} />}
          </Field>
          <Field label="Concentration">
            {id => <Select id={id} value={form.noConcentration ? "none" : "spell"} options={CONCENTRATION_OPTIONS} onChange={value => set({ noConcentration: value === "none" })} />}
          </Field>
          <Field label="What this item changes">
            {id => <input id={id} value={form.note} placeholder="optional" maxLength={ITEM_LIMITS.spellNote} aria-invalid={"note" in errors || undefined} onChange={event => set({ note: event.target.value })} />}
          </Field>
          <Field label="Cost">
            {id => <Select id={id} value={form.cost} options={COST_OPTIONS} onChange={value => set({ cost: value as EffectForm["cost"] })} />}
          </Field>
          {form.cost === "charges" && number("costAmount", "Charges per cast")}
          {form.cost === "perRest" && (
            <>
              {number("costUses", "Uses")}
              <Field label="Uses come back after a">
                {id => <Select id={id} value={form.costRest} options={REST_OPTIONS} onChange={value => set({ costRest: value as EffectForm["costRest"] })} />}
              </Field>
            </>
          )}
        </>
      );
  }
};

/** The validator's field for each form value, so a message marks the right input. */
const ERROR_KEYS: Record<string, keyof EffectForm> = {
  "cost.amount": "costAmount",
  amount: "value",
  base: "value",
  "cost.uses": "costUses",
  "cost.rest": "costRest",
  name: "spellName",
  source: "spellSource",
};

/**
 * One effect's editor: its kind, the fields of that kind and when it counts. Done checks the effect
 * with the shared validator and shows its message; nothing reaches the draft until it passes.
 */
const EffectEditor: React.FC<{ index?: number }> = ({ index }) => {
  const edit = useActiveItemEdit();
  const effects = edit.draft.effects ?? [];
  const existing = index === undefined ? undefined : effects[index];
  const [form, setForm] = useEditorState<EffectForm>("effect.form", () => (existing ? effectToForm(existing) : blankEffectForm()));
  const [errors, setErrors] = useEditorState<Errors>("effect.errors", {});
  const set = (patch: Partial<EffectForm>) => {
    setForm(current => ({ ...current, ...patch }));
    setErrors({});
  };
  const itemDefault = EFFECT_REQUIREMENT_TEXT[edit.draft.requiresAttunement ? "attuned" : "equipped"];
  const limitReached = existing === undefined && effects.length >= ITEM_LIMITS.effects;
  const apply = () => {
    if (limitReached) {
      setErrors({ "": `An item can have at most ${ITEM_LIMITS.effects} effects.` });
      return false;
    }
    const rows = formToEffects(form);
    const placed = placeEffect(edit.draft, rows, index ?? effects.length);
    if (!placed.ok) {
      setErrors(Object.fromEntries(placed.issues.map(issue => {
        const field = effectIssueField(issue.path);
        const row = rows[Number(issue.path.split(".")[2]) - (index ?? effects.length)];
        const own = form.kind === "attack" ? row && "to" in row && row.to === "damage" ? "damageBonus" : "attackBonus" : ["spellAttack", "spellDc", "abilityChecks", "saves", "initiative"].includes(form.kind) ? "bonus" : undefined;
        return [field === "amount" && own || (form.kind === "spell" && field === "attackBonus" ? "spellAttack" : ERROR_KEYS[field] ?? field), issue.message];
      })));
      return false;
    }
    const problem = edit.commit({ effects: placed.effects });
    if (problem) setErrors({ "": problem });
    return !problem;
  };
  const messages = [...new Set(Object.values(errors))];
  return (
    <PopoverForm onApply={apply} error={messages.length > 0 ? messages.join(" ") : null}>
      <Field label="Effect">
        {id => (
          <Select id={id} value={form.kind} options={EFFECT_KIND_OPTIONS} onChange={kind => {
            setForm(current => withKind(current, kind as EffectFormKind));
            setErrors({});
          }} />
        )}
      </Field>
      <KindFields form={form} errors={errors} set={set} onEscape={() => edit.close(true)} />
      <Field label="Counts">
        {id => (
          <Select
            id={id}
            value={form.requires}
            prompt={`${itemDefault} (item default)`}
            options={REQUIREMENT_OPTIONS}
            onChange={value => set({ requires: value as ItemEffectRequirement | "" })}
          />
        )}
      </Field>
      {form.kind === "spell" && form.cost === "charges" && !edit.draft.charges && (
        <p className={styles.hint}>Set the item&apos;s Charges and Recharge with “+ stat”.</p>
      )}
    </PopoverForm>
  );
};

const effectKey = (effect: ItemEffect, index: number) => `${index}-${effect.kind}`;

/** The effects as chips with their Remove, then "+ effect". */
export const ItemEffectsField: React.FC = () => {
  const edit = useActiveItemEdit();
  const effects = edit.draft.effects ?? [];
  return (
    <section className={styles.section} aria-label="Effects">
      <h3>Effects</h3>
      {/* A block: an editor expands inside it on a narrow screen. */}
      <div className={effectStyles.chips}>
        {effects.map((effect, index) => {
          const text = describeEffect(effect);
          const when = EFFECT_REQUIREMENT_TEXT[effectRequirement(effect, edit.draft.requiresAttunement)];
          return (
            <span key={effectKey(effect, index)} className={liveStyles.entry}>
              <EditTarget id={`effects.${index}`} label={`Effect, ${text} ${when}`} editor={<EffectEditor index={index} />}>
                {text} <span className={effectStyles.when}>{when}</span>
              </EditTarget>
              <RemoveLiveEntry
                label={`Remove effect ${text}`}
                onRemove={() => edit.commit(latest => ({ effects: latest.effects?.filter((_, other) => other !== index) }))}
                focusId="effects"
              />
            </span>
          );
        })}
        <EditTarget id="effects" label="effect" placeholder editor={<EffectEditor />} />
      </div>
    </section>
  );
};
