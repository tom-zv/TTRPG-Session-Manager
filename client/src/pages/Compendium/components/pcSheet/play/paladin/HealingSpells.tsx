import { useState } from "react";
import type { HealingCast, SpellRecipient } from "shared/DTO/pcSheets/paladin.js";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { healingRecipient, healingSelf, receivesLight } from "shared/domain/encounters/dnd5e/pcPaladin/healing.js";
import { restorationSpell, restorationSpells } from "shared/domain/encounters/dnd5e/pcPaladin/restoration.js";
import {
  HEALING_SPELLS, healingDice, healingSpell, healingSpells, prayerVitals, type HealingSpell,
} from "shared/domain/encounters/dnd5e/pcPaladin/healingSpells.js";
import { Button } from "src/components/Button/Button.js";
import { ArcaneRecoveryChoice, emptyRestDraft, HitDiceSection, previewRest, RecoveryChoices, restSelection } from "../../rest/RestDialog.js";
import { formatModifier } from "../AbilitiesAndSkills.js";
import { Amount, Commit, Name, Roll, Toggle, type Controls } from "./controls.js";
import { usePayment } from "./payment.js";
import { Restoration } from "./Restoration.js";
import styles from "./Paladin.module.css";

const fresh = (kind: "self" | "other" | "steed") => ({
  kind, name: "", feet: "", bloodied: false, missing: "", rolled: "", light: "",
});
type Target = ReturnType<typeof fresh>;

function recipient(controls: Controls, draft: Target, pulse: boolean) {
  const { sheet, state, paladin } = controls;
  const feet = Number(draft.feet);
  const target: SpellRecipient["target"] = draft.kind === "self" ? healingSelf(sheet)
    : draft.kind === "steed" ? { kind: "steed", feet }
    : { kind: "other", name: draft.name.trim(), feet, bloodied: draft.bloodied, ...(draft.missing && { missing: Number(draft.missing) }) };
  const healed = healingRecipient(state, target);
  const extra = !pulse && healed && receivesLight(sheet, paladin, healed);
  return { target, rolled: Number(draft.rolled), ...(extra && { light: Number(draft.light) }) };
}

type FormProps = { controls: Controls; name: HealingSpell; spell?: PcSpellView; pulse: boolean };

