import { FiTrash2 } from "react-icons/fi";
import type { RulesOwner } from "shared/domain/dnd5e/useRulesText.js";
import type { EffectDuration, EffectEnding, EffectRules, EffectSave, EffectTiming, EffectValue } from "shared/DTO/effects/types.js";
import { STANDARD_CONDITIONS, type StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import {
  armorChangeText, DAMAGE_TYPE_NAMES, DEFENSE_MODES, hitChangeText, isArmorChange, isDefenseChange, isHitChange, STAT_CHANGE_LIMITS, statChangeTexts, type ArmorChange, type DefenseChange, type HitChange,
} from "shared/domain/dnd5e/statChange.js";
import { ABILITY_NAMES } from "shared/domain/dnd5e/effects/words.js";
import { Button } from "src/components/Button/Button.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { capitalize } from "src/utils/text.js";
import { replaceAt } from "./effectDraft.js";
import { dcText, durationText, ENDINGS, REMINDER_TIMES, SAVE_FAILURE, SAVE_SUCCESS } from "./effectText.js";
import { changeDuration, NEW_SAVE } from "./trackingRules.js";
import browser from "../browser/Browser.module.css";
import styles from "./EffectEditor.module.css";

type Change = (patch: EffectRules) => void;
/** What is wrong with these rules: the field, and what to say there. */
export type RuleIssue = { field: string; message: string };
type ListField = "endsWhen" | "conditions" | "changes" | "saves" | "reminders";

/** A control inside a sentence: the words around it say what it is, so its label is only read out. */
const Slot = ({ label, children }: { label: string; children: React.ReactNode }) =>
  <label className={styles.slot}><span className="visually-hidden">{label}</span>{children}</label>;

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Partial<Record<T, string>>; onChange: (value: T) => void;
}) {
  return <Slot label={label}><select value={value} onChange={e => onChange(e.target.value as T)}>
    {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{text as string}</option>)}
  </select></Slot>;
}

function Count({ label, value, onChange, optional = false }: {
  label: string; value: number | undefined; onChange: (value: number | undefined) => void; optional?: boolean;
}) {
  return <Slot label={label}><input type="number" min="1" className={styles.number} required={!optional} placeholder={optional ? "none" : undefined}
    value={value || ""} onChange={e => onChange(e.target.value ? Number(e.target.value) : optional ? undefined : 0)} /></Slot>;
}

function Timing({ value, change }: { value: EffectTiming; change: (next: EffectTiming) => void }) {
  const { anchor, boundary } = value;
  return <>
    <Choice label="Boundary" value={boundary} options={{ start: "start", end: "end" }} onChange={next => change({ anchor, boundary: next })} />
    of
    {/* A combatant belongs to one encounter. A stored one stays, but a library effect never starts with it. */}
    <Choice label="Whose turn" value={typeof anchor === "string" ? anchor : "other"}
      options={{ target: "the target’s", source: "the source’s", ...(typeof anchor === "object" && { other: `combatant #${anchor.instanceId}’s` }) }}
      onChange={next => { if (next !== "other") change({ boundary, anchor: next }); }} />
  </>;
}

const DURATIONS: Record<EffectDuration["kind"], string> = {
  manual: "until ended by hand", nextTurn: "until the next turn", rounds: "rounds", minutes: "minutes",
};

export function DurationFields({ rules: { duration }, base, change }: { rules: EffectRules; base?: EffectRules; change: Change }) {
  const timed = duration && duration.kind !== "manual" ? duration : undefined;
  return <div className={styles.sentence}>
    Lasts
    {timed && "count" in timed && <Count label="Count" value={timed.count} onChange={count => change({ duration: { ...timed, count: count ?? 0 } })} />}
    <Choice<EffectDuration["kind"] | ""> label="Duration" value={duration?.kind ?? (base ? "" : "manual")}
      options={{ ...(base && { "": `as in the base rules (${durationText(base.duration).length.toLowerCase()})` }), ...DURATIONS }}
      onChange={kind => change({ duration: changeDuration(duration, kind) })} />
    {timed && <>
      {timed.kind === "nextTurn" ? "ending at the" : "counted at the"}
      <Timing value={timed} change={next => change({ duration: { ...timed, ...next } })} />
      turn
    </>}
  </div>;
}

const DC_SOURCES: Record<EffectValue["kind"], string> = {
  manual: "set when applied", fixed: "fixed at", sourceDC: "the source’s save DC", proficiency: "the source’s proficiency", feature: "a feature’s value",
};

