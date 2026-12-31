import React, { useEffect, useId, useState } from "react";
import { FiTrash2, FiX } from "react-icons/fi";
import { isStandardCondition, STANDARD_CONDITIONS } from "shared/domain/dnd5e/effects/conditionRules.js";
import { ABILITY_NAMES } from "shared/domain/dnd5e/effects/words.js";
import { MOMENTS, USE_ABILITIES, type UseTest } from "shared/domain/dnd5e/useRules.js";
import { growthNote, LIFE_NAMES, momentName, OUTCOME_NAMES, testText, uncountedText } from "shared/domain/dnd5e/useRulesText.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { Button } from "src/components/Button/Button.js";
import { capitalize } from "src/utils/text.js";
import { termOptions } from "../../api/query/libraryVocabulary.js";
import { replaceAt } from "../effects/effectDraft.js";
import { CREATURE_TYPE_OPTIONS } from "../entities/editor/model/options.js";
import type { FieldOption } from "../sheetEditor/fieldSpec.js";
import { AddChoice, Field, PopoverForm, SuggestionList } from "../sheetEditor/PopoverForm.js";
import { useEditorState } from "../sheetEditor/SheetEditContext.js";
import { useRulesEdit, type EditedEffect, type RulesEdit } from "./RulesEdit.js";
import { BY_HAND, canEndOwn, canHalve, isLater, isWord, newResult, placeStep, PRINTED, stepToForm, WHOLE, type ResultForm, type StepForm } from "./rulesForm.js";
import browser from "../browser/Browser.module.css";
import styles from "./UseRules.module.css";

const options = <T extends string>(names: Record<T, string>, values = Object.keys(names) as T[]): FieldOption[] =>
  values.map(value => ({ value, label: names[value] }));

type Owner = RulesEdit["owner"];
const testOptions = (owner: Owner): readonly FieldOption[] => [
  { value: "none", label: "No roll" },
  ...(["ranged", "melee"] as const).map(reach => ({ value: `attack.${reach}`, label: testText({ kind: "attack", reach }, owner) })),
  ...USE_ABILITIES.map(ability => ({ value: `save.${ability}`, label: `${ABILITY_NAMES[ability]} save` })),
  { value: "hp", label: "Hit Point limit" },
];

const kindOptions = (owner: Owner) => options<ResultForm["kind"]>({
  damage: "Damage", heal: "Healing", tempHp: "Temporary Hit Points", effect: `The ${owner === "creature" ? "action" : owner}’s effect`, end: "Ends a condition", life: "Life and death", extraAction: "One more action",
});

const CONDITIONS = STANDARD_CONDITIONS.map(value => ({ value, label: capitalize(value) }));
/** What may stand in place of a roll. */
const wordsFor = (owner: Owner, recovery: boolean) => {
  const words = [...owner === "feature" ? [PRINTED, "level", "half level", "Wisdom, at least 1"] : [], ...recovery ? [WHOLE, BY_HAND] : []];
  return words.length ? words.map(value => ({ value, label: value })) : undefined;
};

/** The field that shows a validator path: what a level adds has a field of its own. */
const fieldOf = (path: string) => path.replace(/\.(?:count|amount(?:\.\w+)?)\.perLevel$/, ".growth")
  .replace(/^(targets\.(?:count|creatureTypes)|results\.\d+\.(?:amount|damageTypes|conditions)).*/, "$1");

/** How a control shows its problem: marked, with the message under it. */
type Problems = (field: string) => { id: string; message: string } | undefined;
const marked = (problem: ReturnType<Problems>) => ({ "aria-invalid": problem ? true : undefined, "aria-describedby": problem?.id });
const Problem: React.FC<{ of: ReturnType<Problems> }> = ({ of }) => of && <p id={of.id} role="alert" className={styles.error}>{of.message}</p>;

