import { useState } from "react";
import { druidConcentration } from "shared/domain/encounters/dnd5e/pcDruid/concentration.js";
import { Use, useDruid } from "./DruidControls.js";
import { bonus, Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

export function ConcentrationSave() {
  const { state, sheet } = useDruid();
  const [mode, pick] = useState("normal");
  const pending = druidConcentration(state)?.concentrationSaves;
  if (!pending?.length) return null;
  const save = sheet.calculated.saves.con;
  const penalty = 2 * sheet.vitals.exhaustion;
  const modifier = (typeof save.total === "number" ? save.total : save.derived) - penalty;
  const dragon = state.constellation === "dragon" && state.shape?.form !== "guardian" && state.shape?.form !== "fluid";
  return <section className={styles.active}>
    <h3>Concentration · CON save DC {pending[0]}</h3>
    <p>{pending.length > 1 && `${pending.length} hits to resolve. `}If you fail, end concentration below.</p>
    {dragon && <p>Dragon treats a d20 result below 10 as 10.</p>}
    {penalty > 0 && <p>Includes −{penalty} from Exhaustion.</p>}
    <div className={styles.row}>
      <label className={styles.field}>Roll
        <select value={mode} onChange={event => pick(event.target.value)}>
          <option value="normal">Normal</option><option value="high">Advantage</option><option value="low">Disadvantage</option>
        </select>
      </label>
      <Roll key={pending.length} name="CON save" dice={`1d20${bonus(modifier)}`}
        advantage={mode === "high"} disadvantage={mode === "low"} floor={dragon ? 10 : undefined} />
      <Use action={{ kind: "maintain" }} result="Concentration maintained.">Save passed</Use>
    </div>
  </section>;
}
