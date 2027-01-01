import { useId, useState, type ReactNode } from "react";
import {
  amountKind, amountOptions, CHANGE_TARGETS, edited, howOf, howOptions, keepsMore, offersReach, readAmount, takesDice, targetOf, withAmountKind, withTarget, writeAmount,
  type AmountKind, type ChangeDraft, type ChangeHost, type ChangeMemory, type ChangeTarget,
} from "shared/domain/dnd5e/changeForm.js";
import { STANDARD_CONDITIONS } from "shared/domain/dnd5e/effects/conditionRules.js";
import {
  ATTACK_KINDS, DAMAGE_TYPE_NAMES, MOVEMENTS, NUMBER_NAMES, ROLL_SKILLS, STAT_CHANGE_LIMITS, statChangeIssues, statChangeTexts, WORN_NEEDS, WORN_TEXT,
  type ChangeIssue, type GrowingAmount, type HitLimits, type StatChange,
} from "shared/domain/dnd5e/statChange.js";
import { ABILITY_NAMES } from "shared/domain/dnd5e/effects/words.js";
import { Button } from "src/components/Button/Button.js";
import { capitalize } from "src/utils/text.js";
import browser from "../browser/Browser.module.css";
import styles from "./Changes.module.css";

type Options = Partial<Record<string, string>>;
const named = (values: readonly string[], name: (value: string) => string = capitalize): Options => Object.fromEntries(values.map(value => [value, name(value)]));

const TYPES = named(DAMAGE_TYPE_NAMES), CONDITIONS = named(STANDARD_CONDITIONS), ABILITIES: Options = ABILITY_NAMES;
const SKILLS = named(ROLL_SKILLS), MODES = named(MOVEMENTS), WORN = named(WORN_NEEDS, need => WORN_TEXT[need as keyof typeof WORN_TEXT]);
const ATTACKS: Record<typeof ATTACK_KINDS[number] | "this", string> = {
  this: "this weapon", meleeWeapon: "melee weapons", rangedWeapon: "ranged weapons", unarmed: "Unarmed Strikes",
  meleeSpell: "melee spell attacks", rangedSpell: "ranged spell attacks", spell: "spells",
};

/** An input after its name, with what is wrong with it below. */
function Field({ label, issue, wide, children }: { label: string; issue?: string; wide?: boolean; children: (props: { id: string; "aria-invalid"?: true; "aria-describedby"?: string }) => ReactNode }) {
  const id = useId();
  return <div className={`${styles.field} ${wide ? styles.wide : ""}`}>
    <label htmlFor={id}>{label}</label>
    {children({ id, ...(issue && { "aria-invalid": true, "aria-describedby": `${id}-issue` }) })}
    {issue && <p id={`${id}-issue`} className={styles.issue}>{issue}</p>}
  </div>;
}

