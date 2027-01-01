import React from "react";
import { ITEM_LIMITS, ITEM_SPELL_TIMINGS, type ItemEffect, type ItemEffectRequirement } from "shared/domain/dnd5e/item.js";
import { CHANGE_HOSTS, type ChangeHost } from "shared/domain/dnd5e/changeForm.js";
import type { ChangeIssue } from "shared/domain/dnd5e/statChange.js";
import { termOptions } from "../../../api/query/libraryVocabulary.js";
import { ChangeFields } from "../../changes/ChangeFields.js";
import { EditTarget } from "../../sheetEditor/EditTarget.js";
import { useEditorState } from "../../sheetEditor/SheetEditContext.js";
import { Field, PopoverForm } from "../../sheetEditor/PopoverForm.js";
import { SpellSearch } from "../../sheetEditor/SpellSearch.js";
import { RemoveLiveEntry } from "../../sheetEditor/live/LiveField.js";
import liveStyles from "../../sheetEditor/live/LiveFields.module.css";
import { describeEffect, effectRequirement, EFFECT_REQUIREMENT_TEXT } from "../itemFormat.js";
import { useActiveItemEdit } from "./ItemEditContext.js";
import {
  EFFECT_KIND_OPTIONS,
  REQUIREMENT_OPTIONS,
  SCORE_MODES,
  blankEffectForm,
  effectIssueField,
  effectToForm,
  formToEffects,
  placeEffect,
  type EffectForm,
  type EffectFormKind,
} from "./model/effects.js";
import browser from "../../browser/Browser.module.css";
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

const byLabel = (kind: "damageType" | "condition") => Object.fromEntries(termOptions(kind).map(({ value, label }) => [value, label]));

/** The fields of what only an item has: an ability score or a spell. `errors` is keyed by the validator's field (`value`, `cost.amount`). */
const OwnFields: React.FC<{ form: EffectForm; errors: Errors; set: (patch: Partial<EffectForm>) => void; onEscape: () => void }> = (
  { form, errors, set, onEscape },
) => {
  const [spellQuery, setSpellQuery] = useEditorState("effect.spellQuery", "");
  const number = (key: keyof EffectForm & string, label: string, placeholder?: string) => (
    <Field label={label}>
      {id => <NumberInput id={id} value={String(form[key] ?? "")} invalid={key in errors} placeholder={placeholder} onChange={value => set({ [key]: value })} />}
    </Field>
  );
  switch (form.kind) {
    case "change":
      return null;
    case "abilityScore":
      return (
        <>
          <Field label="Ability">
            {id => <Select id={id} value={form.ability} options={ABILITY_OPTIONS} invalid={"ability" in errors} onChange={value => set({ ability: value })} />}
          </Field>
          <Field label="Type">
            {id => <Select id={id} value={form.mode} options={SCORE_MODES} invalid={"mode" in errors} onChange={value => set({ mode: value })} />}
          </Field>
          {number("value", form.mode === "set" ? "Score" : "Bonus")}
          {form.mode === "bonus" && number("max", "Maximum score", "30")}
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
  "cost.uses": "costUses",
  "cost.rest": "costRest",
  name: "spellName",
  source: "spellSource",
  attackBonus: "spellAttack",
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
  // A bonus to hit from a weapon is that weapon's, from a ring it is for every attack.
  const host: ChangeHost = /weapon|staff|ammunition/i.test(edit.draft.category ?? "") ? CHANGE_HOSTS.carried : { ...CHANGE_HOSTS.carried, weapon: "picked" };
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
        return [form.kind === "change" ? field : ERROR_KEYS[field] ?? field, issue.message];
      })));
      return false;
    }
    const problem = edit.commit({ effects: placed.effects });
    if (problem) setErrors({ "": problem });
    return !problem;
  };
  const messages = [...new Set(Object.values(errors))];
  const issues: ChangeIssue[] = Object.entries(errors).flatMap(([path, message]) => path ? [{ path, message }] : []);
  return (
    <PopoverForm onApply={apply} error={messages.length > 0 ? messages.join(" ") : null}>
      <Field label="Effect">
        {id => (
          <Select id={id} value={form.kind} options={EFFECT_KIND_OPTIONS} onChange={kind => {
            set({ kind: kind as EffectFormKind });
          }} />
        )}
      </Field>
      {form.kind === "change" ? (
        <>
          <ChangeFields row={form.row} host={host} issues={issues} change={row => set({ row })}
            defenses={{ types: byLabel("damageType"), conditions: byLabel("condition") }} />
          {existing === undefined && form.row.to === "attack" && (
            <label className={browser.toggle}>
              <input type="checkbox" checked={form.damageToo} onChange={event => set({ damageToo: event.target.checked })} />
              The same for its damage
            </label>
          )}
        </>
      ) : <OwnFields form={form} errors={errors} set={set} onEscape={() => edit.close(true)} />}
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
