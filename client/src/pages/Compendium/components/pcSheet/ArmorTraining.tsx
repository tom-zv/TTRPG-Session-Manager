import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { pcArmorCastingIssue, pcArmorDisadvantage } from "shared/domain/encounters/dnd5e/pcArmorTraining.js";
import { usePcSheetAdapter } from "./adapter.js";
import styles from "./ArmorTraining.module.css";

export function ArmorTrainingNotice() {
  const { sheet } = usePcSheetAdapter();
  const reason = pcArmorCastingIssue(sheet.calculated);
  const shield = sheet.calculated.ac.untrainedShield;
  return reason || shield ? <p className={styles.warning}>
    {reason}{reason && shield && " "}{shield && "Without Shield training, your Shield grants no AC bonus."}
  </p> : null;
}

export function ArmorRoll({ ability }: { ability: PcAbility }) {
  const { sheet } = usePcSheetAdapter();
  if (!pcArmorDisadvantage(sheet.calculated, ability)) return null;
  return <span className={styles.roll} title="Disadvantage from untrained armor">
    <span aria-hidden="true">↓</span><span className="visually-hidden">, Disadvantage from untrained armor,</span>
  </span>;
}
