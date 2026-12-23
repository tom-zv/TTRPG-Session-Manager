import type {
  EffectDuration, EffectRules, EffectSave, EffectTiming, EffectValue,
} from "shared/DTO/effects/types.js";
import { STANDARD_CONDITIONS } from "shared/domain/dnd5e/effects/conditionRules.js";
import { Button } from "src/components/Button/Button.js";
import { replaceAt } from "./effectDraft.js";
import { changeDuration, NEW_SAVE } from "./trackingRules.js";
import styles from "./TrackingFields.module.css";

type Combatants = { id: number; name: string }[];

function Timing({ value, change, combatants }: { value: EffectTiming; change: (next: EffectTiming) => void; combatants?: Combatants }) {
  const { anchor, boundary } = value;
  const other = typeof anchor === "object" ? anchor.instanceId : undefined;
  if (combatants) return <>
    <label>Boundary<select value={boundary} onChange={e => change({ anchor, boundary: e.target.value as EffectTiming["boundary"] })}>
      <option value="start">Start of turn</option><option value="end">End of turn</option>
    </select></label>
    <label>Whose turn<select value={other === undefined ? String(anchor) : combatants.some(({ id }) => id === other) ? other : "gone"}
      onChange={e => change({ boundary, anchor: e.target.value === "source" || e.target.value === "target" ? e.target.value : { instanceId: Number(e.target.value) } })}>
      <option value="source">Source</option><option value="target">Target</option>
      {other !== undefined && !combatants.some(({ id }) => id === other) && <option value="gone" disabled>Unavailable combatant</option>}
      {combatants.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
  </>;
  return <>
    <label>Boundary<select value={boundary} onChange={e => change({ anchor, boundary: e.target.value as EffectTiming["boundary"] })}>
      <option value="start">Start of turn</option><option value="end">End of turn</option>
    </select></label>
    <label>Whose turn<select value={typeof anchor === "string" ? anchor : "other"}
      onChange={e => change({ boundary, anchor: e.target.value === "other" ? { instanceId: 0 }
        : e.target.value === "source" ? "source" : "target" })}>
      <option value="source">Source</option><option value="target">Target</option><option value="other">Other combatant</option>
    </select></label>
    {typeof anchor === "object" && <label>Combatant ID<input type="number" min="0" required value={anchor.instanceId}
      onChange={e => change({ boundary, anchor: { instanceId: Number(e.target.value) } })} /></label>}
  </>;
}

function Difficulty({ dc, change }: { dc: EffectValue; change: (dc: EffectValue) => void }) {
  const choose = (kind: EffectValue["kind"]) => {
    if (kind === "fixed") change({ kind, value: 10 });
    else if (kind === "feature") change({ kind, key: "" });
    else change({ kind });
  };
  return <>
    <label>DC from<select value={dc.kind} onChange={e => choose(e.target.value as EffectValue["kind"])}>
      <option value="manual">Manual</option><option value="fixed">Fixed</option>
      <option value="sourceDC">Source DC</option><option value="proficiency">Proficiency</option>
      <option value="feature">Feature</option>
    </select></label>
    {dc.kind === "fixed" && <label>DC<input type="number" min="1" required value={dc.value || ""}
      onChange={e => change({ ...dc, value: Number(e.target.value) })} /></label>}
    {dc.kind === "feature" && <label>Feature key<input required value={dc.key}
      onChange={e => change({ ...dc, key: e.target.value })} /></label>}
    {dc.kind !== "fixed" && dc.kind !== "manual" && <label>Fallback DC<input type="number" min="1"
      placeholder="Manual" value={dc.fallback ?? ""}
      onChange={e => change({ ...dc, fallback: e.target.value ? Number(e.target.value) : undefined })} /></label>}
  </>;
}

function SaveFields({ save, change, combatants }: { save: EffectSave; change: (save: EffectSave) => void; combatants?: Combatants }) {
  return <div className={styles.grid}>
    <label>Ability<select value={save.ability} onChange={e => change({ ...save, ability: e.target.value as EffectSave["ability"] })}>
      {["str", "dex", "con", "int", "wis", "cha"].map(key => <option key={key} value={key}>{key.toUpperCase()}</option>)}
    </select></label>
    <Difficulty dc={save.dc} change={dc => change({ ...save, dc })} />
    <Timing value={save} combatants={combatants} change={next => change({ ...save, ...next })} />
    <label>Success<select value={save.onSuccess} onChange={e => change({ ...save, onSuccess: e.target.value as EffectSave["onSuccess"] })}>
      <option value="endRecipient">End for target</option><option value="endApplication">End for everyone</option>
      <option value="manual">Manual</option>
    </select></label>
    <label>Failure<select value={save.onFailure} onChange={e => change({ ...save, onFailure: e.target.value as EffectSave["onFailure"] })}>
      <option value="continue">Continue</option><option value="manual">Manual</option>
    </select></label>
  </div>;
}

type Props = {
  rules: EffectRules; change: (patch: EffectRules) => void; base?: EffectRules;
  /** Everyone on the board, to choose a turn by name. Without a board a turn has the ID of its combatant. */
  combatants?: Combatants;
  /** False where concentration has a control of its own. */
  concentration?: boolean;
};

/** The tracking form of the encounter screens. The Compendium edits an effect's own rules in RuleFields. */
export function TrackingFields({ rules, change, base, combatants, concentration = true }: Props) {
  const { duration, conditions = [], saves = [], reminders = [] } = rules;
  const listMode = (key: "conditions" | "saves" | "reminders") => base && (
    <label>
      <input type="checkbox" checked={rules[key] !== undefined}
        onChange={e => change({ [key]: e.target.checked ? base[key] ?? [] : undefined })} />
      Override {key} ({base[key]?.length ?? 0} in base)
    </label>
  );
  return <>
    <div className={styles.grid}>
      <label>Duration<select value={duration?.kind ?? ""} onChange={e => change({ duration: changeDuration(duration, e.target.value as EffectDuration["kind"] | "") })}>
        <option value="">{base ? "Use base duration" : "Default (manual)"}</option>
        <option value="manual">Manual</option><option value="nextTurn">Next turn</option>
        <option value="rounds">Rounds</option><option value="minutes">Minutes</option>
      </select></label>
      {duration && "count" in duration && <label>Count<input type="number" min="1" required value={duration.count || ""}
        onChange={e => change({ duration: { ...duration, count: Number(e.target.value) } })} /></label>}
      {duration && duration.kind !== "manual" && <Timing value={duration} combatants={combatants}
        change={next => change({ duration: { ...duration, ...next } })} />}
      {concentration && <label>Concentration<select value={rules.concentration === undefined ? "" : String(rules.concentration)}
        onChange={e => change({ concentration: e.target.value ? e.target.value === "true" : undefined })}>
        <option value="">{base ? "Use base concentration" : "Default (off)"}</option>
        <option value="true">Required</option><option value="false">Off</option>
      </select></label>}
      <label>Reference<input placeholder={base?.reference ?? "Book or page"} value={rules.reference ?? ""}
        onChange={e => change({ reference: e.target.value || undefined })} /></label>
    </div>
    <fieldset>
      <legend>Conditions</legend>
      {listMode("conditions")}
      {conditions.map(({ name, dependsOn }, i) => <div className={styles.grid} key={name}>
        <label>{name} depends on<select value={dependsOn ?? ""} onChange={e => change({
          conditions: replaceAt(conditions, i, { name, dependsOn: conditions.find(c => c.name === e.target.value)?.name }),
        })}>
          <option value="">Nothing</option>
          {conditions.filter(c => c.name !== name).map(c => <option key={c.name}>{c.name}</option>)}
        </select></label>
        <Button onClick={() => change({ conditions: conditions.filter(c => c.name !== name)
          .map(c => c.dependsOn === name ? { name: c.name } : c) })}>Remove {name}</Button>
      </div>)}
      {(!base || rules.conditions) && <label>Add condition<select value="" onChange={e => {
        const name = STANDARD_CONDITIONS.find(c => c === e.target.value);
        if (name) change({ conditions: [...conditions, { name }] });
      }}>
        <option value="">Choose condition…</option>
        {STANDARD_CONDITIONS.filter(name => !conditions.some(c => c.name === name)).map(name => <option key={name}>{name}</option>)}
      </select></label>}
    </fieldset>
    <fieldset>
      <legend>Repeat saves</legend>
      {listMode("saves")}
      {saves.map((save, i) => <div key={i} className={styles.group}>
        <SaveFields save={save} combatants={combatants} change={next => change({ saves: replaceAt(saves, i, next) })} />
        <Button onClick={() => change({ saves: saves.filter((_, index) => index !== i) })}>Remove save</Button>
      </div>)}
      {(!base || rules.saves) && <Button onClick={() => change({ saves: [...saves, NEW_SAVE] })}>Add save</Button>}
    </fieldset>
    <fieldset>
      <legend>Reminders</legend>
      {listMode("reminders")}
      {reminders.map((entry, i) => <div key={i} className={styles.grid}>
        <label>When<select value={entry.context} onChange={e => change({
          reminders: replaceAt(reminders, i, { ...entry, context: e.target.value as typeof entry.context }),
        })}>
          {["apply", "start", "end", "damage", "active"].map(key => <option key={key}>{key}</option>)}
        </select></label>
        <label>Reminder<input required value={entry.text} onChange={e => change({
          reminders: replaceAt(reminders, i, { ...entry, text: e.target.value }),
        })} /></label>
        <Button onClick={() => change({ reminders: reminders.filter((_, index) => index !== i) })}>Remove reminder</Button>
      </div>)}
      {(!base || rules.reminders) && <Button onClick={() => change({ reminders: [...reminders, { context: "active", text: "" }] })}>
        Add reminder
      </Button>}
    </fieldset>
  </>;
}
