import { useState } from "react";
import { STEED_TYPES, type PaladinSteed, type SteedType } from "shared/DTO/pcSheets/paladin.js";
import { deathKnight } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { paladinMagic, paladinSpells, revisedSpell } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { healingSelf } from "shared/domain/encounters/dnd5e/pcPaladin/healing.js";
import { incapacitated, paladinConditions, steedMaximum } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { automaticFall, steedTypes } from "shared/domain/encounters/dnd5e/pcPaladin/steed.js";
import { formatModifier } from "../AbilitiesAndSkills.js";
import { Amount, Commit, Name, Roll, Toggle, type Controls } from "./controls.js";
import { usePayment } from "./payment.js";
import styles from "./Paladin.module.css";

function Summon({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const [type, setType] = useState<SteedType>(state.steed?.type ?? "Celestial");
  const [form, setForm] = useState(state.steed?.form ?? "Warhorse");
  const [feet, setFeet] = useState("5");
  const [space, setSpace] = useState(false);
  const [bonus, setBonus] = useState(false);
  const swift = !!state.effects?.elder && bonus;
  const spell = controls.spell ?? paladinSpells(sheet, paladin).find(row => revisedSpell(row, "Find Steed", 2));
  const { cast, picker, rank } = usePayment(controls, spell);
  return <div className={styles.group}>
    <div className={styles.row}>
      <Name label="Large animal form" value={form} change={setForm} />
      <label className={styles.field}>Steed type
        <select value={type} onChange={event => setType(event.target.value as SteedType)}>
          {STEED_TYPES.filter(option => option !== "Undead" || deathKnight(paladin.entry)).map(option => <option key={option}>{option}</option>)}
        </select>
      </label>
    </div>
    {picker}
    {rank && <p>AC {10 + rank} · {steedMaximum(rank)} HP · Speed 60 ft.{rank >= 4 && " · Fly 60 ft."} · {steedTypes[type].ability}</p>}
    <Amount label="Summoning distance (ft.)" value={feet} change={setFeet} max={30} />
    <Toggle checked={space} change={setSpace}>The space is unoccupied</Toggle>
    {state.steed && <p>This replaces {state.steed.form}. Its gear stays behind.</p>}
    {state.effects?.elder && <Toggle checked={swift} change={setBonus}>Swift Spells · Cast as a bonus action</Toggle>}
    {cast && <Commit controls={controls} action={{ kind: "summon", form, type, cast, feet: Number(feet), unoccupied: space, swift }}
      issue={!form.trim() || !feet ? "Choose a form and distance." : undefined} onDone={() => setSpace(false)}>
      {state.steed ? "Replace steed" : "Summon steed"} · {swift ? "Bonus action" : "Magic action"}
    </Commit>}
  </div>;
}

function SteedBonus({ controls, steed }: { controls: Controls; steed: PaladinSteed }) {
  const [feet, setFeet] = useState("5");
  const [rider, setRider] = useState("5");
  const [mount, setMount] = useState("5");
  const [confirmed, confirm] = useState(false);
  const [name, setName] = useState("");
  const [rolled, setRolled] = useState("");
  const [recipient, setRecipient] = useState<"self" | "steed" | "other">("self");
  const { type } = steed;
  const { ability } = steedTypes[type];
  if (steed.used) return <p>{ability} · Spent until Long Rest</p>;
  if (type === "Undead") return <div className={styles.group}>
    <strong>Ghostly Stride · Steed bonus action</strong>
    <p>Move through creatures and objects as difficult terrain this turn. Resolve where you stop.</p>
    <Toggle checked={confirmed} change={confirm}>End inside an object</Toggle>
    {confirmed && <div className={styles.row}>
      <Roll label="Steed force · 5 or 1d10" count={1} sides={10} value={mount} change={setMount} />
      {steed.riding && <Roll label="Rider force · 5 or 1d10" count={1} sides={10} value={rider} change={setRider} />}
    </div>}
    <Commit controls={controls} action={{ kind: "ghostlyStride", ...(confirmed && {
      inside: { mount: Number(mount), ...(steed.riding && { rider: Number(rider) }) },
    }) }}>Use Ghostly Stride</Commit>
  </div>;
  const healSteed = type === "Celestial" && recipient === "steed";
  const needsName = type === "Fiend" || type === "Celestial" && recipient === "other";
  const issue = !healSteed && !feet ? "Choose a distance." : needsName && !name.trim() ? "Name a target." : undefined;
  const target = { name, feet: healSteed ? 0 : Number(feet) };
  return <div className={styles.group}>
    <strong>{ability} · Steed bonus action</strong>
    {type === "Celestial" && <label className={styles.field}>Healing Touch recipient
      <select value={recipient} onChange={event => setRecipient(event.target.value as typeof recipient)}>
        <option value="self">Myself</option>
        <option value="steed">{steed.form} · {steed.hp}/{steedMaximum(steed.rank)} HP</option>
        <option value="other">Another creature</option>
      </select>
    </label>}
    {!healSteed && <div className={styles.row}>
      {needsName && <Name label="Target" value={name} change={setName} />}
      <Amount label="From steed (ft.)" value={feet} change={setFeet} max={type === "Celestial" ? 5 : 60} />
    </div>}
    {type === "Celestial" ? <>
      <Roll label={`Healing · 2d8 before +${steed.rank}`} count={2} sides={8} value={rolled} change={setRolled} />
      <Commit controls={controls} action={{ kind: "touch", target: healSteed ? { kind: "steed", feet: 0 }
        : needsName ? { kind: "other", ...target, bloodied: false } : healingSelf(controls.sheet),
        rolled: Number(rolled), feet: target.feet }} issue={issue ?? (!rolled ? "Enter the dice total." : undefined)}
        onDone={() => setRolled("")}>Use {ability}</Commit>
    </> : <>
      <Toggle checked={confirmed} change={confirm}>{type === "Fey" ? "Unoccupied destination" : "The steed sees the target"}</Toggle>
      <Commit controls={controls} issue={issue} action={type === "Fey" ? { kind: "step", feet: target.feet, unoccupied: confirmed }
        : { kind: "glare", target, visible: confirmed }}>Use {ability}</Commit>
    </>}
  </div>;
}

function FallingOff({ controls }: { controls: Controls }) {
  const [total, setTotal] = useState("");
  const { sheet } = controls;
  const fails = automaticFall(sheet);
  return <details className={styles.details}>
    <summary>Falling off · DC 10 Dexterity</summary>
    <p>Check when the mount is forced to move, or when either of you is knocked Prone.</p>
    {fails ? <p>Your condition makes this save fail automatically.</p> : <>
      <p>Dexterity save {formatModifier(sheet.calculated.saves.dex.total)} · Include all bonuses in your total.</p>
      <Amount label="Dexterity save total" value={total} change={setTotal} min={-100} max={200} />
    </>}
    <Commit controls={controls} action={{ kind: "steedFall", total: fails ? 0 : Number(total) }}
      secondary issue={!fails && !total ? "Enter the save total." : undefined} onDone={() => setTotal("")}>
      {fails || total && Number(total) < 10 ? "Fall from steed" : "Resolve mounted save"}
    </Commit>
  </details>;
}

function SteedCounters({ controls, steed }: { controls: Controls; steed: PaladinSteed }) {
  const ability = steedTypes[steed.type].ability;
  return <details className={styles.details}>
    <summary>Correct steed counters</summary>
    <p>Only the count changes. Adjust any healing separately.</p>
    <div className={styles.row}>
      {steed.diceSpent < steed.rank && <Commit controls={controls} action={{ kind: "steedCounter", counter: "hitDie", change: "spend" }}
        secondary>Spend one d10</Commit>}
      {steed.diceSpent > 0 && <Commit controls={controls} action={{ kind: "steedCounter", counter: "hitDie", change: "restore" }}
        secondary>Restore one d10</Commit>}
      <Commit controls={controls} action={{ kind: "steedCounter", counter: "ability", change: steed.used ? "restore" : "spend" }}
        secondary>{steed.used ? "Restore" : "Mark used"} · {ability}</Commit>
    </div>
  </details>;
}

function TrackSteed({ controls, steed }: { controls: Controls; steed: PaladinSteed }) {
  const { sheet, paladin } = controls;
  const [amount, setAmount] = useState("");
  const [died, setDied] = useState(false);
  const [range, setRange] = useState("5");
  const [selectedAction, setAction] = useState<"Slam" | "Dash" | "Disengage" | "Dodge">("Dash");
  const controlled = steed.riding && !incapacitated(paladinConditions(sheet));
  const action = controlled && selectedAction === "Slam" ? "Dash" : selectedAction;
  const magic = paladinMagic(sheet, paladin);
  const { rank, hp, type, form } = steed;
  const missing = hp < steedMaximum(rank);
  return <>
    <div className={styles.line}><strong>{form} · {type}</strong><span>{hp} / {steedMaximum(rank)} HP</span></div>
    <p>AC {10 + rank} · Speed 60 ft.{rank >= 4 && " · Fly 60 ft."} · Level {rank} · {rank - steed.diceSpent}d10 left</p>
    <details className={styles.details}>
      <summary>Abilities, saves and senses</summary>
      <p>Large · Neutral · Proficiency +{sheet.calculated.proficiency} · Passive Perception 11 · Rider telepathy 1 mile</p>
      <p>STR 18 (+4) · DEX 12 (+1) · CON 14 (+2) · INT 6 (−2) · WIS 12 (+1) · CHA 8 (−1)</p>
    </details>
    <div className={styles.row}>
      <Amount label="Steed HP change" value={amount} change={setAmount} min={1} />
      {amount && Number(amount) > 0 && <>
        <Commit controls={controls} action={{ kind: "steedHp", change: "damage", amount: Number(amount) }}
          secondary onDone={() => setAmount("")}>{Number(amount) >= hp ? "Drop to 0 · Disappear" : "Damage"}</Commit>
        {missing && <Commit controls={controls} action={{ kind: "steedHp", change: "heal", amount: Number(amount) }}
          secondary onDone={() => setAmount("")}>Heal</Commit>}
      </>}
    </div>
    {missing && <SteedRecovery controls={controls} steed={steed} />}
    <p>{controlled ? "Controlled · Moves on your turn" : incapacitated(paladinConditions(sheet))
      ? "Independent · Protects you immediately after your turn" : "Independent · Shares your initiative"}</p>
    <div className={styles.row}>
      <Commit controls={controls} action={{ kind: "mount", riding: !steed.riding, feet: 5 }} secondary>{steed.riding ? "Dismount" : "Mount within 5 ft."}</Commit>
      <label className={styles.field}>Steed action
        <select value={action} onChange={event => setAction(event.target.value as typeof action)}>
          {["Dash", "Disengage", "Dodge", ...controlled ? [] : ["Slam"]].map(option => <option key={option}>{option}</option>)}
        </select>
      </label>
    </div>
    {action === "Slam" && <>
      <p>{formatModifier(magic.attack)} to hit · 1d8 + {rank} {steedTypes[type].damage}</p>
      <Amount label="Reach (ft.)" value={range} change={setRange} max={5} />
    </>}
    <Commit controls={controls} action={{ kind: "steedAction", action, feet: action === "Slam" ? Number(range) : 0 }}
      issue={action === "Slam" && !range ? "Choose a distance." : undefined} secondary>Use {action}</Commit>
    {steed.riding && <FallingOff controls={controls} />}
    <SteedBonus controls={controls} steed={steed} />
    <SteedCounters controls={controls} steed={steed} />
    <details className={styles.details}>
      <summary>Rider death</summary>
      <Toggle checked={died} change={setDied}>The rider died, ending this summon</Toggle>
      {died && <Commit controls={controls} action={{ kind: "riderDied" }} secondary>Remove steed</Commit>}
    </details>
  </>;
}

function SteedRecovery({ controls, steed }: { controls: Controls; steed: PaladinSteed }) {
  const [hp, setHp] = useState("");
  const [rank, setRank] = useState("1");
  const [feet, setFeet] = useState("5");
  const [die, setDie] = useState("");
  return <details className={styles.details}>
    <summary>Life Bond and rest healing</summary>
    <div className={styles.group}>
      <Amount label="HP you actually regained from a spell" value={hp} change={setHp} min={1} />
      <div className={styles.row}>
        <Amount label="Spell level" value={rank} change={setRank} min={1} max={9} />
        <Amount label="Distance (ft.)" value={feet} change={setFeet} max={5} />
      </div>
      <Commit controls={controls} action={{ kind: "bond", restored: Number(hp), feet: Number(feet), rank: Number(rank) }}
        issue={!hp || !rank || !feet ? "Enter healing from a level 1+ spell within 5 ft." : undefined} secondary onDone={() => setHp("")}>Apply Life Bond</Commit>
      {steed.rank > steed.diceSpent && <>
        <Roll label="Short Rest · d10 before +2" sides={10} value={die} change={setDie} />
        {die && <Commit controls={controls} action={{ kind: "steedHp", change: "die", amount: Number(die) }} secondary onDone={() => setDie("")}>Use Hit Die</Commit>}
      </>}
    </div>
  </details>;
}

export function Steed({ controls }: { controls: Controls }) {
  const { steed } = controls.state;
  if (!steed || controls.spell) return <Summon controls={controls} />;
  return <>
    <TrackSteed controls={controls} steed={steed} />
    <details className={styles.details}><summary>Cast Find Steed again</summary><Summon controls={controls} /></details>
  </>;
}