function SpellForm({ controls, name, spell, pulse }: FormProps) {
  const { sheet, state, paladin } = controls;
  const { cast, rank, picker } = usePayment(controls, spell, true);
  const [targets, setTargets] = useState([fresh("self")]);
  const [center, setCenter] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [near, setNear] = useState(false);
  const [swift, setSwift] = useState(!!controls.swift);
  const [draft, setDraft] = useState(emptyRestDraft);
  const rule = HEALING_SPELLS[name];
  const vitality = name === "Aura of Vitality";
  const prayer = name === "Prayer of Healing";
  const massCure = name === "Mass Cure Wounds";
  const dice = healingDice(name, rank ?? rule.level, sheet.calculated.abilities[spell?.ability ?? "cha"].modifier);
  const swiftAllowed = !pulse && !prayer && state.effects?.elder && rule.timing === "action";
  const recipients = targets.map(row => recipient(controls, row, pulse));
  const myself = recipients.find(({ target }) => target.kind === "self" || target.kind === "board");
  const myRest = myself && prayer && sheet.context.authority.kind === "persistent";
  const rest = myRest && restSelection("short", draft, sheet);
  const vitals = prayer ? prayerVitals(sheet) : sheet.vitals;
  const afterHp = Math.min(vitals.maxHp, vitals.currentHp + (myself?.rolled ?? 0) + (myself?.light ?? 0));
  const preview = rest && previewRest({ ...sheet, vitals: { ...vitals, currentHp: afterHp } }, rest);
  const bond = !!myself && !!state.steed && !state.steed.riding && near;
  const action: HealingCast | undefined = pulse ? { kind: "vitality", recipient: recipients[0], near: bond }
    : cast && { kind: "spellHeal", cast, targets: recipients, near: bond, confirmed, swift: !!swiftAllowed && swift,
      ...(massCure && { center: Number(center) }), ...(rest && rest.kind === "short" && rest.completed && { prayer: rest }) };
  const issue = targets.some(row => row.kind === "other" && !row.name.trim()) ? "Name each recipient."
    : targets.some(row => row.kind !== "self" && !row.feet) || massCure && !center ? "Enter each distance."
    : targets.some(row => !row.rolled) ? "Enter the healing dice for each recipient."
    : recipients.some(row => row.light === 0) ? "Enter the extra d6 for each Bloodied recipient in your aura." : undefined;
  const reset = () => { setDraft(emptyRestDraft); setTargets([fresh("self")]); setConfirmed(false); setNear(false); };
  return <>
    {!pulse && picker}
    {prayer && <p>Cast for 10 minutes. Each recipient gains Short Rest benefits once per Long Rest.</p>}
    {prayer && vitals.maxHp !== sheet.vitals.maxHp && <p>Vampiric Blood ends before healing. Your maximum returns to {vitals.maxHp} HP.</p>}
    {vitality && <p>30 ft. · Concentration for up to 1 minute. Restore 2d6 HP on creation and at the start of each turn.</p>}
    {massCure && <Amount label="Distance to center (ft.)" min={0} max={60} value={center} change={setCenter} />}
    {targets.map((row, index) => {
      const change = (patch: Partial<Target>) => setTargets(targets.map((value, at) => index === at ? { ...value, ...patch } : value));
      const limit = massCure ? Number(center) + 30 : rule.range;
      const healing = recipients[index];
      const total = Math.max(0, healing.rolled + dice.bonus) + (healing.light ?? 0);
      const offered = healingRecipient(state, healing.target);
      const missing = offered?.kind === "other" ? offered.missing : vitals.maxHp - vitals.currentHp;
      return <fieldset className={styles.group} key={index}>
        <legend>Recipient {rule.max > 1 ? index + 1 : ""}</legend>
        <label className={styles.field}>Heal
          <select value={row.kind} onChange={e => change(fresh(e.target.value as Target["kind"]))}>
            <option value="self" disabled={row.kind !== "self" && !!myself}>Myself · {vitals.currentHp}/{vitals.maxHp} HP</option>
            <option value="other">Another creature</option>
            {state.steed && <option value="steed">{state.steed.form} · {state.steed.hp} HP</option>}
          </select>
        </label>
        {row.kind !== "self" && <div className={styles.row}>
          {row.kind === "other" && <Name label="Creature" value={row.name} change={value => change({ name: value })} />}
          <Amount label="From you (ft.)" value={row.feet} max={limit} change={feet => change({ feet })} />
          {row.kind === "other" && <Amount label="Missing HP" value={row.missing} change={missing => change({ missing })}
            placeholder={state.effects?.beacon && !prayer ? "For Beacon" : "Optional"} />}
        </div>}
        {!pulse && row.kind === "other" && paladin.traits.lightbringer && <Toggle checked={row.bloodied} change={bloodied => change({ bloodied })}>
          Bloodied
        </Toggle>}
        <Roll label={`Healing · ${dice.count}d${dice.sides}`} {...dice} value={row.rolled} change={rolled => change({ rolled })} />
        {healing.light !== undefined && <Roll label="Lightbringer · d6" sides={6} value={row.light} change={light => change({ light })} />}
        {!!row.rolled && <p>{dice.bonus !== 0 && `Ability ${formatModifier(dice.bonus)} · `}Restore {Math.min(total, missing ?? Infinity)} HP</p>}
        {(targets.length > 1 || vitality && !pulse) && <Button size="sm" variant="ghost" onClick={() => setTargets(targets.filter(item => item !== row))}>
          {rule.max > 1 ? "Remove recipient" : "Skip initial healing"}
        </Button>}
      </fieldset>;
    })}
    {targets.length < rule.max && <Button size="sm" onClick={() => setTargets([...targets, fresh("other")])}>Add recipient</Button>}
    {myself && state.steed && (state.steed.riding ? <p>Life Bond · Your steed heals with you.</p>
      : <Toggle checked={near} change={setNear}>Life Bond · My steed is within 5 ft.</Toggle>)}
    {myself?.target.kind === "board" && <p>Pay here, then apply the healing on the board.</p>}
    {(massCure || prayer || name.endsWith("Word")) && <Toggle checked={confirmed} change={setConfirmed}>
      {massCure ? "I can see the center. Each creature is within 30 ft. of it."
        : prayer ? "All remained in range for 10 minutes and are eligible since their last Long Rest." : "I can see each recipient."}
    </Toggle>}
    {rest && preview && <>
      {state.prayerUsed && <p>You already benefited from this spell. Finish a Long Rest first.</p>}
      <details>
        <summary>Short Rest choices · Hit Dice and recovery</summary>
        <HitDiceSection draft={draft} setDraft={setDraft} preview={preview} />
        <RecoveryChoices kind="short" draft={draft} setDraft={setDraft} />
        {sheet.calculated.optionalRecoveries.filter(entry => !entry.unavailable).map(({ allowanceId, allowanceLabel, restores, poolLabel }) =>
          <Toggle key={allowanceId} checked={draft.optional.includes(allowanceId)}
            change={on => setDraft({ ...draft, optional: on ? [...draft.optional, allowanceId] : draft.optional.filter(id => id !== allowanceId) })}>
            Use {allowanceLabel} to regain {restores} {poolLabel}
          </Toggle>)}
        <ArcaneRecoveryChoice draft={draft} setDraft={setDraft} />
        {preview.ok ? preview.changes.map(change => <p key={change.label}>{change.label} · {"ends" in change ? change.ends : `${change.before} → ${change.after}`}</p>)
          : <p>{preview.message}</p>}
      </details>
    </>}
    {swiftAllowed && <Toggle checked={swift} change={setSwift}>Swift Spells · cast as a bonus action</Toggle>}
    {action && <Commit controls={controls} action={action} issue={issue} onDone={reset}>
      {pulse ? "Heal at turn start" : `Cast ${name} · ${prayer ? "10 minutes" : swiftAllowed && swift ? "bonus action" : rule.timing}`}
    </Commit>}
  </>;
}

