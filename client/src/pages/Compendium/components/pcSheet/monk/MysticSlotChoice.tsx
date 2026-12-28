import type { PcPoolId, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { mysticFocus, mysticSlotBalance, mysticSlotLabel, mysticSlots } from "shared/domain/encounters/dnd5e/pcMonk/mysticFocus.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./MysticSlotChoice.module.css";

/** Preview the triggering command without the exchange. Only slots still spent after it are eligible. */
export function MysticSlotChoice({ trigger, value, onChange }: {
  trigger: Extract<PcSheetCommand, { kind: "answerRecovery" | "rest" }>;
  value?: PcPoolId;
  onChange: (id: PcPoolId | undefined) => void;
}) {
  const { sheet } = usePcSheetAdapter();
  const poolId = trigger.kind === "answerRecovery"
    ? sheet.calculated.offers.find(offer => offer.allowanceId === trigger.allowanceId)?.poolId : undefined;
  if (!mysticFocus(sheet.build, poolId)) return null;
  const preview = previewPcSheetCommand(sheet, trigger);
  const options = preview.ok ? mysticSlots(sheet, preview.change.play?.spent ?? sheet.play.spent, poolId) : [];
  if (!options.length && !value) return null;
  const selected = options.find(row => row.slot.id === value);
  return (
    <div className={styles.choice}>
      <label className={styles.choice}>
        Mystic Focus
        <select value={value ?? ""} onChange={event => onChange(options.find(({ slot }) => slot.id === event.target.value)?.slot.id)}>
          <option value="">Keep all Focus</option>
          {value && !selected && <option value={value} disabled>Slot unavailable</option>}
          {options.map(({ slot, points }) => <option key={slot.id} value={slot.id}>{mysticSlotLabel(slot, points)}</option>)}
        </select>
      </label>
      {selected && <span role="status">{mysticSlotBalance(selected)}</span>}
    </div>
  );
}
