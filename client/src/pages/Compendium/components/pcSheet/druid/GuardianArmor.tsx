import { useState } from "react";
import { guardianForm, guardianPool, guardianSnapshot, wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { druidUnableToAct } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { shiftingHp } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.js";
import { BeastDetails, movement } from "./BeastChoices.js";
import { TempChoice, Use, useDruid } from "./DruidControls.js";
import styles from "./Druid.module.css";

export function GuardianArmor() {
  const { sheet, state, druid } = useDruid();
  const [picked, setPicked] = useState<number>();
  const hide = wornGuardian(sheet.inventory.items, state);
  const rank = hide?.rules?.feralGuardian;
  const form = guardianSnapshot(state);
  const { calculated } = sheet;
  if (form) return <section className={styles.active} aria-label="Current Polymorph">
    <div className={styles.row}>
      <h3>{form.name} · AC {calculated.ac.total}</h3>
      <Use action={{ kind: "leave" }} result={state.shape?.guardianTemp
        ? "Polymorph ended. Its remaining temporary HP vanished." : "Polymorph ended. Your other temporary HP remain."}>End concentration</Use>
    </div>
    <p>{form.size} · {movement(calculated.speeds)} · Concentration, up to 1 hour</p>
    {state.shape?.guardianTemp && <p>Ending this spell removes its remaining {sheet.vitals.tempHp} temporary HP.</p>}
    <p>Ends when you run out of temporary HP. You keep INT, WIS and CHA. You can’t speak or cast spells.</p>
    <BeastDetails beast={form} active />
  </section>;
  if (!hide || !rank) return <p>Wear and attune the Hide of the Feral Guardian.</p>;
  const pool = guardianPool(hide, sheet.play);
  const choices = sheet.druidBeasts?.flatMap(beast => {
    const name = guardianForm(beast, rank, calculated.level);
    return name ? [{ ...beast, name }] : [];
  }) ?? [];
  const beast = choices.find(row => row.id === picked) ?? choices[0];
  const temp = beast && shiftingHp(beast.hp, druid.fluid);
  return <>
    <p>{hide.name} · +{rank} AC. While transformed, keep the armor and add {rank} to melee attack and damage rolls.</p>
    <p>Action · cast Polymorph on yourself · Concentration, up to 1 hour. The armor preserves INT, WIS and CHA.</p>
    {!pool.current ? <p>You can cast Polymorph again at dawn.</p>
      : state.shape && druid.level < 18 ? <p>Revert before casting Polymorph.</p>
      : !beast ? <p>No permitted form is available at this level in this campaign.</p>
      : <>
        <label className={styles.field}>Polymorph form
          <select value={beast.id} onChange={event => setPicked(Number(event.target.value))}>
            {choices.map(row => <option key={row.id} value={row.id}>{row.name} · {row.hp} HP</option>)}
          </select>
        </label>
        <p>{beast.size} · {movement(beast.speeds)} · {temp} temporary HP</p>
        <TempChoice amount={temp}>{keepTemp =>
          <Use primary disabled={druidUnableToAct(sheet)} action={{ kind: "guardian", beastId: beast.id, rowId: hide.rowId,
            inventoryRevision: sheet.revisions.inventory, keepTemp }}>{`Become ${beast.name} · 1 armor use`}</Use>}
        </TempChoice>
      </>}
  </>;
}
