import { useState, type ReactNode } from "react";
import { TURN_KINDS, spendLabel, type TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { pcTrade, type PcTradeCommand } from "shared/domain/encounters/dnd5e/pcTrade.js";
import { usePcSheetAdapter } from "../adapter.js";
import type { CommandState, SubmitOptions } from "../useCommand.js";
import styles from "./CastPopover.module.css";

/**
 * One kind of trade with a counter, as `example` has it. In a running fight the board records it with what it takes of the
 * turn, which the player can change in `control`. Anywhere else it is the plain sheet command and there is no control.
 */
export function useTrade(command: CommandState, example: PcTradeCommand | undefined) {
  const { sheet, trade, reactions } = usePcSheetAdapter();
  const [chosen, choose] = useState<TurnKind | null>();
  const printed = example && pcTrade(sheet.build, example);
  const takes = chosen === undefined ? printed?.takes ?? null : chosen;
  const used = trade && takes && reactions?.used(takes);
  const control: ReactNode = trade && printed && <>
    <label className={styles.takes}>Takes
      <select aria-label={`${printed.name} takes`} value={takes ?? ""} disabled={command.pending}
        onChange={event => choose(TURN_KINDS.find(kind => kind === event.target.value) ?? null)}>
        {TURN_KINDS.map(kind => <option key={kind} value={kind}>{spendLabel(kind)}</option>)}
        <option value="">Nothing</option>
      </select>
    </label>
    {used && <p role="status" className={styles.costAlert}>{used}</p>}
  </>;
  const submit = async (request: PcTradeCommand, options?: SubmitOptions) => {
    const outcome = await command.submit(trade ? () => trade(request, takes) : request, options);
    if (outcome?.kind === "ok") choose(undefined);
    return outcome;
  };
  return { control, submit };
}
