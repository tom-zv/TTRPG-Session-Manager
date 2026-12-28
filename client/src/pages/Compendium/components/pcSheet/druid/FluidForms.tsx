import { useState } from "react";
import type { PcInventoryRowId } from "shared/DTO/pcSheets/types.js";
import { eligibleShapechanger, fluidSnapshot, hardyShifting, shiftingHp } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.js";
import { druidUnableToAct } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { BeastChoice, BeastDetails, movement } from "./BeastChoices.js";
import { TempChoice, Use, useDruid } from "./DruidControls.js";
import { Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

function Shifting() {
  const { sheet, druid, state } = useDruid();
  const [roll, setRoll] = useState("");
  const grant = hardyShifting(sheet.build);
  if (!grant || state.shape) return null;
  const pool = sheet.calculated.pools.find(row => row.id === grant.id);
  if (!pool) return null;
  const die = grant.beasthide ? Number(roll) : undefined;
  const valid = die === undefined || (Number.isInteger(die) && die >= 1 && die <= 6);
  const hp = shiftingHp(2 * sheet.calculated.proficiency + (die ?? 0), druid.fluid);
  return <section className={styles.stack}>
    <h3>Shifting <span className={styles.count}>{pool.current} / {pool.capacity} left</span></h3>
    <p>Bonus Action · 1 minute · regain uses on a Long Rest. Use the Shifter trait for its other benefits.</p>
    {pool.current > 0 && <>
      {grant.beasthide && <div className={styles.row}>
        <Roll name="Beasthide" dice="1d6" onRoll={total => setRoll(String(total))} />
        <label>Die result<input type="number" min={1} max={6} value={roll} onChange={event => setRoll(event.target.value)} /></label>
      </div>}
      {valid && <TempChoice amount={hp}>{keepTemp =>
        <Use action={{ kind: "shifting", beasthide: die, keepTemp }} after={() => setRoll("")}>
          {keepTemp ? `Shift · keep ${sheet.vitals.tempHp} temporary HP` : `Shift · gain ${hp} temporary HP`}
        </Use>}
      </TempChoice>}
    </>}
  </section>;
}

export function FluidForms() {
  const { sheet, druid, state } = useDruid();
  const [dropped, setDropped] = useState<PcInventoryRowId[]>([]);
  const form = fluidSnapshot(state);
  const items = sheet.inventory.items.filter(item => !state.dropped?.includes(item.rowId));
  const available = sheet.calculated.pools.find(counter => counter.id === druid.fluid)?.current;
  return <>
    <p>Hardy Transformation adds 20 temporary HP when a transformation grants them. This is included below.</p>
    <Shifting />
    {form && <section className={styles.active} aria-label="Current Shapechanger form">
      <div className={styles.row}>
        <h3>{form.name} · AC {sheet.calculated.ac.total}</h3>
        <Use action={{ kind: "leave" }}>Revert · Magic action</Use>
      </div>
      <p>{form.size} · {movement(sheet.calculated.speeds)} · up to 1 hour</p>
      <p>Ends when your temporary HP reach 0. You can communicate and retain Spellcasting and Pact Magic.</p>
      <BeastDetails beast={form} active />
    </section>}
    {!state.shape && !!state.dropped?.length && <Use action={{ kind: "recoverGear" }}>Pick up dropped equipment</Use>}
    {!!available && !form && <>
      <p>Magic action · once per Long Rest · choose a Beast, Humanoid or Monstrosity of CR 10 or lower.</p>
      {!!items.length && <details>
        <summary>Equipment · resize to fit or drop</summary>
        {items.map(item => <label className={styles.check} key={item.rowId}>
          <input type="checkbox" checked={dropped.includes(item.rowId)} onChange={event => setDropped(event.target.checked
            ? [...dropped, item.rowId] : dropped.filter(id => id !== item.rowId))} />
          Drop {item.name}
        </label>)}
      </details>}
      <BeastChoice label="Shapechanger form" choices={sheet.druidBeasts?.filter(eligibleShapechanger) ?? []}>
        {creature => {
          const amount = shiftingHp(creature.hp, druid.fluid);
          return <>
            <p>{creature.creatureType ?? "beast"} · {creature.hp} + 20 = {amount} temporary HP · up to 1 hour</p>
            <TempChoice amount={amount}>{keepTemp =>
              <Use primary action={{ kind: "fluidForm", beastId: creature.id, drop: dropped, keepTemp }}
                disabled={druidUnableToAct(sheet)}>{`Assume ${creature.name} · Shapechanger`}</Use>}
            </TempChoice>
          </>;
        }}
      </BeastChoice>
    </>}
    {!available && !form && <p>Finish a Long Rest to use Shapechanger again.</p>}
  </>;
}
