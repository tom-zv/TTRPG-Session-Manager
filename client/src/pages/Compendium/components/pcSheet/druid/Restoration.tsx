import { useState } from "react";
import type { PcDruidCall } from "shared/DTO/pcSheets/druid.js";
import { druidHealing } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { Use, useDruid } from "./DruidControls.js";
import { bonus, Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

function Heal({ call }: { call: PcDruidCall }) {
  const { sheet } = useDruid();
  const [bond, setBond] = useState(false);
  const [rolled, setRoll] = useState<number>();
  const [sickle, setSickle] = useState(0);
  const [actual, setActual] = useState<string>();
  const { dice, max } = druidHealing(call, bond);
  const allies = call.kind === "tranquility";
  const self = !allies && call.choice === 1;
  const healing = actual ?? (rolled === undefined ? "" : String(Math.max(0, rolled + sickle)));
  const amount = Number(healing);
  const received = self ? Math.min(amount, Math.max(0, sheet.vitals.maxHp - sheet.vitals.currentHp)) : amount;
  const ends = received + (call.restored ?? 0) >= 24;
  const extra = bond ? { bond: true as const } : {};
  return <>
    {call.treeHealing && <p>Tree of Life adds 1d8 this turn, included below.</p>}
    {call.bondHealing && <label className={styles.check}><input type="checkbox" checked={bond} onChange={event => {
      setBond(event.target.checked);
      setActual(undefined);
      setRoll(undefined);
    }} />Include Enhanced Bond · 1d8 on one roll of this spell</label>}
    <Roll name={allies ? "Heal each ally" : call.restored === undefined ? "Initial healing" : "Start of turn"}
      dice={`${dice}d8${allies ? bonus(call.modifier) : ""}`}
      onRoll={value => { setRoll(value); setActual(undefined); }} />
    {call.sickleHealing && <Roll name="Add Moon Sickle" dice="1d4" onRoll={value => { setSickle(value); setActual(undefined); }} />}
    {allies ? <>
      {healing && <output>Restore {healing} HP to each ally.</output>}
      <Use action={{ kind: "tranquility", ...extra }}>Mark Bonus Action used</Use>
    </> : <>
      <label className={styles.field}>{self ? "Total rolled" : "HP actually restored"}
        <input type="number" inputMode="numeric" min={0} max={max} value={healing}
          onChange={event => setActual(event.target.value)} />
      </label>
      {!self && <small>Subtract any excess. The other player updates their own HP.</small>}
      <Use action={{ kind: "regrowth", healing: amount, ...extra }} disabled={!healing}
        result={ends ? "Regrowth restored at least 24 HP and ended." : `Restored ${received} HP.`}>
        {healing ? `${self ? "Heal" : "Record"} ${received} HP${ends ? " and end Regrowth" : ""}` : "Record healing"}
      </Use>
    </>}
  </>;
}

export function Restoration({ call }: { call: PcDruidCall }) {
  return <section className={styles.stack}>
    {call.kind === "regrowth" ? <>
      <b>{call.choice === 1 ? "Yourself" : "Another creature"} · {call.restored ?? 0} HP restored</b>
      <p>One visible creature within 120 ft. Heal on casting and at the start of each of your turns.
        End after restoring at least 24 HP, including the full final roll.</p>
    </> : <>
      <p>Chosen creatures in your 60 ft. Emanation {call.choice === 1 ? "(including you)" : "(excluding you)"} resist
        Bludgeoning, Piercing and Slashing. Your allies there can regain HP as your Bonus Action.</p>
      <small>Other players apply the benefits on their own sheets.</small>
    </>}
    {call.healedThisTurn ? <p>Healing resolved. Ready again at the start of your turn.</p> : <Heal call={call} />}
  </section>;
}