function Difficulty({ dc, change }: { dc: EffectValue; change: (dc: EffectValue) => void }) {
  return <>
    <Choice label="DC from" value={dc.kind} options={DC_SOURCES} onChange={kind => change(
      kind === "fixed" ? { kind, value: 10 } : kind === "feature" ? { kind, key: "" } : { kind })} />
    {dc.kind === "fixed" && <Count label="DC" value={dc.value} onChange={value => change({ ...dc, value: value ?? 0 })} />}
    {dc.kind === "feature" && <Slot label="Feature key"><input required value={dc.key} placeholder="feature key"
      onChange={e => change({ ...dc, key: e.target.value })} /></Slot>}
    {dc.kind !== "fixed" && dc.kind !== "manual" && <>, or <Count optional label="Fallback DC" value={dc.fallback}
      onChange={fallback => change({ ...dc, fallback })} /> if unknown</>}
  </>;
}

function SaveFields({ save, change, remove }: { save: EffectSave; change: (save: EffectSave) => void; remove: () => void }) {
  return <li className={styles.entry}>
    <div className={styles.entryFields}>
      <div className={styles.sentence}>
        <Choice label="Ability" value={save.ability} options={ABILITY_NAMES} onChange={ability => change({ ...save, ability })} />
        save, DC <Difficulty dc={save.dc} change={dc => change({ ...save, dc })} />
      </div>
      <div className={styles.sentence}>
        Rolled at the <Timing value={save} change={next => change({ ...save, ...next })} /> turn
      </div>
      <div className={styles.sentence}>
        Success <Choice label="Success" value={save.onSuccess} options={SAVE_SUCCESS} onChange={onSuccess => change({ ...save, onSuccess })} />
        and failure <Choice label="Failure" value={save.onFailure} options={SAVE_FAILURE} onChange={onFailure => change({ ...save, onFailure })} />
      </div>
    </div>
    <Remove label="Remove save" onClick={remove} />
  </li>;
}

const Remove = ({ label, onClick }: { label: string; onClick: () => void }) =>
  <Button iconOnly size="sm" variant="danger-ghost" aria-label={label} title={label} icon={<FiTrash2 aria-hidden="true" />} onClick={onClick} />;

const inherited: Record<ListField, (base: EffectRules) => string[]> = {
  endsWhen: base => base.endsWhen?.map(ending => `source ${ENDINGS[ending]}`) ?? [],
  conditions: base => base.conditions?.map(({ name }) => capitalize(name)) ?? [],
  changes: base => statChangeTexts(base.changes),
  saves: base => base.saves?.map(save => `${ABILITY_NAMES[save.ability]}, ${dcText(save.dc)}`) ?? [],
  reminders: base => base.reminders?.map(({ text }) => text) ?? [],
};

const Issue = ({ issue, field }: { issue?: RuleIssue; field: string }) =>
  issue?.field === field ? <p role="alert" className={styles.error}>{issue.message}</p> : null;

/** One group of rules. A variant keeps the base rules' list until it is told to replace it. */
function RuleGroup({ title, hint, field, rules, base, issue, change, children }: {
  title: string; hint?: string; field: ListField; rules: EffectRules; base?: EffectRules; issue?: RuleIssue; change: Change; children: React.ReactNode;
}) {
  const own = !base || rules[field] !== undefined;
  return <section className={styles.rule}>
    <header>
      <h4>{title}</h4>
      {base ? <label className={browser.toggle}>
        <input type="checkbox" checked={own} onChange={e => change({ [field]: e.target.checked ? base[field] ?? [] : undefined })} />
        Override {title.toLowerCase()}
      </label> : hint && <p>{hint}</p>}
    </header>
    <Issue issue={issue} field={field} />
    {own ? children : <p className={styles.inherited}>As in the base rules: {inherited[field](base).join("; ") || "none"}</p>}
  </section>;
}

const MODES: Record<DefenseChange["mode"], string> = {
  resist: "Resistance to", immune: "Immunity to", vulnerable: "Vulnerability to", conditionImmune: "Immunity to the condition",
};

/** One line for each defense. The next one is offered with what is not named yet. */
function DefenseFields({ changes, change }: { changes: DefenseChange[]; change: (changes: DefenseChange[]) => void }) {
  const valuesOf = (mode: DefenseChange["mode"]) => mode === "conditionImmune" ? STANDARD_CONDITIONS : DAMAGE_TYPE_NAMES;
  const free = (mode: DefenseChange["mode"], own?: string) => valuesOf(mode).filter(value =>
    value === own || !changes.some(row => row.mode === mode && row.value === value));
  const next = DEFENSE_MODES.map(mode => ({ mode, value: free(mode).at(0) })).find(row => row.value !== undefined);
  return <>
    {changes.length > 0 && <ul className={styles.entries}>
      {changes.map((row, i) => <li key={i} className={styles.entry}>
        <div className={styles.sentence}>
          <Choice label="Defense" value={row.mode} onChange={mode => {
            const values = free(mode), value = values.find(name => name === row.value) ?? values.at(0);
            if (value !== undefined) change(replaceAt(changes, i, { ...row, mode, value }));
          }} options={MODES} />
          <Choice label="Against" value={row.value} options={Object.fromEntries(free(row.mode, row.value).map(value => [value, capitalize(value)]))}
            onChange={value => change(replaceAt(changes, i, { ...row, value }))} />
        </div>
        <Remove label="Remove defense" onClick={() => change(changes.filter((_, index) => index !== i))} />
      </li>)}
    </ul>}
    {next?.value !== undefined && <Button size="sm" onClick={() => change([...changes, { kind: "defense", mode: next.mode, value: next.value! }])}>Add defense</Button>}
  </>;
}

