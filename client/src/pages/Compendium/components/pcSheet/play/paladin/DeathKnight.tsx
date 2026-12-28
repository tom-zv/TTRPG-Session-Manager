import { useState } from "react";
import { EBON_RUNES, type EbonRune, type HealingRecipient } from "shared/DTO/pcSheets/paladin.js";
import { paladinMagic } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { runeWeapons, wieldedRune } from "shared/domain/encounters/dnd5e/pcPaladin/deathKnight.js";
import { healingSelf } from "shared/domain/encounters/dnd5e/pcPaladin/healing.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { Amount, Commit, Name, Roll, Toggle, type Controls } from "./controls.js";
import styles from "./Paladin.module.css";

export function DeathCoil({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const [recipient, choose] = useState<"self" | "steed" | "other">("self");
  const [name, setName] = useState("");
  const [feet, setFeet] = useState("30");
  const [visible, setVisible] = useState(false);
  const [dice, setDice] = useState(1);
  const [roll, setRoll] = useState("");
  const [result, setResult] = useState<"healed" | "failed" | "saved">("failed");
  const pool = paladinPool(sheet, paladin, "coil");
  if (!pool) return <p>Link the Death Coil Dice counter in Build to use it here.</p>;
  const { bonus, dc } = paladinMagic(sheet, paladin);
  const improved = paladin.traits.improvedCoil;
  const max = Math.min(bonus, pool.current);
  const other = recipient === "other";
  const heal = !other || result === "healed";
  const target: HealingRecipient = other ? { kind: "other", feet: Number(feet), name, bloodied: false }
    : recipient === "steed" ? { kind: "steed", feet: Number(feet) } : healingSelf(sheet);
  const value = (heal || result !== "saved" ? Number(roll) : Math.floor(Number(roll) / 2))
    + (improved ? heal ? paladin.entry.level : bonus : 0);
  const count = Math.min(dice, max);
  return <div className={styles.group}>
    <strong>Death Coil · {pool.current} / {pool.capacity} d8</strong>
    <p>Undead · Recover all dice on a Long Rest. Use up to {bonus} at once.</p>
    {max > 0 && <>
      <div className={styles.row}>
        <label className={styles.field}>Recipient
          <select value={recipient} onChange={e => { choose(e.target.value as typeof recipient); setVisible(false); }}>
            <option value="self">Heal myself · Undead</option>
            {state.steed?.type === "Undead" && <option value="steed">Heal {state.steed.form}</option>}
            <option value="other">Another creature</option>
          </select>
        </label>
        {other && <Name label="Creature" value={name} change={setName} />}
        {recipient !== "self" && <Amount label="Distance (ft.)" max={60} value={feet} change={setFeet} />}
      </div>
      {recipient !== "self" && <Toggle checked={visible} change={setVisible}>I can see this creature</Toggle>}
      {other && <label className={styles.field}>Constitution save · DC {dc}
        <select value={result} onChange={e => setResult(e.target.value as typeof result)}>
          <option value="failed">Failed · full damage</option>
          <option value="saved">Succeeded · half damage</option>
          <option value="healed">Undead · heal instead</option>
        </select>
      </label>}
      <label className={styles.field}>Dice to expend
        <select value={count} onChange={e => { setDice(Number(e.target.value)); setRoll(""); }}>
          {Array.from({ length: max }, (_, i) => <option key={i} value={i + 1}>{i + 1}d8</option>)}
        </select>
      </label>
      <Roll label="Dice total" count={count} sides={8} value={roll} change={setRoll} />
      {roll && <p>{heal ? `Restore up to ${value} HP` : `${value} necrotic damage`}{improved ? " · Improved Death Coil included" : ""}</p>}
      {!heal && wieldedRune(state)?.rune === "Unholy" && <p>Unholy · Ignore necrotic resistance</p>}
      <Commit controls={controls} action={{ kind: "deathCoil", target, visible: recipient === "self" || visible, dice: count, roll: Number(roll),
        result: heal ? "healed" : result, undead: heal }} onDone={() => setRoll("")}
        issue={other && !name.trim() ? "Name the creature." : recipient !== "self" && !feet ? "Enter a distance." : !roll ? "Roll the dice." : undefined}>
        Spend {count}d8 · Bonus action
      </Commit>
    </>}
  </div>;
}

const description: Record<EbonRune, string> = {
  Blood: "Gain temporary HP on inscription, at the end of a Long Rest and when you reduce an enemy to 0 HP while wielding it.",
  Frost: "While wielding, ignore cold resistance with weapon attacks, Paladin spells and Paladin features. Extra Light hits add 1d4 cold.",
  Unholy: "While wielding, ignore necrotic resistance with weapon attacks, Paladin spells and Paladin features. A Heavy inscription adds necrotic damage on its first hit against a creature each turn.",
};

function BloodChoice({ controls, amount, changed, value }: {
  controls: Controls; amount: number; changed: (v: "keep" | "replace") => void; value: "keep" | "replace";
}) {
  return <label className={styles.field}>Temporary HP
    <select value={value} onChange={event => changed(event.target.value as typeof value)}>
      <option value="keep">Keep my {controls.sheet.vitals.tempHp}</option>
      <option value="replace">Take {amount} instead</option>
    </select>
  </label>;
}

export function Runeforging({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const { transfer, replaceAt, inscribed, bloodOffer } = state.forging ?? {};
  const weapons = runeWeapons(sheet, paladin);
  const [selected, select] = useState<EbonRune>();
  const [id, setId] = useState("");
  const [held, confirm] = useState(false);
  const [enemy, setEnemy] = useState("");
  const [choice, choose] = useState<"keep" | "replace">("keep");
  const current = weapons.find(row => row.id === inscribed?.weapon);
  const canReplace = !inscribed || !!replaceAt;
  const runes = transfer ? EBON_RUNES : EBON_RUNES.filter(value => value !== inscribed?.rune);
  const requested = canReplace && selected || inscribed?.rune;
  const rune = requested && runes.includes(requested) ? requested : runes[0];
  const weapon = transfer && id || current?.id || weapons[0]?.id || "";
  const hp = Math.max(0, paladin.entry.level + sheet.calculated.abilities.cha.modifier);
  const temp = !!hp && sheet.context.authority.kind === "persistent" && sheet.vitals.tempHp > 0;
  const award = temp && rune === "Blood" && inscribed?.rune !== rune;
  return <div className={styles.group}>
    <strong>{inscribed ? `${inscribed.rune} · ${current?.name ?? "Inscribed weapon"}` : "Runeforging"}</strong>
    {inscribed && <>
      <p>{description[inscribed.rune]}</p>
      <Commit secondary controls={controls} action={{ kind: "wield", wielded: !inscribed.wielded }}>
        {inscribed.wielded ? "Stow weapon" : "Wield weapon"}
      </Commit>
      {bloodOffer && <div className={styles.row}>
        <BloodChoice controls={controls} amount={bloodOffer} changed={choose} value={choice} />
        <Commit controls={controls} action={{ kind: "restBlood", temporary: choice }}>Resolve Long Rest</Commit>
      </div>}
      {inscribed.wielded && inscribed.rune === "Blood" && <div className={styles.group}>
        <Name label="Enemy I reduced to 0 HP" value={enemy} change={setEnemy} />
        {temp && <BloodChoice controls={controls} amount={hp} changed={choose} value={choice} />}
        <Commit controls={controls} action={{ kind: "blood", enemy, reducedToZero: true, ...(temp && { temporary: choice }) }}
          issue={!enemy.trim() ? "Name the enemy." : undefined} onDone={() => setEnemy("")}>Blood · {hp} temporary HP</Commit>
      </div>}
    </>}
    {transfer || replaceAt ? <>
      {replaceAt && !transfer && <p>Level up · Replace the rune on this weapon. Transfer it after a Long Rest.</p>}
      <div className={styles.row}>
        {canReplace && <label className={styles.field}>Rune
          <select value={rune} onChange={e => select(e.target.value as EbonRune)}>
            {runes.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>}
        {transfer && <label className={styles.field}>Melee weapon
          <select value={weapon} onChange={e => setId(e.target.value)}>
            {weapons.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>}
      </div>
      {rune !== inscribed?.rune && <p>{description[rune]}</p>}
      <Toggle checked={held} change={confirm}>I am holding this melee weapon</Toggle>
      {award && <BloodChoice controls={controls} amount={hp} changed={choose} value={choice} />}
      <Commit controls={controls} action={{ kind: "inscribe", weapon, held, rune, ...(award && { temporary: choice }) }}
        onDone={() => { select(undefined); setId(""); confirm(false); }}>
        {!inscribed ? "Inscribe" : inscribed.rune === rune ? "Transfer" : "Replace with"} {rune}
      </Commit>
    </> : <p>{inscribed ? "Transfer at the end of a Long Rest or replace on gaining a level." : "Finish a Long Rest to inscribe your first rune."}</p>}
  </div>;
}
