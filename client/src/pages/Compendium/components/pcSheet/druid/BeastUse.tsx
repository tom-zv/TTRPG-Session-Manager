import { useState } from "react";
import type { PcDruidPart } from "shared/DTO/pcSheets/druid.js";
import { currentBeastUse } from "shared/domain/encounters/dnd5e/pcDruid/beastUses.js";
import { Use, useDruid } from "./DruidControls.js";
import { Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

export function BeastUse({ name, entry }: { name: string; entry: PcDruidPart }) {
  const { state } = useDruid();
  const [die, setDie] = useState("");
  const held = currentBeastUse(state, entry);
  if (!held) return null;
  const label = name.split(" (")[0];
  const action = { kind: "beastUse", ...entry } as const;
  const roll = Number(die);
  const valid = Number.isInteger(roll) && roll >= 1 && roll <= 6;
  return <div className={styles.row}>
    {held.remaining > 0 ? (
      <Use action={action}>{`Use ${label} · ${held.remaining}/${held.max}${held.reaction ? " · Reaction" : ""}`}</Use>
    ) : held.daily ? <p>{label} returns on a Long Rest.</p>
      : !held.recharge ? <p>{label} returns on a Short or Long Rest.</p>
      : held.old?.wait ? <>
        <p>{label} · try to recharge at the start of the next turn.</p>
        {typeof entry.actor === "number" && <Use action={{ kind: "summonTurn", index: entry.actor }}>Start this summon’s turn</Use>}
      </> : <>
        <Roll name={`Recharge ${label}`} dice="1d6" onRoll={total => setDie(String(total))} />
        <label className={styles.field}>Recharge roll
          <input type="number" inputMode="numeric" min={1} max={6} value={die} onChange={event => setDie(event.target.value)} />
        </label>
        <Use action={{ ...action, recharge: roll }} disabled={!valid} after={() => setDie("")}>
          {valid && roll >= held.recharge ? `Restore ${label}` : "Record failed recharge"}
        </Use>
      </>}
  </div>;
}