const Select: React.FC<{ id?: string; label?: string; value: string; choices: readonly FieldOption[]; onChange: (value: string) => void }> = (
  { id, label, value, choices, onChange },
) => (
  <select id={id} aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
    {choices.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>
);

const Check: React.FC<{ checked: boolean; onChange: (checked: boolean) => void; children: React.ReactNode }> = ({ checked, onChange, children }) => (
  <label className={browser.toggle}><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{children}</label>
);

/** The one control for a number that grows: "3, + 1 per slot level", "8d6, + 1d6 per slot level". */
const GrowingField: React.FC<{
  /** `level`: absent where nothing grows. */
  label: string; path: string; base: string; growth: string; level?: number; problems: Problems; placeholder?: string; suggestions?: readonly FieldOption[];
  onChange: (patch: { base?: string; growth?: string }) => void;
}> = ({ label, path, base, growth, level, problems, placeholder, suggestions, onChange }) => {
  const growthField = path.replace(/\w+$/, "growth");
  const [wrong, wrongGrowth] = [problems(path), problems(growthField)];
  return (
    <Field label={label}>
      {id => (
        <>
          <div className={styles.growing}>
            <input id={id} data-sheet-field-id={path} value={base} placeholder={placeholder} list={suggestions && `${id}-list`} {...marked(wrong)}
              onChange={event => onChange({ base: event.target.value })} />
            {level !== undefined && !isWord(base) && (
              <>
                +
                <input aria-label={`${label} added ${growthNote(level)}`} data-sheet-field-id={growthField} value={growth} {...marked(wrongGrowth)}
                  onChange={event => onChange({ growth: event.target.value })} />
                {growthNote(level)}
              </>
            )}
          </div>
          {suggestions && <SuggestionList id={`${id}-list`} options={suggestions} />}
          <Problem of={wrong ?? wrongGrowth} />
        </>
      )}
    </Field>
  );
};

/** Several of a known list: each a chip with its remove, then the rest to add. */
const Several: React.FC<{
  label: string; noun: string; path: string; values: readonly string[]; choices: readonly FieldOption[]; problems: Problems; onChange: (values: string[]) => void;
}> = ({ label, noun, path, values, choices, problems, onChange }) => {
  const problem = problems(path);
  return (
    <fieldset className={styles.field} aria-describedby={problem?.id}>
      <legend>{label}</legend>
      <div className={styles.chips}>
        {values.map(value => {
          const name = choices.find(choice => choice.value === value)?.label ?? capitalize(value);
          return (
            <span key={value} className={styles.chip}>
              {name}
              <button type="button" className={styles.tool} aria-label={`Remove ${name}`} onClick={() => onChange(values.filter(other => other !== value))}>
                <FiX aria-hidden="true" />
              </button>
            </span>
          );
        })}
        <AddChoice label={noun} fieldId={path} options={choices.filter(choice => !values.includes(choice.value))} onPick={value => onChange([...values, value])} />
      </div>
      <Problem of={problem} />
    </fieldset>
  );
};

type ResultProps = {
  result: ResultForm; index: number; test: StepForm["test"]; when: StepForm["when"]; owner: Owner; level?: number; effect?: EditedEffect; problems: Problems;
  change: (patch: Partial<ResultForm>) => void; remove: () => void;
};

const ResultFields: React.FC<ResultProps> = ({ result, index, test, when, owner, level, effect, problems, change, remove }) => {
  const at = `results.${index}`;
  const { kind } = result;
  const outcomes = test === "none" ? undefined : OUTCOME_NAMES[test.split(".")[0] as UseTest["kind"]];
  const amount = (label: string, recovery = false) => (
    <GrowingField label={label} path={`${at}.amount`} base={result.amount} growth={result.growth} level={level} problems={problems}
      placeholder={owner === "feature" ? recovery ? "printed, 1d10 + level, all" : "printed, 1d10 + level, 20" : owner === "item" ? recovery ? "2d8, all, by hand" : "8d6, 20" : recovery ? "2d8 + modifier, all, by hand" : "8d6, 1d10 + modifier, 20"} suggestions={wordsFor(owner, recovery)}
      onChange={({ base, growth }) => change({ ...(base !== undefined && { amount: base }), ...(growth !== undefined && { growth }) })} />
  );
  return (
    <fieldset className={styles.result}>
      <legend className="visually-hidden">Result {index + 1}</legend>
      <div className={styles.kind}>
        <Select label="Result" value={kind} choices={kindOptions(owner)} onChange={value => change({ kind: value as ResultForm["kind"] })} />
        {outcomes && <Select label="When it counts" value={result.on} choices={options(outcomes)} onChange={value => change({ on: value as ResultForm["on"] })} />}
        <Button iconOnly size="sm" variant="danger-ghost" aria-label={`Remove result ${index + 1}`} title="Remove result" icon={<FiTrash2 aria-hidden="true" />} onClick={remove} />
      </div>
      {kind === "damage" && (
        <>
          {amount("Damage")}
          <Several label={result.damageTypes.length > 1 ? "Damage type, one of" : "Damage type"} noun="damage type" path={`${at}.damageTypes`}
            values={result.damageTypes} choices={termOptions("damageType")} problems={problems} onChange={damageTypes => change({ damageTypes })} />
          {canHalve(test, result) && outcomes && <Check checked={result.half} onChange={half => change({ half })}>Half damage {outcomes.resisted}</Check>}
        </>
      )}
      {(kind === "heal" || kind === "tempHp") && (
        <>
          {amount(kind === "heal" ? "Healing" : "Temporary Hit Points", true)}
          {!isWord(result.amount) && <Check checked={result.shared} onChange={shared => change({ shared })}>One amount, divided among the targets</Check>}
        </>
      )}
      {kind === "effect" && effect?.variants && (
        <Field label="Which part of it">
          {id => <Select id={id} value={result.variant} onChange={variant => change({ variant })}
            choices={[{ value: "", label: "Chosen at the table" }, ...effect.variants!.map(({ key, name }) => ({ value: key, label: name }))]} />}
        </Field>
      )}
      {kind === "end" && canEndOwn(when) && <Check checked={result.own} onChange={own => change({ own })}>The effect that this step belongs to</Check>}
      {kind === "end" && !(result.own && canEndOwn(when)) && (
        <>
          <Several label="Conditions, or none for an effect chosen at the table" noun="condition" path={`${at}.conditions`} values={result.conditions}
            choices={CONDITIONS} problems={problems} onChange={conditions => change({ conditions: conditions.filter(isStandardCondition) })} />
          {result.conditions.length > 1 && <Check checked={result.one} onChange={one => change({ one })}>Only one of them</Check>}
        </>
      )}
      {kind === "life" && (
        <Field label="The target is">
          {id => <Select id={id} value={result.becomes} choices={options(LIFE_NAMES)} onChange={value => change({ becomes: value as ResultForm["becomes"] })} />}
        </Field>
      )}
      <Field label="Only if (asked at the table)">
        {id => <><input id={id} data-sheet-field-id={`${at}.if`} value={result.condition} placeholder="it is Large or smaller" {...marked(problems(`${at}.if`))}
          onChange={event => change({ condition: event.target.value })} /><Problem of={problems(`${at}.if`)} /></>}
      </Field>
    </fieldset>
  );
};

/** One step of a use: who, the roll, and what happens. `start`: the shape of a new one. */
export const StepEditor: React.FC<{ index: number; start?: StepForm }> = ({ index, start }) => {
  const edit = useRulesEdit();
  const { rules, owner, extra, sheet: { focusOpenRef } } = edit;
  const [form, setForm] = useEditorState<StepForm>("rules.step", () => start ?? stepToForm(rules.steps[index]));
  const [issues, setIssues] = useEditorState<WriteIssue[]>("rules.issues", []);
  // The rarer fields are in sight for a step that uses them.
  const [opened] = useState(() => ({ when: form.when.some(moment => moment !== "cast"), limits: form.creatureTypes.length > 0 || form.repeat }));
  const errorId = useId();
  const level = owner === "spell" ? edit.level : undefined;
  const set = (patch: Partial<StepForm>) => {
    setForm(current => ({ ...current, ...patch }));
    setIssues([]);
  };
  const setResult = (at: number, patch: Partial<ResultForm>) => set({ results: replaceAt(form.results, at, { ...form.results[at], ...patch }) });
  const apply = () => {
    const placed = placeStep(rules, index, form, edit);
    if (placed.ok) return edit.commit(() => placed.rules) === undefined;
    setIssues(placed.issues);
    return false;
  };
  useEffect(() => {
    if (issues.length > 0) focusOpenRef.current?.(fieldOf(issues[0].path));
  }, [issues, focusOpenRef]);

  const problems: Problems = field => {
    const found = issues.find(issue => fieldOf(issue.path) === field);
    return found && { id: `${errorId}-${field}`, message: found.message };
  };
  const shown = /^(when|targets\.(count|growth|creatureTypes)|test\.atMost|results\.\d+\.(amount|growth|damageTypes|conditions|if))$/;
  const elsewhere = issues.find(issue => !shown.test(fieldOf(issue.path)));

  const { who, test, when, results } = form;
  const limit = problems("test.atMost");
  return (
    <PopoverForm onApply={apply} error={elsewhere?.message}>
      <Field label="Targets">
        {id => <Select id={id} value={who} onChange={value => set({ who: value as StepForm["who"] })} choices={[
          { value: "creatures", label: "A number of creatures" },
          { value: "area", label: uncountedText(when) },
          { value: "self", label: "Self" },
          ...(rules.effect || extra || who === "affected" ? [{ value: "affected", label: extra ? "Those the main use lands on" : "Those under the effect" }] : []),
        ]} />}
      </Field>
      {who === "creatures" && (
        <GrowingField label="How many" path="targets.count" base={form.count} growth={form.growth} level={level} problems={problems}
          onChange={({ base, growth }) => set({ ...(base !== undefined && { count: base }), ...(growth !== undefined && { growth }) })} />
      )}
      <Field label="Roll">
        {id => <Select id={id} value={test} choices={testOptions(owner)} onChange={value => {
          const next = value as StepForm["test"];
          // Results that depended on no roll now follow the usual one.
          set({ test: next, results: test === "none" ? results.map(result => ({ ...result, on: "landed" })) : results });
        }} />}
      </Field>
      {test === "hp" && (
        <Field label="Works on a target with at most">
          {id => <><input id={id} data-sheet-field-id="test.atMost" inputMode="numeric" value={form.atMost} placeholder="100" {...marked(limit)}
            onChange={event => set({ atMost: event.target.value })} /><Problem of={limit} /></>}
        </Field>
      )}
      {results.map((result, at) => (
        <ResultFields key={at} result={result} index={at} test={test} when={when} owner={owner} level={level} effect={rules.effect} problems={problems}
          change={patch => setResult(at, patch)} remove={() => set({ results: results.toSpliced(at, 1) })} />
      ))}
      <div><Button size="sm" variant="ghost" onClick={() => set({ results: [...results, newResult(test)] })}>+ Another result</Button></div>
      {(who === "creatures" || who === "area") && (
        <details className={styles.more} open={opened.limits || undefined}>
          <summary>Who can be a target</summary>
          <div className={styles.options}>
            <Several label="Only these creatures" noun="creature type" path="targets.creatureTypes" values={form.creatureTypes} choices={CREATURE_TYPE_OPTIONS} problems={problems}
              onChange={creatureTypes => set({ creatureTypes })} />
            {who === "creatures" && <Check checked={form.repeat} onChange={repeat => set({ repeat })}>The same creature can be chosen again</Check>}
          </div>
        </details>
      )}
      <details className={styles.more} open={opened.when || undefined}>
        <summary data-sheet-field-id="when">When it happens</summary>
        <div role="group" aria-label="When it happens" aria-describedby={problems("when")?.id} className={styles.moments}>
          {MOMENTS.map(moment => (
            <Check key={moment} checked={when.includes(moment)}
              onChange={checked => set({ when: checked ? MOMENTS.filter(other => other === moment || when.includes(other)) : when.filter(other => other !== moment) })}>
              {momentName(moment, owner)}
            </Check>
          ))}
        </div>
      </details>
      {isLater(when) && rules.effect?.variants && (
        <Field label="For those under">
          {id => <Select id={id} value={form.part} onChange={part => set({ part })}
            choices={[{ value: "", label: "Any part of the effect" }, ...rules.effect!.variants!.map(({ key, name }) => ({ value: key, label: name }))]} />}
        </Field>
      )}
      <Problem of={problems("when")} />
    </PopoverForm>
  );
};
