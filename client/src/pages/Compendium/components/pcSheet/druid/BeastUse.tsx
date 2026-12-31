import type { PcDruidPart } from "shared/DTO/pcSheets/druid.js";
import { currentBeastUse } from "shared/domain/encounters/dnd5e/pcDruid/beastUses.js";
import { Use, useDruid } from "./DruidControls.js";
import styles from "./Druid.module.css";

export function BeastUse({ name, entry }: { name: string; entry: PcDruidPart }) {
  const { state } = useDruid();
  const held = currentBeastUse(state, entry);
  if (!held) return null;
  const label = name.split(" (")[0];
  const action = { kind: "beastUse", ...entry } as const;
  return <div className={styles.row}>
    {held.remaining > 0 ? (
      <Use action={action}>{`Use ${label} · ${held.remaining}/${held.max}${held.reaction ? " · Reaction" : ""}`}</Use>
    ) : held.daily ? <p>{label} returns on a Long Rest.</p>
      : !held.recharge ? <p>{label} returns on a Short or Long Rest.</p>
      : <Use action={{ ...action, recharge: true }}>{`Recharge ${label} · d6 of ${held.recharge}+`}</Use>}
  </div>;
}
