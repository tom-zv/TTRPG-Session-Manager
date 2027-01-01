import { useState, type ReactNode, type RefObject } from "react";
import { TURN_KINDS, spendLabel, type TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { pcTrade, type PcTradeCommand } from "shared/domain/encounters/dnd5e/pcTrade.js";
import { usePcSheetAdapter } from "../adapter.js";
import type { CommandState, SubmitOptions } from "../useCommand.js";
import styles from "./CastPopover.module.css";

/** What was pressed last and not dropped since, by its choice: the counters, the direction and what it takes. */
export type TradeDraft = { choice: string; key: symbol };

/**
 * One kind of trade with a counter, as `example` has it. In a running fight the board records it with what it takes of the
 * turn, which the player can change in `control`. Anywhere else it is the plain sheet command and there is no control.
 * `draft` belongs to the popover or counter it is pressed in: the trades of one popover share it, and it goes with it.
 */
export function useTrade(command: CommandState, example: PcTradeCommand | undefined, draft: RefObject<TradeDraft | undefined>) {
  const { sheet, trade, reactions } = usePcSheetAdapter();
  const [chosen, choose] = useState<TurnKind | null>();
  const printed = example && pcTrade(sheet, example);
  const takes = chosen === undefined ? printed?.takes ?? null : chosen;
  const used = trade && takes && reactions?.used(takes);
  const control: ReactNode = trade && printed && <>
    <label className={styles.takes}>Takes
      <select aria-label={`${printed.name} takes`} value={takes ?? ""} disabled={command.pending}
        onChange={event => {
          draft.current = undefined;
          choose(TURN_KINDS.find(kind => kind === event.target.value) ?? null);
        }}>
        {TURN_KINDS.map(kind => <option key={kind} value={kind}>{spendLabel(kind)}</option>)}
        <option value="">Nothing</option>
      </select>
    </label>
    {used && <p role="status" className={styles.costAlert}>{used}</p>}
  </>;
  const submit = async (request: PcTradeCommand, options?: SubmitOptions) => {
    // Without the revisions: the sheet can have been read again between two presses.
    const choice = JSON.stringify([{ ...request, expected: undefined }, takes]);
    const { key } = draft.current = draft.current?.choice === choice ? draft.current : { choice, key: Symbol("trade") };
    const outcome = await command.submit(trade ? () => trade(request, takes, key) : request, options);
    if (outcome?.kind === "ok") choose(undefined);
    return outcome;
  };
  return { control, submit };
}
