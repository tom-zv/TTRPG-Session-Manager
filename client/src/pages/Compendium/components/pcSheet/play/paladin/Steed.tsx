import { useState } from "react";
import { STEED_TYPES, type PaladinSteed, type SteedType } from "shared/DTO/pcSheets/paladin.js";
import { deathKnight } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { findSteed, paladinMagic, paladinSpells } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { steedMaximum } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { steedTypes } from "shared/domain/encounters/dnd5e/pcPaladin/steed.js";
import { formatModifier } from "../AbilitiesAndSkills.js";
import { Amount, Commit, Roll, type Controls } from "./controls.js";
import { usePayment } from "./payment.js";
import styles from "./Paladin.module.css";

function Summon({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const [type, setType] = useState<SteedType>(state.steed?.type ?? "Celestial");
  const [form, setForm] = useState(state.steed?.form ?? "Warhorse");
  const spell = controls.spell ?? paladinSpells(sheet, paladin).find(findSteed);
  const { cast, picker, rank } = usePayment(controls, spell);
  return <div className={styles.group}>
    <div className={styles.row}>
      <label className={styles.field}>Large animal form
        <input type="text" value={form} maxLength={80} autoComplete="off" onChange={event => setForm(event.target.value)} />
      </label>
      <label className={styles.field}>Steed type
        <select value={type} onChange={event => setType(event.target.value as SteedType)}>
          {STEED_TYPES.filter(option => option !== "Undead" || deathKnight(paladin.entry)).map(option => <option key={option}>{option}</option>)}
        </select>
      </label>
    </div>
    {picker}
    {rank && <p>AC {10 + rank} · {steedMaximum(rank)} HP · Speed 60 ft.{rank >= 4 && " · Fly 60 ft."} · {steedTypes[type].ability}</p>}
    {state.steed && <p>This replaces {state.steed.form}. Its gear stays behind.</p>}
    {cast && <Commit controls={controls} action={{ kind: "summon", form, type, cast }} issue={!form.trim() ? "Choose a form." : undefined}>
      {state.steed ? "Replace steed" : "Summon steed"} · Magic action
    </Commit>}
  </div>;
}

/** What the steed's bonus action does, with the numbers of this casting. */
function bonusText({ type, rank }: PaladinSteed, dc: number) {
  switch (type) {
    case "Celestial": return `A creature within 5 ft. of the steed regains 2d8 + ${rank} HP.`;
    case "Fey": return "The steed teleports with its rider up to 60 ft.";
    case "Fiend": return `One creature it sees within 60 ft. makes a Wisdom save, DC ${dc}, or is Frightened until the end of your next turn.`;
    case "Undead": return "The steed and its rider move through creatures and objects this turn. Ending inside an object deals 1d10 force.";
  }
}

function TrackSteed({ controls, steed }: { controls: Controls; steed: PaladinSteed }) {
  const { sheet, paladin } = controls;
  const [amount, setAmount] = useState("");
  const [die, setDie] = useState("");
  const magic = paladinMagic(sheet, paladin);
  const { rank, hp, type, form, diceSpent, used } = steed;
  const { ability, damage } = steedTypes[type];
  const missing = hp < steedMaximum(rank);
  const change = Number(amount);
  return <>
    <div className={styles.line}><strong>{form} · {type}</strong><span>{hp} / {steedMaximum(rank)} HP</span></div>
    <p>AC {10 + rank} · Speed 60 ft.{rank >= 4 && " · Fly 60 ft."} · Level {rank} · {rank - diceSpent}d10 left</p>
    <p>Otherworldly Slam · {formatModifier(magic.attack)} to hit · 1d8 + {rank} {damage}</p>
    <p>{ability} · {used ? "Spent until Long Rest" : "1 use · Steed bonus action"}. {bonusText(steed, magic.dc)}</p>
    <details className={styles.details}>
      <summary>Abilities, saves and senses</summary>
      <p>Large · Neutral · Proficiency +{sheet.calculated.proficiency} · Passive Perception 11 · Rider telepathy 1 mile</p>
      <p>STR 18 (+4) · DEX 12 (+1) · CON 14 (+2) · INT 6 (−2) · WIS 12 (+1) · CHA 8 (−1)</p>
      <p>Life Bond · A level 1+ spell that heals you also heals the steed within 5 ft.</p>
    </details>
    <div className={styles.row}>
      <Amount label="Steed HP change" value={amount} change={setAmount} min={1} />
      {change > 0 && <>
        <Commit controls={controls} action={{ kind: "steedHp", change: "damage", amount: change }}
          secondary onDone={() => setAmount("")}>{change >= hp ? "Drop to 0 · Disappear" : "Damage"}</Commit>
        {missing && <Commit controls={controls} action={{ kind: "steedHp", change: "heal", amount: change }}
          secondary onDone={() => setAmount("")}>Heal</Commit>}
      </>}
    </div>
    {missing && rank > diceSpent && <>
      <Roll label="Short Rest · d10 before +2" sides={10} value={die} change={setDie} />
      {die && <Commit controls={controls} action={{ kind: "steedHp", change: "die", amount: Number(die) }} secondary onDone={() => setDie("")}>Use Hit Die</Commit>}
    </>}
    <div className={styles.row}>
      <Commit controls={controls} action={{ kind: "steedCounter", counter: "ability", change: used ? "restore" : "spend" }}
        secondary>{used ? "Restore" : "Mark used"} · {ability}</Commit>
      {diceSpent < rank && <Commit controls={controls} action={{ kind: "steedCounter", counter: "hitDie", change: "spend" }}
        secondary>Spend one d10</Commit>}
      {diceSpent > 0 && <Commit controls={controls} action={{ kind: "steedCounter", counter: "hitDie", change: "restore" }}
        secondary>Restore one d10</Commit>}
    </div>
    <details className={styles.details}>
      <summary>Rider death</summary>
      <Commit controls={controls} action={{ kind: "riderDied" }} secondary>The rider died · Remove steed</Commit>
    </details>
  </>;
}

export function Steed({ controls }: { controls: Controls }) {
  const { steed } = controls.state;
  if (!steed || controls.spell) return <Summon controls={controls} />;
  return <>
    <TrackSteed controls={controls} steed={steed} />
    <details className={styles.details}><summary>Cast Find Steed again</summary><Summon controls={controls} /></details>
  </>;
}
