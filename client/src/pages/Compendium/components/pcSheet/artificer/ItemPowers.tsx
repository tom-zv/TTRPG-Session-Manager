import { useState } from "react";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { activeGear } from "shared/domain/encounters/dnd5e/pcDruid/projection.js";
import { wearablePower } from "shared/domain/encounters/dnd5e/artificer/itemPowers.js";
import { signed } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Act, Check, Entry, fits, NumberField, OwnerReaction, type Desk } from "./Controls.js";
import styles from "./Workshop.module.css";

function Initiative({ desk }: { desk: Desk }) {
  const [first, setFirst] = useState<number>();
  const [second, setSecond] = useState<number>();
  const [die, setDie] = useState<number>();
  const roll = desk.sheet.calculated.initiative.total;
  const awareness = desk.state.maps?.includes("You");
  const total = typeof roll === "number" && fits(first, 1, 20) && fits(second, 1, 20)
    ? Math.max(first, second) + roll + (awareness && fits(die, 1, 4) ? die : 0) : undefined;
  return (
    <Entry title="Helm of Awareness" meta="Advantage on Initiative">
      <div className={styles.fields}>
        <NumberField label="Initiative d20" min={1} max={20} value={first} change={setFirst} />
        <NumberField label="Second d20" min={1} max={20} value={second} change={setSecond} />
        {awareness && <NumberField label="Map d4" min={1} max={4} value={die} change={setDie} />}
      </div>
      <p role="status">Higher die {typeof roll === "number" ? signed(roll) : roll}{awareness && " + map die"}
        {total !== undefined && (!awareness || fits(die, 1, 4)) && ` · Initiative ${total}`}</p>
    </Entry>
  );
}

function Power({ desk, row }: { desk: Desk; row: PcInventoryRow }) {
  const [target, setTarget] = useState("");
  const [distance, setDistance] = useState<number>(15);
  const [qualifies, setQualifies] = useState(false);
  const [save, setSave] = useState<number>();
  const power = wearablePower(row);
  const { rowId } = row;
  if (!power || !row.equipped || power === "refuel") return null;
  if (power === "helm") return <Initiative desk={desk} />;
  if (power !== "repel" && !row.copy?.attuned) return <p className={styles.hint}>Attune to {row.name} in Gear to use it.</p>;
  const moves = fits(distance, 1, 15);
  const movement = <NumberField label="Distance in feet" min={1} max={15} value={distance} change={n => setDistance(n ?? 0)} />;
  if (power === "windingPath") return (
    <Entry title={row.name} meta="Bonus Action">
      {movement}
      <Check checked={qualifies} change={setQualifies}>I can see the empty space and occupied it this turn</Check>
      <Act desk={desk} action={qualifies && moves && { type: "windingPath", rowId, distance, occupiedThisTurn: true }}>Teleport</Act>
    </Entry>
  );
  const max = row.copy?.charges?.max ?? row.chargeCapacity ?? 0;
  const left = row.copy?.charges?.current ?? max;
  const lit = !!desk.state.litWeapons?.includes(rowId);
  const attacker = target.trim();
  const ready = left > 0 && qualifies;
  return (
    <Entry title={row.name} meta={`${left} / ${max} charges · +1d4 at dawn`}>
      {power === "dazzle" && (
        <div className={styles.line}>
          <Act desk={desk} action={{ type: "dazzlingLight", rowId, lit: !lit }}>
            {lit ? "Extinguish · Bonus Action" : "Light · Bonus Action"}
          </Act>
          {lit && <span>Bright 30 ft. · Dim 30 ft. farther</span>}
        </div>
      )}
      {power !== "sharpener" && <div className={styles.fields}>
        <label>Attacker<input maxLength={80} value={target} onChange={event => setTarget(event.target.value)} /></label>
        {power === "repel" ? movement : <NumberField label="Constitution save · if known" min={-100} max={1000} value={save} change={setSave} />}
      </div>}
      <Check checked={qualifies} change={setQualifies}>
        {power === "sharpener" ? "I failed a Constitution save to maintain Concentration"
          : power === "repel" ? "A Large or smaller creature within 5 ft. just hit me in melee" : "An attack roll just hit me"}
      </Check>
      {power === "repel" ? <OwnerReaction desk={desk} action={ready && !!attacker && moves &&
        { type: "repel", rowId, distance, target: attacker, hit: true }}>Push straight away · Reaction, 1 charge</OwnerReaction>
        : power === "dazzle" ? <OwnerReaction desk={desk} action={ready && !!attacker && (save === undefined || fits(save, -100, 1000)) &&
          { type: "dazzle", rowId, target: attacker, hit: true, save }}>Dazzle, DC 15 · Reaction, 1 charge</OwnerReaction>
          : <OwnerReaction desk={desk} action={ready && { type: "sharpener", rowId, failedConcentration: true }}>Keep Concentration · Reaction, 1 charge</OwnerReaction>}
    </Entry>
  );
}

export function ItemPowers({ desk }: { desk: Desk }) {
  return activeGear(desk.sheet).map(row => row.equipped && wearablePower(row)
    ? <Power key={`${row.rowId}-${row.copy?.charges?.current}`} desk={desk} row={row} /> : null);
}
