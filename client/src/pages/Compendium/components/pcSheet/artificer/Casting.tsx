import { useState } from "react";
import type { ArtificerBenefit, ArtificerCast, RollEffect } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { castingTools, rollBenefits, type RollBenefit } from "shared/domain/encounters/dnd5e/artificer/casting.js";
import { planName, signed } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Act, Check, Entry, fits, NumberField, Pick, type Desk } from "./Controls.js";
import styles from "./Workshop.module.css";

export function useArtificerCast(sheet: PcSheet, spell?: PcSpellView) {
  const [selected, setFocus] = useState<string>();
  const [conduit, setConduit] = useState(false);
  const allowed = spell && castingTools(sheet, spell);
  if (!allowed || !spell) return;
  const { owner, focuses, atlas, noMaterial } = allowed;
  const state = sheet.play.artificer;
  const preferred = focuses.find(row => row.key === state?.firearm || row.key === state?.armor ||
    (owner.has("Alchemical Savant") && planName(row.label).startsWith("alchemist's supplies")));
  const chosen = focuses.find(row => row.key === selected) ?? preferred ?? focuses[0];
  const input: ArtificerCast = { focus: chosen.key, ...conduit && allowed.conduit && { conduit: true } };
  const bonuses = rollBenefits({ ...sheet, play: { ...sheet.play, artificer: {
    ...state, classId: owner.id, cast: { spellId: spell.id, sourceId: spell.sourceId, focus: input.focus },
  } } }, owner).filter(entry => entry.once === "cast");
  return {
    input, noMaterial,
    control: (
      <div className={styles.fields}>
        {(allowed.artificer || focuses.length > 1) && !atlas && <Pick label="Spellcasting focus in hand" value={chosen.key} change={setFocus}
          choices={focuses.map(row => [row.key, row.label])} />}
        {atlas && <span className={styles.hint}>{chosen.label}</span>}
        {noMaterial && !atlas && <span className={styles.hint}>Free cast · Use this focus instead of the spell’s Material components.</span>}
        {owner.has("Guided Precision") && planName(spell.name) === "faerie fire" &&
          <span className={styles.hint}>Guided Precision · Damage can’t break Concentration on Faerie Fire.</span>}
        {allowed.conduit && <Check checked={conduit} change={setConduit}>Cast from your companion’s space, using your senses</Check>}
        {bonuses.map(bonus => <span className={styles.hint} key={bonus.key}>
          {bonus.key} · {label(bonus)} once. Apply in the workshop.
        </span>)}
      </div>
    ),
  };
}

function label(benefit: RollBenefit) {
  const { dice, amount } = benefit;
  return dice ? `+${dice.count}d${dice.sides}` : signed(amount ?? 0);
}

export function Bonuses({ desk }: { desk: Desk }) {
  const { sheet, owner, state } = desk;
  const benefits = rollBenefits(sheet, owner);
  const [choice, setChoice] = useState<ArtificerBenefit>();
  const current = benefits.find(row => row.key === choice) ?? benefits[0];
  const used = state.turnBonuses;
  if (!current && !used?.length && !state.flight) return null;
  return (
    <Entry title="Roll bonuses" meta={used?.length ? `Used this turn · ${used.join(", ")}` : undefined}>
      {current && (
        <>
          <Pick label="Apply to a qualifying roll" value={current.key} change={key => setChoice(key)}
            choices={benefits.map(row => [row.key, `${row.key} · ${label(row)}${row.once ? " once per " + row.once : ""}`])} />
          <RollForm key={`${current.key}-${state.cast?.spellId}`} desk={desk} current={current} />
        </>
      )}
      {(!!used?.length || state.flight) && <Act desk={desk} action={{ type: "newTurn" }}>Start another turn</Act>}
    </Entry>
  );
}

function RollForm({ desk, current }: { desk: Desk; current: RollBenefit }) {
  const [chosen, choose] = useState<RollEffect>();
  const [roll, setRoll] = useState<number>();
  const [dice, setDice] = useState<number>();
  const [ownTurn, setTurn] = useState(false);
  const [within, setWithin] = useState(false);
  const { dice: extra, effects } = current;
  const effect = effects?.length === 1 && !current.conditional ? effects[0] : chosen;
  return (
    <>
      <p>{current.trigger}</p>
      {effects && effects.length > 1 && <Pick label="Which roll?" value={effect} choices={effects.map(item => [item, item])} change={choose} />}
      {effects?.length === 1 && current.conditional &&
        <Check checked={chosen === effects[0]} change={checked => choose(checked ? effects[0] : undefined)}>
          This roll qualifies · {effects[0]}
        </Check>}
      {current.ownTurn && <Check checked={ownTurn} change={setTurn}>It’s my turn</Check>}
      {current.within120 && <Check checked={within} change={setWithin}>My companion is within 120 ft. of me</Check>}
      <div className={styles.fields}>
        <NumberField label="Roll before bonus" min={-100} max={1000} value={roll} change={setRoll} />
        {extra && <NumberField label={`Result of ${extra.count}d${extra.sides}`} min={extra.count} max={extra.count * extra.sides}
          value={dice} change={setDice} />}
      </div>
      <Act desk={desk} action={fits(roll, -100, 1000) && (!extra || fits(dice, extra.count, extra.count * extra.sides))
        && (!effects || (effect && effects.includes(effect))) && (!current.ownTurn || ownTurn) && (!current.within120 || within)
        && { type: "bonus", roll, benefit: current.key, ...extra && { dice }, ...effect && { effect },
          ...current.ownTurn && { ownTurn: true }, ...current.within120 && { within120: true } }}>Apply bonus</Act>
    </>
  );
}
