import type { PcAttackId } from "shared/DTO/pcSheets/types.js";
import { pcMonk } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./MysticSlotChoice.module.css";

export function DedicateWeapon({ value, onChange }: { value?: PcAttackId; onChange: (id?: PcAttackId) => void }) {
  const { sheet, context } = usePcSheetAdapter();
  if (!context.capabilities.editBuild || !pcMonk(sheet.build)?.has("dedicated")) return null;
  const choices = sheet.build.attacks.filter(attack => sheet.calculated.dedicatedWeapon?.offered.includes(attack.id));
  const current = choices.find(attack => attack.id === sheet.build.dedicatedWeaponId);
  return (
    <label className={styles.choice}>
      Dedicated Weapon
      <select value={value ?? ""} onChange={event => onChange(choices.find(attack => attack.id === event.target.value)?.id)}>
        <option value="">{current ? "Keep " + current.name : "No change"}</option>
        {choices.filter(attack => attack !== current).map(attack => <option value={attack.id} key={attack.id}>{attack.name}</option>)}
      </select>
      {!choices.length && <span>Equip a proficient weapon without Heavy or Special and add its attack on Play.</span>}
    </label>
  );
}