/** Each change of Armor Class. A plain number and its condition can be typed, any other row is only read or removed. */
function ArmorFields({ changes, change }: { changes: ArmorChange[]; change: (changes: ArmorChange[]) => void }) {
  return <>
    {changes.length > 0 && <ul className={styles.entries}>
      {changes.map((row, i) => <li key={i} className={styles.entry}>
        {row.kind === "add" && typeof row.amount === "number" ? <div className={styles.sentence}>
          AC <Slot label="Change of AC"><input type="number" required className={styles.number} min={-STAT_CHANGE_LIMITS.amount} max={STAT_CHANGE_LIMITS.amount}
            value={row.amount || ""} onChange={e => change(replaceAt(changes, i, { ...row, amount: Number(e.target.value) }))} /></Slot>
          when <Slot label="Only when"><input value={row.when ?? ""} placeholder="always" maxLength={STAT_CHANGE_LIMITS.text}
            onChange={e => change(replaceAt(changes, i, { ...row, when: e.target.value || undefined }))} /></Slot>
        </div> : <div className={styles.sentence}>{armorChangeText(row)}</div>}
        <Remove label="Remove change of AC" onClick={() => change(changes.filter((_, index) => index !== i))} />
      </li>)}
    </ul>}
    <Button size="sm" onClick={() => change([...changes, { kind: "add", to: "ac", amount: 1 }])}>Add change of AC</Button>
  </>;
}

/** What it changes about attacks and damage is read or removed here. */
function HitFields({ changes, change }: { changes: HitChange[]; change: (changes: HitChange[]) => void }) {
  return changes.length > 0 && <ul className={styles.entries}>
    {changes.map((row, i) => <li key={i} className={styles.entry}>
      <div className={styles.sentence}>{hitChangeText(row)}</div>
      <Remove label={`Remove change of ${row.to}`} onClick={() => change(changes.filter((_, index) => index !== i))} />
    </li>)}
  </ul>;
}