export function HealingSpells({ controls }: { controls: Controls }) {
  const { sheet, paladin, spell, state } = controls;
  const aura = state.spells?.find(row => row.name === "Aura of Vitality");
  const options = [...healingSpells(sheet, paladin), ...restorationSpells(sheet, paladin)];
  const [choice, setChoice] = useState<string>();
  const pulse = !spell && !!aura?.pulse && (!choice || choice === "pulse");
  const selected = spell ?? (choice ? options.find(row => row.id === choice) : options[0]);
  const name = pulse ? "Aura of Vitality" : selected && healingSpell(selected);
  return <>
    {!spell && <label className={styles.field}>Healing spell
      <select value={pulse ? "pulse" : selected?.id ?? ""} onChange={e => setChoice(e.target.value)}>
        {!pulse && !selected && <option value="">Choose a spell</option>}
        {aura?.pulse && <option value="pulse">Aura of Vitality · turn start</option>}
        {options.map(option => <option key={option.id} value={option.id}>{option.name} · {sheet.build.spellSources.find(row => row.id === option.sourceId)?.origin.name}</option>)}
      </select>
    </label>}
    {aura && !pulse && <p>Aura of Vitality · {aura.rounds} rounds left. Advance your turn for the next heal.</p>}
    {!pulse && selected && restorationSpell(selected) && <Restoration key={selected.id} controls={controls} spell={selected} />}
    {name && <SpellForm key={pulse ? "pulse" : selected?.id} controls={controls} name={name} spell={pulse ? undefined : selected} pulse={pulse} />}
  </>;
}
