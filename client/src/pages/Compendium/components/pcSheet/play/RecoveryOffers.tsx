import { useState } from "react";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { MysticSlotChoice } from "../monk/MysticSlotChoice.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import styles from "./RecoveryOffers.module.css";

export function RecoveryOffers() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const offers = context.capabilities.commands.includes("answerRecovery") ? sheet.calculated.offers : [];

  const { build, play } = sheet.revisions;
  const [selection, setSelection] = useState<{ play: number; build: number; allowanceId: PcPoolId; slot?: PcPoolId }>();
  const selected = (id: PcPoolId) => selection && selection.play === play && selection.build === build && selection.allowanceId === id ? selection.slot : undefined;
  const answer = (allowanceId: PcPoolId, accept: boolean) =>
    command.submit({ kind: "answerRecovery", allowanceId, accept, expected: { build, play },
      ...(accept && selected(allowanceId) ? { mysticSlot: selected(allowanceId) } : {}) });

  return (
    <>
      {offers.map(({ poolId, allowanceId, allowanceLabel, poolLabel, restores, healing }) => {
        const allowance = sheet.calculated.pools.find(pool => pool.id === allowanceId);
        if (!allowance) return null;
        const die = healing?.die;
        return (
          <section key={allowanceId} className={styles.offer} aria-label={allowanceLabel}>
            <strong>{allowanceLabel}{poolId !== allowanceId && ` · ${allowance.current}/${allowance.capacity} remaining`}</strong>
            {restores > 0 && <span>Regain {restores} {poolLabel} from combat start.</span>}
            {healing && (
              <span>
                Regain {die ? `${die.count}d${die.faces}` : "your Martial Arts die"} + {healing.level} Hit Points.
                Roll and apply with Heal on the combat board.
              </span>
            )}
            {healing && <MysticSlotChoice
              trigger={{ kind: "answerRecovery", allowanceId, accept: true, expected: { build, play } }}
              value={selected(allowanceId)}
              onChange={slot => setSelection({ play, build, allowanceId, slot })}
            />}
            <div className={styles.actions}>
              <Button size="lg" variant="primary" disabled={command.locked} onClick={() => void answer(allowanceId, true)}>Use</Button>
              <Button size="lg" disabled={command.locked} onClick={() => void answer(allowanceId, false)}>Skip</Button>
            </div>
          </section>
        );
      })}
      <CommandNote command={command} />
    </>
  );
}
