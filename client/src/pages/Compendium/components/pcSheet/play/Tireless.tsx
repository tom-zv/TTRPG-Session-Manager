import { useState } from "react";
import type { TempHpChoice } from "shared/DTO/pcSheets/artificer.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { tirelessHp } from "shared/domain/encounters/dnd5e/pcRanger.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, isBound, usePcSheetAdapter } from "../adapter.js";
import { NumberField, TempHpPicker, fits } from "../artificer/Controls.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { formatModifier } from "./AbilitiesAndSkills.js";
import styles from "./CastPopover.module.css";

export function Tireless({ poolId }: { poolId: PcPoolId }) {
  const { sheet, context } = usePcSheetAdapter();
  const { locked } = useCommand();
  const [open, setOpen] = useState(false);
  const pool = sheet.calculated.pools.find(row => row.id === poolId);
  const bound = isBound(context);
  if (!pool || !canRun(context, bound ? "spendPool" : "tireless")) return null;
  const { build, play, inventory } = sheet.revisions;
  return <>
    {bound && !!pool.current && <span className={styles.header}>On your turn, choose Use → Tireless on the combat board to spend a use, mark your action and gain temporary HP.</span>}
    <Button className={styles.convert} size="sm" variant="ghost" aria-haspopup="dialog" disabled={!pool.current || locked}
      onClick={() => setOpen(true)}>{bound ? "Roll Tireless" : "Use Tireless"}</Button>
    {open && <TirelessRoll key={`${build}-${play}-${inventory}-${bound}`} poolId={poolId} close={() => setOpen(false)} />}
  </>;
}

function TirelessRoll({ poolId, close }: { poolId: PcPoolId; close: () => void }) {
  const { sheet, context, rollDie } = usePcSheetAdapter();
  const command = useCommand();
  const [roll, setRoll] = useState<number>();
  const [choice, setChoice] = useState<TempHpChoice>();
  const change = (next?: number) => {
    setRoll(next);
    setChoice(undefined);
  };
  const bound = isBound(context);
  const current = sheet.vitals.tempHp;
  const amount = fits(roll, 1, 8) ? tirelessHp(sheet, roll) : undefined;
  const submit = async () => {
    if (bound || command.locked || !fits(roll, 1, 8) || current && !choice) return;
    const outcome = await command.submit({ kind: "tireless", poolId, roll, tempHp: choice, expected: sheet.revisions });
    if (outcome?.kind === "ok") close();
  };
  return <Dialog isOpen title="Tireless" onClose={close} keepScrollOnReturn>
    <div className={styles.content}>
      <p>Magic action · 1d8 {formatModifier(sheet.calculated.abilities.wis.modifier)} Wisdom</p>
      <div className={styles.useInline}>
        <NumberField label="d8 result" min={1} max={8} value={roll} change={change} />
        <Button onClick={() => change(rollDie?.(8) ?? Math.floor(Math.random() * 8) + 1)}>Roll d8</Button>
      </div>
      {amount !== undefined && <output>{amount} temporary HP</output>}
      {bound ? <p>If Use → Tireless is unavailable on the combat board, spend one use on your sheet, then mark your action and apply the temporary HP on the board.</p> :
        current > 0 && amount !== undefined && <TempHpPicker recipient="You" current={current} grant={amount} value={choice} change={setChoice} />}
      <div className={styles.useInline}>
        {!bound && <Button variant="primary" disabled={command.locked || amount === undefined || current > 0 && !choice}
          onClick={() => void submit()}>Spend 1 use</Button>}
        <Button onClick={close}>{bound ? "Close" : "Cancel"}</Button>
      </div>
      <CommandNote command={command} />
    </div>
  </Dialog>;
}