/** `owner`: what a use leaves. It needs no reference, and a feature’s takes no concentration, which a variant of any other can switch off. */
export function RuleFields({ rules, change, base, owner, issue }: {
  rules: EffectRules; change: Change; base?: EffectRules; owner?: RulesOwner; issue?: RuleIssue;
}) {
  const { conditions = [], changes = [], saves = [], reminders = [], endsWhen = [] } = rules;
  const group = { rules, base, issue, change };
  // An empty list replaces the base rules' in a variant. On the base it says nothing.
  const list = <T,>(next: T[]) => next.length || base ? next : undefined;
  const toggleCondition = (name: StandardCondition) => change({ conditions: list(conditions.some(c => c.name === name)
    ? conditions.filter(c => c.name !== name).map(c => c.dependsOn === name ? { name: c.name } : c)
    : [...conditions, { name }]) });

  return <>
    <section className={styles.rule}>
      <header><h4>Duration</h4></header>
      <Issue issue={issue} field="duration" />
      <DurationFields rules={rules} base={base} change={change} />
      {owner ? owner !== "feature" && base && <label className={browser.toggle}>
        <input type="checkbox" checked={rules.concentration === false} onChange={e => change({ concentration: e.target.checked ? false : undefined })} />
        Needs no concentration
      </label> : base ? <div className={styles.sentence}>
        Concentration is <Slot label="Concentration">
          <select value={rules.concentration === undefined ? "" : String(rules.concentration)}
            onChange={e => change({ concentration: e.target.value ? e.target.value === "true" : undefined })}>
            <option value="">as in the base rules ({base.concentration ? "required" : "off"})</option>
            <option value="true">Required</option><option value="false">Off</option>
          </select>
        </Slot>
      </div> : <label className={browser.toggle}>
        <input type="checkbox" checked={!!rules.concentration} onChange={e => change({ concentration: e.target.checked || undefined })} />
        Needs concentration
      </label>}
    </section>

    <RuleGroup {...group} title="Reminders" field="reminders" hint="What the table should remember, and when">
      {reminders.length > 0 && <ul className={styles.entries}>
        {reminders.map((entry, i) => <li key={i} className={styles.entry}>
          <div className={styles.reminder}>
            <Choice label="When" value={entry.context} options={REMINDER_TIMES}
              onChange={context => change({ reminders: replaceAt(reminders, i, { ...entry, context }) })} />
            <Slot label="Reminder"><textarea required rows={2} value={entry.text}
              onChange={e => change({ reminders: replaceAt(reminders, i, { ...entry, text: e.target.value }) })} /></Slot>
          </div>
          <Remove label="Remove reminder" onClick={() => change({ reminders: list(reminders.filter((_, index) => index !== i)) })} />
        </li>)}
      </ul>}
      <Button size="sm" onClick={() => change({ reminders: [...reminders, { context: "active", text: "" }] })}>Add reminder</Button>
    </RuleGroup>

    <RuleGroup {...group} title="Conditions" field="conditions" hint="Given to each target while the effect lasts">
      <div className={styles.tiles}>
        {STANDARD_CONDITIONS.map(name => {
          const on = conditions.some(c => c.name === name);
          return <button key={name} type="button" aria-pressed={on} className={styles.tile} onClick={() => toggleCondition(name)}>
            <ConditionIcon code={name} size={18} decorative />{capitalize(name)}
          </button>;
        })}
      </div>
      {conditions.length > 1 && conditions.map(({ name, dependsOn }, i) => <div key={name} className={styles.sentence}>
        {capitalize(name)} applies <Slot label={`${capitalize(name)} depends on`}>
          <select value={dependsOn ?? ""} onChange={e => change({
            conditions: replaceAt(conditions, i, { name, dependsOn: conditions.find(c => c.name === e.target.value)?.name }),
          })}>
            <option value="">on its own</option>
            {conditions.filter(c => c.name !== name).map(c => <option key={c.name} value={c.name}>only while {c.name}</option>)}
          </select>
        </Slot>
      </div>)}
    </RuleGroup>

    <RuleGroup {...group} title="Armor Class, attacks and defenses" field="changes" hint="Counted for each target while the effect lasts">
      <ArmorFields changes={changes.filter(isArmorChange)} change={next => change({ changes: list([...next, ...changes.filter(row => !isArmorChange(row))]) })} />
      <HitFields changes={changes.filter(isHitChange)} change={next => change({ changes: list([...changes.filter(isArmorChange), ...next, ...changes.filter(row => !isArmorChange(row) && !isHitChange(row))]) })} />
      <DefenseFields changes={changes.filter(isDefenseChange)} change={next => change({ changes: list([...changes.filter(row => !isDefenseChange(row)), ...next]) })} />
    </RuleGroup>

    <section className={styles.rule}>
      <header><h4>Turn</h4></header>
      <label className={browser.toggle}>
        <input type="checkbox" checked={rules.extraAction ?? !!base?.extraAction}
          onChange={e => change({ extraAction: base && e.target.checked === !!base.extraAction ? undefined : e.target.checked || (base ? false : undefined) })} />
        Gives one more action a turn
      </label>
    </section>

    <RuleGroup {...group} title="Saves" field="saves" hint="Repeated while the effect lasts, not the first save against it">
      {saves.length > 0 && <ul className={styles.entries}>
        {saves.map((save, i) => <SaveFields key={i} save={save} change={next => change({ saves: replaceAt(saves, i, next) })}
          remove={() => change({ saves: list(saves.filter((_, index) => index !== i)) })} />)}
      </ul>}
      <Button size="sm" onClick={() => change({ saves: [...saves, owner ? { ...NEW_SAVE, dc: { kind: "sourceDC" } } : NEW_SAVE] })}>Add save</Button>
    </RuleGroup>

    <RuleGroup {...group} title="Early end" field="endsWhen" hint="Ends on every target if the source…">
      <div className={styles.tiles}>
        {(Object.keys(ENDINGS) as EffectEnding[]).map(ending => <button key={ending} type="button" className={styles.tile}
          aria-pressed={endsWhen.includes(ending)} onClick={() => change({ endsWhen: list(endsWhen.includes(ending)
            ? endsWhen.filter(other => other !== ending) : [...endsWhen, ending]) })}>{capitalize(ENDINGS[ending])}</button>)}
      </div>
    </RuleGroup>

    {!owner && <section className={styles.rule}>
      <label className={styles.field}>Reference<input placeholder={base?.reference ?? "Book, page or a short note"} value={rules.reference ?? ""}
        onChange={e => change({ reference: e.target.value || undefined })} /></label>
    </section>}
  </>;
}
