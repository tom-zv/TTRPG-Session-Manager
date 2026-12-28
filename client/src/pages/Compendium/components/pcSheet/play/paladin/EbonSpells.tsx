import { useState } from "react";
import type { PaladinSpell, PaladinTarget } from "shared/DTO/pcSheets/paladin.js";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { concentrationWarning } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { paladinMagic, paladinSpells } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { EBON_SPELLS, ebonDice, ebonSpell } from "shared/domain/encounters/dnd5e/pcPaladin/ebonCasting.js";
import { Amount, Commit, Roll, Toggle, type Controls } from "./controls.js";
import { usePayment } from "./payment.js";
import { SaveTargets } from "./RunicMastery.js";
import { Target } from "./Targets.js";
import styles from "./Paladin.module.css";

export function EbonEffect({ controls, spell, index }: { controls: Controls; spell: PaladinSpell; index: number }) {
  const [amount, setAmount] = useState("");
  const [roll, setRoll] = useState("");
  const clear = () => { setAmount(""); setRoll(""); };
  const { blood } = spell;
  if (blood) return <>
    <p>{controls.sheet.context.authority.kind === "live"
      ? "Enter healing before applying it. The result gives both HP values for the board."
      : "Sheet healing rolls the extra dice automatically. Enter healing from the table here."}</p>
    {blood.extra !== undefined && <p>Last extra healing · {blood.extra}</p>}
    <Amount label="Healing received before extra dice" min={1} value={amount} change={setAmount} />
    <Roll label="Extra healing" count={blood.rank} sides={6} value={roll} change={setRoll} />
    <Commit controls={controls} action={{ kind: "vampiricHeal", healing: Number(amount), extra: Number(roll) }}
      issue={!amount || !roll ? "Enter healing and roll the extra dice." : undefined} onDone={clear}>Resolve healing</Commit>
  </>;
  if (spell.name.startsWith("Unholy · ")) return <>
    <Amount label="Next saving throw total" min={-100} max={200} value={amount} change={setAmount} />
    <Roll label="Unholy penalty" sides={6} value={roll} change={setRoll} />
    <Commit controls={controls} action={{ kind: "curseSave", index, total: Number(amount), roll: Number(roll) }}
      issue={!amount || !roll ? "Enter the save and roll 1d6." : undefined} onDone={clear}>Subtract {roll || "1d6"} and end the curse</Commit>
  </>;
  return null;
}

const blank = { name: "", feet: 5, saved: false };
function Casting({ controls, spell }: { controls: Controls; spell: PcSpellView }) {
  const { sheet, paladin } = controls;
  const { picker, cast, rank } = usePayment(controls, spell);
  const [confirmed, confirm] = useState(false);
  const [visible, setVisible] = useState(false);
  const [placed, setPlaced] = useState(false);
  const [center, setCenter] = useState("");
  const [target, setTarget] = useState(blank);
  const [area, setArea] = useState<(PaladinTarget & { saved: boolean })[]>([]);
  const [roll, setRoll] = useState("");
  const [healing, setHealing] = useState("");
  const name = ebonSpell(spell);
  if (!name) return <p>This spell is no longer prepared.</p>;
  const { range, save, type, sides, level } = EBON_SPELLS[name];
  const count = ebonDice(name, rank ?? level);
  const grip = name === "Death Grip";
  const single = grip || name === "Chains of Ice";
  const blood = name === "Vampiric Blood";
  const decay = name === "Death and Decay";
  const targets = single ? [target] : area;
  const warning = blood && concentrationWarning(sheet);
  const reset = () => {
    setRoll(""); setHealing(""); setTarget(blank); setVisible(false); confirm(false); setArea([]); setPlaced(false); setCenter("");
  };
  return <div className={styles.group}>
    {picker}
    {blood && <p>Maximum HP +10 · Receive {rank ?? 1}d6 additional healing each time · Concentration for up to 1 minute</p>}
    {warning && <Toggle checked={confirmed} change={confirm}>{warning} · Replace concentration</Toggle>}
    {save && <p>{save} DC {spell.dc ?? paladinMagic(sheet, paladin).dc} · {grip ? "Pull into a free space within 5 ft. on a failure" : "Half damage on success"}</p>}
    {single && <>
      <Target label="Creature" target={target} change={next => setTarget({ ...target, ...next })} range={range} />
      <Toggle checked={visible} change={setVisible}>I can see the target</Toggle>
      <Toggle checked={target.saved} change={saved => setTarget({ ...target, saved })}>Saved</Toggle>
    </>}
    {decay && <>
      <Amount label="Distance to center (ft.)" value={center} change={setCenter} max={60} />
      <Toggle checked={visible} change={setVisible}>I can see this point on the ground</Toggle>
      <p>Measure each target from the center. Failed saves also curse the target through your next turn.</p>
    </>}
    {!single && !blood && <>
      <Toggle checked={placed} change={setPlaced}>
        {decay ? "All creatures in the 20 ft. sphere" : name === "Frostscythe" ? "All creatures in my 20 ft. cone"
          : name === "Bonestorm" ? "All other creatures within 10 ft." : "Chosen creatures within 30 ft."}
      </Toggle>
      <SaveTargets targets={area} setTargets={setArea} range={range} />
    </>}
    {count > 0 && <Roll key={count} label={`${count}d${sides} ${type} damage`} count={count} sides={sides} value={roll} change={setRoll} />}
    {name === "Bonestorm" && <Roll label="Your healing · 4d6" value={healing} change={setHealing} count={4} sides={6} />}
    {cast && <Commit controls={controls} action={{ kind: "ebonSpell", cast, targets, visible, placed,
      center: center ? Number(center) : undefined, roll: roll ? Number(roll) : undefined, healing: healing ? Number(healing) : undefined }}
      issue={warning && !confirmed ? "Confirm replacing concentration." : targets.some(row => !row.name.trim()) ? "Name each target." : count && !roll ? "Roll damage." : undefined}
      onDone={reset}>Cast {name} · {grip ? "Bonus Action" : "Action"}</Commit>}
  </div>;
}

export function EbonSpells({ controls }: { controls: Controls }) {
  const choices = paladinSpells(controls.sheet, controls.paladin).filter(ebonSpell);
  const [id, setId] = useState<string>(choices[0]?.id ?? "");
  const spell = controls.spell ?? choices.find(row => row.id === id);
  return <>
    {!controls.spell && <label className={styles.field}>Ebon Blade spell
      <select value={spell?.id ?? ""} onChange={event => setId(event.target.value)}>
        {!spell && <option value="">Choose a spell</option>}
        {choices.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select>
    </label>}
    {spell && <Casting key={spell.id} controls={controls} spell={spell} />}
  </>;
}
