import { useId, useState } from "react";
import type { PcAbility, PcAttack, PcAttackId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { ABILITY_NAMES, ABILITY_ORDER } from "../play/AbilitiesAndSkills.js";
import { newLocalId, TIMING_OPTIONS, useBuildSave } from "./buildChanges.js";
import styles from "./FeaturesTab.module.css";

type Damage = PcAttack["damage"][number];
/** A spell attack follows its spell, so this form never opens on one. */
type RollKind = Exclude<PcAttack["roll"]["kind"], "spell">;

const signed = (value: number) => value < 0 ? `- ${-value}` : `+ ${value}`;

function damageText(damage: Damage | undefined): string {
  if (!damage) return "";
  if (damage.expression !== undefined) return damage.expression;
  if (!damage.dice) return damage.flat === undefined ? "" : String(damage.flat);
  return `${damage.dice.count}d${damage.dice.sides}${damage.flat ? ` ${signed(damage.flat)}` : ""}`;
}

/** "1d8 + 1" and "3" are derived, so an ability modifier can be added; other text is kept as written. */
function parseDamage(text: string): Pick<Damage, "dice" | "flat" | "expression"> {
  const match = /^(?:(\d{1,2})d(\d{1,3}))?\s*(?:([+-]?)\s*(\d{1,2}))?$/i.exec(text);
  if (!match || (match[1] && match[4] && !match[3])) return { expression: text };
  return {
    ...(match[1] ? { dice: { count: Number(match[1]), sides: Number(match[2]) } } : {}),
    ...(match[4] ? { flat: Number(`${match[3]}${match[4]}`) } : {}),
  };
}

/** What the sheet adds to the numbers of an attack that follows its item, which the form does not hold. */
function sheetBonus(attack: PcAttack | undefined, shown: PcAttack | undefined): string | undefined {
  if (attack?.followsItem === undefined || attack.roll.kind !== "attack" || shown?.roll.kind !== "attack") return undefined;
  const [own, read] = [attack.damage[0], shown.damage[0]];
  const hit = attack.roll.override === undefined ? (shown.roll.adjustment ?? 0) - (attack.roll.adjustment ?? 0) : 0;
  const damage = own && read && own.expression === undefined && !own.dice === !read.dice ? (read.flat ?? 0) - (own.flat ?? 0) : 0;
  const parts = [hit && `${signed(hit)} to hit`, damage && `${signed(damage)} damage`].filter(Boolean);
  return parts.length ? parts.join(" and ") : undefined;
}

/** Adds a weapon or other attack, or edits and removes one. Fields it does not show are kept. */
export function AttackForm({ attack, onDone }: { attack?: PcAttack; onDone: () => void }) {
  const { sheet, latest } = usePcSheetAdapter();
  const { features } = sheet.build;
  const { command, localIssues, save } = useBuildSave();
  const ids = {
    name: useId(), timing: useId(), kind: useId(), ability: useId(), bonus: useId(), text: useId(),
    damage: useId(), type: useId(), range: useId(), notes: useId(), feature: useId(),
  };
  const roll = attack?.roll;
  const firstDamage = attack?.damage[0];
  const openingDamage = damageText(firstDamage);
  const [name, setName] = useState(attack?.name ?? "");
  const [timing, setTiming] = useState<PcTiming>(attack?.timing ?? "action");
  const [kind, setKind] = useState<RollKind>(roll && roll.kind !== "spell" ? roll.kind : "attack");
  const [ability, setAbility] = useState<PcAbility>(roll && "ability" in roll ? roll.ability : "str");
  const [proficient, setProficient] = useState(roll?.kind === "attack" ? roll.proficient : true);
  const [bonus, setBonus] = useState(roll && "adjustment" in roll && roll.adjustment ? String(roll.adjustment) : "0");
  const [text, setText] = useState(roll?.kind === "manual" ? roll.text : "");
  const [damage, setDamage] = useState(openingDamage);
  const [damageType, setDamageType] = useState(firstDamage?.type ?? "");
  const [addAbility, setAddAbility] = useState(firstDamage ? firstDamage.ability !== undefined : true);
  const [range, setRange] = useState(attack?.range ?? "");
  const [notes, setNotes] = useState(attack?.notes ?? "");
  const [pickedFeature, setPickedFeature] = useState<string | undefined>(attack && (attack.featureId ?? ""));
  // A new attack named after a feature belongs to it unless the player says otherwise.
  const partOf = pickedFeature
    ?? features.find(feature => feature.name.trim().toLowerCase() === name.trim().toLowerCase())?.id ?? "";
  const [error, setError] = useState<string>();
  const added = sheetBonus(attack, attack && sheet.calculated.attacks.find(entry => entry.id === attack.id));

  const nextRoll = (): PcAttack["roll"] => {
    if (kind === "manual") return { kind, text: text.trim() };
    const adjustment = Number(bonus) || undefined;
    // Untouched roll fields keep a fixed total; changing any of them derives it again.
    if (roll?.kind === kind && roll.ability === ability && (roll.adjustment || undefined) === adjustment
      && (roll.kind === "save" || roll.proficient === proficient)) return roll;
    return kind === "save" ? { kind, ability, adjustment } : { kind, ability, proficient, adjustment };
  };
  const nextDamage = (): Damage[] => {
    const rest = attack?.damage.slice(1) ?? [];
    const written = damage.trim();
    if (!written) return rest;
    const value = written === openingDamage && firstDamage
      ? { dice: firstDamage.dice, flat: firstDamage.flat, expression: firstDamage.expression }
      : parseDamage(written);
    const modifier = !addAbility ? undefined : kind === "manual" ? firstDamage?.ability : ability;
    return [{ ...value, type: damageType.trim(), ...(modifier ? { ability: modifier } : {}) }, ...rest];
  };

  const submit = async () => {
    const problem = !name.trim() ? "Enter a name."
      : kind !== "manual" && !Number.isInteger(Number(bonus)) ? "The bonus must be a whole number."
        : damage.trim() && !damageType.trim() ? "Enter the damage type."
          // Update attack elsewhere changed the numbers this form opened with. Saving them would undo it.
          : attack && (latest?.() ?? sheet).build.attacks.some(entry => entry.id === attack.id && entry.followsItem !== attack.followsItem)
            ? "This attack was brought up to its weapon while you were editing. Close this window and open it again." : undefined;
    setError(problem);
    if (problem) return;
    const next: PcAttack = {
      ...attack,
      id: attack?.id ?? newLocalId("attack") as PcAttackId,
      name: name.trim(), timing, roll: nextRoll(), damage: nextDamage(),
      range: range.trim() || undefined,
      notes: notes.trim() || undefined,
      featureId: features.find(feature => feature.id === partOf)?.id,
    };
    const outcome = await save(
      build => ({
        ...build,
        attacks: attack ? build.attacks.map(entry => entry.id === attack.id ? next : entry) : [...build.attacks, next],
      }),
      { describe: () => `${next.name} ${attack ? "updated" : "added"}.` },
    );
    if (outcome?.kind === "ok") onDone();
  };
  const remove = async () => {
    if (!attack) return;
    const outcome = await save(
      build => ({ ...build, attacks: build.attacks.filter(entry => entry.id !== attack.id) }),
      { describe: () => `${attack.name} removed.` },
    );
    if (outcome?.kind === "ok") onDone();
  };

  return (
    <form
      noValidate
      className={styles.form}
      aria-label={attack ? `Edit ${attack.name}` : "New attack"}
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.name}>Name</label>
          <input id={ids.name} value={name} placeholder="Longsword" onChange={event => setName(event.target.value)} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.timing}>Action timing</label>
          <select id={ids.timing} value={timing} onChange={event => setTiming(event.target.value as PcTiming)}>
            {TIMING_OPTIONS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        </div>
      </div>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.kind}>Roll</label>
          <select id={ids.kind} value={kind} onChange={event => setKind(event.target.value as RollKind)}>
            <option value="attack">Attack roll</option>
            <option value="save">Save DC</option>
            <option value="manual">Written by hand</option>
          </select>
        </div>
        {kind === "manual" ? (
          <div className={styles.field}>
            <label htmlFor={ids.text}>Roll text</label>
            <input id={ids.text} value={text} placeholder="+5" onChange={event => setText(event.target.value)} />
          </div>
        ) : (
          <>
            <div className={styles.field}>
              <label htmlFor={ids.ability}>Ability</label>
              <select id={ids.ability} value={ability} onChange={event => setAbility(event.target.value as PcAbility)}>
                {ABILITY_ORDER.map(key => <option key={key} value={key}>{ABILITY_NAMES[key]}</option>)}
              </select>
            </div>
            <div className={styles.field}>
              <label htmlFor={ids.bonus}>Extra bonus</label>
              <input id={ids.bonus} type="number" step={1} value={bonus} onChange={event => setBonus(event.target.value)} />
            </div>
          </>
        )}
        {kind === "attack" && (
          <label className={styles.checkRow}>
            <input type="checkbox" checked={proficient} onChange={event => setProficient(event.target.checked)} />
            Proficient
          </label>
        )}
      </div>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.damage}>Damage</label>
          <input id={ids.damage} value={damage} placeholder="1d8" onChange={event => setDamage(event.target.value)} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.type}>Damage type</label>
          <input id={ids.type} value={damageType} placeholder="slashing" onChange={event => setDamageType(event.target.value)} />
        </div>
        {kind !== "manual" && (
          <label className={styles.checkRow}>
            <input type="checkbox" checked={addAbility} onChange={event => setAddAbility(event.target.checked)} />
            Add ability modifier
          </label>
        )}
      </div>
      {added && kind === "attack" && <p className={styles.muted}>The sheet adds {added} from this item and your features. Enter only your own bonus.</p>}
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.range}>Range</label>
          <input id={ids.range} value={range} placeholder="5 ft" onChange={event => setRange(event.target.value)} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.notes}>Notes</label>
          <input id={ids.notes} value={notes} onChange={event => setNotes(event.target.value)} />
        </div>
      </div>
      {features.length > 0 && (
        <div className={styles.field}>
          <label htmlFor={ids.feature}>Part of feature</label>
          <select id={ids.feature} value={partOf} onChange={event => setPickedFeature(event.target.value)}>
            <option value="">None</option>
            {features.map(feature => <option key={feature.id} value={feature.id}>{feature.name}</option>)}
          </select>
        </div>
      )}
      <CommandNote command={command} />
      {(error || localIssues.length > 0) && (
        <ul className={styles.error} role="alert">
          {error && <li>{error}</li>}
          {localIssues.map((issue, index) => <li key={index}>{issue.message}</li>)}
        </ul>
      )}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={command.locked} loading={command.pending}>{attack ? "Save attack" : "Add attack"}</Button>
        <Button onClick={onDone}>Cancel</Button>
        {attack && <Button variant="danger-ghost" disabled={command.locked} onClick={() => void remove()}>Remove attack</Button>}
      </div>
    </form>
  );
}