function Choice({ label, value, options, prompt, issue, onChange }: {
  label: string; value: string; options: Options; prompt?: string; issue?: string; onChange: (value: string) => void;
}) {
  return <Field label={label} issue={issue}>{props => <select {...props} value={value} onChange={event => onChange(event.target.value)}>
    {prompt !== undefined && <option value="">{prompt}</option>}
    {value !== "" && !(value in options) && <option value={value}>{capitalize(value)}</option>}
    {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
  </select>}</Field>;
}

/** Any one of several is enough: what was chosen, each with its way out, and a list to add from. */
function Picks({ label, values, options, prompt, issue, onChange }: {
  label: string; values: readonly string[]; options: Options; prompt: string; issue?: string; onChange: (values: string[]) => void;
}) {
  const left = Object.entries(options).filter(([key]) => !values.includes(key));
  return <Field label={label} issue={issue}>{props => <span className={styles.picks}>
    {values.map(value => <button key={value} type="button" className={styles.pick} aria-label={`Remove ${options[value] ?? value}`}
      onClick={() => onChange(values.filter(other => other !== value))}>{options[value] ?? value} <span aria-hidden="true">×</span></button>)}
    {left.length > 0 && <select {...props} value="" onChange={event => onChange([...values, event.target.value])}>
      <option value="">{values.length ? "or…" : prompt}</option>
      {left.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>}
  </span>}</Field>;
}

/** A number or dice as they are typed. What cannot be read yet stays in the field and leaves the row without an amount. */
function AmountInput({ amount, onChange, ...props }: { amount: unknown; onChange: (amount: unknown) => void; id?: string; "aria-label"?: string; "aria-invalid"?: true; "aria-describedby"?: string }) {
  const key = JSON.stringify(amount);
  const [{ text, seen }, setTyped] = useState(() => ({ text: writeAmount(amount), seen: key }));
  // The row can come back later than the typed text, so only an amount from elsewhere takes its place.
  if (seen !== key) setTyped({ text: JSON.stringify(readAmount(text)) === key ? text : writeAmount(amount), seen: key });
  return <input {...props} className={styles.amount} autoComplete="off" value={text} onChange={event => {
    setTyped({ text: event.target.value, seen: key });
    onChange(readAmount(event.target.value));
  }} />;
}

function WholeNumber({ value, onChange, ...props }: { value: unknown; onChange: (value: number | undefined) => void; id?: string; "aria-label"?: string; "aria-invalid"?: true; "aria-describedby"?: string; placeholder?: string }) {
  return <input {...props} type="number" className={styles.amount} value={typeof value === "number" ? value : ""} onChange={event => onChange(event.target.value === "" ? undefined : Number(event.target.value))} />;
}

/** From each level on, another amount. */
function Steps({ amount, issue, onChange }: { amount: GrowingAmount; issue?: string; onChange: (amount: GrowingAmount) => void }) {
  const { by, steps } = amount, level = by === "slot" ? "Slot level" : "Class level", most = by === "slot" ? 9 : 20;
  const set = (at: number, step: GrowingAmount["steps"][number]) => onChange({ by, steps: steps.map((other, index) => index === at ? step : other) });
  const last = steps.at(-1)?.[0] ?? 0;
  return <fieldset className={`${styles.field} ${styles.wide} ${styles.steps}`}>
    <legend>{level} and the amount from there on</legend>
    {steps.map(([from, value], index) => <div key={index} className={styles.step}>
      <WholeNumber aria-label={`${level} ${index + 1}`} value={from} onChange={next => set(index, [next as number, value])} />
      <AmountInput aria-label={`Amount from ${level.toLowerCase()} ${from}`} amount={value} onChange={next => set(index, [from, next as number])} />
      {steps.length > 1 && <Button size="sm" variant="ghost" aria-label={`Remove ${level.toLowerCase()} ${from}`} onClick={() => onChange({ by, steps: steps.toSpliced(index, 1) })}>Remove</Button>}
    </div>)}
    {issue && <p className={styles.issue}>{issue}</p>}
    {last < most && <Button size="sm" onClick={() => onChange({ by, steps: [...steps, [last + 1, steps.at(-1)![1]]] })}>Add level</Button>}
  </fieldset>;
}

const Check = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) =>
  <label className={browser.toggle}><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{label}</label>;

/**
 * Everything a person sets about one change to a number. The row itself is edited, so what has no field
 * here stays. The finished line stands below, as it is read at the table.
 */
export function ChangeFields({ row, memory, host, issues, defenses, damageToo, change }: {
  row: ChangeDraft; host: ChangeHost; issues: readonly ChangeIssue[];
  /** What the open form knows of the row besides, kept by its owner for as long as it is open. */
  memory: ChangeMemory; change: (row: ChangeDraft, memory: ChangeMemory) => void;
  /** The damage types and conditions of a GM's own list, where a defense may name them. */
  defenses?: { types: Options; conditions: Options };
  /** Where a new attack bonus can make one for its damage as well. */
  damageToo?: { on: boolean; set: (on: boolean) => void };
}) {
  const target = targetOf(row), how = howOf(row), ways = howOptions(row), kind = amountKind(row.amount);
  const set = (patch: Record<string, unknown>) => change(edited(row, patch), memory);
  const turn = (to: ChangeTarget, way?: string) => {
    const turned = withTarget(row, to, host, memory, way);
    change(turned.row, turned.memory);
  };
  const issue = (...paths: string[]) => issues.find(({ path }) => paths.includes(path))?.message;
  const only = (row.only ?? {}) as Record<string, readonly string[] | undefined>;
  const limit = (key: string, values: string[]) => set({ only: { ...only, [key]: values } });
  const hit = target === "attack" || target === "damage", adds = row.kind === "add";
  const types = typeof row.type === "string" ? [row.type] : (row.types ?? []) as string[];
  const asked = kind === "ask" ? row.amount as { ask: string; subtract?: true } : undefined;
  const known = ["amount", "base", "dexCap", "abilities", "mode", "value", "needs", "when", "reach", "type", "types", "only.with", "only.abilities", "only.skills", "only.modes"];
  const elsewhere = issues.filter(({ path }) => !known.includes(path));
  const readable = issues.every(({ path }) => path === "value") && statChangeIssues(row).every(({ path }) => path === "value");
  return <div className={styles.form}>
    <div className={styles.grid}>
      <Choice label="What changes" value={target} options={Object.fromEntries(Object.entries(CHANGE_TARGETS).filter(([key]) => key === target || host.targets.some(other => other === key)))}
        onChange={next => turn(next as ChangeTarget)} />
      {ways && <Choice label="How" value={how} options={ways} onChange={next => target === "defense" && (how === "conditionImmune") === (next === "conditionImmune")
        ? set({ mode: next }) : turn(target, next)} />}
      {target === "defense" && (how === "conditionImmune"
        ? <Choice label="Condition" value={String(row.value)} options={defenses?.conditions ?? CONDITIONS} issue={issue("value")} onChange={value => set({ value })} />
        : <Choice label="Damage type" value={String(row.value)} options={defenses?.types ?? TYPES} issue={issue("value")} onChange={value => set({ value })} />)}
      {row.kind === "gives" && <Choice label="Movement" value={String(row.mode)} options={MODES} issue={issue("mode")}
        onChange={mode => set({ mode, hover: mode === "fly" ? row.hover : undefined })} />}
      {row.kind === "base" && <>
        <Field label="Armor Class" issue={issue("base")}>{props => <WholeNumber {...props} value={row.base} onChange={base => set({ base })} />}</Field>
        <Picks label="Plus the modifier of" prompt="none" values={row.abilities as string[]} options={ABILITIES} issue={issue("abilities")}
          onChange={abilities => set({ abilities, ...(!abilities.length && { dexCap: undefined }) })} />
        {(row.abilities as string[]).length > 0 && <Field label="At most" issue={issue("dexCap")}>{props => <WholeNumber {...props} placeholder="no limit" value={row.dexCap} onChange={dexCap => set({ dexCap })} />}</Field>}
      </>}
      {target !== "defense" && row.kind !== "times" && row.kind !== "base" && <>
        {Object.keys(amountOptions(row, host)).length > 1 && <Choice label="How much" value={kind} options={amountOptions(row, host)} onChange={next => change(withAmountKind(row, next as AmountKind, host), memory)} />}
        {kind === "plain" && <Field label={target === "speed" ? "Feet" : takesDice(target) ? "Number or dice" : "Number"} issue={issue("amount")}>{props =>
          <AmountInput {...props} amount={row.amount} onChange={amount => set({ amount })} />}</Field>}
        {asked && <Field label="What is asked for" issue={issue("amount")}>{props => <input {...props} placeholder="the d8 you rolled" maxLength={STAT_CHANGE_LIMITS.text} value={asked.ask}
          onChange={event => set({ amount: { ...asked, ask: event.target.value } })} />}</Field>}
        {kind in NUMBER_NAMES && !("steps" in (row.amount as object)) && issue("amount") && <p className={styles.issue}>{issue("amount")}</p>}
      </>}
      {kind === "grows" && <Steps amount={row.amount as GrowingAmount} issue={issue("amount")} onChange={amount => set({ amount })} />}
      {target === "damage" && <Picks label="Damage type" prompt="the same as the attack" values={types} options={TYPES} issue={issue("type", "types")}
        onChange={next => set({ type: next.length === 1 ? next[0] : undefined, types: next.length > 1 ? next : undefined })} />}
      {hit && <Picks label="Only with" prompt="any attack" values={only.with ?? []} options={host.weapon || only.with?.includes("this") ? ATTACKS : named(ATTACK_KINDS, name => ATTACKS[name as NonNullable<HitLimits["with"]>[number]])}
        issue={issue("only.with")} onChange={values => limit("with", values)} />}
      {(hit || target === "save" || target === "check") && adds && <Picks label={hit ? "Only using" : "Only for"} prompt="any ability" values={only.abilities ?? []} options={ABILITIES}
        issue={issue("only.abilities")} onChange={values => limit("abilities", values)} />}
      {target === "check" && only.picked === undefined && <Picks label="Only for the skill" prompt="any skill" values={only.skills ?? []} options={SKILLS} issue={issue("only.skills")} onChange={values => limit("skills", values)} />}
      {target === "speed" && row.kind !== "gives" && <Picks label="Only for" prompt="every movement" values={only.modes ?? []} options={MODES} issue={issue("only.modes")} onChange={values => limit("modes", values)} />}
      {target === "ac" && row.kind !== "atLeast" && <Choice label="Only" prompt="whatever is worn" value={String(row.needs ?? "")} options={WORN} issue={issue("needs")} onChange={needs => set({ needs: needs || undefined })} />}
      {/* Training counts always and for its bearer alone. */}
      {!row.rank && offersReach(row, host) && <Field label="Also for others within (feet)" issue={issue("reach")}>{props =>
        <WholeNumber {...props} placeholder="only its bearer" value={row.reach} onChange={reach => set({ reach })} />}</Field>}
      {!row.rank && target !== "defense" && target !== "hpMax" && !(target === "ac" && !adds) && <Field label="Only when, in your own words" wide issue={issue("when")}>{props =>
        <input {...props} placeholder="always" maxLength={STAT_CHANGE_LIMITS.text} value={String(row.when ?? "")} onChange={event => set({ when: event.target.value || undefined })}
          onBlur={event => set({ when: event.target.value.trim() || undefined })} />}</Field>}
    </div>
    {(asked && target !== "hpMax" || row.kind === "gives" && row.mode === "fly" || (target === "ac" || target === "save") && adds || hit && (host.caster || row.of !== undefined || damageToo) || target === "hpMax") && <div className={styles.checks}>
      {asked && target !== "hpMax" && <Check label="Taken away, not added" checked={!!asked.subtract} onChange={on => set({ amount: { ask: asked.ask, ...(on && { subtract: true }) } })} />}
      {row.kind === "gives" && row.mode === "fly" && <Check label="Can hover" checked={!!row.hover} onChange={on => set({ hover: on || undefined })} />}
      {(target === "ac" || target === "save") && adds && <Check label="Counts as cover" checked={!!row.group} onChange={on => set({ group: on ? "cover" : undefined })} />}
      {hit && (host.caster || row.of !== undefined) && <Check label="For whoever put it there, against the one who has it" checked={row.of === "caster"} onChange={on => set({ of: on ? "caster" : undefined })} />}
      {target === "attack" && damageToo && <Check label="The same for its damage" checked={damageToo.on} onChange={damageToo.set} />}
      {target === "hpMax" && <Check label="Current Hit Points rise too" checked={!!row.current} onChange={on => set({ current: on || undefined })} />}
    </div>}
    {row.when ? <p className={styles.hint}>A condition in words is shown beside the number. The table decides, so it is not added by itself.</p> : null}
    {keepsMore(row) && <p className={styles.hint}>Its other limits have no field here. They stay as they are.</p>}
    {elsewhere.map(({ path, message }) => <p key={path + message} role="alert" className={styles.issue}>{message}</p>)}
    {readable && <p className={styles.line}><span className="visually-hidden">Reads as </span>{statChangeTexts([row, ...target === "attack" && damageToo?.on ? [{ ...row, to: "damage" }] : []] as unknown as StatChange[])[0]}</p>}
  </div>;
}
