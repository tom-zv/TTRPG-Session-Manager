import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { activeGear } from "shared/domain/encounters/dnd5e/pcDruid/projection.js";
import { wearablePower } from "shared/domain/encounters/dnd5e/artificer/itemPowers.js";
import { Entry, OwnerReaction, type Desk } from "./Controls.js";
import styles from "./Workshop.module.css";

const reactions = {
  sharpener: ["When you fail a Constitution save to maintain Concentration, succeed instead.", "Keep Concentration"],
  repel: ["When a Large or smaller creature within 5 ft. hits you in melee, push it up to 15 ft. straight away.", "Push away"],
  dazzle: ["When an attack roll hits you, the attacker makes a DC 15 Constitution save or is Blinded until the end of its next turn.", "Dazzle"],
} as const;

function Power({ desk, row }: { desk: Desk; row: PcInventoryRow }) {
  const power = wearablePower(row);
  if (power !== "sharpener" && power !== "repel" && power !== "dazzle") return null;
  if (power !== "repel" && !row.copy?.attuned) return <p className={styles.hint}>Attune to {row.name} in Gear to use it.</p>;
  const max = row.copy?.charges?.max ?? row.chargeCapacity ?? 0;
  const left = row.copy?.charges?.current ?? max;
  const [text, label] = reactions[power];
  return (
    <Entry title={row.name} meta={`${left} / ${max} charges · +1d4 at dawn`}>
      <p>{text}</p>
      <OwnerReaction desk={desk} action={left > 0 && { type: power, rowId: row.rowId }}>{`${label} · Reaction, 1 charge`}</OwnerReaction>
    </Entry>
  );
}

export function ItemPowers({ desk }: { desk: Desk }) {
  return activeGear(desk.sheet).map(row => row.equipped && <Power key={row.rowId} desk={desk} row={row} />);
}
